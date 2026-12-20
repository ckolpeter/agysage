'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const usage = require('../src/usage');

const NOW = Date.parse('2026-12-20T14:00:00Z');
const H = 3600e3, D = 24 * H;
const iso = (ms) => new Date(NOW + ms).toISOString();
const bucket = (bucketId, window, remainingFraction, resetTime) => ({
  bucketId, window, displayName: 'x',
  ...(remainingFraction === undefined ? {} : { remainingFraction }),
  ...(resetTime === undefined ? {} : { resetTime }),
});
const sample = () => ({
  response: {
    groups: [
      { displayName: 'Gemini Models', description: 'Gemini Neon, Gemini Carbon', buckets: [
        bucket('gemini-weekly', 'weekly', 0.83, iso(4 * D)),
        bucket('gemini-5h', '5h', 0.58, iso(3 * H)),
      ] },
      { displayName: 'Claude and GPT models', description: 'Claude Opus', buckets: [
        bucket('3p-weekly', 'weekly', 0.4, iso(2 * D)),
        bucket('3p-5h', '5h', 0.15, iso(1 * H)),
      ] },
    ],
  },
});

test('normalize: two pools, 5-hour before weekly, remaining → used', () => {
  const st = usage.normalize(sample(), { plan: 'Pro', email: 'me@example.com', lsVersion: '2.40.0' }, NOW);
  assert.equal(st.status, 'ok');
  assert.deepEqual(st.groups.map(g => [g.id, g.name]), [['gemini', 'Gemini'], ['3p', 'Claude']]);
  assert.deepEqual(st.windows.map(w => [w.key, w.pct]), [
    ['gemini:five_hour', 42], ['gemini:seven_day', 17], ['3p:five_hour', 85], ['3p:seven_day', 60],
  ]);
  const w = st.windows[0];
  assert.equal(w.group, 'gemini'); assert.equal(w.groupName, 'Gemini');
  assert.equal(w.win, 'five_hour'); assert.equal(w.primary, true);
  assert.equal(w.labelKey, 'label.five_hour');
  assert.equal(w.durationMs, 5 * H);
  assert.equal(w.resetsAt, iso(3 * H));
  assert.equal(w.idle, false); assert.equal(w.limitReached, false);
  assert.equal(st.plan, 'Pro'); assert.equal(st.email, 'me@example.com'); assert.equal(st.fetchedAt, NOW);
  assert.equal(st.groups[0].description, 'Gemini Neon, Gemini Carbon');
});

test('normalize: real response (nothing used yet) → every window idle, no countdown', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'quota-real.json'), 'utf8'));
  assert.equal(usage.hasUsage(raw), true);
  const st = usage.normalize(raw, {}, NOW);
  assert.equal(st.windows.length, 4);
  for (const w of st.windows) {
    assert.equal(w.pct, 0);
    assert.equal(w.idle, true);       // full buckets report reset = now + full length, or none at all
    assert.equal(w.resetsAt, null);
  }
  assert.deepEqual(st.groups.map(g => g.id), ['gemini', '3p']);
});

test('normalize: a bucket without remainingFraction but with a running clock is spent', () => {
  const raw = sample();
  raw.response.groups[1].buckets[1] = bucket('3p-5h', '5h', undefined, iso(2 * H));
  const w = usage.normalize(raw, {}, NOW).windows.find(x => x.key === '3p:five_hour');
  assert.equal(w.pct, 100);
  assert.equal(w.limitReached, true);
  assert.equal(w.resetsAt, iso(2 * H));
});

test('normalize: a bucket that says nothing at all is skipped, an explicit 0 is spent', () => {
  const raw = sample();
  raw.response.groups[0].buckets = [bucket('gemini-5h', '5h'), bucket('gemini-weekly', 'weekly', 0, iso(D))];
  const st = usage.normalize(raw, {}, NOW);
  assert.deepEqual(st.windows.filter(w => w.group === 'gemini').map(w => [w.key, w.pct]), [['gemini:seven_day', 100]]);
  // a pool with no readable bucket disappears, the other one stays
  raw.response.groups[0].buckets = [bucket('gemini-5h', '5h')];
  assert.deepEqual(usage.normalize(raw, {}, NOW).groups.map(g => g.id), ['3p']);
});

test('normalize: junk in, empty state out', () => {
  for (const raw of [null, {}, { response: null }, { response: { groups: 'x' } }, { response: { groups: [null, 5, {}] } }]) {
    const st = usage.normalize(raw, {}, NOW);
    assert.deepEqual(st.windows, []);
    assert.equal(usage.hasUsage(raw), false);
  }
});

