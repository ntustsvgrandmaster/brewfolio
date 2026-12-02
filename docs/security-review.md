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
| backend/coffee/repository.js 的 private query helper | `node-mysql-sqli` 看到 SQL 經函式參數傳入。呼叫者只有模組內 search/get 的固定 SQL 與 sqlFilters 產生的固定條件，所有搜尋值另用參數傳入；沒有對外開放任意 SQL。仍須在更動呼叫者時重新檢查。現已額外綁定經 OAuth 驗證的不可變身份，所有 SQL 都限制 owner_id，相關測試見 MCP OAuth 文件。 |
| scripts/db-check.js 的 local select helper | `node-mysql-sqli` 看到 SQL 經函式參數傳入。只有本地固定 SELECT 與經 connection.escapeId 引用的資料表 metadata identifier，沒有 HTTP 請求或使用者 SQL 輸入。 |

每個例外只作用於指定規則的單一行，程式旁有理由；沒有停用整類 SQL/CSRF 規則。

## 後續使用方式

```sh
npm run security:deps
npm run security:scan
npm run check:deploy
```

`security:deps` 執行 npm audit，包含直接、間接、開發、optional 與 peer 相依性，不受 NODE_ENV=production 或 npm omit 設定縮減。所有嚴重程度都會阻擋檢查；無法啟動、網路／registry 錯誤、逾時、無效或不完整報告也回傳失敗。JSON 與診斷日誌存於被 Git 忽略的 `.security/npm-audit.json` 與 `.security/npm-audit.log`，不輸出整份 registry 錯誤或環境設定。此指令會將相依套件名稱與版本送至 npm registry 查詢漏洞，不傳送 DB 資料或 `.env`。

`security:scan` 使用 `--error --strict`：有未處理警示、規則下載失敗或解析錯誤時回傳失敗。`check:deploy` 依序執行相依性檢查、Semgrep 與測試，不會自行部署；設定獨立測試 DB 時，整合測試只在該 DB 建立及清除測試資料。需先安裝 Semgrep，macOS 的 CA 檔案設定由掃描指令自動補上，不停用 TLS 驗證。

完整登入/權限整合測試需獨立的本機測試 DB：MySQL 可設定 `AUTH_TEST_MYSQL_SOCKET` 為測試用 `/private/tmp/coffee-auth-mysql-*/mysql.sock`；TCP 測試設定 `AUTH_TEST_MYSQL_PORT`，固定只連 127.0.0.1，不讀正式 DB 連線設定。真實 TiDB 全套檢查使用 `npm run test:tidb`。沒有測試 DB 時會明確顯示 skip，不能宣稱跑過完整整合測試。

本次加入了惡意 HTML、事件屬性、備註 URL 引號和 javascript: 文字的回歸測試；另執行現有登入、Session、使用者權限及 CRUD 測試。這些是自動測試，沒有以本輪檢查取代完整的瀏覽器或部署後驗收。

完整 JSON 報告在 `.security/semgrep.json`；第一輪與修正前結果分別為 `.security/semgrep-initial.json`、`.security/semgrep-before-fixes.json`；重查例外可執行 `npm run security:audit`，輸出 `.security/semgrep-audit.json`。此目錄由 Git 忽略，報告可能含原始碼片段，不應隨意公開。

## GitHub 與 Render

`.github/workflows/security.yml` 會在 PR、main/master 的 push 或手動觸發時執行 npm audit、Semgrep，以及使用獨立 MySQL 8 與真實 TiDB v8.5.3 的完整測試。漏洞、規則、SQL 相容性或呼叫覆蓋有問題時檢查會失敗。每次推送後仍須確認對應提交的 GitHub Actions 結果。

Render 的 Auto Deploy 應選 **After CI Checks Pass**，才會等待上述檢查成功後部署。只加 workflow 或推送程式不會改變 Render 現有設定。若使用分支保護，將 Security and tests 的 dependencies、semgrep、tests、tidb 四個 job 設為必要檢查。

掃描會排除 `.env*`、node_modules、測試 fixture、建置輸出、產生圖片、資料庫備份及 `.security/`。它會掃描目前未被忽略的程式，包括尚未提交的新檔；不只檢查已提交版本。測試 fixture 改由測試驗證，不能把應用程式移進排除目錄來躲避掃描。

