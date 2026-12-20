'use strict';
const $ = (id) => document.getElementById(id);

let state = { status: 'loading' };
let opts = { compact: false };
let LANG = 'en';
let DICT = {};

function t(key, vars = {}) {
  const s = DICT[key] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? `{${k}}`));
}
/** "5-hour", "Weekly", "1-hour" … */
function labelOf(w) {
  return w.labelKey ? t(w.labelKey, w.labelVars || {}) : String(w.win || w.key || '').replace(/_/g, ' ');
}
function msgOf(s) { return s.msgKey ? t(s.msgKey, s.msgVars) : (s.message || ''); }

function color(p) {
  if (p >= 90) return 'var(--bad)';
  if (p >= 70) return 'var(--warn)';
  return 'var(--ok)';
}

function fmtDur(ms) {
  const m = Math.max(1, Math.round(ms / 60000)), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  return d ? t('w.dur.dh', { d, h }) : h ? t('w.dur.hm', { h, m: mm }) : t('w.dur.m', { m: mm });
}

function fmtLeft(iso) {
  if (!iso) return '';
  const ms = new Date(iso).getTime() - Date.now();
  if (!isFinite(ms)) return '';
  if (ms <= 0) return t('w.soon');
  const at = new Date(iso);
  const sameDay = at.toDateString() === new Date().toDateString();
  const when = at.toLocaleString(LANG, sameDay
    ? { hour: '2-digit', minute: '2-digit' }
    : { weekday: 'short', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return t('w.resetIn', { left: fmtDur(ms), when });
}

/** Short date-time; time only when it's today */
function fmtWhen(ts) {
  const d = new Date(ts);
  const today = d.toDateString() === new Date().toDateString();
  return d.toLocaleString(LANG, today
    ? { hour: '2-digit', minute: '2-digit' }
    : { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function esc(s) { return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

/** Run-out prediction line under a usage bar */
function etaHtml(w) {
  const e = w.eta;
  if (!e) return '';
  if (e.exhausted) return `<div class="eta bad">${esc(t('w.exhausted'))}</div>`;
  const tip = esc(t(e.basis === 'recent' ? 'w.etaRecent' : 'w.etaAverage'));
  if (e.beforeReset && e.at) {
    const left = e.at - Date.now();
    if (left <= 0) return `<div class="eta bad">${esc(t('w.exhausted'))}</div>`;
    return `<div class="eta warn" title="${tip}">${esc(t('w.etaRunOut', { left: fmtDur(left) }))}</div>`;
  }
  return `<div class="eta ok" title="${tip}">${esc(t('w.etaSafe'))}</div>`;
}

/** What goes under a bar instead of a countdown when there is none */
function restText(w) {
  if (w.expired) return t('w.resetPassed');
  if (w.idle) return t('w.idle');
  return fmtLeft(w.resetsAt);
}

function rowHtml(w) {
  const p = Math.round(w.pct);
  let pace = '';
  if (w.durationMs && w.resetsAt) {
    const elapsed = 1 - (new Date(w.resetsAt).getTime() - Date.now()) / w.durationMs;
    if (elapsed > 0 && elapsed < 1) {
      pace = `<div class="pace" style="left:${(elapsed * 100).toFixed(1)}%" title="${esc(t('w.pace', { pct: Math.round(elapsed * 100) }))}"></div>`;
    }
  }
  return `<div class="row ${w.primary ? '' : 'secondary'} ${w.limitReached ? 'reached' : ''}">
    <div class="line"><span class="label">${esc(labelOf(w))}</span><span class="pct">${p}%</span></div>
    <div class="bar"><div class="fill" style="width:${w.pct}%;background:${color(w.pct)}"></div>${pace}</div>
    <div class="reset">${esc(restText(w))}</div>
    ${etaHtml(w)}
  </div>`;
}

/** Run-out warning for a window, or '' when it lasts until the reset */
function etaText(w) {
  const e = w.eta;
  if (w.limitReached || e?.exhausted) return t('w.exhausted');
  if (e?.beforeReset && e.at) return e.at > Date.now() ? t('w.etaRunOut', { left: fmtDur(e.at - Date.now()) }) : t('w.exhausted');
  return '';
}

/** Short line under a compact bar once it matters: reached / runs out before the reset */
function msubHtml(w) {
  if (w.idle || !w.resetsAt) return '';
  const ms = new Date(w.resetsAt).getTime() - Date.now();
  if (!isFinite(ms)) return '';
  const reset = ms > 0 ? fmtDur(ms) : null;
  const e = w.eta;
  const reached = w.limitReached || e?.exhausted || (e?.beforeReset && e.at && e.at <= Date.now());
  if (reached) return `<div class="msub bad">${esc(reset ? t('w.mReached', { reset }) : t('w.exhausted'))}</div>`;
  if (e?.beforeReset && e.at && reset) return `<div class="msub warn">${esc(t('w.mRunOut', { left: fmtDur(e.at - Date.now()), reset }))}</div>`;
  return '';
}

/** Compact bar (compact mode); the full reset time and forecast are in the tooltip */
function mrowHtml(w) {
  const p = Math.round(w.pct);
  const tip = [`${labelOf(w)} ${p}%`, restText(w), w.idle ? '' : etaText(w)].filter(Boolean).join('\n');
  return `<div class="mrow" title="${esc(tip)}"><span class="mlabel">${esc(labelOf(w))}</span>
    <div class="bar mbar"><div class="fill" style="width:${w.pct}%;background:${color(w.pct)}"></div></div>
    <span class="mpct">${p}%</span></div>${msubHtml(w)}`;
}

/** One block per pool (Gemini, Claude): its name, then its bars. A click on the name opens its history. */
function groupsHtml(data) {
  const show = opts.showGroups && opts.showGroups !== 'all' && data.groups.some(g => g.id === opts.showGroups)
    ? data.groups.filter(g => g.id === opts.showGroups) : data.groups;
  return show.map((g) => {
    let ws = data.windows.filter(w => w.group === g.id);
    if (opts.compact) ws = ws.filter(w => w.primary);
    if (!ws.length) return '';
    const tip = [g.description, t('w.history')].filter(Boolean).join('\n');
    return `<div class="grp"><div class="gname"><span class="alink" data-group="${esc(g.id)}" title="${esc(tip)}">${esc(g.name)}</span></div>
      ${ws.map(opts.compact ? mrowHtml : rowHtml).join('')}</div>`;
  }).join('');
}

function render() {
  const card = $('card');
  document.body.classList.toggle('light', opts.theme === 'light');
  document.body.classList.toggle('ghost', !!opts.clickThrough);
  card.classList.toggle('compact', !!opts.compact);
  $('btnRefresh').innerHTML = state.refreshing ? '<span class="spin">⟳</span>' : '⟳';
  $('footErr').textContent = '';
  $('footErr').title = '';

  // Fresh numbers, or the last known ones while there is nothing new (Antigravity closed, an error)
  const fresh = state.status === 'ok';
  const data = fresh ? state : (state.prev || null);
  card.classList.toggle('stale', !!data && !fresh && state.status !== 'loading');

  if (data && data.windows) {
    $('plan').textContent = data.plan || '';
    let html = groupsHtml(data);
    const account = fresh ? state.account : data.account;
    if (account) html = `<div class="aname main">${esc(account)}</div>` + html;
    if (state.status === 'waiting' && !opts.compact) {
      html += `<div class="note">${esc(msgOf(state))}${opts.canLaunch ? ` <a href="#" class="launch">${esc(t('w.launchBtn'))}</a>` : ''}</div>`;
    }
    $('content').innerHTML = html;
    $('updated').textContent = data.fetchedAt ? t('w.updatedAt', { time: fmtWhen(data.fetchedAt) }) : '';
    if (state.status === 'waiting') {
      $('footErr').textContent = t('w.notRunning');
    } else if (state.status === 'error') {
      const left = state.retryAt ? Math.max(1, Math.round((state.retryAt - Date.now()) / 1000)) : null;
      $('footErr').textContent = left ? t('w.retrying', { s: left }) : t('w.updateFailed');
    }
    if (!fresh) $('footErr').title = msgOf(state);
  } else if (state.status === 'waiting') {
    $('plan').textContent = '';
    $('content').innerHTML = `<div class="msg"><b>${esc(t('w.waiting'))}</b><br>${esc(msgOf(state))}</div>`
      + (opts.canLaunch ? `<button class="action launch">${esc(t('w.launchBtn'))}</button>` : '');
    $('updated').textContent = '';
  } else if (state.status === 'error') {
    $('plan').textContent = state.plan || '';
    $('content').innerHTML = `<div class="msg"><b>${esc(t('w.cantFetch'))}</b><br>${esc(msgOf(state))}</div>`
      + (state.reportable ? `<button class="action" id="btnReport">${esc(t('w.report'))}</button>` : '');
    $('updated').textContent = '';
    $('btnReport')?.addEventListener('click', () => window.api.openIssue());
  } else {
    $('content').innerHTML = `<div class="msg">${esc(t('w.loading'))}</div>`;
  }
  $('content').querySelectorAll('.alink').forEach(a => a.addEventListener('click', () => window.api.openHistory(a.dataset.group || '')));
  $('content').querySelectorAll('.launch').forEach(a => a.addEventListener('click', (e) => { e.preventDefault(); window.api.launch(); }));
  requestAnimationFrame(() => window.api.resize(document.body.scrollHeight));
}

function applyStaticI18n() {
  document.documentElement.lang = LANG;
  document.querySelectorAll('[data-i18n-title]').forEach(el => { el.title = t(el.dataset.i18nTitle); });
}

$('btnRefresh').addEventListener('click', () => window.api.refresh());
$('btnSettings').addEventListener('click', () => window.api.openSettings());
$('btnHistory').addEventListener('click', () => window.api.openHistory());
$('btnHide').addEventListener('click', () => window.api.hide());
document.addEventListener('contextmenu', (e) => { e.preventDefault(); window.api.contextMenu(); });
$('content').addEventListener('dblclick', () => window.api.toggleCompact());

(async () => {
  ({ lang: LANG, dict: DICT } = await window.api.i18n());
  applyStaticI18n();
  window.api.onUsage((s, o) => { state = s; opts = o || opts; render(); });
  const { state: s, opts: o } = await window.api.getState();
  state = s; opts = o; render();
  setInterval(render, 30000); // countdown + pace marker
})();
