# Agysage

**English** | [繁體中文](README.zh-TW.md)

An always-on-top desktop widget that shows your **Google Antigravity plan usage**: the 5-hour and weekly limits of both model pools (Gemini, and Claude models inside Antigravity), each with its reset countdown.

Windows · macOS · Linux

<img src="docs/screenshot.png" width="280" alt="Agysage widget: Gemini at 42% of the 5-hour limit and 17% of the weekly limit, Claude at 85% and 60%">

<sub>Demo data.</sub>

> **Unofficial.** Agysage is a community project. It is not affiliated with, endorsed by, or sponsored by Google. Google, Antigravity and Gemini are trademarks of Google; Claude is a trademark of Anthropic. Agysage reads an undocumented interface that Antigravity's own language server exposes on your computer while it runs. It comes with no compatibility promise and may change at any time.

Sister projects: [Clausage](https://github.com/ckolpeter/clausage) (Claude) and [Codexage](https://github.com/ckolpeter/codexage) (Codex / ChatGPT).

## Features

- **Both pools, side by side**: Gemini and Claude each get a 5-hour and a weekly bar with a reset countdown. The Claude pool is the quota for Claude models used *inside Antigravity*, not your Claude account. Show just one pool if that's all you use
- **No sign-in**: it reads the Antigravity that is running on this computer and never touches your Google credentials
- **While Antigravity is closed** the last known numbers stay on screen (dimmed) and drop to zero once their reset time passes. Updates resume about 15 seconds after Antigravity starts again
- **Run-out forecast**: "At this pace, runs out in 1h 18m", based on your pace over the last hour
- A **time marker** on every bar shows how much of the window has passed. A limit you haven't used yet says "Not started" instead of showing a stuck countdown
- **Usage history charts** (5-hour usage over 24 hours, weekly usage over 7 days), kept per pool, with CSV export
- **Percentage in the tray icon**, coloured green / amber / red (in the menu bar on macOS)
- Notification thresholds you choose (80% / 95% by default), reset notifications, quiet hours
- Shows the signed-in Antigravity account and plan (can be hidden, or masked for screen sharing)
- Dark / light / system theme, size, opacity, compact mode, click-through
- Global hotkey (Ctrl+Alt+G, ⌘⌥G on macOS) to show / hide; Ctrl+Alt+Shift+G (⌘⌥⇧G) toggles click-through
- Hides while another app is full screen (Windows, optional); snaps to screen edges; remembers its position
- Updates itself from GitHub Releases
- 10 languages: English, 繁體中文, 简体中文, 日本語, 한국어, Español, Français, Deutsch, Português (Brasil), Русский. Follows the system language by default. [Add a language](CONTRIBUTING.md#翻譯--translations)

## Install

Download the latest build from [Releases](../../releases):

| OS | File |
|---|---|
| Windows | `Agysage-x.y.z-win-x64.exe` (installer) or `Agysage-x.y.z-win-x64-portable.exe` (portable) |
| macOS | `Agysage-x.y.z-mac-universal.dmg` |
| Linux | `.AppImage` or `.deb` |

The builds are not code-signed yet:
- **Windows:** when SmartScreen appears, choose "More info → Run anyway"
- **macOS:** the first launch is blocked. Open System Settings → Privacy & Security, scroll to the note about Agysage and choose "Open Anyway". If macOS says the app "is damaged and can't be opened", run `xattr -cr /Applications/Agysage.app` in Terminal and open it again

On macOS, Agysage stays out of the Dock and shows the percentage in the menu bar.

## Usage

1. Install [Google Antigravity](https://antigravity.google/) and sign in to your account.
2. Open Antigravity, then start Agysage. The widget finds it and shows your usage. There is nothing to configure.
3. The widget refreshes every 2 minutes. Drag the title bar to move it, right-click the widget or the tray icon for the menu, double-click to toggle compact mode.

When Antigravity isn't running, the widget says so and keeps the last numbers. On Windows and macOS it offers an "Open Antigravity" button.

### Where the numbers come from

While it runs, Antigravity writes a discovery file to `~/.gemini/antigravity/daemon/` (a port and a token for local use). Agysage reads that file (on macOS and Linux, if it is missing, it finds the server with `ps` / `lsof` instead) and calls `RetrieveUserQuotaSummary` on Antigravity's language server at `127.0.0.1`. The answer is the same plan limits Antigravity shows.

- **Read-only**: nothing is written to Antigravity's folder and none of its settings are changed
- **Your Google sign-in is never read or used**, and no request goes to Google's servers
- The account email and plan name come from the same local server (`GetUserStatus`) and are only shown on the widget

## Troubleshooting

- **"Antigravity not running"**: open Antigravity. Agysage alone can't get new numbers, because Antigravity is what provides them.
- **"This Antigravity version doesn't report plan limits"**: update Antigravity. Agysage needs a version that has the 5-hour / weekly limits (confirmed with language server 2.40).
- **The numbers differ from Antigravity's**: Antigravity shows what is *left*; Agysage shows what is *used* (100% − left).
- **`npm start` does nothing**: Agysage is already running. Quit it from the tray icon first.
- **`Electron failed to install correctly`** (Windows, running from source): run `npm run fix-electron`.
- When run from source, raw responses are saved to `debug/` (gitignored; tokens removed, emails and names masked). Check the contents yourself before attaching any of it to an issue.

## Privacy

- Usage data comes from this computer only (`127.0.0.1`). History and settings stay in the app's local data folder
- The only outside connection is the update check (`api.github.com` / GitHub Releases), which you can turn off in Settings
- No telemetry, no analytics, no third-party servers

## Build from source

```bash
npm install
npm start          # run
npm test           # unit + end-to-end tests (no window and no Antigravity needed)
npm run dist:win   # or dist:mac / dist:linux
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). Agysage is not a Google product and does not use Google's or Antigravity's logos.
