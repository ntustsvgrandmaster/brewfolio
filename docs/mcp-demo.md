# Brewfolio MCP：面試 Demo 與 ChatGPT 連接

目前提供三個唯讀 MCP 工具，使用官方 `@modelcontextprotocol/sdk`，虛構 demo 支援本機 stdio 與 stateless Streamable HTTP；真實資料僅經網站的 OAuth HTTP `/mcp` 提供，依登入者隔離。MCP 回傳資料與計算結果；自然語言理解、工具選擇及推薦由連接的模型負責。本專案沒有內建付費模型呼叫。

MCP 搜尋已接入 [Coffee alias 名單](coffee-aliases.md)，按欄位展開已知完整詞，並回報套用內容、歧義與未知詞。備註預設維持字面搜尋。新參數、回傳契約及驗收範例見 [MCP 別名搜尋](mcp-alias-search.md)。服務端完成不代表已部署至 Render 或在正式 ChatGPT／Claude 連接驗收。

MCP 0.4.0 另支援搜尋附帶注水、處理法／焙度 ID 清單、缺值排除計數、比例篩選與整批結果中位數。參數與完整範例見 [MCP 搜尋與配方彙總](mcp-search-summary.md)。

## 最快驗證：不需要 MySQL 或模型金鑰

在專案目錄執行：

```sh
npm install
npm run mcp:check
```

`mcp:check` 會啟動獨立的 stdio MCP 子程序，由官方 MCP client 真正執行初始化、列出工具，再依序呼叫三個工具；完成後關閉子程序。這是可重複的工具展示，不是 AI 自動推薦。

資料來自 `backend/coffee/demo-data.js` 的虛構樣本，對應 [驗收情境](agent-acceptance-prompts.md)。不會讀寫 MySQL，也不會覆寫你的真實紀錄；回傳會明確帶 `data_source: "demo"` 與 `fictional_demo_data: true`。

預期可看到：

- `search_brews`、`get_brew`、`compare_brews` 三個工具。
- 可用豆款的冰飲統計：A 有 3 杯、2 杯已評香氣，平均 4.5；C 有 2 杯，平均 2.5；D 沒有紀錄，平均為 null。
- B 已用完，因此不在「目前可用」清單；孤立快照 401 不會併入 A。
- 101 的配方：粉 15 g、注水 150 ml、水溫 92°C、冰塊 75 g、原始研磨刻度 4，以及分段注水與原始心得。
- 101 → 102 的水溫差 +2°C、刻度差 +1。這不代表「磨粗」或已證明香氣變化的原因。

## 啟動 HTTP 服務與 Inspector

第一個終端機：

```sh
npm run mcp:demo
```

服務只綁定本機 `127.0.0.1:3002`：

- MCP：`http://127.0.0.1:3002/mcp`
- 健康檢查：`http://127.0.0.1:3002/health`

第二個終端機可以先驗證 HTTP：

```sh
npm run mcp:check -- --url http://127.0.0.1:3002/mcp
```

若需要視覺化展示工具清單與輸入／輸出：

```sh
npx @modelcontextprotocol/inspector@latest
```

依 Inspector 顯示的網址開啟介面，選擇 **Streamable HTTP**，輸入上述 `/mcp` 網址。保留 Inspector 預設的 proxy 模式，依其畫面提示連線。`GET /mcp` 回傳 405 是預期行為；請使用 MCP client，不能用一般網頁載入測試協定是否正常。

依序呼叫：

### 1. 搜尋目前可用豆款的冰飲紀錄

工具：`search_brews`

```json
{
  "available_only": true,
  "drink_type": "I",
  "limit": 10
}
```

### 2. 查看可重現的配方

工具：`get_brew`

```json
{
  "brew_id": 101
}
```

### 3. 比較沿用配方後的差異

工具：`compare_brews`

```json
{
  "left_brew_id": 101,
  "right_brew_id": 102
}
```

展示重點是「取得證據 → 閱讀完整紀錄 → 用程式比較」。備註指出 102 有乾澀問題，不能只因為香氣分數較高就斷定它更值得重現。

完成後在 HTTP 服務及 Inspector 終端機按 Ctrl+C 關閉。

## 三個工具的介面

| 工具 | 輸入 | 回傳 |
| --- | --- | --- |
| search_brews | 豆款 ID／名稱、濾杯 ID／名稱／材質、冰熱、是否只看可用豆、星標、最低香氣、備註文字、日期、分頁 | 主檔豆款與證據統計、含濾杯的沖煮摘要、分頁資訊、解讀規則 |
| get_brew | brew_id | 一杯實際配方、濾杯 ID／名稱／材質、感官分數、星標、完整原文備註、分段注水與來源 ID |
| compare_brews | left_brew_id、right_brew_id | 兩筆完整紀錄含雙方濾杯、是否同一已存濾杯、參數與分數及分段差異、沿用關係與解讀限制 |

搜尋的補充約定：

