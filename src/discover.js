'use strict';
/**
 * Finds the language server of a running Antigravity and talks to it over localhost.
 *
 * A running language server writes <antigravity dir>/daemon/hub_<port>.json with its pid,
 * HTTP port and a CSRF token. The server speaks Connect (JSON over HTTP POST) and checks the
 * token in the `X-Codeium-Csrf-Token` header. Files of servers that have exited are left behind,
 * so each one is checked against its pid.
 *
 * Fallback (macOS / Linux) when there is no discovery file: the language server also gets its
 * token on its command line (`--csrf_token`), so `ps` finds it and `lsof` its listening ports.
 * The token is only kept in memory.
 *
 * Read-only: nothing is written to Antigravity's folder, and requests only go to 127.0.0.1.
 * No Electron imports.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const cp = require('child_process');
const { parseHub } = require('./usage');

const SERVICE = '/exa.language_server_pb.LanguageServerService/';
const MAX_BODY = 8 * 1024 * 1024;

/** Antigravity's data folder (AGYSAGE_ANTIGRAVITY_DIR overrides it, for tests and odd setups) */
function dataDir() {
  return process.env.AGYSAGE_ANTIGRAVITY_DIR || path.join(os.homedir(), '.gemini', 'antigravity');
}
function daemonDir() { return path.join(dataDir(), 'daemon'); }
function installed() { return fs.existsSync(dataDir()); }

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code === 'EPERM'; } // exists, but owned by someone else
}

/** Discovery files of servers whose process is still there, newest first */
function listHubs() {
  let names;
  try { names = fs.readdirSync(daemonDir()); } catch { return []; }
  const hubs = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(daemonDir(), name);
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > 64 * 1024) continue;
      const hub = parseHub(fs.readFileSync(file, 'utf8'));
      if (hub && pidAlive(hub.pid)) hubs.push({ ...hub, file, mtime: st.mtimeMs });
    } catch { /* unreadable or gone: skip */ }
  }
  return hubs.sort((a, b) => b.mtime - a.mtime);
}

/**
 * POST one RPC to a language server. Resolves { status, json } (json undefined when the body
 * isn't JSON); rejects only when there was no HTTP response at all.
 */
function call(hub, method, body = {}, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port: hub.httpPort, method: 'POST', path: SERVICE + method,
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'X-Codeium-Csrf-Token': hub.csrfToken,
        'Content-Length': Buffer.byteLength(data),
      },
      timeout: timeoutMs,
    }, (res) => {
      const chunks = []; let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) { req.destroy(new Error('response too large')); return; }
        chunks.push(c);
      });
      res.on('end', () => {
        let json; try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { json = undefined; }
        resolve({ status: res.statusCode, json });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(data);
  });
}

/** Run a command; its stdout, or '' when it isn't there or fails */
function run(cmd, args, timeoutMs = 3000) {
  return new Promise((resolve) => {
    try {
      cp.execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
        (err, stdout) => resolve(err ? '' : String(stdout || '')));
    } catch { resolve(''); }
  });
}

const unquote = (s) => s.replace(/^["']|["']$/g, '');

/** `ps -axww -o pid=,args=` → language servers that carry their token on the command line */
function parsePs(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m || !/language_server/i.test(m[2])) continue;
    const tok = /--csrf_token(?:=|\s+)(\S+)/.exec(m[2]);
    if (!tok || !unquote(tok[1])) continue;
    const port = /--http_server_port(?:=|\s+)(\d+)/.exec(m[2]);
    out.push({ pid: Number(m[1]), csrfToken: unquote(tok[1]), httpPort: port ? Number(port[1]) : 0 });
  }
  return out;
}

/** `lsof -nP -a -p <pid> -iTCP -sTCP:LISTEN -Fn` → its listening ports, lowest first */
function parseLsof(text) {
  const ports = new Set();
  for (const line of String(text || '').split('\n')) {
    const m = /^n.*:(\d+)\s*$/.exec(line);
    if (m && Number(m[1]) > 0 && Number(m[1]) < 65536) ports.add(Number(m[1]));
  }
  return [...ports].sort((a, b) => a - b);
}

/** Servers found from the process list (not on Windows, where the discovery file is enough) */
async function scanProcesses() {
  if (process.platform === 'win32') return [];
  const found = parsePs(await run('ps', ['-axww', '-o', 'pid=,args=']));
  const hubs = [];
  for (const p of found.slice(0, 3)) {
    const ports = p.httpPort ? [p.httpPort]
      : parseLsof(await run('lsof', ['-nP', '-a', '-p', String(p.pid), '-iTCP', '-sTCP:LISTEN', '-Fn']));
    // Without --http_server_port we can't tell its HTTP port from the others: try them all
    for (const port of ports.slice(0, 4)) hubs.push({ pid: p.pid, httpPort: port, csrfToken: p.csrfToken, lsVersion: '', scanned: true });
  }
  return hubs;
}

/** Running servers: from discovery files, else from the process list */
async function findServers() {
  const hubs = listHubs();
  return hubs.length ? hubs : scanProcesses();
}

module.exports = { dataDir, daemonDir, installed, listHubs, findServers, scanProcesses, parsePs, parseLsof, call, pidAlive };
