'use strict';
/**
 * Agysage — main process
 *
 * Data source: the language server of a running Antigravity, on localhost. It writes a discovery
 * file (<home>/.gemini/antigravity/daemon/hub_<port>.json) with its port and a CSRF token, and
 * answers `RetrieveUserQuotaSummary` with the plan limits Antigravity itself shows (two pools,
 * each with a 5-hour and a weekly limit). See src/discover.js and src/usage.js.
 *
 * It is not a public API and may change at any time. Agysage never signs in, never reads
 * Antigravity's Google credentials, and sends nothing to Google: when Antigravity isn't running
 * there is simply no fresh data, and the last known numbers are shown instead.
 */
const {
  app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, dialog,
  Notification, screen, powerMonitor, shell, globalShortcut, nativeTheme,
} = require('electron');
const path = require('path');
const fs = require('fs');
const { History } = require('./history');
const { Updater } = require('./updater');
const { FullscreenWatcher } = require('./fullscreen');
const usage = require('./usage');
const discover = require('./discover');

const IS_MAC = process.platform === 'darwin';
const WAIT_POLL_MS = 15e3;       // how often to look for Antigravity while it isn't running
const USER_CACHE_MS = 5 * 60e3;  // how long the account / plan of a server is remembered

if (!app.requestSingleInstanceLock()) {
  console.log('Agysage is already running (check the system tray). Quit it from the tray menu first.');
  app.quit(); process.exit(0);
}
// Transparent windows on Linux need this switch
if (process.platform === 'linux') app.commandLine.appendSwitch('enable-transparent-visuals');

// ---------------------------------------------------------------- config
const CONFIG_PATH = () => path.join(app.getPath('userData'), 'config.json');
const DEFAULTS = {
  language: 'auto',       // 'auto' | locale code from src/locales
  intervalSec: 120,
  opacity: 0.95,
  alwaysOnTop: true,
  compact: false,
  notify: true,
  notifyReset: true,      // notify when a 5-hour / weekly limit resets
  notifyThresholds: [80, 95], // usage % that trigger a notification (the highest one plays a sound)
  quietEnabled: false,    // no notifications during quiet hours
  quietStart: '23:00',
  quietEnd: '08:00',
  showGroups: 'all',      // 'all' | a pool id ('gemini', '3p'): which pools the widget, tray and notifications cover
  trayMetric: 'five_hour', // 'five_hour' | 'seven_day' | 'max' | 'off'  (the highest among the shown pools)
  openAtLogin: false,
  autoUpdate: true,
  hotkey: 'CommandOrControl+Alt+G', // show / hide the widget ('' = off)
  clickThrough: false,    // widget ignores the mouse (toggle from the tray or Ctrl+Alt+Shift+G)
  theme: 'dark',          // 'dark' | 'light' | 'system'
  scale: 1,               // widget size 0.8 – 1.5
  hideOnFullscreen: false, // hide while another app is full screen (Windows; macOS uses full-screen Spaces)
  snapEdges: true,        // snap to screen edges when dragged close
  bounds: null,
  showAccount: true,      // show the signed-in Antigravity account above the bars
  maskEmail: false,       // show it as s***@example.com (screen sharing)
};
let config = { ...DEFAULTS };
function loadConfig() {
  try { config = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(CONFIG_PATH(), 'utf8')) }; }
  catch { config = { ...DEFAULTS }; }
  if (typeof config.showGroups !== 'string' || !config.showGroups) config.showGroups = 'all';
}
let saveTimer = null;
function saveConfig() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { fs.writeFileSync(CONFIG_PATH(), JSON.stringify(config, null, 2)); } catch (e) { console.error(e); }
  }, 300);
}

// ---------------------------------------------------------------- i18n
// Every *.json in src/locales is a language. To add one, copy en.json and translate it.
const LOCALE_DIR = path.join(__dirname, 'locales');
const LOCALES = {};
for (const f of fs.readdirSync(LOCALE_DIR).filter(f => f.endsWith('.json'))) {
  LOCALES[f.replace(/\.json$/, '')] = JSON.parse(fs.readFileSync(path.join(LOCALE_DIR, f), 'utf8'));
}
const FALLBACK = 'en';
let lang = FALLBACK;

function resolveLang(pref) {
  const codes = Object.keys(LOCALES);
  const candidates = pref && pref !== 'auto'
    ? [pref]
    : [...(app.getPreferredSystemLanguages?.() || []), app.getLocale()];
  for (const c of candidates) {
    if (!c) continue;
    const exact = codes.find(x => x.toLowerCase() === c.toLowerCase());
    if (exact) return exact;
    // zh-Hant / zh-HK / zh-MO → zh-TW; other Chinese → zh-CN
    if (/^zh[-_](hant|tw|hk|mo)/i.test(c) && LOCALES['zh-TW']) return 'zh-TW';
    if (/^zh/i.test(c) && LOCALES['zh-CN']) return 'zh-CN';
    if (/^zh/i.test(c) && LOCALES['zh-TW']) return 'zh-TW';
    if (/^pt/i.test(c) && LOCALES['pt-BR']) return 'pt-BR';
    const base = c.split(/[-_]/)[0].toLowerCase();
    const byBase = codes.find(x => x.split('-')[0].toLowerCase() === base);
    if (byBase) return byBase;
  }
  return FALLBACK;
}