Semgrep 靜態掃描不代表沒有漏洞，也不取代套件漏洞稽核、真實 Render HTTPS 驗收、人工審查或部署後 OAuth 驗收。MCP 權限整合與後續安全檢查見 [MCP OAuth](mcp-oauth.md)；本地實作不代表已部署。

## 相依性漏洞檢查（2026-12-01）

首次完整 npm audit 回報 5 個有漏洞的套件項目：critical 1、high 2、moderate 2。這是套件數，不是獨立 advisory 數。已更新直接相依與 lockfile 中的間接相依，未使用 `--force` 或漏洞排除清單。

| 套件 | 原版本 → 修補版本 | 判斷與處理 |
| --- | --- | --- |
| body-parser | 1.20.5 → 1.20.9 | high；公開 JSON 解析會接觸請求內容，更新壓縮輸入及長度限制相關修補；Express 同步更新為 4.22.3。 |
| cross-spawn | 7.0.6 → 7.1.2 | critical；Windows batch 命令注入，Render Linux HTTP 服務沒有此執行路徑，仍修補 MCP SDK 的間接相依。 |
| mysql2 | 3.22.4 → 3.26.0 | moderate；壓縮協定解壓縮資源消耗，本專案未開啟 compress，仍更新驅動並以兩種真實 DB 驗證。 |
| qs | 6.15.2 → 6.16.2 | moderate；請求參數解析的資源消耗與型別處理問題，由 Express 間接使用，隨 lockfile 修補。 |
| zod | 3.25.76 → 4.6.7 | high；過大集合驗證的記憶體消耗；目前 MCP SDK 1.32.2 明確支援 Zod 4，驗證工具 JSON Schema、預設值、非法輸入與未知欄位拒絕均正常。 |

乾淨 `npm ci` 後，`security:deps` 回報 0 個已知漏洞；這是當次 registry 資料的結果，不保證未來無漏洞。`check:deploy` 完整通過：Semgrep 288 條規則、54 個檔案、0 警示、0 解析錯誤；獨立本機 MySQL 85 項測試通過、0 失敗、0 跳過。真實 TiDB v8.5.3 也為 85 項通過、0 失敗、0 跳過，88/88 SQL 呼叫位置有實際執行記錄。兩種 DB 均涵蓋 .NET migration 入口；MCP stdio demo 通訊亦通過。新增 4 項掃描流程回歸測試，確認任何嚴重程度、網路／registry 錯誤、不完整報告及不正常結束都無法被誤判通過。沒有新增 Semgrep 例外，也沒有對正式 TiDB 寫入或執行 migration。

CI 新增 `dependencies` job，與原本三個 job 分開顯示結果；本機 actionlint 驗證工作流程語法通過。上述是本機驗證結果；推送後仍須確認對應提交的四個 GitHub CI job 全部通過。`security:audit` 仍維持重新檢視 Semgrep 行內例外的原用途；npm audit 請使用 `security:deps`。

## 咖啡 alias 字典與獨立辨識（2026-12-02）

新增 124 個概念、417 個 alias，包含五個現有感官評分欄位的明確對應，其他描述詞為 `field: null`。相關詞只作關係資訊，歧義不自動選欄位；辨識 helper 只做完整詞匹配與明確分隔的複合標籤，不執行 SQL、掃描備註或改寫資料。沒有接入網站或 MCP 查詢，也沒有變更 migration、交易或 OAuth／owner_id 流程。

`node --test tests/coffee-aliases.test.js tests/mcp.test.js`：27 項通過、0 失敗、0 跳過，含 10 項字典／辨識測試及既有 MCP 的本機 HTTP 測試。Semgrep：288 條規則、57 個檔案、0 警示、0 解析錯誤，沒有新增例外。本輪沒有重跑 DB 整合測試或完整 `check:deploy`，也沒有部署、push 或對正式 TiDB 讀寫；這些結果不能代替之後接入 SQL 的 MySQL／真實 TiDB 驗證。

