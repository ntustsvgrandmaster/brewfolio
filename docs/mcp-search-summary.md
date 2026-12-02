# MCP 搜尋與配方彙總（0.4.0）

本輪完成優先順序 1–3：搜尋附帶注水、字典清單篩選與缺值排除、比例與整批彙總。仍使用原本三個唯讀工具，沒有 migration；相似搜尋、drink_form／brew_method 的資料庫欄位留待下一輪，不做自動回填或推斷。

## 一次搜尋取得配方

```json
{
  "drink_type": "I",
  "roast_levels": ["roast.light", "roast.ultra_light"],
  "processes": ["process.washed"],
  "water_to_coffee_ratio": {"min": 9, "max": 13},
  "min_aroma": 4,
  "include_pours": true,
  "include_summary": true,
  "limit": 20
}
```

`include_pours` 預設 false。啟用後，每筆 `brews[].pours` 都有依 pour_order、id 排序的完整已存段落；沒有段落則為空陣列，不能推論當時沒有注水。對這一頁只增加一個批次 SELECT，沒有逐杯呼叫 get。空頁不讀注水；所有段落仍經父層 brew 的 OAuth owner 驗證。

啟用時 limit 上限 20，超過會拒絕而非偷偷截短；一般搜尋仍可到 50。notes 依舊是最多 2000 字的預覽，請看 notes_truncated，若要更長原文再用 get_brew。include_pours 不影響總數或分頁範圍。

## 處理法與焙度

- `processes`、`roast_levels` 每組 1–10 個字串，可混用有效概念 ID 或完整別名。例如 `["roast.light", "極淺焙"]`。
- 組內是 OR，組間與其餘欄位是 AND。同一筆命中兩個等價名稱仍只計一次。每個 OR 分支保留其排除規則，明確傳入極淺時，不會被淺焙分支的保護規則錯誤排除。
- 不自動加入中淺、淺中或相鄰焙度；法式、City、Full City 皆為獨立標籤，沒有區間或排序尺度。
- 保留舊 `process`／`roast_level` 單值參數，但不能同時傳同類的單數及複數。概念 ID 須用 expand 模式；與 alias_mode=literal 混用會回傳待釐清，不把 ID 當作 DB 名稱搜尋。
- `resolved_terms` 列出 field、input、id、canonical、via。例如淺焙解析成 roast.light；`applied_expansions` 另記錄真正套用的文字條件。
- 未知原文字面搜尋會列在 unknown_terms；不存在或分類錯誤的 process.*／roast.* ID 不執行查詢。Light Medium Roast 仍回傳候選；Honey 若未指定語境，使用 notes_category=auto 會回傳處理法／風味候選；processes 則已明確提供處理法語境，不會拿蜂蜜風味替代。

`brews[].match_basis` 只記錄這次實際滿足的篩選依據。焙度／處理法會記錄該筆對應的 resolved_ids；比例則列計算值及區間。它不是相似度或偏好分數，沒有任何條件被放寬，也不把 literal 筆記命中視為分類或喜好。

## 缺值排除計數

`excluded_missing_metadata` 是符合其他所有條件，但缺少本次要求的處理法或焙度**主檔**資料的不同 brew 數。範圍包含同一 OAuth owner、豆名／ID／可用狀態、濾杯、日期、冰熱、比例、香氣、星標與筆記；只暫時拿掉處理法及焙度條件，再計算缺至少一項的件數。

NULL、空白與沒有有效主檔關聯都屬缺值；兩項都缺只計一次。舊快照即使寫有焙度，也不冒充有效主檔。已因其他條件被排除的紀錄不再算進此值，所以它不是全部歷史的 metadata 品質統計。未要求這兩種 metadata 篩選時為 0；歧義尚未查詢時為 null，不是 0。

## 投料比例

每杯搜尋、單筆與比較資料都有 `derived_ratios`：