function t(key, vars = {}) {
  const s = LOCALES[lang]?.[key] ?? LOCALES[FALLBACK]?.[key] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? `{${k}}`));
}

function setLanguage(pref) {
  config.language = pref; saveConfig();
  lang = resolveLang(pref);
  for (const w of [widget, settingsWin, historyWin]) if (w && !w.isDestroyed()) w.webContents.reload();
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.setTitle(t('win.settings'));
  updateTray();
}

// ---------------------------------------------------------------- state
let widget = null, tray = null, settingsWin = null, historyWin = null;
let pollTimer = null, resetTimer = null, retryTimer = null;
let failCount = 0;      // consecutive failures, for retry backoff
let refreshing = null;  // in-flight refresh, so overlapping triggers share one request
let history = null;
let updater = null;
let hotkeyOk = true;
let hiddenForFullscreen = false;
const fullscreen = new FullscreenWatcher((isFs) => {
  if (!widget || widget.isDestroyed()) return;
  if (isFs && widget.isVisible()) { hiddenForFullscreen = true; widget.hide(); }
  else if (!isFs && hiddenForFullscreen) { hiddenForFullscreen = false; widget.showInactive(); }
  updateTray();
});
let lastState = { status: 'loading' };
let lastGood = null;    // the last 'ok' state, shown (dimmed) while there is no fresh data
const notified = new Set();

/** Errors carry an i18n key so the UI can re-translate when the language changes */
class AppError extends Error {
  constructor(key, vars = {}) { super(key); this.key = key; this.vars = vars; }
}
/** Nothing to ask yet: Antigravity isn't running (or isn't installed) */
class WaitError extends AppError {}

// ---------------------------------------------------------------- debug
// When running from source (npm start), save raw responses to ./debug/ so the parser can be checked
// against real data. Tokens are removed and emails / names masked (see usage.redact). Gitignored.
const DEBUG_DIR = path.join(__dirname, '..', 'debug');
function dumpDebug(name, data) {
  if (app.isPackaged || process.env.AGYSAGE_TEST) return;
  try {
    fs.mkdirSync(DEBUG_DIR, { recursive: true });
    fs.writeFileSync(path.join(DEBUG_DIR, name), JSON.stringify(usage.redact(data), null, 2));
  } catch (e) { console.error('[debug]', e); }
}

// ---------------------------------------------------------------- last known numbers
// Kept on disk so the widget has something to show when it starts before Antigravity does.
const LAST_PATH = () => path.join(app.getPath('userData'), 'last.json');
function loadLast() {
  try {
    const s = JSON.parse(fs.readFileSync(LAST_PATH(), 'utf8'));
    if (s && s.status === 'ok' && Array.isArray(s.windows) && Array.isArray(s.groups)) lastGood = s;
  } catch { /* first run */ }
}
function saveLast() {
  try { fs.writeFileSync(LAST_PATH(), JSON.stringify(lastGood)); } catch (e) { console.error('[last]', e); }
}

// ---------------------------------------------------------------- fetch: local language server
let userCache = { key: '', at: 0, info: null };
/** Account email and plan of a server. Never throws; remembered for a few minutes. */
async function userInfo(hub) {
  const key = `${hub.pid}:${hub.httpPort}`;
  if (userCache.key === key && userCache.info && Date.now() - userCache.at < USER_CACHE_MS) return userCache.info;
  try {
    const r = await discover.call(hub, 'GetUserStatus');
    if (r.status === 200 && r.json) {
      const info = usage.parseUserStatus(r.json);
      userCache = { key, at: Date.now(), info };
      dumpDebug('user-status.json', { fetchedAt: new Date().toISOString(), status: r.status, parsed: info });
      return info;
    }
  } catch (e) { console.error('[user]', e.message); }
  return { email: '', plan: '' };
}

/**
 * Ask each running language server (newest first) until one answers.
 * Throws WaitError when none is running, AppError for anything else.
 */
