# MCP OAuth 與個人資料隔離

真實資料的 MCP 使用 Brewfolio 網站帳號。使用者在瀏覽器登入並同意授權後，MCP client 才取得 `coffee:read` 權限。搜尋、豆款摘要及計數、單筆、比較兩杯和分段注水都只讀取該帳號的資料；admin 也沒有跨帳號讀取權限。公開 demo 仍只使用虛構資料。

## 啟用

1. 先將 V006 透過 `npm run db:migrate` 套用至目標 DB，再部署新程式；遷移不建立測試帳號或改動咖啡內容。V006 新增 `oauth_clients`、`oauth_authorizations`、`oauth_grants`、`oauth_tokens`。
2. 網站環境設定 `MCP_ENABLED=true` 與正確的 `APP_ORIGIN`（例如 `https://brewfolio-2vqq.onrender.com`，不含結尾 `/`），重啟網站。正式環境仍須 `NODE_ENV=production` 與 TiDB TLS 設定。預設不開放真實資料 MCP。
3. MCP 連線網址為 `APP_ORIGIN/mcp`，選用 OAuth。client 先 discovery，再註冊或使用既有 client，經瀏覽器登入 Brewfolio、看到授權對象及返回網址，按「允許唯讀存取」後完成 Authorization Code + PKCE（S256）。
4. 網站啟動指令仍是 `npm start` 或本地 `nodemon`，不需額外啟動另一個真實資料 MCP 程序。獨立 `mcp/start.js` 只保留 `--demo`。

程式已完成本地實作與獨立測試 DB 驗證。資料庫 migration 與 Render 程式部署是分開的步驟；套用 V006 後仍需部署新版程式。ChatGPT 帳號端的實際 OAuth 安裝與工具呼叫需部署後驗收。

## 身份的唯一來源

每次 `/mcp` HTTP 請求都必須提供 OAuth Bearer access token。伺服器查驗 token 雜湊、到期時間、授權的 client、resource/audience、`coffee:read`、授權狀態、網站 Session 與使用者是否仍啟用，再建立只存在伺服器記憶體的不可變身份。以此身份建立該次請求的 repository，不在共用物件上切換 owner。

- 不接受工具參數中的 `user_id`、`owner_id`；三個工具的 schema 均使用 strict 驗證，也沒有「切換使用者」工具。
- 不使用 client_id 當成 user_id。同一 OAuth client 為 Alice、Bob 取得兩組授權時，查詢範圍仍各自獨立。
- HTTP 的 X-User-Id、X-Owner-Id 或 JSON 中偽造的身份物件不會決定查詢範圍。
- 舊的 `MCP_HTTP_TOKEN` 不再有存取效力；`createHttpApp` 拒絕共用 token 設定。缺少 OAuth 的真實資料啟動方式與真實資料 stdio 都會直接拒絕。
- API 資料庫密碼不是 MCP access token。AI 不會接收到資料庫連線資訊，也不能指定任意 SQL。

## 查詢限制

所有實際資料查詢均為參數化、固定的 SELECT，並使用一致性快照交易。伺服器種類由 SELECT VERSION() 偵測，按 pool 快取，不由工具參數指定。MySQL 額外使用資料庫的 READ ONLY 交易；TiDB 不支援該選項，使用其支援的 START TRANSACTION WITH CONSISTENT SNAPSHOT，唯讀性來自固定 SELECT 與可選的 SELECT-only DB 帳號。不開啟 TiDB 的 no-op 模式，也不因一般 SQL／連線失敗而改成沒有交易的查詢。

- 搜尋與總數：固定加入 `brews.owner_id = 已驗證的使用者`，再套用豆款、日期、分頁等條件。
- 豆款主檔與摘要：限制 `myBeans.owner_id`，join brews 時要求擁有者相同，含沒有紀錄的豆款、平均與星標計數。
- 單筆與來源：紀錄 ID 與 owner_id 同時符合才回傳；不把他人的豆款或來源紀錄資訊帶入。即使 DB 有不正確的跨擁有者關聯，也不透過 join 洩漏主檔名稱或來源 ID。
- 注水：不只依 brew_id 查詢，而是 join 回 brews 再檢查 owner_id。
- 濾杯：回傳主檔與搜尋 ID／名稱／材質時都要求 drippers.owner_id 與 brews.owner_id 一致；錯誤的跨帳號關聯只回 null，不能透過篩選或摘要洩漏他人的濾杯。濾杯條件套用至紀錄總數、分頁與全部豆款證據統計。
- 比較兩杯：兩次讀取均使用同一個已驗證身份；任一筆不屬於該帳號即回 NOT_FOUND，不回傳半份比較。不存在與不屬於本人使用相同錯誤。
- DATETIME 仍使用資料庫原始日曆文字，沒有偷偷轉換成 UTC 或推論研磨方向等資料意義。

可選擇設定 `MCP_DB_USER` / `MCP_DB_PASSWORD`，讓紀錄查詢另使用只具 SELECT 權限的 DB 帳號。OAuth 的授權與 token metadata 仍透過網站 DB 帳號寫入；省略時共用網站 pool。

## OAuth 端點與生命週期

