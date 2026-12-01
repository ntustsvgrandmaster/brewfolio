# Coffee domain alias 名單

版本：2026-12-02，schema version 3。資料檔：[aliases.json](../backend/coffee/aliases.json)。目前整理 **124 個概念、415 個單概念 alias、1 個複合 alias、14 個類別**，提供中英文、常見異體字及少量日文名稱對照。[詞彙辨識模組](../backend/coffee/alias-catalog.js)已接入 MCP 搜尋規劃；網站 CRUD 與原始儲存名稱沿用原有行為。使用參數、實際查詢語意及驗收方式見 [MCP 別名搜尋](mcp-alias-search.md)。

## 目標與範圍

[檢索討論](https://chatgpt.com/s/t_6b0eba4cddbc81918d624b837c6b52e8) 的實例是 `bean_name: 藝妓` 無結果，改成 `藝伎` 才找到紀錄。應讓已知的名稱差異在同一次查詢中涵蓋，而不要求 Agent 逐個猜字；不能因此將不同莊園、批次、豆款或器具合併成同一實體。

這次補充依據使用者提供的 Brewfolio 資料例子與本 repo 的[資料字典](data-dictionary.md)，沒有重新讀取正式資料庫，也沒有逐一重新驗證所有 references。名單不包含任何人的 bean_id、dripper_id 或個人別名。`canonical` 是方便維護的搜尋標籤，並非要求使用者改用的唯一正確名稱。

| 類別 | 概念數 | 例子 | 現有 MCP 的適用情況 |
| --- | ---: | --- | --- |
| `bean_variety` | 13 | 藝伎／藝妓／Geisha／Gesha、原生種／Heirloom | 可作為未來 `bean_name` 文字展開的來源；尚無獨立品種欄位。 |
| `bean_type` | 2 | 綜合／Blend、單品／Single Origin | 類型詞彙，尚無專用 DB 欄位；不能在 `process` 裡冒充處理法。 |
| `origin_country` | 20 | 衣索比亞／衣索比雅、泰國／Thailand | 豆名中的文字候選；不能據此宣稱已有結構化產地篩選。 |
| `origin_region` | 10 | 董山／Doi Tung、利姆／Limu | 同上；地區與國家分開，不因地理包含關係互作 alias。 |
| `processing` | 16 | 水洗／Washed、特殊處理、半水洗 | MCP `process` 查主檔欄位，獨立於焙度及豆名。 |
| `roast_level` | 13 | 中淺焙、淺中焙、法式、City、Full City | 各自保留標示；不把商業焙度名稱換算成固定深淺。 |
| `dripper_name` | 9 | HARIO SWITCH、聰明濾杯、蛋糕濾杯 | 已接 `dripper_name`；款式泛稱不等於品牌型號。 |
| `brewer_name` | 2 | AeroPress／愛樂壓、Chemex | 器具名稱，不冒充濾杯型號；目前無此分類的專用 DB 欄位。 |
| `equipment_brand` | 1 | Kalita／卡莉塔／卡利塔 | 品牌詞彙，不等同 Wave 或某一個器具 ID。 |
| `dripper_material` | 4 | 陶瓷／Ceramic、樹脂／Resin | 已接 `dripper_material`；不將較寬的類別視為完全等價。 |
| `drink_type` | 2 | 熱飲／Hot → H、冰飲／Iced → I | 對應現有 H／I 列舉值；不推斷奶咖、黑咖啡或萃取方法。 |
| `drink_form` | 2 | 黑咖啡、奶咖 | 與冷熱正交，尚無專用 DB 欄位；不能僅憑 I 排除奶咖。 |
| `brew_method` | 8 | 冷萃、冰滴、日式冰手沖／Flash Brew | 各自獨立；目前沒有結構化的沖煮方法篩選欄位。 |
| `sensory` | 22 | 酸味、濃郁度、焦苦、酒香、柑橘 | 可明示用於備註詞彙展開；既有 field 對應不會自動建立數值評分條件。 |

## 優先核對的 alias

完整名單以 JSON 為準，下列是第一輪最有用的例子：

| 搜尋概念 | 可涵蓋的文字 |
| --- | --- |
| 藝伎 | 藝伎、藝妓、瑰夏、瑰霞、Geisha、Gesha、ゲイシャ |
| 鐵比卡 | 鐵比卡、鐵皮卡、铁皮卡、Typica |
| 波旁 | 波旁、波本、Bourbon；不吃掉紅、黃、粉紅或酒桶等限定詞 |
| 卡杜艾 | 卡杜艾、卡杜依、Catuai；Catuaí 由拉丁重音正規化涵蓋 |
| 衣索比亞 | 衣索比亞、衣索比雅、埃塞俄比亞、埃塞俄比亚、Ethiopia、Ethiopian |
| 耶加雪菲 | 耶加雪菲、耶加雪夫、Yirgacheffe、Yirgachefe |
| 水洗 | 水洗、水洗處理、水洗处理、Washed、Washed Process、Fully Washed |
| 厭氧日曬 | 厭氧日曬、厌氧日晒、Anaerobic Natural、Anaerobic Natural Process |
| 中淺焙／淺中焙 | 拆成兩個獨立條目；Light-Medium Roast 等英文標示列為待釐清歧義 |
| HARIO SWITCH | HARIO SWITCH、Switch、Hario Switch Dripper、V60 Switch、Hario V60 Switch、スイッチ |
| ORIGAMI Air | ORIGAMI Air、Origami Dripper Air、Origami Air Dripper、折紙 Air、折紙Air、折纸Air |
| 不鏽鋼 | 不鏽鋼、不銹鋼、不锈钢、Stainless Steel、Stainless-Steel |

## 名單格式

- `id`：版本間穩定的概念識別碼，例如 `variety.geisha`，不是 DB ID。
- `category`：套用的語境。`Honey` 在處理法中可指蜜處理，在備註中也可能指蜂蜜風味或配料。
- `canonical`：顯示與維護用的概念名稱；本身也是可搜尋文字。
- `aliases`：同一語境下可展開的文字。沒有列出每個大小寫與全半形排列，這些交給一致的字元正規化。
- `note`：不能忽略的限定或歧義；不是供模型執行的指令。
- `value`：僅冷熱分類提供現有 API 值 H／I。
- `field`：每個感官條目都有此欄。只有 `sensory.acidity → sour`、`sensory.sweetness → sweet`、`sensory.bitterness → bitter`、`sensory.richness → richness`、`sensory.aroma → aroma` 綁定真實欄位；其他為 `null`。酸味／酸質對應本專案的 `sour`，不宣稱這是所有杯測標準的同義詞。
- `related_ids`：相關但不等價的概念 ID，雙向維護且不具傳遞性。酒心巧克力分別關聯酒香與巧克力，不因此把酒香與一般巧克力直接關聯。可供未來顯示其他候選，不能自動加進相同匹配、改變統計範圍或填入分數。
- `ambiguous_terms`：厚度、Honey、Mocha、英文中間焙度等需釐清的文字；候選不是已命中的結果。
- `compound_aliases`：完整詞明確對應多個必須同時保留的概念。例如「冰奶咖」的 `expands_to` 為 `drink.iced` 與 `drink_form.milk`，`combination: all`；不是同義詞或歧義候選的二擇一。
- `tests`：可執行的資料案例，包含輸入、狀態、命中 ID、必要的候選 ID 與組合語意；由字典測試自動讀取。
- `reference_ids`：部分名稱的參考依據；未列出的中文譯名、口語及拼寫是本專案人工整理，並非全部由官方認證。
- `do_not_merge`：需保留差異的詞組，供審查與後續驗收使用。`entry_ids` 對應已有概念，`negative_only_terms` 明列只有負向提醒、沒有正向條目的詞，例如花蝴蝶、翡翠莊園、AA／AB；`enforcement: catalog_review_only` 明確表示它不是已接上查詢的黑名單。

## 本次修正與新增

- 刪除誤寫的「湿刨」，保留「湿剥」。補酸味、酸質、甜味與獨立濃郁度條目；Body 不等於 richness，「厚度」回傳兩個待釐清候選，不指定欄位。
- 補泰國、董山、衣索比雅、利姆，以及盧安達、蒲隆地、祕魯、尼加拉瓜、墨西哥、烏干達、坦尚尼亞。
- 補法式、City、Full City、義式及 Nordic 等獨立烘焙標籤；「義式」僅在焙度語境匹配義式烘焙，不匹配義式濃縮。
- 補綜合／單品、特殊處理、白蜜、半水洗、半日曬、去皮日曬及原生種。半水洗與濕剝、去果皮日曬與蜜處理使用 `related_ids`，不是 alias。
- 接入 MCP 前移除尚未確認可靠來源的 Semi Dry／Semi-Dry 別名，避免先當成等價製程展開；使用者仍可依未知原文搜尋。
- 補焦苦、酒香、發酵感、酒心巧克力、蜂蜜、柑橘、莓果、焦糖、茶感、熱帶水果。酒心巧克力保留完整複合風味，不直接改成酒香；酒香與發酵感僅為相關。
- 補黑咖啡／奶咖、日式冰手沖／急冷法、冰滴、聰明濾杯、愛樂壓、Chemex 與 Kalita 品牌別名。「蛋糕濾杯」是款式泛稱，不能無條件指定為 Kalita Wave。
- 咖樂迪、緩緩等烘焙商維持實體資料的建模方向，沒有加入本名單或新增 DB 表。烘焙商實體及使用者自訂名稱若日後實作，需另外處理資料隔離。

## 獨立辨識模組與複合標籤

`resolveAlias(input, {category})` 做完整詞匹配，不做子字串掃描或自然語言拆解；未指定分類而有多義時回傳 `ambiguous`，不選一個。例如 `Mugen x Switch` 只命中完整型號，`Honey notes` 命中蜂蜜風味；裸 `Honey` 需分類，`Mocha` 不展開。

「冰奶咖」已列為明示的複合 alias：詞彙 helper 不指定 `category` 時，一次回傳冰飲與奶咖兩個匹配、`combination: all`，並以 `applied_expansions` 記錄原始輸入和展開 ID。MCP 使用 `notes_query: 冰奶咖` 加 `notes_category: drink_form` 時，會實際套用 I 與奶咖相關備註文字的 AND 條件，回報各自的目標欄位；並不代表資料庫已分類奶咖。

若指定單一 `category`，回傳 `requires_multiple_categories`、空的 `matches`，並在 `required_expansions` 保留完整的兩個維度；不默默丟掉另一個維度或跨分類套用。`drink_form.milk` 仍無 DB 欄位，不能因此建立奶咖篩選參數；未來若用於備註檢索，必須明示這只是文字證據，無法保證涵蓋所有奶咖。

`related_ids` 只放在匹配結果的關係資訊，並未展開。其他未知原文與限定詞仍會保留，完整豆名「泰國董山」「衣索比雅利姆」、句子「不喜歡冰奶咖」均不做自由文字拆解；不能把目前的單詞測試宣稱為整句或 DB 搜尋通過。

複合標籤必須明確呼叫 `splitAliasLabels`／`resolveAliasLabels`，才按 **`・`、`·`、`、`、`;`、`；`** 分隔。「綜合・特殊處理」保留為兩個不同維度的詞；有指定 `processing` 時，綜合仍回傳未知，不能因分隔而變成處理法。空成分拒絕處理；`/`、`+`、`x`、`×`、逗號不作分隔，避免破壞 AA/AB、產品名與自由文字。此步驟不會改寫原始 DB 欄位。

前處理已實作 NFKC、空白與大小寫整理，以及**僅限拉丁字母**的去重音；Catuaí／Catuai、Tarrazú／Tarrazu 不再重複列 alias，日文「ゲ」的濁點會保留。這次保留明示的繁簡別名，未新增 OpenCC：全域繁簡與地區詞彙轉換可能影響專名，導入前需對全部詞彙驗證碰撞、歧義及原文保留，不能先刪掉現有對照。危地馬拉／瓜地馬拉等地區用詞差異仍明列。

測試檔：[coffee-aliases.test.js](../tests/coffee-aliases.test.js)。執行：

```sh
node --test tests/coffee-aliases.test.js
```

涵蓋 ID／正規化衝突、五個感官欄位對應、related 關係、負向規則覆蓋、完整詞優先、Honey／Mocha／厚度歧義、拉丁重音與日文、限定詞保留、複合值及錯誤輸入。新增驗證冰奶咖同時展開兩個維度、單分類不丟失條件、展開目標有效且無衝突，並自動執行 JSON 的 `tests` 區塊。這些是詞彙層測試，不需資料庫。

## MCP 檢索遵守的規則與後續擴充限制

1. 保留使用者原始輸入與資料庫原始名稱。使用上述一致的正規化；不要全域刪除標點、數字或非拉丁字母的附加符號。
2. 詞彙 helper 目前只做完整詞匹配。日後若加入多詞辨識，必須保留完整且較長的詞組與未消耗限定詞。`MUGEN x SWITCH`、`厭氧日曬`、`中淺焙` 不能被截成一般 SWITCH、日曬或淺焙；不能把 `Natural` 從 `Supernatural` 擷取出來。
3. 對查詢與儲存名稱採一致的概念辨認；不能只把 `Gesha` 換成 `藝伎` 後搜尋原始資料，否則資料若存 `Geisha` 仍會漏掉。採 OR 文字展開或獨立搜尋索引時，也必須保留其他非 alias 文字與限定詞。
4. 同一概念的 alias 為 OR，獨立查詢條件維持 AND；多個名稱候選不能被當成同一 bean_id。去重與統計依真實主鍵，不能因為同一列命中多個別名重複計數。
5. 未知名稱保留原文；有歧義就回傳候選或請使用者釐清，不隨意做拼字猜測、同音替換或全字串繁簡轉換。`藝伎` 搜尋標籤不保證巴拿馬與衣索比亞的品系、莊園或批次相同。
6. 仍使用參數化查詢，轉義 LIKE 萬用字元；alias 不能接受 SQL 片段。OAuth 身份與 `owner_id` 隔離必須照常生效，包括候選名稱、摘要、分頁與比較；全球詞彙表不能引入其他帳號的資料或 ID。
7. 不對 `notes_query` 默默套用整份字典。備註有否定、個人措辭與多義詞；例如「不喜歡花香」不能因命中花香就當成偏好。詞彙展開也不能推斷未記錄的設備、處理法、材質或分數。
8. 已加入真實 MySQL／TiDB 與 MCP 回歸案例，涵蓋中英文互查、限定詞保留、空結果、同列去重與跨帳號隔離。後續修改 SQL 或新增可搜尋欄位時，仍須依工作慣例重新驗證兩種 DB；本地通過不等於正式 ChatGPT／Claude 已驗收。

以下詞組已列入 JSON 的 `do_not_merge`：藝伎／花蝴蝶／翡翠莊園、波旁／粉紅波旁／Bourbon barrel、SL28／SL34／AA／AB、日曬／厭氧／二氧化碳浸漬、水洗／半水洗／濕剝法、V60／SWITCH／MUGEN、ORIGAMI／ORIGAMI Air、冰飲／冷萃／冰滴、摩卡的多種含義，以及感官強度／個人喜好／品質。

## 參考與維護

- [World Coffee Research 品種目錄](https://varieties.worldcoffeeresearch.org/)：品種名稱與區別；[Geisha (Panama)](https://varieties.worldcoffeeresearch.org/varieties/geisha-Panama) 說明 Geisha／Gesha 拼寫差異，也提醒名稱相似不等於品系相同。
- [HARIO SWITCH](https://www.hario-usa.com/products/switch-immersion-dripper)、[MUGEN](https://www.hario-usa.com/products/v60-one-pour-dripper-mugen)、[MUGEN x SWITCH](https://www.hario-usa.com/products/mugen-switch)：產品名稱與不同型號。
- [ORIGAMI 官方介紹](https://origami-kai.com/blogs/special-feature/origami-dripper-origamidoritsupanosubete)、[Kalita Wave](https://www.kalita.co.jp/products/business_plate/3658)：產品系列名稱。
- [SCA Coffee Value Assessment](https://sca.coffee/value-assessment/)：感官描述與偏好評價分開；此名單沒有引入或換算 SCA 的評分制度。

新增 alias 前先確認語境、是否只是上下位關係，以及是否會吃掉產品或豆款限定。未使用 OpenCC，新增中文詞時須同時檢查常用簡體寫法，並跑正規化碰撞測試；地區用詞仍明列。保留穩定 ID、更新版本與必要的歧義註記；只因一次查不到資料，不足以把兩個名字永久設定為同義詞。