async function fetchUsage() {
  const hubs = await discover.findServers();
  if (!hubs.length) throw new WaitError(discover.installed() ? 'err.notRunning' : 'err.notInstalled');
  const log = [];
  let unsupported = null, failure = null;
  for (const hub of hubs.slice(0, 8)) {
    try {
      const r = await discover.call(hub, 'RetrieveUserQuotaSummary');
      log.push({ port: hub.httpPort, lsVersion: hub.lsVersion, scanned: !!hub.scanned, status: r.status, json: r.json !== undefined });
      if (r.status === 404 || r.status === 501) { unsupported = new AppError('err.unsupported', { version: hub.lsVersion || '?' }); continue; }
      if (r.status < 200 || r.status >= 300 || r.json === undefined) { failure = new AppError('err.http', { status: r.status }); continue; }
      dumpDebug('quota-summary.json', { fetchedAt: new Date().toISOString(), lsVersion: hub.lsVersion, hasUsage: usage.hasUsage(r.json), raw: r.json });
      const user = await userInfo(hub);
      dumpDebug('fetch-log.json', { at: new Date().toISOString(), log });
      return { raw: r.json, ...user, lsVersion: hub.lsVersion };
    } catch (e) {
      // No answer on that port: the process is gone and its pid belongs to something else now
      log.push({ port: hub.httpPort, lsVersion: hub.lsVersion, error: e.code || e.message });
    }
  }
  dumpDebug('fetch-log.json', { at: new Date().toISOString(), log });
  throw unsupported || failure || new WaitError('err.notRunning');
}

/** Where Antigravity is installed, when we know how to start it; else null */
function antigravityApp() {
  const candidates = process.platform === 'win32'
    ? [path.join(process.env.LOCALAPPDATA || '', 'Programs', 'antigravity', 'Antigravity.exe')]
    : IS_MAC ? ['/Applications/Antigravity.app', path.join(app.getPath('home'), 'Applications', 'Antigravity.app')]
      : [];
  return candidates.find(p => p && fs.existsSync(p)) || null;
}
function launchAntigravity() {
  const p = antigravityApp();
  if (!p) return;
  shell.openPath(p).then((err) => { if (err) console.error('[launch]', err); });
  setTimeout(refresh, 6000);
}

// ---------------------------------------------------------------- normalize
function addEta(state, now = Date.now()) {
  const h = history && { recentRate: (field, resetsAt, at, group) => history.recentRate(field, resetsAt, at, group) };
  return usage.addEta(state, h, now);
}

/** Translated label of a window, with its pool: "Gemini · 5-hour" */
function labelOf(w) { return `${w.groupName} · ${t(w.labelKey, w.labelVars)}`; }

/** Windows of the pools the user chose to see */
function shown(state) { return usage.visibleWindows(state, config.showGroups); }

/** The numbers to show right now: fresh ones, or the last known ones with passed resets zeroed */
function current() {
  if (lastState.status === 'ok') return lastState;
  return lastGood ? usage.expire(lastGood) : null;
}

// ---------------------------------------------------------------- main loop
const ISSUES_URL = 'https://github.com/ckolpeter/agysage/issues/new?template=bug_report.yml';

/**
 * After a failure, retry sooner than the normal interval: 15s, 30s, 60s, 120s…
 * capped at the normal interval.
 */
function scheduleRetry() {
  clearTimeout(retryTimer);
  const normal = Math.max(30, Number(config.intervalSec) || 120) * 1000;
  const wait = Math.min(normal, 15e3 * 2 ** Math.max(0, failCount - 1));
  if (wait >= normal) return null; // the regular poll will handle it
  retryTimer = setTimeout(refresh, wait);
  return Date.now() + wait;
}

function refresh() {
  // Collapse overlapping triggers (timer + resume + manual click) into one request
  if (!refreshing) refreshing = doRefresh().finally(() => { refreshing = null; });
  return refreshing;
}

async function doRefresh() {
  clearTimeout(retryTimer);
  push({ ...lastState, refreshing: true });
  try {
    const data = await fetchUsage();
    const st = usage.normalize(data.raw, data);
    if (!st.windows.length) {
      failCount++;
      lastState = { status: 'error', msgKey: usage.hasUsage(data.raw) ? 'err.noData' : 'err.noLimits', reportable: usage.hasUsage(data.raw), plan: st.plan };
      lastState.retryAt = scheduleRetry();
    } else {
      failCount = 0;
      const prev = lastGood;
      for (const g of st.groups) history?.add({ windows: st.windows.filter(w => w.group === g.id) }, Date.now(), g.id);
      addEta(st);
      lastState = st;
      lastGood = st;
      saveLast();
      maybeNotify(st);
      checkResets(prev, st);
    }
  } catch (e) {
    const msg = e instanceof AppError ? { msgKey: e.key, msgVars: e.vars } : { message: e.message || String(e) };
    if (e instanceof WaitError) {
      // Not a failure: look again soon so the widget wakes up shortly after Antigravity starts
      failCount = 0;
      lastState = { status: 'waiting', ...msg };
      retryTimer = setTimeout(refresh, WAIT_POLL_MS);
    } else {
      console.error('[refresh]', e);
      failCount++;
      lastState = { status: 'error', ...msg, reportable: !(e instanceof AppError && e.key === 'err.unsupported') };
      lastState.retryAt = scheduleRetry();
    }
  }
  // Refresh right after the next reset
  scheduleResetCheck(lastState.windows || []);
  push(lastState);
  updateTray();
}

