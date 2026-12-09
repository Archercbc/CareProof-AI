import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig([
  globalIgnores([
    "node_modules/",
    "dist/",
    "backend/.next/",
    "backend/public/",
    "backend/next-env.d.ts",
    "test-results/",
    "playwright-report/",
    ".jocow/",
    ".data/",
    "supabase/",
    "blockchain/artifacts/",
    "blockchain/cache/",
    "blockchain/node_modules/",
    "blockchain/typechain-types/",
  ]),
  {
    files: ["**/*.ts", "**/*.tsx"],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    // 先宣告、在 callback 裡讀、之後才賦值的變數不算違規，例：server/db/testing.ts 的清理函式。
    rules: { "prefer-const": ["error", { ignoreReadBeforeAssign: true }] },
  },
  {
    files: ["web/**/*.{ts,tsx}"],
    extends: [reactHooks.configs.flat.recommended],
    languageOptions: { globals: globals.browser },
    // 這個專案在 effect 裡載入資料與同步動畫狀態（web/App.tsx 的 loadAccount、loadWorkspace，web/ShowcasePages.tsx、web/ui.tsx），改寫會改變行為，所以不採用這一條。
    rules: { "react-hooks/set-state-in-effect": "off" },
  },
  {
    files: ["server/**", "backend/**", "e2e/**", "*.js", "*.ts"],
    languageOptions: { globals: globals.node },
  },
]);
