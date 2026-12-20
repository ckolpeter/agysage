'use strict';
// End-to-end smoke test: the real src/main.js against a fake Electron and a fake Antigravity
// language server on localhost (no GUI, no Antigravity needed).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const path = require('path');

const FIX = (name) => path.join(__dirname, 'fixtures', name);

function run(env = {}) {
  const out = execFileSync(process.execPath, [path.join(__dirname, 'smoke-runner.js')], {
    env: { ...process.env, FIXTURE: FIX('quota-in-use.json'), ...env },
    encoding: 'utf8', timeout: 20000,
    stdio: ['ignore', 'pipe', 'pipe'], // keep the app's expected error logs out of the test output
  });
  return JSON.parse(out.slice(out.lastIndexOf('@@RESULT@@') + '@@RESULT@@'.length));
}
const pcts = (state) => state.windows.map(w => [w.key, w.pct]);
const quotaReqs = (r) => r.reqs.filter(q => q.method === 'RetrieveUserQuotaSummary');

test('startup → discovery file → local server → widget, tray, settings', () => {
  const r = run();
  assert.equal(r.state.status, 'ok');
  assert.deepEqual(pcts(r.state), [['gemini:five_hour', 42], ['gemini:seven_day', 17], ['3p:five_hour', 85], ['3p:seven_day', 60]]);
  assert.deepEqual(r.state.groups.map(g => g.name), ['Gemini', 'Claude']);
  assert.equal(r.state.plan, 'Pro');
  assert.equal(r.state.account, 'me@example.com');
  // One POST with the CSRF token from the discovery file, to 127.0.0.1 only
  const q = quotaReqs(r);
  assert.equal(q.length, 1);
  assert.deepEqual([q[0].verb, q[0].csrfOk, q[0].connect, q[0].type, q[0].body], ['POST', true, '1', 'application/json', '{}']);
  assert.ok(r.reqs.every(x => /^127\.0\.0\.1:\d+$/.test(x.host)));
  // Tray: the highest 5-hour number among the pools, one line per pool in the tooltip and menu
  assert.match(r.tooltip, /Gemini：5 小時 42%・每週 17%/);
  assert.match(r.tooltip, /Claude：5 小時 85%・每週 60%/);
  if (r.platform === 'darwin') assert.match(r.trayTitle, /85%/);
  else assert.equal(r.trayImage, true);
  assert.ok(r.menu.some(l => /Gemini：/.test(l)));
  assert.equal(r.settings.languages.length, 10);
  assert.equal(r.settings.running, true);
  assert.equal(r.settings.lsVersion, '2.40.0');
  assert.deepEqual(r.settings.groups, [{ id: 'gemini', name: 'Gemini' }, { id: '3p', name: 'Claude' }]);
  assert.deepEqual(r.thresholds, [50, 95]);
  assert.deepEqual(r.hotkeys, ['CommandOrControl+Alt+G', 'CommandOrControl+Alt+Shift+G']);
  // 85% crossed the 80% threshold once; clicking it brings back a hidden widget
  assert.equal(r.notes.length, 1);
  assert.match(r.notes[0].title, /Claude · 5 小時.*85%/);
  assert.equal(r.widgetAfterNoteClick, true);
  // The last good numbers are kept for the next start; Antigravity's folder is never written to
  assert.equal(r.lastSaved.status, 'ok');
  assert.doesNotMatch(JSON.stringify(r.lastSaved), /test-csrf-token/);
  assert.equal(r.agyFiles.length, 1);
  assert.equal(r.debugWritten, false);
});

test('real response: nothing used yet → idle, no countdown, no notification', () => {
  const r = run({ FIXTURE: FIX('quota-real.json') });
  assert.equal(r.state.status, 'ok');
  assert.equal(r.state.windows.length, 4);
  assert.ok(r.state.windows.every(w => w.idle && w.pct === 0 && w.resetsAt === null));
  assert.equal(r.notes.length, 0);
});

test('tray number on each platform (simulated)', () => {
  const mac = run({ SIM_PLATFORM: 'darwin' });
  assert.equal(mac.platform, 'darwin');
  assert.equal(mac.trayTitle.trim(), '85%');
  assert.equal(mac.trayImage, false);
  const win = run({ SIM_PLATFORM: 'win32' });
  assert.equal(win.trayImage, true);
  assert.equal(win.trayTitle, '');
});

