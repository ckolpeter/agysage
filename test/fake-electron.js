// Minimal Electron stand-in so test/smoke.test.js can run src/main.js under plain Node.
// Env:
//   PRECONFIG   config.json contents
//   PRELAST     last.json contents (the last known numbers from an earlier run)
//   VERBOSE     log what happens
const os = require('os'), path = require('path'), fs = require('fs');
const sent = global.__sent = [];
const handlers = global.__ipc = {};
const userData = global.__userData = fs.mkdtempSync(path.join(os.tmpdir(), 'agysage-ud-'));
if (process.env.PRECONFIG) fs.writeFileSync(path.join(userData, 'config.json'), process.env.PRECONFIG);
if (process.env.PRELAST) fs.writeFileSync(path.join(userData, 'last.json'), process.env.PRELAST);
const listeners = {};
let readyResolve; const ready = new Promise(r => (readyResolve = r));
const app = {
  isPackaged: false, dock: { hide() {} }, commandLine: { appendSwitch() {} },
  requestSingleInstanceLock: () => true, getPath: () => userData, getVersion: () => '0.1.0',
  getLocale: () => 'zh-TW', getPreferredSystemLanguages: () => ['zh-TW'],
  whenReady: () => ready, on: (e, f) => (listeners[e] = f), quit() {}, setAppUserModelId() {},
  setLoginItemSettings() {},
};
setTimeout(() => readyResolve(), 10);

class WebContents {
  constructor() { this.handlers = {}; }
  send(ch, ...a) { sent.push([ch, ...a]); }
  on(e, f) { this.handlers[e] = f; if (e === 'did-finish-load') setTimeout(f, 5); }
  async executeJavaScript(js) { if (js.includes('toDataURL')) return 'data:image/png;base64,AAAA'; return null; }
  setZoomFactor() {} isLoading() { return false; } reload() {}
}
const windows = global.__windows = [];
class BrowserWindow {
  constructor(o) { this.o = o; this.webContents = new WebContents(); this.visible = false; this.bounds = { x: 0, y: 0, width: o.width || 280, height: o.height || 160 }; this.ev = {}; windows.push(this); }
  loadFile(f) { this.file = f; setTimeout(() => this.ev['ready-to-show']?.(), 5); return Promise.resolve(); }
  once(e, f) { this.ev[e] = f; } on(e, f) { this.ev[e] = f; }
  showInactive() { this.visible = true; } show() { this.visible = true; } hide() { this.visible = false; } isVisible() { return this.visible; }
  isDestroyed() { return !!this.destroyed; } destroy() { this.destroyed = true; } close() { this.destroyed = true; this.ev.closed?.(); } focus() {}
  setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} setOpacity() {} setIgnoreMouseEvents(v) { this.ignore = v; }
  getBounds() { return { ...this.bounds }; } setBounds(b) { Object.assign(this.bounds, b); } setTitle() {}
}
const img = () => ({ isEmpty: () => false, resize() { return this; }, setTemplateImage() {}, addRepresentation() {} });
class Notification {
  static isSupported() { return true; }
  constructor(o) { this.o = o; }
  on(e, f) { if (e === 'click') { this.o = { ...this.o, clickable: true }; this.click = f; } }
  show() { (global.__notes ||= []).push(this.o); (global.__noteObjs ||= []).push(this); }
}
class Tray { constructor() {} on() {} setToolTip(t) { global.__tooltip = t; } setContextMenu(m) { global.__menu = m; } setImage() { global.__trayImage = true; } setTitle(t) { global.__trayTitle = t; } }
const display = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
module.exports = {
  app, BrowserWindow, Tray, Notification,
  Menu: { buildFromTemplate: (t) => ({ t, popup() {} }) },
  ipcMain: { handle: (c, f) => (handlers[c] = f), on: (c, f) => (handlers[c] = f) },
  nativeImage: { createFromPath: img, createFromDataURL: img },
  screen: { getPrimaryDisplay: () => display, getAllDisplays: () => [display], getDisplayMatching: () => display },
  powerMonitor: { on() {} },
  // Opening anything for real (the browser, Antigravity itself) is only recorded
  shell: { openExternal(u) { (global.__opened ||= []).push(u); }, showItemInFolder() {}, openPath: async (p) => { (global.__opened ||= []).push(p); return ''; } },
  globalShortcut: { register: (k) => { (global.__hotkeys ||= []).push(k); return true; }, unregisterAll() {} },
  nativeTheme: { on() {}, shouldUseDarkColors: true },
  dialog: { showSaveDialog: async () => ({ canceled: true }), showMessageBox: async () => ({ response: 0 }) },
};
