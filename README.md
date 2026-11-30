# Brewfolio ☕

Brewfolio 是可在自己電腦上執行的手沖咖啡日誌。記下每杯的配方、注水過程和風味，找回喜歡的沖法，再從上一杯的參數開始調整。

[快速開始](#快速開始) · [使用方式](#使用方式)

## 功能亮點

- **記下每杯的配方**。保存粉量、研磨刻度、水量、水溫、冰量與濾杯，分段記錄注水量、注水與等待時間。詳情可切換單段和累計檢視。
- **用上一杯的配方再煮一杯**。帶入原本的濾杯、沖煮參數和分段注水。調整後另存新紀錄，保留來源，方便回頭比較。
- **找回喜歡的沖法**。記下酸、甜、苦、濃郁度與香氣，為喜歡的沖煮加星標。可依備註、豆款、冰熱、烘焙度與星標篩選，也能從詳情直接查看同豆款的全部紀錄。
- **管理咖啡豆與濾杯**。標記已用完的豆款並保留歷史紀錄。登錄濾杯的名稱和材質，新增沖煮時選用，也能回頭補記。

## 快速開始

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

### 連線至已遷移的 TiDB Cloud

在本地 `.env` 填入 `DB_HOST`、`DB_PORT`、`DB_USER`、`DB_PASSWORD`、`DB_NAME`，
並設定 `DB_SSL=true`、`DB_SSL_CA=/etc/ssl/cert.pem`。CA 檔案必須在執行主機存在；
也可省略 `DB_SSL_CA` 使用 Node.js 的受信任 CA。網站與 MCP 均會驗證憑證與主機名稱，
TiDB Cloud 主機未開啟 TLS 時會拒絕連線，不需要 private key。

執行 `npm run db:check` 可用唯讀 `SELECT` 測試連線、TLS 與每張現有資料表，
只輸出讀取結果，不顯示資料內容或密碼。已有資料的雲端資料庫不需為了測試而執行
`db:migrate`；此遷移工具會修改資料表，現在和網站共用 Node.js TLS 設定。

`.env` 已由 `.gitignore` 排除，只應提交無秘密的 `.env.example`。

### 部署設定

部署前執行 `npm run check:deploy`，會先跑 Semgrep，再跑測試。有警示或解析錯誤時停止。
GitHub 自動檢查流程已放在 `.github/workflows/security.yml`，推送後生效；
Render 的 Auto Deploy 設為 **After CI Checks Pass** 才會等待檢查通過。
掃描結果、誤報判斷及使用方式見 [安全檢查紀錄](docs/security-review.md)。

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
舊的 .NET 遷移專案保留作參考，不需在 Render 安裝 .NET。

## 使用方式

1. 從「豆款管理」新增第一款豆子。想記錄器具時，也可以在「濾杯管理」登錄常用濾杯。
2. 點「＋ 加入紀錄」，選擇豆款和冰熱，填入沖煮參數。可以使用表單內的計時器記下各段注水和等待時間，最後加入風味評分和備註。
3. 從列表開啟一杯，點「★」收藏，或點「再煮一杯」用原配方開始下一筆。

## 頁面預覽

以下畫面使用虛構的沖煮資料。

### 咖啡日誌

![咖啡日誌首頁，顯示備註搜尋、豆款、冰熱、烘焙度與星標篩選](https://raw.githubusercontent.com/ntustsvgrandmaster/brewfolio/6e7f6b4942775457d6ccd5c6d6b84ec18ee85c81/docs/screenshots/brew-journal.png)

[開啟咖啡日誌預覽圖](./docs/screenshots/brew-journal.png)

### 沖煮詳情

![沖煮詳情，顯示配方、濾杯、分段注水與風味評分](https://raw.githubusercontent.com/ntustsvgrandmaster/brewfolio/6e7f6b4942775457d6ccd5c6d6b84ec18ee85c81/docs/screenshots/brew-detail.png)

[開啟沖煮詳情預覽圖](./docs/screenshots/brew-detail.png)

### 濾杯管理

![濾杯管理，顯示新增表單與已儲存的濾杯清單](https://raw.githubusercontent.com/ntustsvgrandmaster/brewfolio/6e7f6b4942775457d6ccd5c6d6b84ec18ee85c81/docs/screenshots/dripper-management.png)

[開啟濾杯管理預覽圖](./docs/screenshots/dripper-management.png)

## 開發文件

Brewfolio 使用原生 HTML、CSS、JavaScript，搭配 Node.js、Express 和 MySQL。資料表版本由 .NET 8 的 migration 工具管理。

- [OpenAPI 規格](./openapi.yaml)
- [資料字典](./docs/data-dictionary.md)
- 執行 `npm test` 可跑自動測試。