| 指標／同名篩選參數 | 定義 | 有效輸入 |
| --- | --- | --- |
| water_to_coffee_ratio | 注水 ml ÷ 咖啡粉 g，冰不算入注水 | 水量及粉量均須大於零 |
| ice_fraction | 冰 g ÷（注水 ml＋冰 g），假設水約 1 g/ml | 水量大於零，冰量非負；0 是有效冰量 |

篩選為 min／max 物件，至少一端，含端點；粉水比須正數，冰占比須在 0–1，min 不得超過 max。不自動把百分比 25 解讀成 0.25。缺輸入或不合法時，計算值為 null；有比例篩選時不符合，不能把缺冰當零冰。解讀依據來自投料，不是成品體積、融冰量、濃度或實測萃取率。

## 整批結果的 summary

`include_summary` 預設 false，此時 summary=null。啟用後：

```json
{
  "scope": "all_matching_brews_before_pagination",
  "brew_count": 3,
  "metrics": {
    "water_temperature_c": {"valid_count":2,"missing_or_invalid_count":1,"min":90,"max":94,"median":92},
    "water_to_coffee_ratio": {"valid_count":2,"missing_or_invalid_count":1,"min":10,"max":12,"median":11},
    "ice_fraction": {"valid_count":2,"missing_or_invalid_count":1,"min":0,"max":0.3333333333333333,"median":0.16666666666666666}
  }
}
```

此例為測試資料的節錄，正式回傳另有 interpretation 與 caveat。件數涵蓋全部最終匹配紀錄，包括香氣、筆記及比例條件；不受 limit／offset 影響，也不是豆款摘要的全部歷史分母。溫度的有效值是 1–100°C；比例則依上述輸入規則。各指標分別排除缺值／無效輸入；偶數個樣本取中間兩數平均，沒有有效值則 min／max／median 為 null，有效件數為 0。

三個指標使用固定三個資料庫視窗函數彙總查詢，與搜尋頁面在同一一致性快照內完成。不會將全部紀錄下載後只算當頁，也不會因回傳 20 杯就增加 20 次彙總。這三個中位數可能分別取自不同紀錄，不能拼成「曾經煮過」或「最喜歡」的一杯；若要推薦重現配方，仍需引用實際 brew ID。

## 驗收重點

1. 比較 include_pours 開關：brew IDs、件數和分頁不變，開啟後能在同一回應取得有序段落，null 時間與零秒仍有區別。
2. 改用焙度 ID 或中文別名：resolved_terms 可追溯且結果一致；只選淺焙時不能包含中淺／極淺，明示兩個 ID 時可以 OR 選取。
3. 放入缺主檔或空 metadata 的測試紀錄，檢查 excluded_missing_metadata 只算符合其他條件的缺值且不重複計數。
4. 用零冰、缺冰、零粉量和比例端點測試；一頁與下一頁的 summary 必須相同，空頁也不能把整批 summary 改成零筆。
5. 兩個帳號存相同標籤與參數，彙總、排除計數、分頁及注水仍只含自己的資料；管理員不例外。

部署後需更新 MCP 工具定義。正式資料庫不需 migration；本地自動測試不等於模型端推薦或正式連接已驗收。

## 本機驗證結果（2026-12-02）

`check:deploy` 通過：npm audit 0 個已知漏洞；Semgrep 288 條規則、61 個檔案、0 警示、0 解析錯誤。MySQL 與真實 TiDB v8.5.3 各 117 項通過、0 失敗、0 跳過，均包含 .NET migration 入口與 OAuth／MCP HTTP 整合。TiDB 實際執行 255 個 SQL statement templates，88/88 呼叫位置有覆蓋，沒有為通過測試停用檢查。

新增案例驗證批次注水的實際 SQL 次數、列舉 ID 與別名、OR 分支保護、缺值聯集去重、他人 ID、比例端點與零冰、奇偶中位數、空結果以及分頁獨立性。測試只在本機獨立資料庫建立與清除樣本，沒有對正式 Cloud 讀寫。推送後須確認對應提交的四個 GitHub CI job 全數通過，再由使用者進行 Render 部署與正式連接驗收。