test('tray metric and "show one pool only"', () => {
  const week = run({ SIM_PLATFORM: 'darwin', PRECONFIG: JSON.stringify({ trayMetric: 'seven_day' }) });
  assert.equal(week.trayTitle.trim(), '60%');
  const off = run({ SIM_PLATFORM: 'darwin', PRECONFIG: JSON.stringify({ trayMetric: 'off' }) });
  assert.equal(off.trayTitle, '');
  // Only Gemini: the tray, tooltip and notifications ignore the other pool
  const g = run({ SIM_PLATFORM: 'darwin', PRECONFIG: JSON.stringify({ showGroups: 'gemini' }) });
  assert.equal(g.trayTitle.trim(), '42%');
  assert.doesNotMatch(g.tooltip, /Claude/);
  assert.equal(g.notes.length, 0);
  assert.equal(g.opts.showGroups, 'gemini');
  assert.equal(g.state.windows.length, 4); // the widget gets everything and filters by opts
});

test('exhausted bucket (no fraction, clock running) → 100%, flagged, loud notification', () => {
  const r = run({ FIXTURE: FIX('quota-exhausted.json') });
  const w = r.state.windows.find(x => x.key === '3p:five_hour');
  assert.deepEqual([w.pct, w.limitReached, w.eta], [100, true, { exhausted: true }]);
  assert.equal(r.state.windows.find(x => x.key === 'gemini:five_hour').pct, 98);
  assert.equal(r.notes.length, 2); // Gemini 5-hour at 98%, Claude 5-hour at 100%
  assert.ok(r.notes.every(n => n.silent === false));
});

test('account line: hidden or masked on request', () => {
  assert.equal(run({ PRECONFIG: JSON.stringify({ maskEmail: true }) }).state.account, 'm***@example.com');
  assert.equal(run({ PRECONFIG: JSON.stringify({ showAccount: false }) }).state.account, '');
  // The account call failing is not a reason to show nothing
  const r = run({ USER_STATUS: '500' });
  assert.equal(r.state.status, 'ok');
  assert.equal(r.state.account, '');
  assert.equal(r.state.plan, '');
});

test('Antigravity not running → waiting, no request, nothing to show yet', () => {
  const r = run({ RUNNING: '0' });
  assert.equal(r.state.status, 'waiting');
  assert.equal(r.state.msgKey, 'err.notRunning');
  assert.equal(r.state.prev, undefined);
  assert.equal(r.reqs.length, 0);
  assert.equal(r.settings.running, false);
  assert.equal(r.settings.installed, true);
  assert.match(r.tooltip, /Antigravity 沒有在執行/);
  assert.equal(r.notes.length, 0);
});

test('Antigravity not installed → says so', () => {
  const r = run({ INSTALLED: '0' });
  assert.equal(r.state.status, 'waiting');
  assert.equal(r.state.msgKey, 'err.notInstalled');
  assert.equal(r.settings.installed, false);
  assert.equal(r.agyFiles, null); // the folder is not created by us
});

test('leftover discovery files of dead servers are skipped', () => {
  const r = run({ STALE_HUBS: '1' });
  assert.equal(r.state.status, 'ok');
  assert.equal(quotaReqs(r).length, 1);
  assert.equal(r.agyFiles.length, 4); // nothing cleaned up either: the folder is Antigravity's
});

test('Antigravity closes → last numbers stay (dimmed), and survive a restart', () => {
  const r = run({ STOP_AFTER: '1' });
  assert.equal(r.first.status, 'ok');
  assert.equal(r.state.status, 'waiting');
  assert.deepEqual(pcts(r.state.prev), pcts(r.first));
  assert.equal(r.state.prev.account, 'me@example.com');
  assert.match(r.tooltip, /Gemini：5 小時 42%/);
  if (r.platform === 'darwin') assert.equal(r.trayTitle, ''); // no stale number in the tray

  // Next start, Antigravity still closed: the saved numbers come back, with passed resets zeroed
  const saved = JSON.parse(JSON.stringify(r.lastSaved));
  const hour = saved.windows.find(w => w.key === '3p:five_hour');
  hour.resetsAt = new Date(Date.now() - 60e3).toISOString();
  const again = run({ RUNNING: '0', PRELAST: JSON.stringify(saved) });
  assert.equal(again.state.status, 'waiting');
  const p = again.state.prev.windows.find(w => w.key === '3p:five_hour');
  assert.deepEqual([p.pct, p.expired, p.resetsAt], [0, true, null]);
  assert.equal(again.state.prev.windows.find(w => w.key === 'gemini:five_hour').pct, 42);
  assert.equal(again.reqs.length, 0);
});