同日後續加入明示的「冰奶咖 → 冰飲＋奶咖」複合 alias，schema 升為 3。兩個概念需同時保留，單一分類查詢回傳 `requires_multiple_categories` 而不丟失條件；詞彙展開另回報 `applied_expansions`，不代表已套用 SQL 或新增奶咖篩選。新增 JSON `tests` 案例與 4 項回歸測試；字典及 MCP 測試共 31 項通過、0 失敗、0 跳過。重新執行 Semgrep：288 條規則、57 個檔案、0 警示、0 解析錯誤，確認包含修改的辨識模組。仍未接入 MCP／DB、未部署或推送。

## MCP 別名搜尋接入（2026-12-02）

search_brews 已接入按欄位的 alias 規劃，新增 process、roast_level、alias_mode、notes_category；原有三個工具維持唯讀。已知完整詞在同欄以 OR 展開，欄位之間維持 AND，較長且不同的已知標籤作排除保護。所有原文、別名與排除詞均使用參數化 LIKE；沒有拼接使用者 SQL，也沒有新增掃描例外。字典目前 124 個概念、415 個單概念 alias 與 1 個複合 alias；移除未確認來源的 Semi Dry／Semi-Dry。

回傳實際展開、未知詞與歧義候選。歧義／條件衝突時不執行資料查詢，總數為 null，不誤稱為零筆。備註維持明示啟用展開；冰奶咖會套用 I 加奶咖相關文字，但沒有新增 drink_form DB 欄位或保證分類，否定句亦可能命中。OAuth 綁定的 owner 條件、主檔聯結、注水與單筆／比較權限保持生效。沒有 migration 或正式 Cloud 讀寫。

最終 `AUTH_TEST_MYSQL_PORT=13306 TEST_DOTNET=1 npm run check:deploy` 通過：npm audit 0 個已知漏洞；Semgrep 288 條規則、59 個檔案、0 警示、0 解析錯誤；MySQL 108 項通過、0 失敗、0 跳過。`AUTH_TEST_MYSQL_PORT=14400 TEST_DOTNET=1 npm run test:tidb` 使用真實 TiDB v8.5.3，108 項通過、0 失敗、0 跳過，226 個 SQL statement templates、88/88 SQL 呼叫位置有執行記錄。測試包含 OAuth 多帳號相同豆名、他人 ID、參數化特殊字元、空白與重音、分頁／摘要去重、MCP 公開 schema 與歧義不查詢。另有 stdio demo 通訊成功。

上述是本機結果；推送後須確認 dependencies、semgrep、tests、tidb 四個 GitHub CI job，再由使用者進行 Render 部署與正式 ChatGPT／Claude 連接驗收。驗收參數與已知文字比對限制見 [MCP 別名搜尋](mcp-alias-search.md)。

## MCP 搜尋表達能力與彙總（2026-12-02）

依使用者選定範圍完成優先順序 1–3，MCP 0.4.0 仍為三個唯讀工具：include_pours 以一個 owner-scoped 批次查詢取得最多 20 杯的注水；processes／roast_levels 接字典 ID／別名並回報 resolved_terms；缺主檔 metadata 的排除數依其他條件、去重後計算。新增投料比例區間與整批結果的精確中位數／範圍／有效件數，三個固定視窗函數查詢在同一讀取快照內完成，不載入全部紀錄或只算當頁。

每筆 match_basis 僅記錄實際滿足的條件，未引入相似度分數或默默放寬。比例註明水密度假設，缺冰不補零，獨立指標中位數不冒充實際配方。所有新查詢及聚合保留 OAuth owner 限制與參數化 SQL。沒有新增掃描例外、migration、drink_form／brew_method 欄位，也沒有寫入正式 Cloud。

最終 MySQL `check:deploy` 與真實 TiDB v8.5.3 `test:tidb` 各 117 項通過、0 失敗、0 跳過，含舊 .NET 入口。TiDB 255 個 SQL templates、88/88 SQL 呼叫位置覆蓋；新增真實多帳號、批次查詢數、比例端點、奇偶／空集合中位數、metadata 缺值聯集及分頁案例。npm audit 0 個已知漏洞；Semgrep 288 條規則、61 個檔案、0 警示、0 解析錯誤。推送後須確認 dependencies、semgrep、tests、tidb 四個 CI job，再由使用者部署與驗收；驗收方式見 [MCP 搜尋與配方彙總](mcp-search-summary.md)。

