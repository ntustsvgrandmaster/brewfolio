# 使用者紀錄編號

`brews.id` 是全域 primary key。API URL、`source_brew_id`、注水外鍵、編輯與刪除仍使用它，既有連結不變。

`brews.display_number` 是畫面上的「編號 #N」，每個帳號獨立從 1 開始。建立後不受日期修改、排序、篩選或分頁影響；刪除不重用、不補洞。新增交易若失敗，紀錄與帳號計數器一起回滾。計數器以同帳號的 `users` 列鎖序列化，不靠有競爭條件的 `MAX(...) + 1` 配號。唯一索引限制 `(owner_id, display_number)`。

API 列表／詳情／新增與編輯回傳 `display_number`；詳情另回傳 `source_display_number`。這些都是伺服器管理的欄位，不能由客戶端指定。再煮一杯仍以內部來源 ID 建立關聯，新杯取得新的個人編號。

MCP 同時回傳 `id` 與 `display_number`；使用者說「#3」時，先呼叫 `search_brews({"display_number":3})`，再用結果的 `id` 呼叫 `get_brew` 或 `compare_brews`。不可直接把個人編號當成 `brew_id`。不同 OAuth 帳號的 #3 各自只會解析到自己的紀錄。MCP 與網頁顯示同一個編號。

## V007 遷移與部署順序

1. 暫停所有會寫入這個 DB 的網站／程序；保留現有 DB 備份。V007 會補寫既有紀錄的編號，不能與舊版網站並行新增。
2. 在專案根目錄確認目標：`npm run db:migrate -- --status`。請檢查印出的 `Target`；這些指令使用環境變數或 `.env` 指定的 DB，不是臨時測試 DB。
3. 執行 `npm run db:migrate`，再執行 `npm run db:migrate -- --status`，確認 `Pending: none`。
4. 執行 `npm run db:check`。除了讀取資料表，也會檢查是否有未配號紀錄及計數器落後；只輸出統計，不輸出私人紀錄。
5. 啟動新版網站，檢查自己的列表與沿用提示。不要在遷移前啟動新版：新增遇到缺少配號欄位時會回 503，不退回全域 ID。

V007 依每位擁有者的原始 `id` 升冪補為 #1、#2…，不是按可編輯的沖煮日期重排。未認領的舊資料先預留在初始管理員 1 的序列中，與 bootstrap-admin 的認領規則一致。

MySQL／TiDB 的 DDL 可能部分完成。V007 支援驗證既有欄位／唯一索引後繼續，已補好的非空編號不覆寫，計數器只往上校準。遇到 `MIGRATION_SCHEMA_MISMATCH` 請先檢查結構差異，不要手動把 migration 標成已完成。重跑時仍需停寫。

`display_number` 保留 nullable 以支援舊資料的分階段補號；正常 API 新增一定會配號。匯入或直接 SQL 寫入若省略這欄，會被 `db:check` 判定資料不完整。計數器的 INT 上限耗盡時拒絕新增，不回繞或重用。

## 本地 MySQL 整合測試

以下只連 `127.0.0.1:3306`，使用 root 空密碼，建立並清除隨機名稱的測試 DB；不讀 `.env` 的正式連線，也不操作原有 `coffee` DB。若測試 MySQL 在別的埠，替換數字。無需事先手工匯入 schema 或資料。

```sh
(
  unset AUTH_TEST_MYSQL_SOCKET
  export AUTH_TEST_MYSQL_PORT=3306
  export TEST_DOTNET=1
  npm test
)
```

專用案例：`AUTH_TEST_MYSQL_PORT=3306 node --test tests/brew-numbers.integration.test.js`。

涵蓋新安裝、舊資料補號、V007 中斷重跑、未遷移時拒絕新增、同帳號並行配號、不同帳號獨立序列、偽造編號、唯一限制、跨帳號讀取、刪除後不重用、編輯保號、來源編號、注水寫入失敗回滾，以及真實 OAuth MCP 顯示編號解析。

## 真實 TiDB 測試

已啟動獨立本機 TiDB 後（例如 14400；要求真實 TiDB、pessimistic、foreign keys ON、no-op OFF）：

```sh
(
  unset AUTH_TEST_MYSQL_SOCKET
  export AUTH_TEST_MYSQL_PORT=14400
  export TEST_DOTNET=1
  npm run test:tidb
)
```

若沒有 TiDB，可以先在自己的終端機啟動 Docker Desktop，再啟動一次性實例（Apple Silicon 以 amd64 模擬執行）：

```sh
docker run --rm -d --name brewfolio-tidb-test --platform linux/amd64 \
  -p 127.0.0.1:14400:4000 pingcap/tidb:v8.5.3 \
  --store=unistore --path=/tmp/tidb-data --temp-dir=/tmp/tidb-tmp \
  --host=0.0.0.0 -P 4000 --status-host=0.0.0.0 --status=10080 --metrics-interval=0
```

`test:tidb` 會最多等待 60 秒，並重試 `ECONNREFUSED`、握手中斷等暫時連線錯誤；認證、SQL 或引擎能力錯誤不重試。Docker 回傳容器 ID 不代表 TiDB 已就緒。

等服務啟動後執行上方 `test:tidb`，完成後可用 `docker stop brewfolio-tidb-test` 清除。這是與 CI 相同的真實單節點 unistore 測試方式，不等同正式多節點 TiKV 容錯驗證。映像下載或 Docker 啟動失敗不代表測試通過。

啟動方式與 GitHub CI 見 `docs/tidb-compatibility.md` 及 `.github/workflows/security.yml`。不可用 TiDB Cloud 正式資料庫跑測試，也不可用 MySQL 或模擬版本取代 TiDB 通過結果。CI 的四個 job 都須通過後才部署。