function schedule() {
  clearInterval(pollTimer);
  pollTimer = setInterval(refresh, Math.max(30, Number(config.intervalSec) || 120) * 1000);
}

function resolvedTheme() {
  return config.theme === 'system' ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : config.theme;
}
function viewOpts() {
  return {
    compact: config.compact, theme: resolvedTheme(), clickThrough: config.clickThrough,
    showGroups: config.showGroups, canLaunch: !!antigravityApp(),
  };
}

/** Account line for the widget: the email (masked if asked), or '' when hidden / unknown */
function accountText(state) {
  if (!config.showAccount || !state?.email) return '';
  return config.maskEmail ? usage.maskEmail(state.email) : state.email;
}

/** What the renderer gets: the state plus, when it isn't fresh, the last known numbers */
function decorate(state) {
  const out = { ...state };
  if (state.status !== 'ok') {
    const prev = lastGood ? usage.expire(lastGood) : null;
    if (prev) out.prev = { ...prev, account: accountText(prev) };
  }
  out.account = accountText(state.status === 'ok' ? state : null);
  return out;
}
function push(state) {
  if (widget && !widget.isDestroyed()) widget.webContents.send('usage', decorate(state), viewOpts());
}
function stateMessage(s) { return s.msgKey ? t(s.msgKey, s.msgVars) : (s.message || ''); }

// ---------------------------------------------------------------- notifications
/** "HH:MM" → minutes since midnight, or null */
function hm(str) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || '').trim());
  if (!m || +m[1] > 23 || +m[2] > 59) return null;
  return +m[1] * 60 + +m[2];
}

/** Inside quiet hours? Handles ranges that cross midnight (e.g. 23:00 → 08:00) */
function inQuietHours(now = new Date()) {
  if (!config.quietEnabled) return false;
  const a = hm(config.quietStart), b = hm(config.quietEnd);
  if (a == null || b == null || a === b) return false;
  const cur = now.getHours() * 60 + now.getMinutes();
  return a < b ? cur >= a && cur < b : cur >= a || cur < b;
}

// Recent notifications stay referenced: a garbage-collected one loses its click handler (Windows)
const liveNotes = [];
/** All notifications go through here so quiet hours apply everywhere. A click shows the widget unless told otherwise. */
function notify(opts, onClick = showWidget) {
  if (!Notification.isSupported() || inQuietHours()) return;
  const n = new Notification(opts);
  liveNotes.push(n);
  if (liveNotes.length > 20) liveNotes.shift();
  n.on('click', () => { const i = liveNotes.indexOf(n); if (i >= 0) liveNotes.splice(i, 1); onClick(); });
  n.show();
}

function thresholds() {
  const list = (Array.isArray(config.notifyThresholds) ? config.notifyThresholds : [80, 95])
    .map(Number).filter(n => Number.isFinite(n) && n >= 1 && n <= 100);
  return [...new Set(list)].sort((a, b) => a - b).slice(0, 5);
}

function maybeNotify(state) {
  if (!config.notify) return;
  const ths = thresholds();
  const loudest = ths[ths.length - 1];
  for (const w of shown(state).filter(x => x.primary)) {
    // Only announce the highest threshold crossed; mark the lower ones as done too
    const crossed = ths.filter(th => w.pct >= th);
    const top = crossed[crossed.length - 1];
    if (top == null) continue;
    const id = (th) => `${w.key}|${w.resetsAt}|${th}`;
    if (notified.has(id(top))) continue;
    crossed.forEach(th => notified.add(id(th)));
    notify({
      title: t('notify.title', { label: labelOf(w), pct: Math.round(w.pct) }),
      body: w.resetsAt ? t('notify.body', { time: new Date(w.resetsAt).toLocaleString(lang) }) : '',
      silent: top < loudest,
    });
  }
}

function checkResets(prev, cur) {
  if (!prev?.windows || !config.notifyReset) return;
  const now = Date.now();
  for (const c of shown(cur).filter(x => x.primary)) {
    const p = prev.windows.find(w => w.key === c.key);
    if (!p || p.pct < 20) continue; // nothing worth announcing
    const prevEnded = p.resetsAt && new Date(p.resetsAt).getTime() <= now;
    const newWindow = p.resetsAt && c.resetsAt !== p.resetsAt; // includes "new window not started yet"
    if ((prevEnded || newWindow) && c.pct < p.pct - 5) {
      notify({
        title: t('notify.resetTitle', { label: labelOf(c) }),
        body: t('notify.resetBody', { pct: Math.round(c.pct) }),
      });
    }
  }
}

