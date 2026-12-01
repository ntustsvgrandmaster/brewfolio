# Coffee 工作慣例

- 部署、發布或推送供部署的變更前，執行 `npm run check:deploy`，並回報掃描與測試的實際結果。
- 不可將掃描器無法啟動、規則或漏洞資料下載失敗、部分解析錯誤或測試失敗當成通過。`npm run security:deps` 檢查全部直接／間接及開發相依性，任何嚴重程度的已知漏洞都會阻擋部署檢查。
- 若環境提供獨立本機測試 MySQL，設定 `AUTH_TEST_MYSQL_SOCKET` 或僅限 127.0.0.1 的 `AUTH_TEST_MYSQL_PORT` 執行完整整合測試；沒有測試 DB 時明確回報整合測試被跳過。
- 修改 SQL、migration 或交易／權限流程時，同時驗證 MySQL 與真實 TiDB；TiDB 使用 `AUTH_TEST_MYSQL_PORT=<獨立本機埠> TEST_DOTNET=1 npm run test:tidb`，不得以偽造版本或僅 MySQL 測試宣稱 TiDB 通過。SQL 呼叫覆蓋有缺口時補實際案例，不停用檢查。GitHub 的 dependencies、semgrep、tests、tidb 四個 job 都需通過。
- 掃描警示先檢查是否可利用，確認問題就修正並加有意義的回歸測試。誤報只能使用指定規則的行內 `nosemgrep`，附上原因並更新 `docs/security-review.md`；不能為通過掃描停用整類規則或排除應用程式碼。
- 可用 `npm run security:audit` 重新顯示已審核例外。掃描報告存於被 Git 忽略的 `.security/`。
- 不將 `.env`、密碼、Session token、private key 或含秘密的掃描報告提交 Git。
- 安全掃描與測試不使用真實 TiDB Cloud 執行寫入；資料庫結構及資料操作須依當次使用者授權。
