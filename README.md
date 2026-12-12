# CareProof AI 競賽原型

照護團隊以同一份居家運動紀錄完成本人回報、照護處理、回訪與版本查驗。五種角色各有自己的工作區，照護關係與長輩的資料分享同意共同決定能看到哪些內容。

## 環境

使用 Node.js 20.17 以上的 20.x 版，或 Node.js 22.12 以上。初次安裝套件需要網路。

本機需要 Docker 來跑 Supabase（macOS 可用 Colima）。Supabase CLI 是 repo 內的 devDependency，用 `npx supabase` 或下方的 npm scripts 執行，不必另外安裝。

## 架構

| 部分 | 內容 |
| --- | --- |
| 前端 | React 19、Vite，在 `web/`。開發時是 `http://127.0.0.1:5173`，`/api` 由 Vite 代理到後端。 |
| 後端 | Next.js 16，放在 `backend/`，以 webpack 模式執行，埠 4173。只有一個 catch-all route，把 `/api/*` 轉給 `server/app.ts` 的處理器（吃 Web 標準 `Request`、回 `Response`），業務邏輯在 `server/`。 |
| 登入 | Supabase Auth。前端用帳號密碼登入（帳號名稱會轉成 `<帳號>@careproof.test`），之後每個 `/api` 請求帶 `Authorization: Bearer <access token>`。 |
| 資料 | PostgreSQL。完整版用本機 Supabase 的資料庫；也可用 PGlite，不必另外裝資料庫，資料存在 `.data/pglite`。兩者共用 `supabase/migrations/` 的同一份 SQL。 |

後端先以 Supabase 的 JWKS 驗 JWT 簽章（ES256），再向 Supabase 確認這個 session 還有效，每個請求都確認，不快取。登出、停權或刪帳號之後，舊 token 立刻收到 401。確認不了（Supabase 連不上或回錯）時回 503，不放行。

## 啟動

```sh
git clone https://github.com/ola-ola-hackthon/CareProof-AI.git
cd CareProof-AI
npm ci
npm run setup
npm run dev
```

`npm run setup` 用於首次設定或要回到初始資料時。它會啟動本機 Supabase、產生 `.env.local`、重設資料庫、載入十位長輩的示範資料，並建立及驗證八個展示帳號。已有資料和設定時，直接用 `npm run dev` 或重整網站即可。

