# MCP 別名搜尋與驗收

2026-12-02 已在服務端接入，MCP 目前版本 0.4.0，仍為 search_brews、get_brew、compare_brews 三個唯讀工具。不需要 migration。Render 部署與正式連接驗收由使用者操作；部署後需讓 MCP client 更新工具定義，再依下方案例驗收。0.4.0 新增的注水、清單篩選與比例彙總另見 [MCP 搜尋與配方彙總](mcp-search-summary.md)。

## 查詢方式

只有每個欄位的完整輸入會拿去辨識 alias，不做整句解析；已知詞的多個名稱在同一欄位以 OR 查詢，不同欄位仍是 AND，資料列不重複計數。未知詞保留原本的部分文字搜尋與 LIKE 跳脫。`alias_mode: "literal"` 可關閉全部展開。

| 欄位 | 展開範圍與效果 |
| --- | --- |
| bean_name | 品種、國家、地區、豆款類型的名稱；只查本人豆款主檔名稱，不能憑名稱認定同款豆或合併主鍵。 |
| process / roast_level | 各自查本人豆款主檔的既有欄位；影響全部證據統計，沒有把商業焙度名稱換算成通用尺度。 |
| processes / roast_levels | 每組最多 10 個 ID 或別名，以 OR 組合；不能同時傳同類的單數欄位。回傳 resolved_terms；不同組仍是 AND。 |
| dripper_name | 濾杯、器具與品牌的名稱；以本人有效 dripper 關聯為範圍，不推論材質。 |
| dripper_material | 材質名稱；與名稱及 dripper_id 以 AND 組合。 |
| notes_query | 預設字面搜尋，不自動套用字典。 |
| notes_category | 明確啟用備註展開：sensory、drink_form、brew_method 或 auto。auto 只辨識整個詞，Honey 等多義詞會回傳候選。 |

已知較長標籤會作排除保護，例如 SWITCH 查詢不納入 MUGEN x SWITCH、一般 V60 不納入 V60 Switch、日曬不納入厭氧日曬或去果皮日曬。這是保守的文字標籤規則，不是對任意商品名稱進行語意分類；混合多個品種、型號或處理法的複雜原文可能需要更精確的 ID 或 literal 查詢。

展開後仍是原始欄位的文字部分比對，並非結構化品種、產地或飲品分類。SQL 使用參數化 LIKE、跳脫 `%`／`_`／`=`，已知詞使用兩種 DB 均驗證過的 `utf8mb4_unicode_ci` 比對，涵蓋大小寫及拉丁重音。查詢輸入的連續空白可用來辨認字典詞，但資料庫原始文字的內部空白不會自動重排；例如正常 Kalita Wave 別名不會涵蓋儲存為三個空白的 Kalita   Wave，這時需 literal 原文查詢。原始名稱不改寫。單字與備註的部分文字命中也不保證語意正確，例如否定句仍可能命中，需讀原始筆記。

## 回傳契約

- `query_executed`、`search_status`：有歧義或衝突時為 false／needs_clarification，不呼叫資料 repository，`total_matching_brews` 為 **null**，不能說成「搜尋後沒有紀錄」。原有資料庫錯誤仍回傳工具錯誤，不切換 demo。
- `applied_expansions`：列出實際套用的 input、來源 field、matched 概念 ID、target_field、terms、excluded_terms 或 derived value。查詢因歧義未執行時此陣列為空。
- `ambiguous_terms`：待釐清的欄位、輸入、原因與公開字典候選；候選不是 DB 使用者或豆款 ID，不查其他人的資料。
- `unknown_terms`：保留原文字面查詢的未知詞，action 為 literal_search。沒有假裝猜出意思。
- `literal_fields`：本次刻意按原文搜尋的欄位，包括未提供 notes_category 的備註。
- `applied_filters`：經驗證的原始參數；`effective_filters` 顯示包括複合詞派生的冷熱條件。
- `catalog_version`、`catalog_schema_version`：所用字典版本。

歧義先於 alias 匹配處理，厚度、英文中間焙度、Mocha 不能被默默選成一個概念；related_ids 不參與等價展開。感官詞即使有 field 對應，也不會自行變成評分篩選條件。

## 可直接驗收的 search_brews 參數

用不同拼寫找同類豆名，同時依真實主檔條件縮小範圍：

```json
{"bean_name":"藝妓","process":"Washed","roast_level":"淺焙","drink_type":"I"}
```

檢查 applied_expansions 包含 variety.geisha、process.washed、roast.light。用 Geisha、Gesha 或瑰夏重查，在同一資料快照和其他條件相同時，總數與統計應一致。主檔原始名稱與不同豆款 ID 仍各自保留。`bean_name: "巴拿馬藝妓"` 不會拆詞，會列為未知原文字面查詢。

搜尋奶咖的文字證據：

```json
{"notes_query":"冰奶咖","notes_category":"drink_form"}
```

實際條件為 I **且**筆記包含奶咖相關詞；結果會列出 drink.iced 與 drink_form.milk 的展開。`drink_form` 不是新增的篩選參數，也沒有專用 DB 欄位。不能宣稱找齊所有奶咖，或因未命中就認定為黑咖啡。若同時傳 drink_type=H，會回傳待釐清，不忽略衝突。要直接查某段原文則保留 notes_query 並省略 notes_category。

檢查歧義候選：

```json
{"notes_query":"Honey","notes_category":"auto"}
```

應回傳 process.honey 與 sensory.honey，query_executed=false、總數 null。若意圖是蜂蜜風味備註，改用 notes_category=sensory；若是處理法則用 process=Honey。`{"roast_level":"Light Medium Roast"}` 同樣回傳兩個候選，不把中淺與淺中合併。`{"bean_name":"Mocha"}` 不展開，需釐清；若只要搜尋這串原文，可明示 alias_mode=literal。

## 0.3.0 的驗證紀錄

本機 MySQL 與真實 TiDB v8.5.3 各 **108 項通過、0 失敗、0 跳過**，包含 .NET migration 入口及 OAuth HTTP / MCP。TiDB 的 88/88 SQL 呼叫位置有執行記錄，並實際執行 alias 的多項 OR、排除條件、UTF-8 collation、重音拼寫、空白、統計、分頁、備註與冷熱的複合條件。兩個使用者與管理員使用相同豆名時，仍只取得 OAuth 身份對應的資料；他人 ID 與特殊字元查詢均不越權。

`check:deploy` 已通過：npm audit 0 個已知漏洞；Semgrep 288 條規則、59 個檔案、0 警示、0 解析錯誤，沒有新增例外。測試只寫入專用本機 DB，沒有對正式 TiDB Cloud 讀寫。這不是公開服務或模型推理品質的效能 benchmark，也沒有代替正式 ChatGPT／Claude 部署後驗收。