/** Refresh right after the next reset so the widget and notification are timely */
function scheduleResetCheck(windows) {
  clearTimeout(resetTimer);
  const now = Date.now();
  const next = windows
    .filter(w => w.primary && w.resetsAt)
    .map(w => new Date(w.resetsAt).getTime())
    .filter(x => Number.isFinite(x) && x > now)
    .sort((a, b) => a - b)[0];
  if (next && next - now < 2 ** 31 - 1) resetTimer = setTimeout(refresh, next - now + 20e3);
}

// ---------------------------------------------------------------- windows
function defaultBounds() {
  const wa = screen.getPrimaryDisplay().workArea;
  return { x: wa.x + wa.width - 300, y: wa.y + 20, width: 280, height: 160 };
}

function boundsVisible(b) {
  return screen.getAllDisplays().some(d => {
    const a = d.workArea;
    return b.x + 40 > a.x && b.x < a.x + a.width - 40 && b.y + 20 > a.y && b.y < a.y + a.height - 20;
  });
}

function createWidget() {
  const b = config.bounds && boundsVisible(config.bounds) ? config.bounds : defaultBounds();
  widget = new BrowserWindow({
    ...b,
    width: widgetWidth(),
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    alwaysOnTop: config.alwaysOnTop,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
    },
  });
  applyTopmost();
  widget.setOpacity(config.opacity);
  widget.loadFile(path.join(__dirname, 'widget.html'));
  widget.webContents.on('did-finish-load', () => widget.webContents.setZoomFactor(scaleOf()));
  applyClickThrough();
  widget.once('ready-to-show', () => { widget.showInactive(); push(lastState); trayIconKey = ''; updateTrayIcon(); });
  const remember = () => {
    if (widget.isDestroyed()) return;
    if (config.snapEdges) snapToEdges();
    config.bounds = widget.getBounds(); saveConfig();
  };
  widget.on('moved', remember);
  widget.on('closed', () => { widget = null; });
}

/** If the widget was dropped within SNAP px of a work-area edge, stick it to that edge */
const SNAP = 24;
function snapToEdges() {
  const b = widget.getBounds();
  const a = screen.getDisplayMatching(b).workArea;
  let { x, y } = b;
  if (Math.abs(b.x - a.x) <= SNAP) x = a.x;
  else if (Math.abs(a.x + a.width - (b.x + b.width)) <= SNAP) x = a.x + a.width - b.width;
  if (Math.abs(b.y - a.y) <= SNAP) y = a.y;
  else if (Math.abs(a.y + a.height - (b.y + b.height)) <= SNAP) y = a.y + a.height - b.height;
  if (x !== b.x || y !== b.y) widget.setBounds({ ...b, x, y });
}

const BASE_WIDTH = 280;
function scaleOf() { return Math.max(0.8, Math.min(1.5, Number(config.scale) || 1)); }
function widgetWidth() { return Math.round(BASE_WIDTH * scaleOf()); }

function applyScale() {
  if (!widget || widget.isDestroyed()) return;
  widget.webContents.setZoomFactor(scaleOf());
  const b = widget.getBounds();
  widget.setBounds({ ...b, width: widgetWidth() });
  push(lastState); // renderer re-measures its height
}

function applyClickThrough() {
  if (!widget || widget.isDestroyed()) return;
  widget.setIgnoreMouseEvents(!!config.clickThrough, { forward: true });
  push(lastState);
}

function toggleClickThrough() {
  config.clickThrough = !config.clickThrough; saveConfig();
  applyClickThrough(); updateTray();
}

/** Global hotkeys: config.hotkey toggles the widget; Ctrl/Cmd+Alt+Shift+G toggles click-through */
function registerHotkeys() {
  globalShortcut.unregisterAll();
  let ok = true;
  if (config.hotkey) {
    try { ok = globalShortcut.register(config.hotkey, toggleWidget); } catch { ok = false; }
  }
  try { globalShortcut.register('CommandOrControl+Alt+Shift+G', toggleClickThrough); } catch { /* taken */ }
  return ok;
}

function applyTopmost() {
  if (!widget) return;
  if (config.alwaysOnTop) {
    widget.setAlwaysOnTop(true, IS_MAC ? 'floating' : 'screen-saver');
    if (IS_MAC) widget.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: !config.hideOnFullscreen });
  } else {
    widget.setAlwaysOnTop(false);
    if (IS_MAC) widget.setVisibleOnAllWorkspaces(false);
  }
}

function applyFullscreenMode() {
  if (config.hideOnFullscreen) fullscreen.start(); else fullscreen.stop();
  applyTopmost();
}

function toggleWidget() {
  hiddenForFullscreen = false;
  if (!widget) return createWidget();
  widget.isVisible() ? widget.hide() : widget.showInactive();
  updateTray();
}

/** Bring the widget into view (e.g. a notification was clicked) */
function showWidget() {
  hiddenForFullscreen = false;
  if (!widget || widget.isDestroyed()) return createWidget();
  if (!widget.isVisible()) { widget.showInactive(); updateTray(); }
}

