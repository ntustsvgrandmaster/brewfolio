# 登入、Session 與個人資料權限

網站採用資料庫儲存的伺服器端 Session，支援不綁 email 的公開註冊。註冊頁填入帳號、顯示名稱、密碼及確認密碼，成功後直接登入；公開註冊一律建立 user，不會取得 admin 或認領舊資料。管理員也可以建立家人帳號，所有使用者（包含管理員）只能透過咖啡 API 查詢、建立、更新或刪除自己的資料。管理員另外可以列出帳號、建立 user/admin、停用其他帳號、重設其他人的密碼。不能停用自己；兩位管理員同時停用彼此也會保留至少一位有效管理員。帳號採停用，保留歷史咖啡資料，不提供刪除帳號 API。

## 資料庫變更

V005 新增 `users`、`sessions`、`auth_login_attempts`，並在 `myBeans`、`drippers`、`brews` 加上 `owner_id`、索引與使用者外鍵。`pours` 不重複儲存 owner，所有存取都先驗證父層沖煮紀錄。新資料的 owner 由 Session 決定，忽略瀏覽器傳入的 owner 或角色。

豆款、濾杯、來源沖煮也必須屬於目前使用者，不能把別人的 ID 串進自己的紀錄。來源同步只更新相同擁有者的衍生紀錄。查詢或修改他人的 ID 回傳 404；選用他人的關聯 ID 回傳 400，不洩漏其內容。

遷移先保留舊資料的 `owner_id=NULL`，此時任何帳號都看不到未認領資料。首次初始化會在同一資料交易中建立第一位管理員並認領全部 NULL owner 的豆款、濾杯及沖煮。保留原 ID、配方、注水與關聯。users 的 id=1 預留列在初始化前為停用狀態，密碼值為不可登入的 `!`。初始化不是公開 HTTP 功能，也不能重跑來覆寫管理員。

## 套用到既有資料庫

1. 先備份資料庫，暫停舊版服務的寫入，並保留可還原的舊版程式。不要讓沒有擁有者限制的舊版網站繼續對外服務。
2. 以目標資料庫的環境變數執行 `npm run db:migrate -- --status`。這個命令只讀取待套用版本，不建立或修改資料表。
3. 確認目標與版本後執行 `npm run db:migrate`。此命令使用 mysql2，沿用網站的 TLS 憑證與主機名稱驗證；不需 .NET。
4. 執行 `npm run auth:bootstrap`，依終端機提示輸入管理員帳號、顯示名稱與兩次密碼（輸入時不顯示）。預設會認領舊資料。若使用非互動環境，才需暫時設定以下環境變數：`BOOTSTRAP_ADMIN_USERNAME`（3～64 個小寫英數字、底線、點或連字號，第一字須為英數字）、`BOOTSTRAP_ADMIN_NAME`、`BOOTSTRAP_ADMIN_PASSWORD`（12～128 字元）、`BOOTSTRAP_CLAIM_LEGACY=true`。
5. 非互動環境設定完成後執行 `npm run auth:bootstrap`。若設定過初始化密碼，完成後立即移除，其他初始化變數也可以移除。`__bootstrap__` 是停用的預留列，不能以 `!` 或密碼雜湊登入；此指令會換成你設定的可登入帳號。不要先用公開註冊建立同名管理員帳號。
6. 啟動新版服務，登入後確認原有紀錄可見，透過「家庭帳號」建立家人帳號。

MySQL/TiDB 的 DDL 會隱含提交。V005 已將新增欄位、索引及外鍵分成獨立指令，避開 TiDB 驗證相依欄位的差異。若先前中斷，Node.js 遷移器會檢查已存在的 V005 欄位、索引及外鍵，定義相符才跳過；不覆寫已初始化的管理員。不相符時停止，先檢查結構與備份再重試。只有整個版本成功後才寫入 schema_migrations。不要在 Render 的 Build 或 Start Command 自動初始化帳號或執行遷移。

本地直接執行 `nodemon` 也會載入專案 `.env`，但 shell 或平台上已存在的變數優先。網站程式在哪裡執行與資料庫在哪裡是兩件事：連線到哪裡由 DB_HOST / DB_PORT / DB_NAME 決定；遷移指令會印出不含密碼的目標位置。

## Render 環境設定

