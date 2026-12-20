# Agysage — project guide for Claude Code

Unofficial, open-source floating desktop widget (Electron) that shows **Google Antigravity plan usage limits**: the 5-hour and weekly limits of each model pool (Gemini, Claude), reset countdowns, run-out forecast, history. Windows / macOS / Linux. MIT. Repo: https://github.com/ckolpeter/agysage

Sister projects (same architecture; port fixes between them): Clausage (Claude) — https://github.com/ckolpeter/clausage, Codexage (Codex / ChatGPT) — https://github.com/ckolpeter/codexage.

Personal environment notes and current status may be in `CLAUDE.local.md` (gitignored) — read it too.

## Layout

| Path | What |
|---|---|
| `src/main.js` | Main process: windows, tray, fetching, refresh loop, notifications, IPC, settings |
| `src/usage.js` | **Pure** parsing (`normalize`, `expire`, `visibleWindows`, `addEta`, `hasUsage`, `classify`, `parseUserStatus`, `parseHub`, `maskEmail`, `redact`). No Electron imports — unit-tested |
| `src/discover.js` | Finds the running Antigravity (discovery files, live pids) and calls its local server. Node only, no Electron |
| `src/history.js` | Local usage history (8 days, `<userData>/history.json`), one series per pool, recent-rate calc, CSV export |
| `src/updater.js` / `src/version.js` | Auto-update (electron-updater on Win installer / AppImage; GitHub API link elsewhere) |
| `src/fullscreen.js` | Windows full-screen detection via one long-lived hidden PowerShell (user32) |
| `src/preload.js` | contextBridge — the only API renderers can call |
| `src/widget.*`, `src/settings.*`, `src/history.html` + `history-view.js` | Renderer UIs (plain HTML/JS, no framework) |
| `src/locales/*.json` | 10 languages: en, zh-TW, zh-CN, ja, ko, es, fr, de, pt-BR, ru |
| `test/` | `node --test` unit tests + `smoke.test.js` (runs real `main.js` against `test/fake-electron.js` and a fake local language server) |
| `scripts/fix-electron.ps1` | Repairs a broken Electron install on Windows (`npm run fix-electron`) |
| `scripts/make-icons.js` | Generates `assets/*.png` (original gauge design — never use Google / Antigravity logos) |

## Data source (undocumented — may change any time)

There is no sign-in. The numbers come from the Antigravity desktop app that is running on the same machine.

1. **Discovery:** while it runs, Antigravity's language server writes `~/.gemini/antigravity/daemon/hub_<httpPort>.json` = `{ pid, httpPort, httpsPort, lsVersion, csrfToken }`. Files of servers that have exited are left behind, so only files whose `pid` is alive count, newest first. The file name `hub_%d.json` is in the (cross-platform, Go) language server binary itself, so macOS / Linux should write it too.
   - **Fallback (macOS / Linux only)** when no live discovery file exists: `ps -axww -o pid=,args=` → processes named `language_server*` with `--csrf_token <t>`; the port is `--http_server_port` if present, else every listening port from `lsof -nP -a -p <pid> -iTCP -sTCP:LISTEN -Fn` is tried (up to 8 candidates in all). Windows never runs these.
2. **Call:** `POST http://127.0.0.1:<httpPort>/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary`, headers `Content-Type: application/json`, `Connect-Protocol-Version: 1`, `X-Codeium-Csrf-Token: <csrfToken>`, body `{}`. The server answers from its own cache in a few ms; the call does not make it contact Google. Wrong token → 401. `GetUserQuotaSummary` exists in the binary but answers 501.
3. **Response:** `{ response: { groups: [{ displayName, description, buckets: [{ bucketId, displayName, window, remainingFraction, resetTime }] }] } }`. Seen so far: groups "Gemini Models" (`gemini-5h`, `gemini-weekly`) and "Claude and GPT models" (`3p-5h`, `3p-weekly`; only Claude models are in it, so the widget calls this pool "Claude"); `window` is `"5h"` / `"weekly"`. Real sample: `test/fixtures/quota-real.json`.
4. **Account line:** `GetUserStatus` on the same server (≈70 KB) → `userStatus.email`, `userStatus.userTier.name` ("Google AI Pro"), `planStatus.planInfo.planName`. Cached 5 minutes; a failure here never fails the refresh.

Rules that follow from it:

