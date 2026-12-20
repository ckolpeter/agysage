'use strict';
// Runs src/main.js with test/fake-electron.js in place of Electron and a fake Antigravity
// language server on localhost, then prints the last state pushed to the widget plus a few
// IPC results as JSON on stdout.
//
// Env:
//   FIXTURE        quota summary JSON the fake server answers with. A resetTime like "+3h",
//                  "+30m" or "+4d" becomes that long from now.
//   RUNNING=0      Antigravity's folder exists but no server is running
//   INSTALLED=0    Antigravity's folder doesn't exist at all
//   QUOTA_STATUS   HTTP status for the quota call (default 200; 501 = old server)
//   USER_STATUS    HTTP status for the account call (default 200)
//   STALE_HUBS=1   also leave behind files of dead servers (dead pid; live pid but closed port)
//   SECOND         a second fixture served after the first refresh, then refresh again
//   STOP_AFTER=1   the server goes away after the first refresh, then refresh again
//   HISTORY=<pool> what the history window gets ('1' = default pool)
//   FAKE_APP=1     an Antigravity install the app can start (Windows layout; use with SIM_PLATFORM=win32)
//   LAUNCH=1       press "Open Antigravity"
//   PS_ONLY=1      no discovery file; the server is only visible to `ps` / `lsof` (macOS / Linux
//                  fallback). PS_PORT_ARG=1 puts --http_server_port on its command line instead.
//   SIM_PLATFORM   pretend to be another OS (darwin | win32 | linux)
process.env.AGYSAGE_TEST = '1'; // don't write the developer's debug/ folder
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

// os.tmpdir() looks at process.platform (win32 → %TEMP%), so pin the real one first.
if (process.env.SIM_PLATFORM) {
  const tmp = os.tmpdir();
  os.tmpdir = () => tmp;
  Object.defineProperty(process, 'platform', { value: process.env.SIM_PLATFORM });
}

// Keep the developer's real Antigravity out of the test
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agysage-agy-'));
const agyDir = path.join(root, 'antigravity');
process.env.AGYSAGE_ANTIGRAVITY_DIR = agyDir;
const daemon = path.join(agyDir, 'daemon');
if (process.env.INSTALLED !== '0') fs.mkdirSync(daemon, { recursive: true });
// …and never find (or start) the real app: on Windows it is looked up under %LOCALAPPDATA%
process.env.LOCALAPPDATA = root;
if (process.env.FAKE_APP) {
  fs.mkdirSync(path.join(root, 'Programs', 'antigravity'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Programs', 'antigravity', 'Antigravity.exe'), '');
}

const CSRF = 'test-csrf-token';
const reqs = [];
function loadFixture(file) {
  const now = Date.now();
  const unit = { m: 60e3, h: 3600e3, d: 86400e3 };
  return JSON.parse(fs.readFileSync(file, 'utf8'), (k, v) => {
    const m = k === 'resetTime' && typeof v === 'string' && /^\+(\d+)([mhd])$/.exec(v);
    return m ? new Date(now + Number(m[1]) * unit[m[2]]).toISOString() : v;
  });
}
let fixture = process.env.FIXTURE ? loadFixture(process.env.FIXTURE) : {};

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => (body += c));
  req.on('end', () => {
    const method = req.url.split('/').pop();
    const csrfOk = req.headers['x-codeium-csrf-token'] === CSRF;
    reqs.push({ method, verb: req.method, csrfOk, connect: req.headers['connect-protocol-version'], type: req.headers['content-type'], host: req.headers.host, body });
    const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (!csrfOk) return send(401, { code: 'unauthenticated', message: 'invalid CSRF token' });
    if (method === 'RetrieveUserQuotaSummary') {
      const status = Number(process.env.QUOTA_STATUS || 200);
      return status === 200 ? send(200, fixture) : send(status, { code: 'unimplemented', message: 'nope' });
    }
    if (method === 'GetUserStatus') {
      const status = Number(process.env.USER_STATUS || 200);
      return status === 200
        ? send(200, { userStatus: { name: 'Test User', email: 'me@example.com', userTier: { id: 'g1-pro-tier', name: 'Google AI Pro' }, planStatus: { planInfo: { teamsTier: 'TEAMS_TIER_PRO', planName: 'Pro' } } } })
        : send(status, {});
    }
    send(404, {});
  });
});

/** A pid that is certainly not running */
function deadPid() {
  let pid = 999990;
  for (;;) { try { process.kill(pid, 0); pid++; } catch (e) { if (e.code !== 'EPERM') return pid; pid++; } }
}

const Module = require('module');
const fake = path.join(__dirname, 'fake-electron.js');
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  return request === 'electron' ? fake : resolve.call(this, request, ...rest);
};

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const stop = () => new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); });