function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.focus(); return; }
  settingsWin = new BrowserWindow({
    width: 480, height: 760, title: t('win.settings'),
    resizable: false, autoHideMenuBar: true, minimizable: false, maximizable: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  settingsWin.loadFile(path.join(__dirname, 'settings.html'));
  settingsWin.on('page-title-updated', (e) => e.preventDefault());
  settingsWin.on('closed', () => { settingsWin = null; });
}

let historyPick; // pool the history window should open on
/** group: show this pool; omitted = keep the current choice */
function openHistory(group) {
  const key = typeof group === 'string' && group ? group : undefined;
  if (historyWin && !historyWin.isDestroyed()) {
    if (key) historyWin.webContents.send('history:select', key);
    historyWin.focus(); return;
  }
  historyPick = key;
  historyWin = new BrowserWindow({
    width: 600, height: 560, title: t('h.title'), backgroundColor: '#1b1d22',
    autoHideMenuBar: true, minWidth: 420, minHeight: 480,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  historyWin.loadFile(path.join(__dirname, 'history.html'));
  historyWin.on('closed', () => { historyWin = null; });
}

// ---------------------------------------------------------------- tray
function trayImage() {
  if (IS_MAC) {
    // 16 pt menu-bar icon; Electron picks up trayTemplate@2x.png next to it for Retina screens
    const img = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'trayTemplate.png'));
    img.setTemplateImage(true);
    return img;
  }
  const img = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'tray.png'));
  return img.isEmpty() ? img : img.resize({ width: 16, height: 16 });
}

function languageMenu() {
  return [
    { label: t('menu.langAuto'), type: 'radio', checked: config.language === 'auto', click: () => setLanguage('auto') },
    { type: 'separator' },
    ...Object.entries(LOCALES).map(([code, d]) => ({
      label: d._name || code, type: 'radio', checked: config.language === code, click: () => setLanguage(code),
    })),
  ];
}

function updateMenuItems() {
  const st = updater?.status;
  if (!st || st.state === 'idle') return [];
  return [
    { label: t(st.state === 'downloaded' ? 'menu.updateRestart' : 'menu.updateDownload', { version: st.version }), click: () => updater.apply() },
    { type: 'separator' },
  ];
}

/** "Gemini: 5h 91% · weekly 57%" for every pool that has numbers */
function groupLines(state) {
  if (!state?.groups) return [];
  const ws = shown(state);
  const pct = (gid, win) => { const w = ws.find(x => x.group === gid && x.win === win); return w ? Math.round(w.pct) + '%' : '-'; };
  return state.groups
    .filter(g => ws.some(w => w.group === g.id))
    .map(g => ({ id: g.id, text: t('tray.groupLine', { name: g.name, five: pct(g.id, 'five_hour'), week: pct(g.id, 'seven_day') }) }));
}

/** One line per pool at the top of the tray menu; a click opens its history */
function usageMenuItems() {
  const items = groupLines(current()).map(l => ({
    label: l.text.replace(/&/g, '&&'), // "&" would become a keyboard accelerator on Windows / Linux
    click: () => openHistory(l.id),
  }));
  return items.length ? [...items, { type: 'separator' }] : [];
}

function buildMenu() {
  const items = [
    ...updateMenuItems(),
    ...usageMenuItems(),
    { label: widget && widget.isVisible() ? t('menu.hide') : t('menu.show'), click: toggleWidget },
    { label: t('menu.refresh'), click: refresh },
    { type: 'separator' },
    { label: t('menu.history'), click: () => openHistory() },
    ...(antigravityApp() ? [{ label: t('menu.launch'), click: launchAntigravity }] : []),
    { type: 'separator' },
    {
      label: t('menu.alwaysOnTop'), type: 'checkbox', checked: config.alwaysOnTop,
      click: (m) => { config.alwaysOnTop = m.checked; applyTopmost(); saveConfig(); },
    },
    {
      label: t('menu.compact'), type: 'checkbox', checked: config.compact,
      click: (m) => { config.compact = m.checked; saveConfig(); push(lastState); },
    },
    {
      label: t('menu.clickThrough'), type: 'checkbox', checked: !!config.clickThrough,
      accelerator: 'CommandOrControl+Alt+Shift+G', click: toggleClickThrough,
    },
    { label: t('menu.language'), submenu: languageMenu() },
    { label: t('menu.settings'), click: openSettings },
    { label: t('menu.resetPos'), click: () => { if (widget) { widget.setBounds({ ...defaultBounds(), width: widgetWidth() }); config.bounds = null; saveConfig(); } } },
  ];
  if (!app.isPackaged) {
    items.push({ type: 'separator' }, {
      label: t('menu.openDebug'),
      click: () => { fs.mkdirSync(DEBUG_DIR, { recursive: true }); shell.openPath(DEBUG_DIR); },
    });
  }
  items.push({ type: 'separator' }, { label: t('menu.quit'), click: () => app.quit() });
  return Menu.buildFromTemplate(items);
}