## MCP OAuth 身份與資料隔離檢查（2026-11-30）

新增網站帳號 OAuth Code + PKCE、明確同意頁及逐請求 owner 綁定，停用共用 token 與真實資料 stdio 入口。搜尋、摘要、單筆、比較與注水全部依 token 對應的網站帳號隔離；不接受 AI 指定 user_id。Token、code 與 client secret 只存雜湊，支援輪替、撤銷及網站 Session 連動失效。

最後執行 `npm run check:deploy`：71 項通過、0 失敗、0 跳過，含獨立本機 MySQL + HTTP OAuth / MCP 的跨帳號拒絕案例。Semgrep 為 288 條規則、51 檔案、0 警示、0 解析錯誤；沒有新增掃描例外。本輪沒有推送、套用正式 TiDB migration 或部署至 Render，後續正式連接驗收見 MCP OAuth 文件。

## TiDB 儲存紀錄相容性修正（2026-11-30）

TiDB v8.5.3 serverless 對原本的 `SELECT ... FOR SHARE` 回傳 `ER_NOT_SUPPORTED_YET`（1235），使選擇豆款、濾杯或來源後的儲存失敗。改為 MySQL / TiDB 均支援的 `FOR UPDATE`，保留交易及 owner_id 檢查；濾杯補記、豆款刪除檢查也一併修正。沒有用忽略共享鎖或移除權限檢查來迴避問題。儲存失敗只將固定操作名稱與錯誤代碼記錄至伺服器，不記錄 SQL、參數、備註或憑證，瀏覽器仍回傳通用錯誤。

以正式 TiDB 的唯讀 metadata 確認 V001～V005 已套用、V006 尚未套用；原語法的 EXPLAIN 重現錯誤，修正後 9 個鎖定查詢的 EXPLAIN 全數通過。這些查驗沒有執行雲端寫入。獨立本機 DB + HTTP 回歸測試涵蓋只有 V005 的新註冊帳號，建立豆款與濾杯後新增、沿用、編輯沖煮與注水，以及刪除未使用豆款；測試另模擬 TiDB 拒絕共享鎖語法。完整 `npm run check:deploy` 為 74 項通過、0 失敗、0 跳過，Semgrep 0 警示、0 解析錯誤，沒有新增掃描例外。

此修正不需新 migration，V006 僅供 MCP OAuth。Render 尚需部署此版本，再以測試帳號驗收實際儲存；本輪沒有推送或部署。

## OAuth 原生表單來源驗證修正（2026-11-30）

原授權表單使用 Referrer-Policy: no-referrer，真實瀏覽器同站送出表單時帶入 Origin: null，即使已登入仍被嚴格來源驗證以 403 拒絕。本機測試使用者已重現同樣錯誤；之前的 HTTP 整合測試手動指定 Origin，沒有涵蓋這個瀏覽器行為。

僅將授權表單 GET 回應的政策改為 same-origin，保留同站表單 Origin 並阻止向外部 callback 洩漏 Referer；POST 與其他授權導向回應仍維持 no-referrer。Session、CSRF、Origin、Sec-Fetch-Site 與使用者綁定檢查不放寬，也不接受 Origin: null。

本機真實瀏覽器修正後，表單送出 Origin 為本站，取消授權可通過驗證並以 303 返回 callback，沒有建立授權。完整 code / PKCE / token 的同意流程另由獨立 DB + HTTP 整合測試驗證，並檢查政策標頭、null Origin、跨站、缺 Session 與錯誤 CSRF 仍被拒絕。`npm run check:deploy`：74 項通過、0 失敗、0 跳過；Semgrep 0 警示、0 解析錯誤。此修正不需 migration，正式 ChatGPT 授權仍需部署後重新開始驗收。

## TiDB MCP 快照交易相容性修正（2026-11-30）

