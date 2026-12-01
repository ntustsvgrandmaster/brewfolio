# 快速開始

[← 返回專案首頁](./README.md)

需要 Git、Node.js 22.9 以上及 MySQL 8（或 TiDB Cloud）。

1. 下載專案、安裝依賴並建立設定檔。

   ```sh
   git clone https://github.com/ntustsvgrandmaster/brewfolio.git
   cd brewfolio
   npm ci
   cp .env.example .env
   ```

2. 在 MySQL 用戶端建立資料庫。預設名稱是 `coffee`。

   ```sql
   CREATE DATABASE coffee CHARACTER SET utf8mb4;
   ```

   在 `.env` 填入主機、連接埠、帳號、密碼與資料庫名稱（`DB_HOST`、`DB_PORT`、`DB_USER`、`DB_PASSWORD`、`DB_NAME`）。帳號必須能在該資料庫查詢、寫入資料，以及建立和更新資料表。

3. 建立資料表、初始化管理員，再啟動應用程式。`auth:bootstrap` 會在終端機詢問
   管理員帳號、顯示名稱及密碼（12～128 字元，輸入時不顯示），並將舊資料歸給第一位管理員。

   ```sh
   npm run db:migrate
   npm run auth:bootstrap
   npm start
   ```

4. 在瀏覽器開啟 [http://localhost:3001](http://localhost:3001)，使用剛設定的管理員帳號與密碼登入。
   也可從登入頁選「建立帳號」，不需 email，註冊後直接登入一般帳號。完整流程見 [登入與權限](docs/authentication.md)。

本地可沿用 `nodemon`（或 `nodemon backend/server.js`），啟動時也會載入專案 `.env`。
若 `.env` 指向 TiDB Cloud，本地執行的網站也會操作該雲端資料庫；已設定的 shell/平台變數優先於 `.env`。
密碼修改位於登入後的「變更密碼」，需要目前密碼及兩次新密碼，成功後所有裝置需重新登入。

更新既有安裝時，請先執行 `npm ci` 和 `npm run db:migrate`，再啟動新版。

## 連線至已遷移的 TiDB Cloud

在本地 `.env` 填入 `DB_HOST`、`DB_PORT`、`DB_USER`、`DB_PASSWORD`、`DB_NAME`，
並設定 `DB_SSL=true`、`DB_SSL_CA=/etc/ssl/cert.pem`。CA 檔案必須在執行主機存在；
也可省略 `DB_SSL_CA` 使用 Node.js 的受信任 CA。網站與 MCP 均會驗證憑證與主機名稱，
TiDB Cloud 主機未開啟 TLS 時會拒絕連線，不需要 private key。

執行 `npm run db:check` 可用唯讀 `SELECT` 測試連線、TLS 與每張現有資料表，
只輸出讀取結果，不顯示資料內容或密碼。已有資料的雲端資料庫不需為了測試而執行
`db:migrate`；此遷移工具會修改資料表，現在和網站共用 Node.js TLS 設定。

`.env` 已由 `.gitignore` 排除，只應提交無秘密的 `.env.example`。

## 部署設定

部署前執行 `npm run check:deploy`，依序跑 npm audit 相依性漏洞檢查、Semgrep、測試。
任何嚴重程度的相依性漏洞、掃描警示、資料下載失敗或解析錯誤都會停止。
單獨檢查相依性可執行 `npm run security:deps`；報告位於被 Git 忽略的 `.security/npm-audit.json`。
GitHub 自動檢查流程已放在 `.github/workflows/security.yml`，推送後生效；
Render 的 Auto Deploy 設為 **After CI Checks Pass** 才會等待檢查通過。
掃描結果、誤報判斷及使用方式見 [安全檢查紀錄](docs/security-review.md)。
GitHub 同時驗證 MySQL 與真實 TiDB v8.5.3，涵蓋所有 REST API 與 SQL 呼叫位置；
本機重跑方式及相容性範圍見 [TiDB 全面檢查](docs/tidb-compatibility.md)。

- 安裝指令：`npm ci --omit=dev`；啟動指令：`npm start`。執行環境需 Node.js 22.9 以上。
- 正式環境設定 `NODE_ENV=production` 與 `APP_ORIGIN=https://你的服務.onrender.com`（不含結尾 `/`），
  才能啟用正式環境 Cookie 與跨站請求驗證。不同網域需同步更新 `APP_ORIGIN`。
- 網站讀取平台提供的 `PORT`，未設定時使用 `3001`，並監聽 `0.0.0.0`。
- 平台健康檢查路徑設為 `/health`，正常時回傳 HTTP 200 與 `{"ok":true,"service":"brewfolio"}`。
  此路徑確認應用程式可回應；資料庫連線另以 `npm run db:check` 檢查。
- 在平台的環境變數設定 `DB_HOST`、`DB_PORT`、`DB_USER`、`DB_PASSWORD`、`DB_NAME`，
  TiDB Cloud 另設 `DB_SSL=true`。`DB_SSL_CA` 須指定平台上存在的 CA 檔案，
  或省略此變數以使用 Node.js 的受信任 CA；不要直接沿用本機路徑。
- 前端與 API 由同一服務提供，API 使用 `/api`，跟隨網站的 HTTPS 與連接埠。
  本地也請從 `npm start` 提供的網址開啟頁面。
- `.env` 與 `.env.tidb` 均被 Git 忽略；只提交無秘密的範例。若秘密曾被提交，
  應先在 TiDB Cloud 重設密碼，並撤銷或輪替相關金鑰；刪除檔案不會移除 Git 歷史。

`npm start` 不會執行資料遷移或建立帳號。`db:migrate` 使用 Node.js，且會修改資料庫；
舊的 .NET 遷移入口已委派給同一個 Node runner，需要原始碼與 Node；不需在 Render 安裝 .NET。

需要讓 MCP 讀取個人資料時，先套用 V006，再設 `MCP_ENABLED=true`，由網站提供 OAuth `/mcp`。
帳號與資料隔離、啟用及撤銷流程見 [MCP OAuth](docs/mcp-oauth.md)。