test('normalize: unknown pools and odd windows still show', () => {
  const st = usage.normalize({ groups: [
    { displayName: 'Image models', buckets: [bucket('img-24h', '24h', 0.5, iso(6 * H)), bucket('img-5h', '', 0.9, iso(H))] },
  ] }, {}, NOW);
  assert.deepEqual(st.groups, [{ id: 'img', name: 'Image', title: 'Image models', description: '' }]);
  assert.deepEqual(st.windows.map(w => [w.key, w.kind, w.primary]), [['img:five_hour', 'session', true], ['img:win:86400', 'other', false]]);
  const day = st.windows[1];
  assert.equal(day.labelKey, 'label.days'); assert.deepEqual(day.labelVars, { n: 1 });
  assert.deepEqual(usage.normalize({ groups: [{ buckets: [bucket('x-90m', '90m', 0.5, iso(H))] }] }, {}, NOW).windows[0].labelVars, { n: 90 });
});

test('classify: by window name, then by bucket id', () => {
  assert.equal(usage.classify('5h').key, 'five_hour');
  assert.equal(usage.classify('weekly').key, 'seven_day');
  assert.equal(usage.classify('7d').key, 'seven_day');
  assert.equal(usage.classify('', 'gemini-weekly').key, 'seven_day');
  assert.equal(usage.classify(undefined, '3p-5h').key, 'five_hour');
  assert.deepEqual(usage.classify('90m'), { key: 'win:5400', kind: 'other', durationMs: 90 * 60e3 });
  assert.equal(usage.classify('30 days').durationMs, 30 * D);
  assert.equal(usage.classify('whenever').kind, 'other');
  assert.equal(usage.classify('whenever').durationMs, null);
});

test('expire: windows whose reset has passed go back to 0%', () => {
  const st = usage.normalize(sample(), {}, NOW);
  usage.addEta(st, null, NOW);
  assert.equal(usage.expire(st, NOW + 30 * 60e3), st); // nothing passed yet: same object
  const later = usage.expire(st, NOW + 2 * H);          // 3p 5-hour reset after 1 h
  const w = later.windows.find(x => x.key === '3p:five_hour');
  assert.deepEqual([w.pct, w.idle, w.resetsAt, w.expired, w.limitReached, w.eta], [0, true, null, true, false, undefined]);
  assert.equal(later.windows.find(x => x.key === 'gemini:five_hour').pct, 42); // not yet
  assert.equal(st.windows.find(x => x.key === '3p:five_hour').pct, 85);        // original untouched
  assert.ok(usage.expire(st, NOW + 8 * D).windows.every(x => x.pct === 0));
});

test('visibleWindows: all pools, one pool, or everything when the pool is gone', () => {
  const st = usage.normalize(sample(), {}, NOW);
  assert.equal(usage.visibleWindows(st, 'all').length, 4);
  assert.deepEqual(usage.visibleWindows(st, '3p').map(w => w.key), ['3p:five_hour', '3p:seven_day']);
  assert.equal(usage.visibleWindows(st, 'nope').length, 4);
  assert.deepEqual(usage.visibleWindows(null, 'all'), []);
});

test('addEta: average pace, recent pace per pool, exhausted', () => {
  const st = usage.normalize(sample(), {}, NOW);
  usage.addEta(st, null, NOW);
  const g5 = st.windows.find(w => w.key === 'gemini:five_hour');
  // 42% in 2 h → 21%/h → 58% left takes ~2.76 h, the reset comes in 3 h
  assert.equal(g5.eta.basis, 'average');
  assert.equal(g5.eta.beforeReset, true);
  assert.ok(Math.abs(g5.eta.at - (NOW + (58 / 21) * H)) < 1000);
  const gw = st.windows.find(w => w.key === 'gemini:seven_day');
  assert.equal(gw.eta.beforeReset, false);

  // History knows the recent pace of each pool separately
  const st2 = usage.normalize(sample(), {}, NOW);
  const asked = [];
  usage.addEta(st2, { recentRate: (field, resetsAt, now, group) => { asked.push([field, group]); return group === '3p' && field === 'f' ? 30 / H : null; } }, NOW);
  assert.deepEqual(asked, [['f', 'gemini'], ['w', 'gemini'], ['f', '3p'], ['w', '3p']]);
  const t5 = st2.windows.find(w => w.key === '3p:five_hour');
  assert.equal(t5.eta.basis, 'recent');
  assert.ok(Math.abs(t5.eta.at - (NOW + 0.5 * H)) < 1000); // 15% left at 30%/h

  const raw = sample();
  raw.response.groups[0].buckets[1] = bucket('gemini-5h', '5h', 0, iso(H));
  const st3 = usage.normalize(raw, {}, NOW);
  usage.addEta(st3, null, NOW);
  assert.deepEqual(st3.windows[0].eta, { exhausted: true });
});