開發模式開啟 [開發網站](http://127.0.0.1:5173/)。要看建置後的版本，執行 `npm run build` 再 `npm start`，開啟 [本機網站](http://127.0.0.1:4173/)，前端與 API 是同一個服務。兩種模式都用 `4173` 的後端，切換前先停止當前服務。埠寫在 `package.json` 的 scripts 裡，沒有環境變數可改。

用 PGlite 的話，把 `npm run setup` 改成依序執行 `npm run db:start`、`npm run db:env -- --pglite`、`npm run db:reset`、`npm run db:check`：`.env.local` 不寫 `DATABASE_URL`，改寫 `PGLITE_DIR=.data/pglite`。登入仍然靠 Supabase Auth，所以本機 Supabase 還是要啟動。收工用 `npm run db:stop`。

資料在重啟後保留。要回到初始條件，執行 `npm run db:reset`。

## 指令

| 指令 | 做什麼 |
| --- | --- |
| `npm run dev` | 同時啟動後端（4173）與 Vite 前端（5173）。 |
| `npm run build` | 型別檢查後，建置前端與後端。 |
| `npm start` | 啟動建置後的服務（4173）。 |
| `npm run typecheck` | 檢查 web、server、backend、e2e 的型別。 |
| `npm run lint` | 用 ESLint 檢查全部的 TypeScript 程式。 |
| `npm test` | 後端測試，預設用記憶體裡的 PGlite，不需要 Supabase。設了 `TEST_DATABASE_URL`、`TEST_SUPABASE_URL`、`TEST_SUPABASE_SECRET_KEY`、`TEST_SUPABASE_PUBLISHABLE_KEY` 時，另外對真的 PostgreSQL 與 Supabase Auth 跑，否則那些案例略過。 |
| `npm run test:e2e` | 先 `db:reset`（會清掉本機示範資料再重灌），再建置、在專用埠 4273 啟動，用 Chromium 跑 Playwright。第一次要先執行 `npx playwright install chromium`。 |
| `npm run setup` | 啟動本機 Supabase、產生 `.env.local`、重設資料庫、驗證登入。 |
| `npm run db:start`、`npm run db:stop` | 啟動、停止本機 Supabase。 |
| `npm run db:env` | 產生 `.env.local`（權限 600，不進版控）。已存在時不覆寫；和目前的本機 Supabase 不一致會報錯，加 `-- --force` 才重新產生。`-- --pglite` 改用 PGlite。 |
| `npm run db:migrate` | 套用 `supabase/migrations/` 尚未套用的 migration。 |
| `npm run push:setup` | 產生本機 Web Push 金鑰，已存在的 `.env.push.local` 會保留。 |
| `npm run db:seed` | 套用未執行的遷移、補種缺少的個案與初始授權，並建立或更新展示 Auth 帳號。已有的場次和授權會保留。對非本機的 Supabase 預設拒絕，要設 `SEED_ALLOW_REMOTE=1` 與自訂的 `SEED_PASSWORD`（至少 12 字，不能是展示密碼）。 |
| `npm run db:reset` | 重設資料庫並重新灌種子。只給本機用：`DATABASE_URL` 不是本機 Supabase 的資料庫就拒絕，`SUPABASE_URL` 也必須是本機；PGlite 只刪 `.data/` 底下的目錄。 |
| `npm run db:check` | 驗證八個展示帳號都能登入，且 `profiles` 與 Auth 帳號對得上。 |

`npm run setup` 與 `npm run test:e2e` 都會執行 `db:reset`，重灌整個資料庫。介面上長輩的「重設」只會還原該個案的內容。

## 家屬協助提醒與歷週報告

1. 用家屬王雅君登入，點「協助提醒」，即可新增、修改或移除王奶奶每天喝水、運動和吃藥的時間。王奶奶在「我的提醒」會看到同一份設定。手機推播仍由長輩在自己的裝置上開啟。
2. 用王奶奶登入，進入「照護團隊」，可單獨開關王雅君的「協助設定提醒」，不影響週報分享。只有全新個案且雙方都是內建示範帳號時預設開啟。重新邀請、換綁登入帳號或變更角色後需由長輩重新同意。
3. 家屬進入「本週報告」，用選單或長條圖切換週次。展開「資料說明與計算方式」可查看統計範圍、次數完成度及前週比較方式。選擇 10/19 那週可看到 4 次運動共 53 分鐘，其中 3 分鐘缺少心跳資料。

全新示範資料涵蓋 2026/10/12 起的六週。王奶奶共 24 場運動，本週報告統計至 11/19 的已完成回訪，本週共運動 4 次、64 分鐘。居服員登錄新場次後，週報會依最新運動日期往後推進，補登較舊的場次不會讓截止日倒退。

王奶奶的本期運動計畫從 11/02 開始。家屬週報的次數完成度最高為 100%，計畫前的週次用目前的每週次數回算，僅供比較。醫療端的本期完成率按起日至最新場次經過的日曆週計算，包含沒有紀錄的週與未滿一週的週次，可超過 100%。10 月的 11 場保留在趨勢及明細中，不計入本期。

**既有環境升級**請在啟動新版前執行 `npm run db:migrate`。這次升級會一次性移除來源無法確認的舊 `reminder-manage` 權限，包括曾試用此功能的帳號。長輩可在「照護團隊」重新開啟。原提醒時間、手機訂閱和其他分享權限均保留。重跑 `npm run db:seed` 不會重設歷史或補開權限。若要看完整六週，請使用新的示範資料庫。

## Agent 重點、居服交班與運動量提醒

- 長輩與家屬可在「我想先看的資訊」自訂順序，居服員、教練與醫療人員的入口是「我的 Agent 重點」。設定依登入帳號及個案儲存，內容會跟著資料分享授權更新。
- 居服員可在「居服 Agent」查看狀態、注意事項及下次行動，編輯交班報告並查閱過往紀錄。
- 具個案權限的教練、居服員與醫療人員可在「運動量提醒」設定場次下限與分鐘上限。服務依台灣時間評估最近結束的一週。資料足夠且沒有待確認的安全事件時，偏少會送出站內鼓勵給有帳號的長輩。超過分鐘上限會在專業工作台標記。規則啟用前已結束的週次可試算。

已有本機資料的環境可執行 `npm run db:migrate` 套用這三項新增功能，保留既有個案資料。

## 長輩的每日提醒與聊天

長輩登入後，在「我的提醒」新增、修改或移除時間。提醒每天按台灣時間重複，示範值為 10:00 喝水、16:00 運動。吃藥時間預設留空，請本人依藥袋或醫囑設定。「我知道了」只關閉提醒，不會記為已服藥或完成運動。照護小幫手用規則陪長輩聊天，點「我的提醒」可查詢本人的時程。

1. 已有資料庫的環境執行 `npm run db:migrate`，再執行一次 `npm run push:setup` 並重啟服務。請保留同一組金鑰。執行 `db:reset` 會清掉時間和裝置訂閱。沒有推播金鑰時仍可用「預覽提醒」及站內提醒。
2. 手機測試需用 HTTPS 連到網站。建置時的 `VITE_SUPABASE_URL` 也要指向手機能連線的 HTTPS 登入服務，後端的 `SUPABASE_URL` 需與權杖簽發者的網址一致。反向代理須保留網站的 Host。不要公開本機 Supabase 管理介面或資料庫。
3. 讓 Next.js 的 Node.js 程序持續運行。排程每 30 秒檢查一次，伺服器停機期間錯過的時間不會補發。推播服務、網路和手機設定都可能影響送達，請勿依賴此功能作為唯一的用藥或緊急通知。
4. 用本人裝置開啟「我的提醒」→「開啟手機通知」，同意權限後按「傳送測試通知」。[iPhone 與 iPad 的 Web Push](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/) 需 16.4 以上版本，先用 Safari 加入主畫面，再從圖示開啟。可把喝水時間設在幾分鐘後，關閉網頁，收到通知後點回「我的提醒」。登出後訂閱會保留，共用或轉交裝置前請先在該裝置「關閉手機通知」。

每個帳號最多啟用 5 台裝置，所有裝置合計每 30 秒可傳送一次測試通知。升級前已啟用推播的裝置須重新開啟，原有提醒時間會保留。帳號換綁或角色改變時會解除裝置綁定。排程每批最多同時傳送 5 筆，送出前會確認帳號仍有效，無法查核時暫停傳送。停權、刪帳或以同一識別碼重建的帳號無法沿用舊訂閱。已交給推播服務的通知無法撤回。

## 環境變數

`npm run db:env` 會用 `npx supabase status` 自動產生 `.env.local`，範例與說明見 `.env.example`。金鑰不要手寫進文件或提交。

| 變數 | 用途 |
| --- | --- |
| `DATABASE_URL` | 外部 PostgreSQL 連線字串；本機 Supabase 是 `postgresql://postgres:postgres@127.0.0.1:54322/postgres`。沒設時用 PGlite。`db:seed`、`db:reset` 遇到帶查詢參數（例如 `?sslmode=`）的網址，會當成無法確認是本機而拒絕。 |
| `PGLITE_DIR` | PGlite 資料目錄。`DATABASE_URL` 與 `PGLITE_DIR` 都沒設時預設 `.data/pglite`。 |
| `SUPABASE_URL` | Supabase Auth 網址，必填。本機是 `http://127.0.0.1:54321`。 |
| `SUPABASE_PUBLISHABLE_KEY` | 公開金鑰，必填，由 `npm run db:env` 自動產生。 |
| `SUPABASE_SECRET_KEY` | 管理金鑰，只有 seed 腳本用來建立展示帳號，後端不讀。由 `npm run db:env` 自動產生，不可提交或外流。 |
| `VITE_SUPABASE_URL`、`VITE_SUPABASE_PUBLISHABLE_KEY` | 前端用，與上面的 `SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEY` 相同，建置時打包進前端。 |
| `CAREPROOF_DEMO_SWITCH` | 設成 `off` 關掉展示模式的切換角色；其他值或不設為開啟。 |
| `VAPID_PUBLIC_KEY`、`VAPID_PRIVATE_KEY`、`VAPID_SUBJECT` | 手機推播選用。正式環境用伺服器祕密管理服務保存金鑰，聯絡資訊填維運者的 HTTPS 網址或 mailto 信箱。私鑰不可放入前端。 |
| `PUSH_AUTH_DATABASE_URL` | 家屬協助提醒和手機推播預設透過 `DATABASE_URL` 查核 Supabase Auth 帳號與建立時間，避免帳號刪除重建後沿用舊授權。若使用 PGlite 或個案庫與 Auth 分開，請另設此後端連線，僅需讀取 `auth.users` 的 `id`、`created_at`、`deleted_at`、`banned_until`。本機 PGlite 模式可用 `npm run db:env -- --pglite` 產生新檔。既有環境可在 `.env.local` 手動補上這個變數。 |
| `SEED_PASSWORD` | seed 建立展示帳號用的密碼。本機不設時用下表的展示密碼。 |
| `SEED_ALLOW_REMOTE` | `SUPABASE_URL` 或 `DATABASE_URL` 不是本機時，設成 `1` 才允許執行 seed。 |

後端缺 `SUPABASE_URL` 或 `SUPABASE_PUBLISHABLE_KEY` 時，每個請求回 503，啟動訊息會寫缺哪個。

## 目錄

| 路徑 | 內容 |
| --- | --- |
| `web/` | React 五角色工作區、圖表與照護流程 |
| `backend/` | Next.js 入口，把 `/api/*` 轉給 `server/` |
| `server/` | 登入驗證、授權、待辦與版本查驗的處理器，以及資料庫存取（`server/db/`）與本機設定指令（`server/setup/`） |
| `supabase/` | 本機 Supabase 設定與資料庫 migration |
| `e2e/` | Playwright 瀏覽器端對端測試 |
| `shared/` | 前後端共用的運動、關係與版本契約 |
| `docs/design.md` | 架構與介面設計 |

## 展示帳號

| 身分 | 帳號 | 密碼 |
| --- | --- | --- |
| 長輩 | `elder` | `Elder@CareProof26` |
| 家屬 | `family` | `Family@CareProof26` |
| 居服員 | `care` | `Care@CareProof26` |
| 運動教練 | `coach` | `Coach@CareProof26` |
| 醫療人員 | `medical` | `Medical@CareProof26` |
| 加掛居服員 | `care-b` | `CareB@CareProof26` |
| 加掛運動教練 | `coach-b` | `CoachB@CareProof26` |
| 加掛醫療人員 | `medical-b` | `MedicalB@CareProof26` |

這些帳號限本機競賽版本使用，是本機示範環境的公開密碼，由 `npm run db:seed` 建立。seed 腳本拒絕在遠端環境使用它們，本機 Supabase 也已關閉自助註冊。展示模式的切換角色，是用該角色的展示帳號重新登入。

初始資料中，`care`、`coach`、`medical` 各有十位長輩的 30 天授權。三個加掛帳號各有三位長輩的授權，可手動輸入帳號密碼登入。展示模式與登入頁的快捷選單使用原本五個帳號。

王奶奶已授權 `medical` 周映彤。展示新的醫療授權時，可邀請 `medical-b` 沈柏宇，再於另一個視窗登入該帳號接受邀請。邀請碼有效 15 分鐘。

## 三分鐘評審走法

1. **長輩看得懂今天的紀錄**。登入長輩帳號，確認王奶奶在第 11 分鐘提早停止。點「補充當時情形」，留下本人的說明。
2. **照護人員接手**。家屬查看照護進度。居服員開啟王奶奶的待辦，登記處理及回訪結果並結案。教練查看王奶奶的運動場次與資料來源。
3. **專業資料需本人同意**。先登入 `medical-b`，確認名單裡沒有王奶奶。長輩在「照護團隊」選擇沈柏宇，確認分享內容與期限並建立邀請碼。醫療人員在「服務個案」輸入邀請碼，點開新增的王奶奶卡片，查看運動紀錄與版本。
4. **展示可追溯性與撤回**。醫療端比對原樣版本與兩種查驗副本。切回長輩撤銷醫療的資料分享，再回到原醫療視窗重新載入或重做查驗，證明登入仍有效也無法繼續讀取個案。必要時另行展示主動求助，觀察站內通知及人工接手的時間。

## 開發與資料邊界

```sh
npm test
npm run typecheck
npm run lint
npm run build
```

內建紀錄為合成資料。照護小幫手以規則讀取已授權的事實，主動求助保留在站內，長輩可選擇用手機接收每日提醒。版本以本機基準比對。登入與照護狀態存在 PostgreSQL 或 PGlite，重啟後保留，要回到初始條件請執行 `npm run db:reset`。部署前需要另行完成設備串接、通知送達與外部存證驗證，並處理下列限制。更多設計見 [架構與 UI/UX 設計](docs/design.md)。

- 立即失效的代價：每個 API 請求多一次到 Supabase Auth 的往返；大量請求觸發 Supabase 限速時，後端會回 503。
- 遠端部署前要設 `CAREPROOF_DEMO_SWITCH=off`，否則切換角色會把人登出。登入頁的「查詢帳號名稱」仍會顯示。
- 後端逐案檢查授權。身分、分享授權與邀請表 `profiles`、`access_links`、`access_invitations` 已啟用 RLS，其他既有個案資料表尚未全面啟用。十位示範長輩中，王奶奶有本人登入帳號，能邀請或撤回家屬並授權協助設定提醒。提醒與手機訂閱放在未對外開放的 `careproof_notify`，該結構內的資料表已啟用 RLS。
- 開發模式下改 `server/` 的程式會熱重載，但改 `server/db/db.ts` 或資料庫相關的環境變數要重啟 `npm run dev`。
- 後端改用 Next.js 之後，HTTP 行為和先前的版本有差異：GET、POST 以外的方法回 405；`HEAD` 回 404；路徑大小寫嚴格；結尾斜線會被 308 轉走；不解壓 gzip 的請求內文。

## 協作

`main` 不接受直接推送。請從功能分支送 pull request，合併後才進入 `main`。

所有程式碼合併前都要過下面七個檢查。pull request 與推送到 `main` 時，GitHub Actions 會各自獨立跑一次，每個檢查在 PR 上各佔一列，名稱就是下表的英文 job id。

| 檢查 | 做什麼 | 本機對應指令 |
| --- | --- | --- |
| `check` | 檢查 commit 作者與訊息：作者不得是 AI 工具、第一行上限 72 字、不得有 AI 署名。 | 無 |
| `typecheck` | 檢查 web、server、backend、e2e 的型別。 | `npm run typecheck` |
| `lint` | 用 ESLint 做靜態檢查。 | `npm run lint` |
| `test` | 用記憶體裡的 PGlite 跑後端測試。 | `npm test` |
| `build` | 驗證前端與後端都能建置。 | `npm run build` |
| `database-test` | 在 runner 上啟動本機 Supabase，灌入種子並驗證八個展示帳號都能登入，再對真的 PostgreSQL 與 Supabase Auth 跑測試。 | `npm run setup` 之後，設好 `TEST_*` 環境變數再跑 `npm test` |
| `e2e-test` | 在 runner 上啟動本機 Supabase，安裝 Chromium，用真的瀏覽器跑端對端測試，失敗時保留 Playwright 的紀錄。 | `npm run test:e2e` |

`check` 屬於 `commit-check` workflow，其餘六個屬於 `ci` workflow。兩個 workflow 都不需要 repo secret。
