# CareProof AI Blockchain Anchoring Contract

本目錄包含 CareProof AI 照護紀錄版本存證智慧合約（`CareProofAnchor`）與本機 Hardhat 測試。

## 環境需求

- Node.js `>= 22.10.0`
- Solidity `0.8.35`（由本機套件 `solc` 提供，無需額外下載編譯器）

## 快速驗證

於專案根目錄執行：

```bash
npm --prefix blockchain ci
npm --prefix blockchain test
npm --prefix blockchain run build
```

建置後會於 `blockchain/artifacts/contracts/CareProofAnchor.sol/CareProofAnchor.json` 產出合約 ABI 與位元碼。

## 合約介面

- `constructor(address initialAdmin, address initialWriter)`：分別授予 `DEFAULT_ADMIN_ROLE` 與 `WRITER_ROLE`（拒絕零地址）。
- `anchor(bytes32 versionHash, bytes32 previousVersionHash)`：限 `WRITER_ROLE` 呼叫，登記 32-byte 版本雜湊與線性前版關聯。
  - 首版（V1）的 `previousVersionHash` 為 `bytes32(0)`，不同場次可各自建立首版。
  - 拒絕零值 `versionHash`、重複 `versionHash`、尚未登記的非零前版，以及同一非零前版的第二個直接後繼。
  - 成功時發出 `Anchored(bytes32 indexed versionHash, bytes32 previousVersionHash)` 事件。
- `getAnchor(bytes32 versionHash)`：回傳 `(bool exists, bytes32 previousVersionHash)`。

## 安全與隱私注意事項

- 鏈上僅保存版本雜湊與前版關聯；照護原文、個案識別資料與雜湊鹽值一律留於鏈下。
- 測試網設定（如 `.env.sepolia`、`.env.sepolia-monitor`）與演練狀態（如 `.env.sepolia-run/`）由根目錄 `.gitignore` 的 `.env.*` 規則忽略，請勿提交任何私鑰、助記詞或含 API Key 的 RPC URL。