| 變數 | 用途 |
| --- | --- |
| PUBLIC_REGISTRATION | 預設 `true`，設 `false` 可關閉公開註冊，前端也隱藏註冊按鈕。 |
| NODE_ENV | 正式環境設 `production`。 |
| APP_ORIGIN | 網站的完整 HTTPS origin，例如 `https://你的服務.onrender.com`，不含路徑或結尾 `/`。正式環境缺少時拒絕啟動。 |
| DB_HOST / DB_PORT / DB_USER / DB_PASSWORD / DB_NAME | 資料庫連線變數。資料庫帳號與網站使用者為不同概念，家人不需資料庫登入權限。 |
| DB_SSL | TiDB Cloud 必須為 `true`。 |
| DB_SSL_CA | 可省略以使用 Node.js 受信任 CA；若指定則必須是執行主機上存在的憑證檔。 |
| SESSION_TTL_HOURS | Session 的絕對有效期限，預設 168 小時，允許 1～720 小時。 |
| SESSION_COOKIE_SECURE | 本機 HTTPS 測試可設 `true`；production 一律啟用 Secure，不接受關閉。 |

正式環境 Cookie 名稱是 `__Host-coffee_session`，包含 `HttpOnly; Secure; SameSite=Lax; Path=/`，不設定 Domain。本機 HTTP 開發使用 `coffee_session`，省略 Secure；不要把本機開發模式用於正式服務。Render 反向代理設為信任一層，APP_ORIGIN 用於寫入操作的 Origin 檢查。

## Session 與密碼行為

- 使用 32-byte 隨機 Session token。資料庫只存 SHA-256 雜湊，Cookie 不包含使用者 ID、角色或密碼。
- 登入會建立新 Session 並撤銷該瀏覽器原本的 Session；多裝置可分別登入。每次請求都檢查有效期限及使用者啟用狀態。
- 登出刪除目前 Session；自己變更密碼、管理員重設密碼或停用帳號會撤銷該使用者的全部 Session。有效 Session 存在資料庫，網站重啟仍然有效。
- 密碼使用 Node.js scrypt（N=32768、r=8、p=1）與每組密碼獨立隨機 salt，不保存明文。忘記密碼由管理員重設，不提供公開重設連結。
- 修改密碼須提供正確的目前密碼、不同的新密碼及相同的確認密碼；缺少或不一致時不更改密碼、不撤銷登入。
- 註冊每個 IP、修改密碼每個帳號各有 15 分鐘 10 次上限；每個帳號與來源 IP 的登入嘗試各有 15 分鐘、20 次上限，儲存於資料庫以跨重啟與多服務實例生效。超出時回傳 429。
- 所有已登入的寫入 API 必須帶 `X-CSRF-Token`（從 `/api/auth/me` 或登入回應取得）；另檢查 Origin 與 Sec-Fetch-Site。登入及公開註冊需要 JSON 與 `X-Requested-With: coffee`。前端自動處理，token 只保存在記憶體。
- API 回應使用 `Cache-Control: no-store`。不啟用跨站 CORS，不將 Session token 放在網址或 localStorage。
- 過期 Session 與過期登入限制紀錄不再有效；可由資料庫維護流程定期刪除 `expires_at <= UTC_TIMESTAMP()` 的 sessions 與 `resets_at <= UTC_TIMESTAMP()` 的 auth_login_attempts。這些時間均以 UTC 記錄與比較。

## 驗證

`npm test` 執行一般測試；`tests/auth.integration.test.js` 需要 `AUTH_TEST_MYSQL_SOCKET` 指向 `/private/tmp/coffee-auth-mysql-*/mysql.sock` 格式的獨立本機測試資料庫。此測試不使用 `.env` 或雲端設定，會建立並刪除隨機名稱的測試資料庫，涵蓋遷移、舊資料認領、登入錯誤、跨使用者 CRUD、關聯越權、CSRF、Session 輪替/過期/撤銷、Cookie 屬性、管理員及登入限制。

必須驗收：管理員能看到原有紀錄；新家庭成員登入後清單為空、可保存自己的資料；用他人的紀錄 ID 呼叫 API 得到 404；登出後重新載入不再顯示私人紀錄。桌面與手機版登入、Tab 焦點、管理員頁面、登入與登出已以暫存資料核對。正式 Render HTTPS Cookie、實際 TiDB V005 套用與家庭帳號仍須在部署時驗收。

真實 MCP 已整合網站帳號的 OAuth 與 owner_id 隔離。需 V006 及 `MCP_ENABLED=true` 才啟用；詳見 [MCP OAuth](mcp-oauth.md)。OAuth 授權綁定建立它的網站 Session，登出、改密碼或停用會使相關 token 失效。