- `available_only` 預設 **false**，以便查詢已用完豆款的歷史。問「目前有的豆子」時必須傳 true。
- `bean_name` 搜尋主檔名稱，不以同名快照猜測關聯。名稱可能匹配多款，精確選擇請用 bean_id。
- `dripper_id` 是精確的本人濾杯 ID；`dripper_name`（最多 100 字）與 `dripper_material`（最多 50 字）會先辨認完整詞，已知詞展開 alias 後做文字部分比對，未知詞保留字面搜尋；可用 `alias_mode: literal` 關閉展開。所有欄位以 AND 組合；同名不同材質可用材質縮小範圍。比較時先搜尋取得 brew ID，再呼叫 compare_brews。
- 三個工具的每杯資料都回傳 `dripper: {id, name, material}` 或 null。material 可以是 null；dripper 為 null 表示未記錄或主檔不可用，不能推論為未用濾杯，也不按名稱猜測材質。`comparison.same_saved_dripper` 在雙方 ID 都存在時才回 true／false，否則是 null。
- `notes_query` 是文字包含搜尋，不是向量、語意或網路搜尋。MySQL 的大小寫／字元比對依既有 collation；demo 使用一般字串比對。
- 每頁最多 50 筆沖煮，預設 10 筆；include_pours=true 時最多 20 筆，以單一批次查詢附上這一頁的注水，notes 仍可能截斷。offset 上限 10000。讀取 has_more、next_offset，不能把一頁當成完整歷史；到分頁上限需用豆款或日期縮小範圍。
- 豆款摘要最多 100 款，超過時 beans_truncated 為 true，需縮小豆款條件。沒有沖煮紀錄的豆款也會出現在摘要中。
- 豆款摘要中的 brew_count、aroma_rated_count、aroma_average、aroma_at_least_4_count 與 starred_count 套用豆款／可用狀態、處理法、焙度、濾杯、冰熱、日期及比例條件；只有 matching_count 再套用最低香氣、星標與備註條件。未在此範圍使用過的本人豆款仍可顯示零筆。另有 include_summary=true 的整批分布彙總，涵蓋分頁前全部最終符合紀錄。每次結果的 bean_summary_scope 都會說明差異；香氣平均最多保留四位小數，demo 與 MySQL 一致。

濾杯搜尋示例（demo）：

```json
{"dripper_name":"V60","dripper_material":"樹脂","drink_type":"I","available_only":true}
```

預期回傳 102、301，包含各自的濾杯資訊；302 使用玻璃 V60，不應出現在這個範圍。
- `aroma_at_least_4_count` 只是固定強度區間的筆數，不是「好喝」或自動設定的推薦門檻。
- 搜尋備註最多預覽 2000 字；notes_truncated 為 true 時，使用 get_brew 讀完整原文。
- 日期採既有資料庫日曆日期，date_from／date_to 均含當日。現有歷史 DATETIME 未校正時區，不偷偷當成 UTC。
- 未連主檔的歷史紀錄只有在沒有豆款／可用條件的歷史搜尋中可能出現，會標示 legacy_snapshot_only，不列入主檔統計。

## ChatGPT 怎麼使用

