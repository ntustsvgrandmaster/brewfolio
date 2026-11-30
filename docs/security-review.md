# Semgrep 掃描與部署前檢查

本次檢查日期：2026-11-30（Asia/Taipei）。使用 Semgrep Community 1.187.0，官方 `p/default`、`p/secrets` 加本專案的 2 條前端規則。掃描在本機進行，metrics 關閉，沒有上傳程式碼，也沒有寫入 TiDB Cloud。

## 本次結果與修正

第一輪官方規則提出 4 個警示，並有 1 處 C# 部分解析錯誤。首頁原本的內嵌 JavaScript 沒有被 JavaScript 規則完整涵蓋，因此移至 `frontend/journal.js`，並加入資料顯示與備註連結的專案規則。補齊規則後共有 13 個警示：9 個前端 HTML 寫入風險位置、1 個 SQL 更新封裝、3 個已人工審核的誤報。

| 類別 | 處置 |
| --- | --- |
| 7 個未跳脫的 HTML 寫入點 | 豆款、處理法、烘焙度及錯誤訊息先跳脫再顯示；刪除按鈕改用固定事件內容，不再把豆款名稱放入 JavaScript 屬性。前端錯誤不再顯示 stack。 |
| 2 個備註連結重寫點 | 不再對 innerHTML 做 replace。用 createTextNode、createElement、href 與 textContent 建立 HTTP(S) 連結，其他內容保持文字，並設定 noopener noreferrer。 |
| 沖煮同步的 SQL 組字串 | 原本只有內部固定呼叫者，未確認可由使用者注入；仍改成兩種完整固定 SQL，只把值放進參數，不接受任意 SQL 欄位片段。 |
| 舊 C# 專案部分解析 | 將 primary constructor 改為一般 constructor，保留原本行為，Semgrep 可完整解析；.NET build 已驗證。 |
| 自動檢查流程的 Actions 引用 | 新流程的 6 個可變 tag 警示已修正，改用從官方倉庫查證的完整 commit SHA。 |

本次實際執行 `check:deploy`：掃描 45 個檔案、執行 288 條適用規則，結果為 **0 個未處理警示、0 個解析或引擎錯誤**；61 項測試全數通過，包含本機 MySQL 整合測試，沒有 skip。.NET build 亦為 0 warnings / 0 errors。

`security:audit` 會刻意忽略行內例外，重新顯示下列 3 個已審核警示，方便後續重查；其非零退出碼不能用來判定部署檢查通過。

## 保留的 3 個行內例外

| 位置 | 規則與判斷依據 |
| --- | --- |
| backend/app.js 的 express() | `express-check-csurf-middleware-usage` 無法辨識自訂封裝。實際由 installAuth 對所有已登入寫入檢查 Session 中的 CSRF token、Origin 及 Sec-Fetch-Site；登入/註冊要求 JSON 和自訂 header。整合測試包含缺少 CSRF、惡意 Origin 等拒絕案例。 |
| backend/coffee/repository.js 的 private query helper | `node-mysql-sqli` 看到 SQL 經函式參數傳入。呼叫者只有模組內 search/get 的固定 SQL 與 sqlFilters 產生的固定條件，所有搜尋值另用參數傳入；沒有對外開放任意 SQL。仍須在更動呼叫者時重新檢查。這不代表 MCP 已具備多使用者權限。 |
| scripts/db-check.js 的 local select helper | `node-mysql-sqli` 看到 SQL 經函式參數傳入。只有本地固定 SELECT 與經 connection.escapeId 引用的資料表 metadata identifier，沒有 HTTP 請求或使用者 SQL 輸入。 |

每個例外只作用於指定規則的單一行，程式旁有理由；沒有停用整類 SQL/CSRF 規則。

## 後續使用方式

```sh
npm run security:scan
npm run check:deploy
```

`security:scan` 使用 `--error --strict`：有未處理警示、規則下載失敗或解析錯誤時回傳失敗。`check:deploy` 在掃描通過後執行測試，不會自行部署或修改資料庫。需先安裝 Semgrep，macOS 的 CA 檔案設定由掃描指令自動補上，不停用 TLS 驗證。

完整登入/權限整合測試需獨立的本機 MySQL：macOS 可設定 `AUTH_TEST_MYSQL_SOCKET` 為測試用 `/private/tmp/coffee-auth-mysql-*/mysql.sock`；CI 可設定 `AUTH_TEST_MYSQL_PORT`，測試固定只連 127.0.0.1，不讀正式 DB 連線設定。沒有測試 DB 時會明確顯示一項 skip，不能宣稱跑過完整整合測試。

本次加入了惡意 HTML、事件屬性、備註 URL 引號和 javascript: 文字的回歸測試；另執行現有登入、Session、使用者權限及 CRUD 測試。這些是自動測試，沒有以本輪檢查取代完整的瀏覽器或部署後驗收。

完整 JSON 報告在 `.security/semgrep.json`；第一輪與修正前結果分別為 `.security/semgrep-initial.json`、`.security/semgrep-before-fixes.json`；重查例外可執行 `npm run security:audit`，輸出 `.security/semgrep-audit.json`。此目錄由 Git 忽略，報告可能含原始碼片段，不應隨意公開。

## GitHub 與 Render

`.github/workflows/security.yml` 推送至 GitHub 後，會在 PR、main/master 的 push 或手動觸發時執行 Semgrep，以及使用獨立 MySQL 8 的完整測試。規則有問題時檢查會失敗。GitHub Actions 本輪尚未在遠端執行，需推送後確認。

Render 的 Auto Deploy 應選 **After CI Checks Pass**，才會等待上述檢查成功後部署。只加 workflow 不會自動改變 Render 現有設定；本輪未修改 Render 或推送程式。若使用分支保護，將 Security and tests 的兩個 job 設為必要檢查。

掃描會排除 `.env*`、node_modules、測試 fixture、建置輸出、產生圖片、資料庫備份及 `.security/`。它會掃描目前未被忽略的程式，包括尚未提交的新檔；不只檢查已提交版本。測試 fixture 改由測試驗證，不能把應用程式移進排除目錄來躲避掃描。

Semgrep 靜態掃描不代表沒有漏洞，也不取代套件漏洞稽核、真實 Render HTTPS 驗收、MCP 多使用者權限整合或人工審查。本輪沒有重做 MCP 權限、部署網站或改動雲端資料。