const TRAY_COLORS = { ok: '#2f8f55', warn: '#c98411', bad: '#cc3f35' };

/**
 * Window whose % goes into the tray: the highest among the shown pools.
 * "5-hour" falls back to weekly when there is no 5-hour limit. Only fresh numbers count.
 */
function trayMetricWindow() {
  if (config.trayMetric === 'off' || lastState.status !== 'ok') return null;
  const ws = shown(lastState).filter(w => w.primary);
  const top = (list) => [...list].sort((a, b) => b.pct - a.pct)[0] || null;
  const five = top(ws.filter(w => w.win === 'five_hour'));
  const week = top(ws.filter(w => w.win === 'seven_day'));
  if (config.trayMetric === 'seven_day') return week || five;
  if (config.trayMetric === 'max') return top(ws);
  return five || week;
}

/** Draw the tray icon (rounded square + percentage) with a canvas in the widget page */
let trayIconKey = '';
async function updateTrayIcon() {
  if (!tray || IS_MAC) return; // macOS shows the number as menu bar text instead
  const w = trayMetricWindow();
  const key = w ? `${Math.round(w.pct)}` : 'default';
  if (key === trayIconKey) return;
  if (!w) { tray.setImage(trayImage()); trayIconKey = key; return; }
  if (!widget || widget.isDestroyed() || widget.webContents.isLoading()) return;
  const pct = Math.round(w.pct);
  const color = pct >= 90 ? TRAY_COLORS.bad : pct >= 70 ? TRAY_COLORS.warn : TRAY_COLORS.ok;
  const draw = (S) => `(() => {
    const S = ${S}, c = document.createElement('canvas'); c.width = c.height = S;
    const g = c.getContext('2d');
    g.fillStyle = ${JSON.stringify(color)};
    g.beginPath(); g.roundRect(0, 0, S, S, S * 0.22); g.fill();
    const txt = ${JSON.stringify(String(pct))};
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '700 ' + (txt.length >= 3 ? S * 0.5 : S * 0.68) + 'px "Segoe UI", Arial, sans-serif';
    g.fillText(txt, S / 2, S / 2 + S * 0.04);
    return c.toDataURL('image/png');
  })()`;
  try {
    const [u16, u32] = await Promise.all([16, 32].map(S => widget.webContents.executeJavaScript(draw(S), true)));
    const img = nativeImage.createFromDataURL(u16);
    img.addRepresentation({ scaleFactor: 2, dataURL: u32 });
    tray.setImage(img);
    trayIconKey = key;
  } catch (e) { console.error('[tray]', e); }
}

function updateTray() {
  if (!tray) return;
  updateTrayIcon();
  const lines = groupLines(current()).map(l => l.text);
  const head = lastState.status === 'ok' || lastState.status === 'loading' && lines.length
    ? t('tray.tooltip')
    : t('tray.tooltipMsg', { msg: stateMessage(lastState) || t('tray.loading') });
  let full = [head, ...lines].join('\n');
  if (process.platform === 'win32' && full.length > 127) full = full.slice(0, 126) + '…'; // Windows tooltip limit
  tray.setToolTip(full);
  if (IS_MAC) { const m = trayMetricWindow(); tray.setTitle(m ? ` ${Math.round(m.pct)}%` : ''); }
  tray.setContextMenu(buildMenu());
}

// ---------------------------------------------------------------- IPC
ipcMain.handle('i18n', () => ({ lang, dict: { ...LOCALES[FALLBACK], ...LOCALES[lang] } }));
ipcMain.handle('get-state', () => ({ state: decorate(lastState), opts: viewOpts() }));
ipcMain.on('refresh', () => refresh());
ipcMain.on('launch', () => launchAntigravity());
ipcMain.on('open-settings', () => openSettings());
ipcMain.on('open-history', (_e, group) => openHistory(typeof group === 'string' ? group : undefined));
ipcMain.on('open-issue', () => shell.openExternal(ISSUES_URL));

