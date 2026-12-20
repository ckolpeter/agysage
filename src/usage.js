'use strict';
/**
 * Pure functions that turn the Antigravity language server's quota summary into what the
 * widget shows. No Electron imports, so they can be unit-tested with plain Node.
 *
 * Source: POST /exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary
 * on the local language server (see src/discover.js). Response shape (real sample in
 * test/fixtures/quota-real.json):
 *
 *   response.groups: [{
 *     displayName: "Gemini Models" | "Claude and GPT models",
 *     description: "Models within this group: …",
 *     buckets: [{
 *       bucketId: "gemini-5h" | "gemini-weekly" | "3p-5h" | "3p-weekly",
 *       window: "5h" | "weekly",
 *       remainingFraction: 0…1,        // fraction LEFT, not used
 *       resetTime: RFC 3339            // may be absent
 *     }]
 *   }]
 *
 * The response is protobuf JSON, which leaves out zero values. So a bucket without
 * `remainingFraction` but with a reset time in the future is read as "nothing left".
 * A bucket with neither can't be read and is skipped.
 */

const HOUR = 3600e3, DAY = 24 * HOUR;
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const pretty = (s) => String(s).replace(/[_-]+/g, ' ').trim().replace(/\b\w/g, c => c.toUpperCase());

/** RFC 3339 / unix seconds / ms → ISO string, or null */
function isoOf(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number' || /^\d+$/.test(String(v))) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return null;
    return new Date(n < 1e12 ? n * 1000 : n).toISOString();
  }
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

const UNIT_MS = { m: 60e3, min: 60e3, h: HOUR, hr: HOUR, hour: HOUR, d: DAY, day: DAY, w: 7 * DAY, week: 7 * DAY };
const NAMED_MS = { weekly: 7 * DAY, daily: DAY, hourly: HOUR, monthly: 30 * DAY };

/**
 * What a window is, from the bucket's `window` ("5h", "weekly", "24h", …) or, failing that,
 * the end of its bucket id ("gemini-5h").
 *   ~5 h → five_hour (session), ~7 d → seven_day (weekly), other lengths → their own key.
 */
function classify(win, bucketId = '') {
  let s = String(win || '').trim().toLowerCase();
  if (!s) s = String(bucketId).toLowerCase().split('-').pop() || '';
  let ms = NAMED_MS[s] ?? null;
  const m = /^(\d+(?:\.\d+)?)\s*([a-z]+?)s?$/.exec(s);
  if (ms == null && m && UNIT_MS[m[2]]) ms = Number(m[1]) * UNIT_MS[m[2]];
  if (ms == null) return { key: `win:${s || 'unknown'}`, kind: 'other', durationMs: null, name: s };
  if (Math.abs(ms - 5 * HOUR) <= 30 * 60e3) return { key: 'five_hour', kind: 'session', durationMs: 5 * HOUR };
  if (Math.abs(ms - 7 * DAY) <= DAY) return { key: 'seven_day', kind: 'weekly', durationMs: 7 * DAY };
  return { key: `win:${Math.round(ms / 1000)}`, kind: 'other', durationMs: ms };
}

/** Human length for odd windows: 1 h, 90 min, 30 d … as i18n vars */
function durationVars(ms) {
  const s = Math.round((Number(ms) || 0) / 1000);
  if (s >= 86400 && s % 86400 === 0) return { labelKey: 'label.days', labelVars: { n: s / 86400 } };
  if (s >= 3600 && s % 3600 === 0) return { labelKey: 'label.hours', labelVars: { n: s / 3600 } };
  return { labelKey: 'label.minutes', labelVars: { n: Math.round(s / 60) } };
}

// Short names for the two pools Antigravity has today. Product names, so not translated.
// Antigravity calls its third-party pool "Claude and GPT models", but only Claude models are in it
const GROUP_NAMES = { gemini: 'Gemini', '3p': 'Claude' };