分享對話中的 search_brews、get_brew、compare_brews 均回 DATA_UNAVAILABLE。以 TiDB v8.5.3 serverless 的無資料寫入查驗重現：START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY 回 ER_PARSE_ERROR（1064）；單獨 START TRANSACTION READ ONLY 也回 ER_NOT_SUPPORTED_YET（1235），不能靠拆開語句解決。V001～V006 均已套用。

Repository 依實際 SELECT VERSION() 偵測資料庫種類，按 pool 快取。MySQL 保留 READ ONLY 快照，TiDB 改用支援的 START TRANSACTION WITH CONSISTENT SNAPSHOT；兩者都只執行模組內固定、參數化且綁定 OAuth owner 的 SELECT。沒有開啟 tidb_enable_noop_functions，沒有重試成無交易讀取，沒有以任意 owner 或共用 token 繞過 OAuth。TiDB 的交易本身不強制 READ ONLY；需 DB 層級限制時，設定僅具 SELECT 權限的 MCP_DB_USER，而授權 metadata 仍由網站 pool 處理。

修正後使用實際 repository 交易分支在 TiDB 成功啟動兩個快照，將資料 SELECT 替換為 EXPLAIN 的 5 個查驗全數通過；沒有取回真實使用者紀錄或寫入雲端。完整 OAuth + MCP 整合測試使用獨立本機 MySQL，模擬 TiDB 拒絕 READ ONLY 的限制，涵蓋三個工具、注水及跨帳號拒絕。另驗證 MySQL 保留 READ ONLY、版本偵測失敗可重試且釋放連線、交易失敗不降級讀取。`npm run check:deploy`：75 項通過、0 失敗、0 跳過；Semgrep 0 警示、0 解析錯誤，沒有新增例外。此修正不需 migration，正式 ChatGPT 資料查詢需部署後驗收。

## 全 DB 存取 TiDB 稽核（2026-11-30）

已擴充成真正 TiDB v8.5.3 與 MySQL 的完整測試，兩者各 78 項通過、0 失敗、0 跳過；27/27 REST API 與 88/88 應用 SQL 呼叫位置有實際執行記錄。正式 Cloud 的 102 種 DML／SELECT 只做 EXPLAIN，另驗證 5 種無資料交易控制，全部通過；28 種 DDL 僅在本機執行，沒有雲端資料寫入。另修正舊 migration 的多項 ALTER 相依、管理員並行停用的快照競態，並將 .NET migration 統一委派到已驗證 TLS 的 Node runner。Semgrep 為 0 警示、0 解析錯誤，沒有新增例外。CI 新增真實 TiDB job，未覆蓋的新 SQL 或 API 會失敗。完整範圍、已確認的 CHECK 與單機測試限制見 [TiDB 全面相容性檢查](tidb-compatibility.md)。

## MCP 濾杯資訊與搜尋（2026-12-01）

三個 MCP 工具的每杯資料新增 nullable dripper {id,name,material}；search_brews 新增 dripper_id、dripper_name、dripper_material，名稱／材質按字面部分比對且所有條件以 AND 組合。compare_brews 新增 nullable same_saved_dripper，不對濾杯 ID 計算數字差，也不把兩個未知值當相同設備。MCP server version 為 0.2.0，現有 DB schema 已足夠，不需 migration。

濾杯 join 均要求與沖煮 owner 一致；摘要先在衍生資料表限制已驗證 owner 與濾杯條件，再保留零筆的本人豆款。避免在 JOIN ON 內放 TiDB 不支援的子查詢。所有篩選仍為參數化 SQL，LIKE 跳脫 %、_、=，不使用工具輸入決定 owner。未記錄、不可用或錯誤跨 owner 關聯回 null，不回傳對方主檔 ID、名稱或材質。

完整 MySQL 與真實 TiDB v8.5.3 測試各 81 項通過、0 失敗、0 跳過；TiDB SQL 呼叫覆蓋 88/88。涵蓋同名不同材質、同名跨使用者、ID／名稱／材質組合、非法值、字面萬用字元、統計分母／分頁、材質為 null、未記錄濾杯，以及錯誤跨使用者關聯。Semgrep 0 警示、0 解析錯誤，沒有新增掃描例外，也沒有對正式 TiDB 寫入測試資料。