test('parseUserStatus: email and plan, nothing else', () => {
  const raw = { userStatus: {
    name: 'Someone', email: 'me@example.com', profilePictureUrl: 'https://x/y.png',
    userTier: { id: 'g1-pro-tier', name: 'Google AI Pro' },
    planStatus: { planInfo: { teamsTier: 'TEAMS_TIER_PRO', planName: 'Pro' }, availablePromptCredits: 500 },
  } };
  assert.deepEqual(usage.parseUserStatus(raw), { email: 'me@example.com', plan: 'Pro' }); // "Google AI Pro"
  raw.userStatus.userTier.name = 'Google AI Ultra for Business';
  assert.equal(usage.parseUserStatus(raw).plan, 'Ultra for Business');
  raw.userStatus.userTier.name = 'Google AI';
  assert.equal(usage.parseUserStatus(raw).plan, 'AI');
  delete raw.userStatus.userTier;
  assert.equal(usage.parseUserStatus(raw).plan, 'Pro');
  delete raw.userStatus.planStatus.planInfo.planName;
  assert.equal(usage.parseUserStatus(raw).plan, 'Pro');
  raw.userStatus.planStatus.planInfo.teamsTier = 'TEAMS_TIER_ENTERPRISE_SAAS';
  assert.equal(usage.parseUserStatus(raw).plan, 'Enterprise Saas');
  assert.deepEqual(usage.parseUserStatus(null), { email: '', plan: '' });
  assert.deepEqual(usage.parseUserStatus({ userStatus: { email: 5 } }), { email: '', plan: '' });
});

test('parseHub: only complete discovery files count', () => {
  const ok = { pid: 1234, httpPort: 59333, httpsPort: 59332, lsVersion: '2.40.0', csrfToken: 'abc' };
  assert.deepEqual(usage.parseHub(JSON.stringify(ok)), { pid: 1234, httpPort: 59333, csrfToken: 'abc', lsVersion: '2.40.0' });
  assert.deepEqual(usage.parseHub(ok).httpPort, 59333);
  for (const bad of ['', 'not json', '[]', '{}', { ...ok, pid: 0 }, { ...ok, pid: '12x' }, { ...ok, httpPort: 70000 },
    { ...ok, httpPort: 0 }, { ...ok, csrfToken: '' }, { ...ok, csrfToken: 5 }]) {
    assert.equal(usage.parseHub(typeof bad === 'string' ? bad : JSON.stringify(bad)), null);
  }
});

test('maskEmail', () => {
  assert.equal(usage.maskEmail('someone@example.com'), 's***@example.com');
  assert.equal(usage.maskEmail('nouser'), 'n***');
  assert.equal(usage.maskEmail(''), '');
});

test('redact: tokens, emails and names never reach the debug folder', () => {
  const out = usage.redact({
    csrfToken: 'secret-token-value', email: 'someone@example.com', name: 'Some One',
    nested: [{ accessToken: 'ya29.abcdef', note: 'ya29.zzzzzzzz', jwt: 'x' }],
    raw: { response: { groups: [{ displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-5h', remainingFraction: 0.5 }] }] } },
  });
  const text = JSON.stringify(out);
  assert.doesNotMatch(text, /secret-token-value|someone@|Some One|ya29\./);
  assert.equal(out.email, 's***@example.com');
  assert.equal(out.raw.response.groups[0].displayName, 'Gemini Models'); // pool names are not personal
  assert.equal(out.raw.response.groups[0].buckets[0].remainingFraction, 0.5);
});

test('discover: language servers from ps and their ports from lsof', () => {
  const { parsePs, parseLsof } = require('../src/discover');
  const ps = [
    '    1 /sbin/launchd',
    '  501 /Applications/Antigravity.app/Contents/MacOS/Antigravity',
    '  777 /Applications/Antigravity.app/Contents/Resources/app/extensions/antigravity/bin/language_server_macos_arm --enable_lsp --csrf_token abc-123 --random_port',
    '  778 /usr/share/antigravity/resources/bin/language_server_linux_x64 --csrf_token="q" --http_server_port=4242',
    '  779 /opt/x/language_server --enable_lsp',             // no token: not usable
    '  780 grep language_server',                            // no token either
    'garbage line',
  ].join('\n');
  assert.deepEqual(parsePs(ps), [
    { pid: 777, csrfToken: 'abc-123', httpPort: 0 },
    { pid: 778, csrfToken: 'q', httpPort: 4242 },
  ]);
  assert.deepEqual(parsePs(''), []);
  assert.deepEqual(parseLsof('p777\nf20\nn127.0.0.1:59333\nf21\nn*:59332\nf22\nn[::1]:59333\nnjunk\n'), [59332, 59333]);
  assert.deepEqual(parseLsof(undefined), []);
});