- The API reports what is **left** (`remainingFraction`, 0..1). The widget shows what is **used**: `pct = (1 − remainingFraction) × 100`.
- Pool id = the `bucketId` prefix (`gemini`, `3p`). Window = `window`, then the `bucketId` suffix (`5h` → `five_hour`, `weekly` / `7d` → `seven_day`, else `win:<seconds>`). Unknown pools and windows must still show.
- A full bucket has `remainingFraction: 1` and either no `resetTime` or one that is "now + full length" on every call → `idle: true`, no countdown.
- **Assumption, not yet seen in a real response:** protobuf JSON leaves out zero values, so a bucket with a future `resetTime` but **no** `remainingFraction` is treated as spent (100% used). A bucket with neither is skipped. If a real exhausted response shows otherwise, fix `normalize` and add the sample to `test/fixtures/`.
- States: `ok`, `waiting` (Antigravity not running or not installed; polled every 15 s, no backoff, no error), `error` (the server answered wrongly; backoff 15/30/60 s), `loading`. 404/501 on the quota call → `err.unsupported` (old Antigravity), not reportable.
- The last good state is saved to `<userData>/last.json` and shown dimmed (`state.prev`) while waiting or failing; `usage.expire()` zeroes windows whose reset has passed. The tray shows no number then.
- **Read-only.** Never write into `~/.gemini`, never read Google OAuth credentials, never call Google's servers. `AGYSAGE_ANTIGRAVITY_DIR` overrides the data folder (tests use it).
- From source, raw responses are dumped to `debug/` through `usage.redact()` (tokens removed, emails/names masked). Disabled when packaged or under `AGYSAGE_TEST`.
- Not used: the `agy` CLI's `statusLine` hook (same four buckets). It would need the CLI installed and its settings file edited.

## Conventions

- Privacy: requests go only to 127.0.0.1 and GitHub (updates). No telemetry. Never log the CSRF token; anything written to `debug/` goes through `redact()`.
- Keep `contextIsolation: true`, `sandbox: true`; renderers use `textContent`/`esc()` for any data.
- Polling default 120 s, min 30 s.
- Every user-facing string goes through i18n. **Add new keys to all 10 locale files** with identical `{placeholders}` — `test/misc.test.js` enforces this, that every key used in `src/` exists, and that no key is left unused. Errors carry i18n keys (`AppError(key, vars)`), not text.
- All notifications go through `notify()` so quiet hours apply. `showGroups` (all / one pool) filters the widget, tray and notifications alike.
- Platform differences are expected: macOS shows the tray number as menu-bar text (`tray.setTitle`), Windows/Linux draw it into the icon. Tests must not assume one behaviour — use `SIM_PLATFORM=darwin|win32` in the smoke runner.
- Branding: "Agysage", unofficial. Never use Google or Antigravity logos or imply it's a Google product. Accent colour `#8e7bef`.

## Commands

```bash
npm start              # run from source (needs Antigravity running to show numbers)
npm test               # unit + smoke tests (no GUI, no Electron binary, no Antigravity needed)
npm run fix-electron   # Windows: repair a half-extracted Electron
npm run dist:win:local # Windows installer reusing node_modules/electron/dist (no Electron download)
npm run dist:win | dist:mac | dist:linux
```

Release: write bilingual notes in `docs/releases/vX.Y.Z.md` and commit → `npm version patch|minor|major` → `git push origin main --follow-tags`. GitHub Actions builds all 3 platforms into a draft, then the `publish` job publishes it with those notes once every build succeeded and `latest*.yml` are present (no notes file → stays a draft). Afterwards verify assets + `latest*.yml` via the public API (`/releases/latest`, `releases/latest/download/latest.yml`). Don't release docs-only changes.

## Known pitfalls (same as Clausage / Codexage)

- **Lockfile:** after changing dependencies, run `npm install` and commit `package-lock.json`; CI uses `npm ci`.
- **npm 11 `allowScripts`:** install scripts are blocked unless listed in `package.json` → `allowScripts` (electron, electron-winstaller).
- **Electron on Node 26 (Windows):** postinstall unzip can stop silently → `npm run fix-electron`.
- **Slow GitHub downloads:** `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`, `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`.
- **PowerShell** splits `-c.foo=bar` at the dot — put electron-builder overrides in npm scripts.
- **Single instance:** `npm start` exits if Agysage is already running — quit it from the tray.
- Windows installer and portable builds need different file names (`portable.artifactName`) or the portable overwrites the installer and `latest.yml`.
- Linux `.deb` needs `author.email` / `linux.maintainer` (we use `ckolpeter@users.noreply.github.com`).
- macOS builds are unsigned → can't self-update; updater falls back to a release link.
- macOS / Linux paths (`~/.gemini/antigravity`, `/Applications/Antigravity.app`) are taken from how Antigravity behaves on Windows and from other open-source tools; only Windows has been tested against a real install. macOS behaviour is covered by `SIM_PLATFORM=darwin` smoke tests only.
- **macOS builds can only be made on macOS** (electron-builder) — locally on a Mac with `npm run dist:mac`, or by the `macos` job in GitHub Actions. The menu-bar icon is `assets/trayTemplate.png` (16 px) + `trayTemplate@2x.png` (32 px); keep both.