server.listen(0, '127.0.0.1', async () => {
  const port = server.address().port;
  const hubFile = path.join(daemon, `hub_${port}.json`);
  // Fake `ps` and `lsof`; anything else the app runs is left alone
  const cp = require('child_process');
  const realExecFile = cp.execFile;
  const closedPort = await new Promise(r => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  global.__execs = [];
  cp.execFile = function (cmd, args, opts, cb) {
    if (cmd !== 'ps' && cmd !== 'lsof') return realExecFile.apply(this, arguments);
    global.__execs.push([cmd, ...args].join(' '));
    let out = '';
    if (process.env.PS_ONLY && cmd === 'ps') {
      out = [
        '    1 /sbin/launchd',
        `  ${process.pid + 1} /Applications/Antigravity.app/Contents/MacOS/Electron --type=renderer`,
        `  ${process.pid} /Applications/Antigravity.app/Contents/Resources/app/extensions/antigravity/bin/language_server_macos_arm --enable_lsp --csrf_token ${CSRF} --extension_server_port 1234 ${process.env.PS_PORT_ARG ? '--http_server_port ' + port : '--random_port'}`,
      ].join('\n') + '\n';
    }
    // A port that refuses the connection comes first, like an HTTPS port would not answer HTTP
    if (process.env.PS_ONLY && cmd === 'lsof') out = `p${process.pid}\nf20\nn127.0.0.1:${closedPort}\nf21\nn127.0.0.1:${port}\n`;
    setImmediate(() => cb(null, out, ''));
    return {};
  };
  if (process.env.INSTALLED !== '0' && process.env.RUNNING !== '0' && !process.env.PS_ONLY) {
    fs.writeFileSync(hubFile, JSON.stringify({ pid: process.pid, httpsPort: port - 1, httpPort: port, lsVersion: '2.40.0', csrfToken: CSRF }));
    if (process.env.STALE_HUBS) {
      // 1. a server that has exited (its pid is gone)
      fs.writeFileSync(path.join(daemon, 'hub_1.json'), JSON.stringify({ pid: deadPid(), httpPort: 1, lsVersion: '2.38.0', csrfToken: 'old' }));
      // 2. a newer file whose pid is alive again but nothing listens on its port
      const closed = await new Promise(r => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
      const f = path.join(daemon, `hub_${closed}.json`);
      fs.writeFileSync(f, JSON.stringify({ pid: process.pid, httpPort: closed, lsVersion: '2.39.0', csrfToken: 'other' }));
      const later = new Date(Date.now() + 60e3); fs.utimesSync(f, later, later);
      // 3. something that isn't a discovery file
      fs.writeFileSync(path.join(daemon, 'notes.json'), '{"hello":1}');
    }
  }

  const electron = require('electron');
  require('../src/main.js');
  await sleep(Number(process.env.WAIT_MS || 700));
  const ipc = global.__ipc;
  const states = () => global.__sent.filter(s => s[0] === 'usage');
  const first = states().pop()?.[1];

  if (process.env.SECOND) {
    fixture = loadFixture(process.env.SECOND);
    await ipc['refresh']();
    await sleep(300);
  }
  if (process.env.STOP_AFTER) {
    await stop();
    try { fs.unlinkSync(hubFile); } catch { /* not there */ }
    await ipc['refresh']();
    await sleep(300);
  }

  if (process.env.LAUNCH) ipc['launch']();
  const [, state, opts] = states().pop() || [];
  const settings = await ipc['settings:get']();
  await ipc['settings:set']({}, { notifyThresholds: [95, 50, 200, 'x'] });
  const after = await ipc['settings:get']();
  const history = process.env.HISTORY ? await ipc['history:get']({}, process.env.HISTORY === '1' ? undefined : process.env.HISTORY) : undefined;
  // MENU_CLICK=<n>: click the n-th tray menu item, then see which pool the history window opens on
  let menuClick;
  if (process.env.MENU_CLICK) {
    global.__menu.t[Number(process.env.MENU_CLICK)].click();
    menuClick = (await ipc['history:get']({}, undefined)).selected;
  }
  const lastFile = path.join(global.__userData, 'last.json');
  process.stdout.write('\n@@RESULT@@' + JSON.stringify({
    state, opts, first, tooltip: global.__tooltip, trayImage: !!global.__trayImage, trayTitle: global.__trayTitle || '',
    platform: process.platform, reqs, settings, thresholds: after.config.notifyThresholds, history, menuClick,
    menu: (global.__menu?.t || []).map(i => i.label || i.type),
    notes: global.__notes || [], hotkeys: global.__hotkeys || [], opened: global.__opened || [],
    lastSaved: fs.existsSync(lastFile) ? JSON.parse(fs.readFileSync(lastFile, 'utf8')) : null,
    debugWritten: fs.existsSync(path.join(agyDir, 'debug')),
    agyFiles: fs.existsSync(daemon) ? fs.readdirSync(daemon).sort() : null,
    execs: global.__execs,
    widgetAfterNoteClick: (() => {
      // Hide the widget, click a usage notification (if any) → the widget is shown again
      const n = (global.__noteObjs || []).find(x => /%/.test(x.o.title));
      const w = global.__windows.find(x => String(x.file || '').endsWith('widget.html'));
      if (!n || !w) return null;
      w.hide();
      n.click();
      return w.isVisible();
    })(),
    electronOk: !!electron.app,
  }));
  process.exit(0);
});
