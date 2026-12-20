'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  i18n: () => ipcRenderer.invoke('i18n'),
  // 小工具
  getState: () => ipcRenderer.invoke('get-state'),
  onUsage: (cb) => ipcRenderer.on('usage', (_e, state, opts) => cb(state, opts)),
  refresh: () => ipcRenderer.send('refresh'),
  launch: () => ipcRenderer.send('launch'),
  openSettings: () => ipcRenderer.send('open-settings'),
  openHistory: (group) => ipcRenderer.send('open-history', group),
  openIssue: () => ipcRenderer.send('open-issue'),
  hide: () => ipcRenderer.send('hide'),
  contextMenu: () => ipcRenderer.send('context-menu'),
  toggleCompact: () => ipcRenderer.send('toggle-compact'),
  resize: (h) => ipcRenderer.send('resize', h),
  // 用量紀錄視窗（group：模型群組，例如 gemini、3p）
  history: {
    get: (group) => ipcRenderer.invoke('history:get', group),
    onSelect: (cb) => ipcRenderer.on('history:select', (_e, key) => cb(key)),
    clear: () => ipcRenderer.invoke('history:clear'),
    exportCSV: () => ipcRenderer.invoke('history:export'),
  },
  // 設定視窗
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (patch) => ipcRenderer.invoke('settings:set', patch),
  },
});
