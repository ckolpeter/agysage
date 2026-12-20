'use strict';
const $ = (id) => document.getElementById(id);
const S = window.api.settings;
let DICT = {};
const t = (k, v = {}) => (DICT[k] ?? k).replace(/\{(\w+)\}/g, (_, x) => v[x] ?? `{${x}}`);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const CHECKS = ['alwaysOnTop', 'compact', 'notify', 'notifyReset', 'openAtLogin', 'autoUpdate', 'clickThrough', 'quietEnabled', 'hideOnFullscreen', 'snapEdges', 'showAccount', 'maskEmail'];

async function applyI18n() {
  const { lang, dict } = await window.api.i18n();
  DICT = dict;
  document.documentElement.lang = lang;
  document.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
  document.body.classList.add('ready');
}

async function load() {
  const info = await S.get();
  const c = info.config;

  const langSel = $('language');
  langSel.innerHTML = `<option value="auto">${esc(t('menu.langAuto'))}</option>`
    + info.languages.map(l => `<option value="${esc(l.code)}">${esc(l.name)}</option>`).join('');
  langSel.value = c.language || 'auto';

  // Where the numbers come from: the Antigravity that is running on this computer
  $('srcStatus').innerHTML = info.running
    ? `<span class="ok">${esc(t('s.running'))}</span>${info.lsVersion ? ' · ' + esc(t('s.lsVersion', { version: info.lsVersion })) : ''}`
    : `<span class="bad">${esc(t(info.installed ? 's.notRunning' : 's.notInstalled'))}</span>`;
  $('srcPath').textContent = t('s.sourcePath', { path: info.dataDir });

  // Pools to show: everything, or just one of them
  const grp = $('showGroups');
  grp.length = 1;
  const groups = [...info.groups];
  if (c.showGroups !== 'all' && !groups.some(g => g.id === c.showGroups)) groups.push({ id: c.showGroups, name: c.showGroups });
  for (const g of groups) {
    const o = document.createElement('option');
    o.value = g.id; o.textContent = t('s.showOnly', { name: g.name });
    grp.appendChild(o);
  }
  grp.value = c.showGroups || 'all';

  $('interval').value = c.intervalSec;
  $('opacity').value = c.opacity;
  $('trayMetric').value = c.trayMetric || 'five_hour';
  $('theme').value = c.theme || 'dark';
  $('thresholds').value = (c.notifyThresholds || [80, 95]).join(', ');
  $('quietStart').value = c.quietStart || '23:00';
  $('quietEnd').value = c.quietEnd || '08:00';
  $('scale').value = c.scale || 1;
  $('scaleVal').textContent = Math.round((c.scale || 1) * 100) + '%';
  $('hotkey').value = c.hotkey || '';
  $('hotkeyHint').innerHTML = c.hotkey && !info.hotkeyOk
    ? `<span class="bad">${esc(t('s.hotkeyFail'))}</span>` : esc(t('s.hotkeyHint'));
  for (const k of CHECKS) $(k).checked = !!c[k];
  $('maskEmail').disabled = !c.showAccount;
  $('fsRow').style.display = info.fullscreenSupported ? '' : 'none';
  $('foot').textContent = `Agysage v${info.version} · ${info.platform}`;
}

const set = (patch) => S.set(patch);

$('language').addEventListener('change', e => set({ language: e.target.value })); // main reloads this window
$('showGroups').addEventListener('change', e => set({ showGroups: e.target.value }));
$('interval').addEventListener('change', e => set({ intervalSec: Number(e.target.value) }));
$('opacity').addEventListener('input', e => set({ opacity: Number(e.target.value) }));
for (const k of CHECKS) $(k).addEventListener('change', async e => {
  await set({ [k]: e.target.checked });
  if (k === 'showAccount') $('maskEmail').disabled = !e.target.checked;
});
$('thresholds').addEventListener('change', async e => {
  const list = e.target.value.split(/[,，\s]+/).map(Number).filter(n => n >= 1 && n <= 100);
  const c = await set({ notifyThresholds: list });
  e.target.value = c.notifyThresholds.join(', ');
});
$('quietStart').addEventListener('change', e => set({ quietStart: e.target.value }));
$('quietEnd').addEventListener('change', e => set({ quietEnd: e.target.value }));
$('theme').addEventListener('change', e => set({ theme: e.target.value }));
$('scale').addEventListener('input', e => { $('scaleVal').textContent = Math.round(e.target.value * 100) + '%'; });
$('scale').addEventListener('change', e => set({ scale: Number(e.target.value) }));
$('hotkey').addEventListener('change', async e => { await set({ hotkey: e.target.value.trim() }); load(); });
$('trayMetric').addEventListener('change', e => set({ trayMetric: e.target.value }));
window.addEventListener('focus', load);

applyI18n().then(load);