| 端點 | 用途 |
| --- | --- |
| `/.well-known/oauth-protected-resource/mcp` | Protected Resource Metadata，含精確 MCP resource 與授權伺服器。 |
| `/.well-known/oauth-authorization-server` | OAuth discovery，公布端點、S256 與 coffee:read。 |
| `/register` | 限流的動態 client 註冊；支援 public PKCE 與 client_secret_post，redirect URI 須 HTTPS 或 loopback HTTP。 |
| `/authorize` | GET；驗證 client/redirect/resource/scope/PKCE，需網站本人登入。 |
| `/oauth/consent` | 本人確認或取消。請求綁定 Session、CSRF token 與使用者；另一帳號不能接手。 |
| `/token` | 授權碼交換或 refresh；檢查 resource、client、精確 redirect_uri 與 PKCE。 |
| `/revoke` | client 撤銷自己的 OAuth 授權。 |
| `/mcp` | OAuth 保護的 stateless Streamable HTTP。缺 token 回 401 及 discovery challenge。 |
| `/api/auth/mcp/revoke-all` | 已登入網站使用者以 CSRF 保護的 POST 撤銷自己的全部授權；不接受 owner_id。 |

授權碼有效 5 分鐘且單次使用；待同意請求有效 10 分鐘。Access token 最多 15 分鐘。Refresh token 每次輪替，舊 token 重放會撤銷整個授權。Client secret、授權碼、待同意識別碼與 access/refresh token 在 DB 中只保存雜湊，不保留明文。OAuth 僅提供 Authorization Code + PKCE，不支援 client_credentials 或密碼交換。

授權不能超過建立它的網站 Session 有效期。使用者登出該 Session、改密碼或被停用時，Session 刪除會透過外鍵一併撤銷對應授權、授權碼及 token；即使重新啟用帳號，舊 token 也不會復活。過期 Session 仍每次檢查到期時間，不必等清理才失效。登入後「變更密碼」頁也可按「撤銷我的所有 MCP 授權」，之後需重新同意。

回傳路徑只允許同站 `/authorize`，避免登入後 open redirect。授權頁不載入外部腳本、圖片或字型，使用 no-store、frame 防護及 CSP；client 名稱、使用者名稱、返回網址與 hidden 欄位均做 HTML 跳脫。授權表單頁的 Referrer-Policy 為 same-origin，保留同站 POST 的 Origin 驗證，對外不傳送 Referer；其他授權導向回應仍使用 no-referrer。不能把表單頁改成 no-referrer，否則瀏覽器可能送出 Origin: null，被來源檢查拒絕。授權頁的外部 callback 只使用先前已通過註冊清單驗證的 redirect_uri。

網站的 Session API 與 CSRF 規則沒有因 MCP 而放寬。OAuth token/registration discovery 使用 SDK 的 OAuth CORS；`/mcp` 額外允許的瀏覽器來源須明確放在 `MCP_ALLOWED_ORIGINS`，server-to-server client 不需 Origin。

## 驗證與限制

設定獨立本機 `AUTH_TEST_MYSQL_SOCKET` 或 `AUTH_TEST_MYSQL_PORT` 後執行 `npm run check:deploy`。`tests/mcp-oauth.integration.test.js` 會從網站註冊、登入、OAuth client 註冊、授權頁、code/PKCE/token 到 MCP client 呼叫完整驗證：

- Alice/Bob 使用相同 client、不同 OAuth token 並行查詢，只看到各自的紀錄、注水、摘要與計數；admin 也只能看自己。
- 他人 ID、任意 user_id/owner_id、假身份 header、比較混合兩人紀錄、跨擁有者 join、NULL owner 均不會洩漏資料。
- 錯 resource、scope、PKCE、redirect_uri、client、共用 token、過期與取消授權均遭拒絕。
- Refresh 輪替/重放、撤銷、登出、改密碼、停用及重新啟用不會保留舊權限。

完整測試已分別在 MySQL 與真實 TiDB v8.5.3 執行，各 81 項通過、0 失敗、0 跳過（含濾杯資訊與搜尋）；Semgrep 0 警示、0 解析錯誤。所有 API 與 SQL 呼叫覆蓋、CLI、正式站唯讀計畫查驗及限制見 [TiDB 全面檢查](tidb-compatibility.md)。另以 `npm run mcp:check` 確認虛構資料的 stdio 示範正常。

自動測試使用可丟棄的本機 DB，不接觸正式 TiDB 或使用者的真實帳密。本機瀏覽器已核對從登入返回授權頁、授權對象與唯讀說明，以及 Tab / Shift–Tab 焦點。窄螢幕與完整無障礙驗收尚未執行。

部署後必須驗收：

- 從 ChatGPT 連接正式 `/mcp`，經網站登入、明確同意後才能使用工具，HTTPS Cookie 仍有 Secure / HttpOnly / SameSite。
- 兩個不同網站帳號分別連接，搜尋、單筆、比較及注水只能看到自己的資料；混合他人的紀錄應拒絕。
- 登出、改密碼或撤銷授權後，舊連線不能繼續取得資料；必須重新授權。

定期清理過期 Session 可透過外鍵清掉失效授權；OAuth client metadata 可依維運策略清理。

協定依據：[MCP Authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)。實作使用專案現有的官方 TypeScript SDK 1.x OAuth router 與 Bearer 驗證 middleware；沒有自行接受未驗證 JWT、信任 email 相同或以共用 token 模擬使用者身份。
