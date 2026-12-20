# Agysage

[English](README.md) | **繁體中文**

一個永遠在最上層的桌面小工具，顯示你的 **Google Antigravity 訂閱方案使用量**：Gemini 與 Claude 兩組模型各自的 5 小時額度與每週額度，以及重置倒數。

Windows · macOS · Linux

<img src="docs/screenshot-zh-TW.png" width="280" alt="Agysage 小工具：Gemini 5 小時 42%、每週 17%，Claude 5 小時 85%、每週 60%">

<sub>畫面為示範資料。</sub>

> **非官方專案。** Agysage 是社群專案，與 Google 無關，也未獲得 Google 的認可或贊助。Google、Antigravity、Gemini 為 Google 的商標；Claude 為 Anthropic 的商標。Agysage 讀取的是 Antigravity 在你電腦上執行時，本機語言伺服器提供的非公開介面，這個介面沒有相容性保證，隨時可能變更。

姊妹專案：[Clausage](https://github.com/ckolpeter/clausage)（Claude）、[Codexage](https://github.com/ckolpeter/codexage)（Codex／ChatGPT）。

## 功能

- **兩組模型分開顯示**：Gemini 與 Claude 各有自己的 5 小時與每週用量條，附重置倒數。Claude 這組是 *在 Antigravity 裡* 使用 Claude 模型的額度，不是你的 Claude 帳號；也可以只顯示其中一組
- **不需要登入**：直接讀取這台電腦上執行中的 Antigravity，不碰你的 Google 憑證
- **Antigravity 關閉時**顯示最後一次取得的數字（變暗），重置時間一過就自動歸零；重新開啟 Antigravity 後約 15 秒內恢復更新
- **用完時間預測**：「照目前速度，1 小時 18 分後用完」，依最近一小時的速度估算
- 每條用量條上的**時間進度刻度**顯示時段已過多少；還沒用過的額度會顯示「尚未開始計時」，不會出現卡住的倒數
- **用量歷史圖**（5 小時用量看 24 小時、每週用量看 7 天），每組模型分開記錄，可匯出 CSV
- **系統匣圖示顯示百分比**，並依用量變成綠／黃／紅（macOS 顯示在選單列）
- 自訂通知門檻（預設 80%／95%）、額度重置通知、勿擾時段
- 顯示目前登入的 Antigravity 帳號與方案（可隱藏，螢幕分享時也可遮蔽 email）
- 深色／亮色／跟隨系統主題、大小縮放、不透明度、精簡模式、滑鼠穿透
- 全域快捷鍵（Ctrl+Alt+G，macOS 為 ⌘⌥G）顯示／隱藏；Ctrl+Alt+Shift+G（⌘⌥⇧G）切換滑鼠穿透
- 其他程式全螢幕時自動隱藏（Windows，可選）；拖曳時貼齊螢幕邊緣；記住位置
- 從 GitHub Releases 自動更新
- 10 種語言：English、繁體中文、简体中文、日本語、한국어、Español、Français、Deutsch、Português (Brasil)、Русский，預設跟隨系統語言。[新增語言](CONTRIBUTING.md#翻譯--translations)

## 安裝

到 [Releases](../../releases) 下載最新版：

| 系統 | 檔案 |
|---|---|
| Windows | `Agysage-x.y.z-win-x64.exe`（安裝版）或 `Agysage-x.y.z-win-x64-portable.exe`（免安裝版） |
| macOS | `Agysage-x.y.z-mac-universal.dmg` |
| Linux | `.AppImage` 或 `.deb` |

目前尚未做程式碼簽章：
- **Windows：** SmartScreen 出現時按「其他資訊 → 仍要執行」
- **macOS：** 第一次開啟會被擋下。到「系統設定 → 隱私權與安全性」，往下找到 Agysage 的提示，按「強制打開」。如果顯示「已損毀，無法打開」，在終端機執行 `xattr -cr /Applications/Agysage.app` 後再開一次

macOS 上 Agysage 不會出現在 Dock，百分比顯示在選單列。

## 使用方式

1. 先安裝 [Google Antigravity](https://antigravity.google/) 並登入你的帳號。
2. 開啟 Antigravity，再啟動 Agysage。小工具會自動找到它並顯示用量，不需要任何設定。
3. 小工具每 2 分鐘更新一次。拖曳標題列可移動，對小工具或系統匣圖示按右鍵可開啟選單，雙擊可切換精簡模式。

Antigravity 沒有在執行時，小工具會顯示「Antigravity 未執行」與最後一次的數字；Windows 與 macOS 上可以直接按「開啟 Antigravity」。

### 資料來源

Antigravity 執行時，會在 `~/.gemini/antigravity/daemon/` 寫入一個探索檔（連接埠與一組本機用的權杖）。Agysage 讀取這個檔案（macOS 與 Linux 上找不到時，改用 `ps`／`lsof` 找出伺服器），然後向 `127.0.0.1` 上的 Antigravity 語言伺服器呼叫 `RetrieveUserQuotaSummary`，取得的就是 Antigravity 自己顯示的方案額度。

- **唯讀**：不會寫入 Antigravity 的資料夾，也不會改它的設定
- **不讀取、不使用你的 Google 登入憑證**，也不會向 Google 的伺服器發出任何請求
- 帳號 email 與方案名稱來自同一個本機伺服器（`GetUserStatus`），只用來顯示在小工具上

## 疑難排解

- **「Antigravity 未執行」**：開啟 Antigravity 即可。只開著 Agysage 無法取得新數字，因為數字是 Antigravity 提供的。
- **「這個版本的 Antigravity 不提供方案額度」**：請更新 Antigravity。Agysage 需要有 5 小時／每週額度的版本（語言伺服器 2.40 已確認可用）。
- **數字和 Antigravity 裡看到的不同**：Antigravity 顯示的是「剩餘」，Agysage 顯示的是「已用」（100% − 剩餘）。
- **`npm start` 沒反應**：Agysage 已經在執行中。先從系統匣圖示結束它。
- **`Electron failed to install correctly`**（Windows 從原始碼執行時）：執行 `npm run fix-electron`。
- 從原始碼執行時，原始回應會存到 `debug/`（已加入 .gitignore，權杖已移除，email 與姓名已遮蔽）。回報問題時，請先自行檢查內容再附上相關部分。

## 隱私

- 用量資料只來自本機（`127.0.0.1`），用量歷史與設定只存在 App 的本機設定資料夾
- 唯一的對外連線是檢查更新（`api.github.com`／GitHub Releases），可在設定中關閉
- 沒有遙測、沒有分析、沒有第三方伺服器

## 從原始碼建置

```bash
npm install
npm start          # 執行
npm test           # 單元測試與完整流程測試（不需要開視窗，也不需要 Antigravity）
npm run dist:win   # 或 dist:mac / dist:linux
```

詳見 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 授權

[MIT](LICENSE)。Agysage 不是 Google 的產品，也沒有使用 Google 或 Antigravity 的 logo。