test('old Antigravity without the quota call → explained, not reportable', () => {
  const r = run({ QUOTA_STATUS: '501' });
  assert.equal(r.state.status, 'error');
  assert.equal(r.state.msgKey, 'err.unsupported');
  assert.deepEqual(r.state.msgVars, { version: '2.40.0' });
  assert.equal(r.state.reportable, false);
});

test('server error → error state with a retry, reportable', () => {
  const r = run({ QUOTA_STATUS: '500' });
  assert.equal(r.state.status, 'error');
  assert.equal(r.state.msgKey, 'err.http');
  assert.deepEqual(r.state.msgVars, { status: 500 });
  assert.equal(r.state.reportable, true);
  assert.ok(r.state.retryAt > Date.now());
});

test('a limit resets between two refreshes → reset notification', () => {
  const r = run({ FIXTURE: FIX('quota-exhausted.json'), SECOND: FIX('quota-real.json') });
  assert.equal(r.state.status, 'ok');
  const resets = r.notes.filter(n => /已重置|重置/.test(n.title) && !/%/.test(n.title));
  assert.ok(resets.length >= 2, JSON.stringify(r.notes.map(n => n.title)));
});

test('history: one series per pool; the tray line opens that pool', () => {
  const r = run({ HISTORY: '3p' });
  assert.deepEqual(r.history.accounts, [{ key: 'gemini', name: 'Gemini' }, { key: '3p', name: 'Claude' }]);
  assert.equal(r.history.selected, '3p');
  assert.deepEqual(r.history.five.map(p => p.v), [85]);
  assert.deepEqual(r.history.week.map(p => p.v), [60]);
  assert.equal(run({ HISTORY: '1' }).history.selected, 'gemini');
  const clicked = run({ MENU_CLICK: '1' }); // second line of the tray menu = Claude
  assert.equal(clicked.menuClick, '3p');
});

test('"Open Antigravity" only where the app can be found, and it is only opened on request', () => {
  const none = run({ SIM_PLATFORM: 'win32', RUNNING: '0' });
  assert.equal(none.opts.canLaunch, false);
  assert.deepEqual(none.opened, []);
  const some = run({ SIM_PLATFORM: 'win32', RUNNING: '0', FAKE_APP: '1', LAUNCH: '1' });
  assert.equal(some.opts.canLaunch, true);
  assert.equal(some.opened.length, 1);
  assert.match(some.opened[0], /Antigravity\.exe$/);
});

test('macOS / Linux without a discovery file: found through ps and lsof', () => {
  const r = run({ SIM_PLATFORM: 'darwin', PS_ONLY: '1' });
  assert.equal(r.state.status, 'ok');
  assert.deepEqual(pcts(r.state), [['gemini:five_hour', 42], ['gemini:seven_day', 17], ['3p:five_hour', 85], ['3p:seven_day', 60]]);
  assert.equal(r.trayTitle.trim(), '85%');
  assert.equal(r.settings.running, true);
  assert.ok(quotaReqs(r).every(q => q.csrfOk));
  assert.ok(r.execs.some(c => c.startsWith('ps ')));
  assert.ok(r.execs.some(c => c.startsWith('lsof ')));
  assert.equal(r.agyFiles.length, 0); // still nothing written to Antigravity's folder
  // With --http_server_port on the command line, lsof isn't needed
  const direct = run({ SIM_PLATFORM: 'linux', PS_ONLY: '1', PS_PORT_ARG: '1' });
  assert.equal(direct.state.status, 'ok');
  assert.ok(!direct.execs.some(c => c.startsWith('lsof ')));
});

test('Windows never runs ps / lsof; a discovery file means no process scan either', () => {
  assert.deepEqual(run({ SIM_PLATFORM: 'win32', RUNNING: '0' }).execs, []);
  assert.deepEqual(run({ SIM_PLATFORM: 'darwin' }).execs, []);
  const none = run({ SIM_PLATFORM: 'darwin', RUNNING: '0' });
  assert.equal(none.state.status, 'waiting');
  assert.ok(none.execs.some(c => c.startsWith('ps ')));
});