/** Pools known right now: the ones in the latest numbers, then any that only exist in the history */
function knownGroups() {
  const list = (current()?.groups || []).map(g => ({ key: g.id, name: g.name }));
  for (const a of history ? history.accounts() : []) {
    if (a.key && !list.some(g => g.key === a.key)) list.push({ key: a.key, name: a.key });
  }
  return list;
}
ipcMain.handle('history:get', (_e, group) => {
  if (group == null && historyPick) { group = historyPick; historyPick = undefined; }
  const now = Date.now();
  const groups = knownGroups();
  const sel = typeof group === 'string' && groups.some(g => g.key === group) ? group : (groups[0]?.key || '');
  return {
    now,
    accounts: groups,
    selected: sel,
    five: history ? history.series('f', now - 24 * 3600e3, sel) : [],
    fiveWeek: history ? history.series('f', now - 7 * 24 * 3600e3, sel) : [],
    week: history ? history.series('w', now - 7 * 24 * 3600e3, sel) : [],
  };
});
ipcMain.handle('history:clear', () => { history?.clear(); return true; });
ipcMain.handle('history:export', async () => {
  if (!history) return { ok: false };
  const d = new Date();
  const name = `agysage-history-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.csv`;
  const r = await dialog.showSaveDialog(historyWin || undefined, {
    title: t('h.export'),
    defaultPath: path.join(app.getPath('downloads'), name),
    filters: [{ name: 'CSV', extensions: ['csv'] }],
  });
  if (r.canceled || !r.filePath) return { ok: false };
  // BOM so Excel opens UTF-8 correctly
  fs.writeFileSync(r.filePath, '\uFEFF' + history.toCSV(), 'utf8');
  shell.showItemInFolder(r.filePath);
  return { ok: true, path: r.filePath };
});
ipcMain.on('hide', () => { widget?.hide(); updateTray(); });
ipcMain.on('context-menu', () => buildMenu().popup({ window: widget }));
ipcMain.on('toggle-compact', () => { config.compact = !config.compact; saveConfig(); push(lastState); updateTray(); });
ipcMain.on('resize', (_e, h) => {
  if (!widget || widget.isDestroyed()) return;
  const b = widget.getBounds();
  const height = Math.max(60, Math.min(900, Math.ceil(h * scaleOf())));
  if (b.height !== height) widget.setBounds({ ...b, height });
});

ipcMain.handle('settings:get', async () => {
  const hubs = await discover.findServers();
  return {
    config,
    languages: Object.entries(LOCALES).map(([code, d]) => ({ code, name: d._name || code })),
    groups: (current()?.groups || []).map(g => ({ id: g.id, name: g.name })),
    installed: discover.installed(),
    running: hubs.length > 0,
    lsVersion: hubs[0]?.lsVersion || '',
    dataDir: discover.dataDir(),
    fullscreenSupported: fullscreen.supported || IS_MAC,
    platform: process.platform,
    version: app.getVersion(),
    hotkeyOk,
  };
});
ipcMain.handle('settings:set', (_e, patch) => {
  patch = { ...patch };
  delete patch.bounds; // managed by the app
  if ('language' in patch) { setLanguage(patch.language); delete patch.language; }
  Object.assign(config, patch);
  if (typeof config.showGroups !== 'string' || !config.showGroups) config.showGroups = 'all';
  config.intervalSec = Math.max(30, Number(config.intervalSec) || 120);
  if ('notifyThresholds' in patch) config.notifyThresholds = thresholds();
  config.opacity = Math.max(0.3, Math.min(1, Number(config.opacity) || 1));
  widget?.setOpacity(config.opacity);
  applyTopmost();
  app.setLoginItemSettings({ openAtLogin: !!config.openAtLogin });
  if ('trayMetric' in patch || 'showGroups' in patch) trayIconKey = '';
  if ('autoUpdate' in patch) updater?.start(config.autoUpdate);
  if ('scale' in patch) applyScale();
  if ('clickThrough' in patch) applyClickThrough();
  if ('hideOnFullscreen' in patch) applyFullscreenMode();
  if ('hotkey' in patch) hotkeyOk = registerHotkeys();
  saveConfig(); schedule(); updateTray();
  push(lastState);
  return config;
});

// ---------------------------------------------------------------- startup
app.on('second-instance', () => { if (widget) widget.showInactive(); else createWidget(); });
app.on('window-all-closed', () => { /* stay alive in the tray */ });
app.on('will-quit', () => { globalShortcut.unregisterAll(); fullscreen.stop(); });

app.whenReady().then(async () => {
  if (IS_MAC && app.dock) app.dock.hide();
  if (process.platform === 'win32') app.setAppUserModelId('io.github.ckolpeter.agysage');
  loadConfig();
  loadLast();
  history = new History(path.join(app.getPath('userData'), 'history.json'));
  updater = new Updater((st) => {
    updateTray();
    notify({
      title: t(st.state === 'downloaded' ? 'notify.updateReady' : 'notify.updateAvailable', { version: st.version }),
      body: t(st.state === 'downloaded' ? 'notify.updateReadyBody' : 'notify.updateAvailableBody'),
    });
  });
  lang = resolveLang(config.language);

  tray = new Tray(trayImage());
  tray.on('click', toggleWidget);
  updateTray();

  createWidget();
  powerMonitor.on('resume', () => setTimeout(refresh, 5000));
  schedule();
  updater.start(config.autoUpdate);
  hotkeyOk = registerHotkeys();
  applyFullscreenMode();
  nativeTheme.on('updated', () => { if (config.theme === 'system') push(lastState); });
  await refresh();
});
