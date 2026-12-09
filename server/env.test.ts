import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { loadLocalEnv } from './env.js';

const names = ['CAREPROOF_TEST_NEW', 'CAREPROOF_TEST_EXISTING', 'CAREPROOF_TEST_QUOTED'];

/** 建一個暫存目錄（可寫入 .env.local），並在結束後還原測試專用的環境變數。 */
function sandbox(t: TestContext, content?: string) {
  const before = names.map((name) => [name, process.env[name]] as const);
  for (const name of names) delete process.env[name];
  const dir = mkdtempSync(join(tmpdir(), 'careproof-env-'));
  if (content !== undefined) writeFileSync(join(dir, '.env.local'), content);
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  return dir;
}

test('loadLocalEnv：檔案不存在時不丟錯，回傳 false', (t) => {
  assert.equal(loadLocalEnv(sandbox(t)), false);
  assert.equal(process.env.CAREPROOF_TEST_NEW, undefined);
});

test('loadLocalEnv：檔案存在時變數進到 process.env，回傳 true', (t) => {
  const dir = sandbox(t, 'CAREPROOF_TEST_NEW=from-file\n');
  assert.equal(loadLocalEnv(dir), true);
  assert.equal(process.env.CAREPROOF_TEST_NEW, 'from-file');
});

test('loadLocalEnv：環境已有同名變數時不被覆蓋', (t) => {
  const dir = sandbox(t, 'CAREPROOF_TEST_EXISTING=from-file\nCAREPROOF_TEST_NEW=from-file\n');
  process.env.CAREPROOF_TEST_EXISTING = 'from-environment';
  assert.equal(loadLocalEnv(dir), true);
  assert.equal(process.env.CAREPROOF_TEST_EXISTING, 'from-environment');
  assert.equal(process.env.CAREPROOF_TEST_NEW, 'from-file');
});

test('loadLocalEnv：值帶引號時去掉引號', (t) => {
  const dir = sandbox(t, 'CAREPROOF_TEST_QUOTED="quoted value"\nCAREPROOF_TEST_NEW=\'single\'\n');
  loadLocalEnv(dir);
  assert.equal(process.env.CAREPROOF_TEST_QUOTED, 'quoted value');
  assert.equal(process.env.CAREPROOF_TEST_NEW, 'single');
});
