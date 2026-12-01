# TiDB 全面相容性檢查

檢查日期：2026-11-30（Asia/Taipei）。目標為正式站的 TiDB v8.5.3 serverless；本機使用官方 TiDB v8.5.3 二進位與獨立 unistore，設定與正式站相同：pessimistic transactions、foreign_key_checks=1、tidb_enable_noop_functions=OFF。資料與帳號均為可丟棄的 fixture，不使用正式帳密。

## 覆蓋範圍與實際結果

| 範圍 | 驗證方式與結果 |
| --- | --- |
| 網站 REST API | 27/27 個已註冊 `/api/*` 路由均以 HTTP 執行成功路徑，含公開設定、註冊、登入、登出、改密碼、管理帳號、豆款／濾杯／沖煮 CRUD 與撤銷 MCP 授權。新增 API 而未加入成功案例會使測試失敗。 |
| OAuth 與 MCP | 真實 HTTP Code + PKCE、同意／取消、token／refresh／revoke、三個工具、分段注水、摘要／分頁／篩選、跨帳號拒絕、Session 連動撤銷，均在真實 TiDB 執行。TiDB 測試不再偽造伺服器版本。 |
| SQL 呼叫位置 | 88/88 個應用程式 query／execute 位置有執行記錄，涵蓋 backend、MCP、migration、bootstrap 與 DB 檢查腳本。測試 runner 的版本／設定 preflight 另直接執行。 |
| SQL 語句 | 記錄 172 個來源位置／語句組合，共 135 種不同 SQL。只保留模板及合成參數，不保存密碼、Session、token 或資料內容。 |
| 正式 TiDB 查驗 | 102 種 SELECT／INSERT／UPDATE／DELETE 全部只執行 EXPLAIN；5 種交易控制指令以無資料交易驗證。全部通過，沒有執行 DML、DDL 或取回私人紀錄。 |
| Migration | 28 種 CREATE／ALTER 只在獨立本機 TiDB 執行；新安裝 V001～V006、既有安裝狀態、V005 中斷重試與不覆寫初始管理員均通過。 |
| CLI | Node migration `--status`、12 張表的 `db:check`、bootstrap，以及舊 .NET 入口的全新 migration／狀態／拒絕未啟用 TLS，均驗證。 |
| 回歸與安全 | TiDB、MySQL 各 78 項測試通過、0 失敗、0 跳過；Semgrep 0 警示、0 解析錯誤；.NET build 與 actionlint 通過。 |

SQL 呼叫覆蓋檢查比對目前 JS 原始碼中的 query／execute 呼叫位置與實際測試記錄。它會阻止未被執行的新 SQL 位置通過 CI；並不代表所有參數組合、例外分支與分散式故障情境都已窮舉。

## 本次額外找到並修正

### 新安裝的多項 ALTER 相依

V002、V003、V004 原本把新增欄位與引用它的索引／外鍵／CHECK 放在同一個 ALTER。真實 TiDB 的新安裝在 V002 回 ER_KEY_COLUMN_DOES_NOT_EXITS。改成等價的單項 ALTER；既有已記錄的 migration 不會重新套用，沒有修改上線資料表，也沒有新增 V007。

### 管理員同時停用對方

TiDB 的普通 repeatable-read SELECT 可在等待鎖後仍看到較舊快照。兩個管理員同時停用對方時，原本兩個請求都成功。鎖定管理員列後，改以 SELECT ... FOR UPDATE 重讀操作者最新 role／active，已停用者的後續管理操作會遭拒絕，保留至少一名有效管理員。原有並行測試在真實 TiDB 重現失敗，修正後在 TiDB 與 MySQL 均通過。

### 舊 .NET migration 的重複實作

舊實作自行包裝 DDL transaction，不能提供它宣稱的整批回滾；也沒有沿用 Node 的 DB_SSL／CA 主機名稱驗證設定。改成兼容的 .NET 啟動入口，委派給同一個 database/migrate.js，沿用環境變數優先順序、TLS、DDL 與狀態邏輯。參數只支援 --status；憑證仍經環境變數／本地 .env 傳遞，不放命令列。這個入口現在需要 Brewfolio 原始碼與支援的 Node.js；Render 仍不需要 .NET。

之前修正的 FOR SHARE 與 MCP READ ONLY 不相容語法，也在這次完整驗證範圍內。

## 後續自動檢查

GitHub 的 Security and tests 現在包含 dependencies（npm audit）、semgrep、MySQL tests、真實 TiDB 四個 job。TiDB job 使用官方 TiUP 的簽章驗證下載 v8.5.3，在臨時目錄啟動只綁定 127.0.0.1 的測試伺服器，執行整套測試與 SQL 呼叫覆蓋檢查。舊 .NET 入口也在兩種 DB 的 CI 中測試。請把四個 job 都列為部署必要檢查。

本機已啟動獨立 TiDB 後，可執行：

```sh
AUTH_TEST_MYSQL_PORT=14400 TEST_DOTNET=1 npm run test:tidb
```

runner 固定只連 127.0.0.1、root、空密碼，不讀取正式 DB_* 設定或 .env，並先確認實際伺服器是 TiDB、外鍵啟用且 no-op 關閉。需要 Node.js 與 .NET 8 SDK；未指定 TEST_DOTNET=1 時 .NET 子測試會標示 skip。標準 npm test 沒有獨立測試 DB 時，DB 整合測試也會標示 skip，不能當成完整驗證。

本機兩種 DB 的驗證請依序執行，避免兩個 .NET build 共用同一份 obj／bin 目錄；本輪最後的依序執行均通過。GitHub 的兩種 DB job 使用各自獨立的 runner。

SQL 報告位於被 Git 忽略的 `.security/sql-audit/tidb/manifest.json` 與 `coverage.json`。只有本次稽核對正式站做 EXPLAIN；持續 CI 全部使用獨立 DB，不會連線至正式 TiDB。

## 已確認的限制

正式站 `tidb_enable_check_constraint=0`，不能把 migration 中的 CHECK 宣稱為資料庫已強制執行。評分、完成狀態、ID、數值與注水範圍由 API 驗證，相關拒絕案例均通過；本次沒有改動全域設定或正式資料庫約束。

本機單一 unistore 會執行真正的 TiDB parser、planner、DDL 與交易行為，但不等同完整 TiKV／多節點容錯壓力測試。正式站 EXPLAIN 可核對 Cloud SQL 與現有 schema，不能代替真實部署後的完整使用者驗收。

參考：[TiDB MySQL 相容性](https://docs.pingcap.com/tidb/stable/mysql-compatibility/)、[TiDB 外鍵](https://docs.pingcap.com/tidb/stable/foreign-key/)。
