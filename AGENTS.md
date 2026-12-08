# Brewfolio 工作原則

## UI 修改入口

- 修改或新增介面、元件、樣式與響應式版面前，讀 `docs/ui-consistency/SKILL.md`。
- UI token 唯一來源為 `frontend/styles/tokens.css`（服務 URL `/styles/tokens.css`）；先重用既有元件和語意 token。
- 新增或修改的樣式使用 token；既有硬碼隨實際觸及逐步遷移，不為整理規範而擴大成全站改版。`@container`／`@media` 條件仍用字面值，與 token 中的斷點註解同步；結構比例與零值可直接使用。
- 不為單頁問題改全站 token；必要變更需在回報中說明理由、影響範圍與驗證結果。資料、功能與版面變更各依當次授權範圍處理。
- 保留米白、深棕、咖啡棕基調與等寬數值字體。選中控制項用黑底米白字；破壞性操作才用警示紅色，Hot 赤陶分類色點維持既有設計。
- 粉水比由既有豆量及注水量計算，格式 `1:17`，必要時一位小數；冰量大於 0 時補總粉水比，冰量為 0 時省略。此規範不要求更動既有計算方式。
- 完成後回報變更檔案、token 變更與理由、實際驗證項目及未驗證項目。UI 任務依影響執行相關回歸與版面檢查；環境受阻時給手動指令，不宣稱通過。

# 部署、安全與資料庫工作慣例

- 部署、發布或推送供部署的變更前，執行 `npm run check:deploy`，並回報掃描與測試的實際結果。
- 不可將掃描器無法啟動、規則或漏洞資料下載失敗、部分解析錯誤或測試失敗當成通過。`npm run security:deps` 檢查全部直接／間接及開發相依性，任何嚴重程度的已知漏洞都會阻擋部署檢查。
- 若環境提供獨立本機測試 MySQL，設定 `AUTH_TEST_MYSQL_SOCKET` 或僅限 127.0.0.1 的 `AUTH_TEST_MYSQL_PORT` 執行完整整合測試；沒有測試 DB 時明確回報整合測試被跳過。
- 修改 SQL、migration 或交易／權限流程時，同時驗證 MySQL 與真實 TiDB；TiDB 使用 `AUTH_TEST_MYSQL_PORT=<獨立本機埠> TEST_DOTNET=1 npm run test:tidb`，不得以偽造版本或僅 MySQL 測試宣稱 TiDB 通過。SQL 呼叫覆蓋有缺口時補實際案例，不停用檢查。GitHub 的 dependencies、semgrep、tests、tidb 四個 job 都需通過。
- 掃描警示先檢查是否可利用，確認問題就修正並加有意義的回歸測試。誤報只能使用指定規則的行內 `nosemgrep`，附上原因並更新 `docs/security-review.md`；不能為通過掃描停用整類規則或排除應用程式碼。
- 可用 `npm run security:audit` 重新顯示已審核例外。掃描報告存於被 Git 忽略的 `.security/`。
- 不將 `.env`、密碼、Session token、private key 或含秘密的掃描報告提交 Git。
- 安全掃描與測試不使用真實 TiDB Cloud 執行寫入；資料庫結構及資料操作須依當次使用者授權。