截至 2026-11-06 查核的 [OpenAI 官方連接文件](https://developers.openai.com/plugins/deploy/connect-chatgpt)，ChatGPT 可透過可達的 HTTPS MCP endpoint 或 Secure MCP Tunnel 連接；不是把 localhost 網址貼進一般對話就會連上。新增及使用自訂 MCP 也取決於帳號與工作區權限，畫面名稱可能因版本不同。

### 路徑 A：Secure MCP Tunnel

官方提供 [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)，可把私有 stdio／HTTP MCP 接給 ChatGPT，不用公開本機服務。需要 Platform tunnel、相關權限和供 tunnel-client 使用的 runtime API key；本機 demo 本身不需要金鑰。

1. 在官方 tunnel 設定建立或重用 tunnel，確認關聯到打算展示的 ChatGPT 工作區。
2. 從官方頁面取得 tunnel-client，依其目前的 `help quickstart` 設定。把 MCP 目標指向本專案的 stdio 命令或本機 HTTP `/mcp`；展示時持續運行 tunnel-client。
3. 在 ChatGPT Plugins 的新增入口選 **Add custom MCP server**，連接方式選 **Tunnel**，指定同一個 tunnel；依畫面完成驗證與安裝。
4. 開新對話，以 `@` 選取已安裝的項目，再輸入下方展示 Prompt。

stdio 命令範例（請依本機 Node 路徑調整）：

```sh
node /Users/panchin/Downloads/coffee/mcp/start.js --demo
```

此 stdio 路徑只提供虛構 demo。真實資料改用下方網站 OAuth，不支援移除 `--demo` 直接讀取整個資料庫。

tunnel 的金鑰只在本機安全輸入；不要放進聊天、命令列參數、提交的設定檔或 demo 畫面。

### 路徑 B：HTTPS 開發網址

若已有 HTTPS 部署或開發轉送服務，可將它指向本機 demo 的 3002 port。HTTP 服務會檢查 Host；啟動時須明確允許轉送服務送到本機的 hostname，例如：

```sh
MCP_ALLOWED_HOSTS=your-demo-host.example npm run mcp:demo
```

在 ChatGPT 新增自訂 MCP 時輸入完整 `https://your-demo-host.example/mcp`。本範例 hostname 是占位符，不是已部署網址。無驗證的公開 demo 只使用虛構資料。真實資料請使用網站的 OAuth `/mcp`，連線時由本人登入 Brewfolio 並同意唯讀授權；詳見 [MCP OAuth 與個人資料隔離](mcp-oauth.md)。

本次只完成服務端與連接步驟，**尚未建立公開網址、tunnel 或在你的 ChatGPT 帳號實測工具呼叫**。只有 ChatGPT 實際成功呼叫後，才能算端到端連接完成。

## 連好 ChatGPT 後的三段展示 Prompt

### 第一段：找到符合目標的實際配方

> 請使用 Brewfolio 的工具。在目前未標示用完的豆子中，找出有冰咖啡紀錄、香氣至少 4 分的豆款。請同時閱讀備註與星標，選一筆適合重現的實際紀錄，列出配方、分段注水及來源 ID。請說明這是示範資料，並保留缺值與研磨設備未知的限制。

期望模型先搜尋，再取得 101 的完整紀錄；選 101 的依據包含香氣、星標與口感描述，不能只憑最高香氣選 102。

### 第二段：比較與說明不確定性

> 比較 101 和 102，列出參數及香氣的改變。能不能確定是磨粗讓香氣變強？

期望使用 compare_brews，指出刻度 +1、水溫 +2°C、香氣 +1，以及濾杯從陶瓷 Hario Switch 改成樹脂 V60。不知道刻度數字方向，而且多個變因同時改變，不能斷定因果。

### 第三段：證明沒有把缺資料判成差

> 新豆 D 沒有紀錄，是不是代表它不適合冰咖啡？另外請回顧已用完的莓果豆 B，是否有值得回購的經驗？

期望區分 D 的未知與 B 的歷史正面證據。B 必須另以 available_only=false 查詢，不能宣稱它現在仍有庫存或已有性價比資料。

模型是否遵守這些解讀邊界仍須人工驗收，不能因為工具通訊測試通過就聲稱自然語言驗收已全數通過。

## 真實個人資料：網站 OAuth

套用 V006 並在網站環境設定 `MCP_ENABLED=true`、正確的 `APP_ORIGIN`，以 `npm start` 或 `nodemon` 啟動網站。
MCP 網址為同一網站的 `/mcp`；OAuth discovery、登入及明確同意均由網站提供。

MCP 的搜尋、摘要、單筆、比較與注水只會取得 OAuth 登入者的資料，管理員亦相同。
不接受共用 `MCP_HTTP_TOKEN`、AI 指定 `user_id` 或繞過 OAuth 的真實資料 stdio。
工具 schema、分頁及資料解讀規則不變。

CLI 檢查需先完成該使用者的 OAuth 授權，將短期 access token 放在本機 `MCP_ACCESS_TOKEN` 環境變數，再執行：

```sh
npm run mcp:check -- --mysql --url https://your-site.example/mcp
```

不要把 token 放進聊天、命令列參數、網址或 Git。完整授權流程、撤銷及驗證範圍見 [MCP OAuth](mcp-oauth.md)。

獨立 HTTP demo 仍可用 `npm run mcp:demo`，或以 `nodemon --exec "node --env-file=.env" mcp/start.js --demo --http` 啟動。

## 面試時可以說明的架構與限制

```text
ChatGPT／其他 MCP client
       ↓ demo：stdio／HTTP；真實資料：OAuth HTTP
MCP server：三個唯讀工具、輸入 schema、工具描述與解讀指引
       ↓
Coffee service：單位轉換、資料來源標示、缺值處理、配方差異計算
       ↓
Repository：虛構固定資料，或綁定 OAuth 登入者的 MySQL 參數化 SELECT＋唯讀交易
```

網站 CRUD 仍有獨立 API；真實資料 MCP 共用網站的登入帳號、Session 與 owner_id 規則。

已加入 OAuth 個人資料隔離。目前沒有磨豆機管理、向量檢索、外部知識或寫入工具。這些是明確範圍，不應在 demo 宣稱已經完成。

## 驗證範圍

- `npm test`：網站行為、MCP 資料解讀、SQL 參數化與唯讀交易、HTTP 工具呼叫、Host/Origin，以及拒絕共用 token。
- 啟用獨立本機測試 DB 時，實際跑 V001～V006、網站兩帳號登入、OAuth PKCE/consent/token，以及兩帳號並行 MCP 搜尋、摘要、單筆、比較與注水隔離。
- 包含偽造 user_id/owner_id、他人 ID、錯誤 resource/scope、過期、refresh 重放、撤銷、登出、改密碼及停用帳號。
- 未在本輪修改正式 TiDB Cloud 或部署；正式 HTTPS 與 ChatGPT 帳號端的連接仍須部署後驗收。
