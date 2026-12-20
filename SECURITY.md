# Security Policy

Agysage has no sign-in and stores no credentials. It reads the discovery file that a running Antigravity writes on your machine (a local port and a token that is only valid for that local server), and talks to that server on `127.0.0.1` only. It never reads your Google sign-in, never writes to Antigravity's folders, and the local token is kept in memory, never logged and never sent anywhere else.

If you find a security issue (e.g. the local token or account details leaking to logs, the debug folder, other hosts, or other apps), **please do not open a public issue**. Use GitHub's private vulnerability reporting: *Security → Report a vulnerability* on this repository.

如果發現資安問題（例如本機權杖或帳號資料外洩到記錄檔、debug 資料夾、其他主機或其他程式），請勿公開開 issue，改用本儲存庫的 *Security → Report a vulnerability* 私下回報。