/** "gemini-5h" → "gemini"; falls back to a slug of the group's display name */
function groupIdOf(group, index) {
  for (const b of Array.isArray(group?.buckets) ? group.buckets : []) {
    const id = String(b?.bucketId || '');
    const cut = id.lastIndexOf('-');
    if (cut > 0) return id.slice(0, cut).toLowerCase();
  }
  const slug = String(group?.displayName || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return slug || `group-${index + 1}`;
}

function groupNameOf(id, group) {
  if (GROUP_NAMES[id]) return GROUP_NAMES[id];
  const n = String(group?.displayName || '').replace(/\s+models?$/i, '').trim();
  return n || pretty(id);
}

/** Fraction left (0…1) of a bucket, or null when it can't be told */
function remainingOf(bucket, now) {
  const rf = bucket.remainingFraction;
  if (typeof rf === 'number' && Number.isFinite(rf)) return clamp(rf, 0, 1);
  if (typeof rf === 'string' && rf.trim() !== '' && Number.isFinite(Number(rf))) return clamp(Number(rf), 0, 1);
  const reset = isoOf(bucket.resetTime);
  // protobuf JSON omits 0: a running clock with no fraction means nothing is left
  if (reset && Date.parse(reset) > now) return 0;
  return null;
}

const KIND_ORDER = { session: 0, weekly: 1, other: 2 };

function windowsOf(group, gid, gname, now) {
  const out = [];
  for (const b of Array.isArray(group?.buckets) ? group.buckets : []) {
    if (!isObj(b)) continue;
    const left = remainingOf(b, now);
    if (left == null) continue;
    const c = classify(b.window, b.bucketId);
    const pct = Math.round((1 - left) * 1000) / 10;
    // A full bucket hasn't started its clock: the server reports reset = now + full length on
    // every call (or no reset at all), so a countdown would be meaningless.
    const idle = left >= 0.9999;
    const label = c.kind !== 'other' ? { labelKey: `label.${c.key}` }
      : c.durationMs ? durationVars(c.durationMs)
        : { labelKey: 'label.named', labelVars: { name: pretty(c.name || b.displayName || b.bucketId || '') } };
    out.push({
      key: `${gid}:${c.key}`, group: gid, groupName: gname, win: c.key, kind: c.kind,
      primary: c.kind !== 'other',
      ...label,
      pct, idle,
      resetsAt: idle ? null : isoOf(b.resetTime),
      durationMs: c.durationMs,
      limitReached: left <= 0,
    });
  }
  out.sort((a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9));
  // Two buckets of the same class in one group (should not happen): keep keys unique
  const seen = new Map();
  for (const w of out) {
    const n = seen.get(w.key) || 0;
    seen.set(w.key, n + 1);
    if (n) w.key = `${w.key}#${n + 1}`;
  }
  return out;
}

function groupsIn(raw) {
  const r = isObj(raw?.response) ? raw.response : raw;
  return Array.isArray(r?.groups) ? r.groups.filter(isObj) : [];
}

/** Does this response contain at least one bucket? */
function hasUsage(raw) {
  return groupsIn(raw).some(g => Array.isArray(g.buckets) && g.buckets.some(isObj));
}

/**
 * @param {object} raw   RetrieveUserQuotaSummary response
 * @param {{plan?, email?, lsVersion?}} meta
 * @returns state for the widget: { status:'ok', groups, windows, plan, email, … }
 */
function normalize(raw, meta = {}, now = Date.now()) {
  const groups = [], windows = [];
  const used = new Set();
  groupsIn(raw).forEach((g, i) => {
    let id = groupIdOf(g, i);
    while (used.has(id)) id = `${id}-${i + 1}`;
    used.add(id);
    const name = groupNameOf(id, g);
    const ws = windowsOf(g, id, name, now);
    if (!ws.length) return;
    groups.push({ id, name, title: String(g.displayName || ''), description: String(g.description || '') });
    windows.push(...ws);
  });
  return {
    status: 'ok',
    groups, windows,
    plan: meta.plan || '',
    email: meta.email || '',
    lsVersion: meta.lsVersion || '',
    fetchedAt: now,
  };
}

/**
 * Windows whose reset time has passed since the data was fetched are back to 0%.
 * Used while Antigravity isn't running, so an old snapshot doesn't keep showing a spent limit.
 * Returns a copy; `expired: true` marks the rows that were zeroed locally.
 */
function expire(state, now = Date.now()) {
  if (!state?.windows) return state;
  let changed = false;
  const windows = state.windows.map(w => {
    const at = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
    if (!Number.isFinite(at) || at > now) return w;
    changed = true;
    const { eta, ...rest } = w;
    return { ...rest, pct: 0, idle: true, resetsAt: null, limitReached: false, expired: true };
  });
  return changed ? { ...state, windows } : state;
}

/** Only the windows of the groups the user wants to see ('all' or a group id) */
function visibleWindows(state, show = 'all') {
  const ws = state?.windows || [];
  if (!show || show === 'all') return ws;
  const picked = ws.filter(w => w.group === show);
  return picked.length ? picked : ws; // a group that no longer exists: show everything
}

// ---------------------------------------------------------------- run-out prediction
/**
 * For each 5-hour / weekly window, estimate when it runs out at the current pace.
 * Pace = the last hour of local history if available, otherwise the average since the window began.
 * Adds w.eta = { at, beforeReset, basis } or { exhausted: true }.
 */
function addEta(state, history = null, now = Date.now()) {
  for (const w of state.windows) {
    if (!w.primary) continue;
    if (w.pct >= 100) { w.eta = { exhausted: true }; continue; }
    if (!w.resetsAt || w.pct <= 0) continue;
    const reset = new Date(w.resetsAt).getTime();
    if (!Number.isFinite(reset) || reset <= now) continue;
    let rate = history?.recentRate?.(w.win === 'five_hour' ? 'f' : 'w', w.resetsAt, now, w.group) ?? null;
    let basis = 'recent';
    if (rate == null && w.durationMs) {
      const elapsed = w.durationMs - (reset - now);
      if (elapsed > 10 * 60e3) { rate = w.pct / elapsed; basis = 'average'; }
    }
    if (rate == null) continue;
    if (rate <= 0) { w.eta = { at: null, beforeReset: false, basis }; continue; }
    const at = now + (100 - w.pct) / rate;
    w.eta = { at, beforeReset: at < reset, basis };
  }
}

// ---------------------------------------------------------------- account / plan
const TIER_NAMES = { free: 'Free', pro: 'Pro', teams: 'Teams', pro_ultimate: 'Ultra' };

/** GetUserStatus response → { email, plan }. Everything else in it is ignored. */
function parseUserStatus(raw) {
  const u = isObj(raw?.userStatus) ? raw.userStatus : {};
  const info = u.planStatus?.planInfo || {};
  const tier = String(info.teamsTier || '').replace(/^TEAMS_TIER_/, '').toLowerCase();
  const plan = u.userTier?.name || info.planName || TIER_NAMES[tier] || (tier ? pretty(tier) : '');
  // "Google AI Pro" → "Pro": the widget's title bar is narrow and the brand adds nothing there
  const short = String(plan || '').replace(/^Google\s+(AI\s+)?(?=\S)/i, '');
  return { email: typeof u.email === 'string' ? u.email : '', plan: short };
}

/** "someone@example.com" → "s***@example.com" (for screen sharing) */
function maskEmail(s) {
  const str = String(s || '');
  if (!str) return '';
  const at = str.indexOf('@');
  return at > 0 ? `${str[0]}***${str.slice(at)}` : `${str[0]}***`;
}

// ---------------------------------------------------------------- discovery file
/**
 * A file in <antigravity dir>/daemon written by a running language server:
 *   { pid, httpPort, httpsPort, lsVersion, csrfToken }
 * Returns { pid, httpPort, csrfToken, lsVersion } or null when it isn't one.
 */
function parseHub(text) {
  let j;
  try { j = typeof text === 'string' ? JSON.parse(text) : text; } catch { return null; }
  if (!isObj(j)) return null;
  const pid = Number(j.pid), port = Number(j.httpPort);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (typeof j.csrfToken !== 'string' || !j.csrfToken) return null;
  return { pid, httpPort: port, csrfToken: j.csrfToken, lsVersion: typeof j.lsVersion === 'string' ? j.lsVersion : '' };
}

// ---------------------------------------------------------------- debug redaction
const SECRET_KEY = /token|secret|password|cookie|authorization|csrf|api_?key|jwt/i;
/** Deep copy with secrets removed and emails / names masked, for files in ./debug */
function redact(v, key = '') {
  if (Array.isArray(v)) return v.map(x => redact(x, key));
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redact(x, k)]));
  if (typeof v !== 'string') return v;
  if (SECRET_KEY.test(key)) return `[redacted ${v.length} chars]`;
  if (/^eyJ[\w-]+\.[\w-]+\./.test(v) || /^ya29\./.test(v)) return `[redacted token ${v.length} chars]`;
  if (/@/.test(v) && /email/i.test(key || 'email')) return v.replace(/^(.).*(@.*)$/, '$1***$2');
  if (/^(name|profilePictureUrl)$/i.test(key)) return `[redacted ${v.length} chars]`;
  return v;
}

module.exports = {
  normalize, expire, visibleWindows, addEta, hasUsage, classify, isoOf,
  parseUserStatus, maskEmail, parseHub, redact,
};
