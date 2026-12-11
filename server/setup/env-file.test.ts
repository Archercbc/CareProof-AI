import assert from 'node:assert/strict';
import {
  chmodSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { envFileMismatches, renderEnvFile, statusFailureMessage, writeEnvFile } from './env-file.js';

const secret = 'sb_secret_TOPSECRET';
const output = [
  'API_URL="http://127.0.0.1:54321"',
  'DB_URL="postgresql://postgres:postgres@127.0.0.1:54322/postgres"',
  'PUBLISHABLE_KEY="sb_publishable_abc"',
  `SECRET_KEY="${secret}"`,
  'STUDIO_URL="http://127.0.0.1:54323"',
].join('\n');

function lines(content: string) {
  return Object.fromEntries(content.split('\n').filter((line) => /^[A-Z_]+=/.test(line)).map((line) => {
    const at = line.indexOf('=');
    return [line.slice(0, at), line.slice(at + 1)];
  }));
}

test('一般輸出：產生資料庫、Supabase 與 VITE_ 變數，引號去掉', () => {
  assert.deepEqual(lines(renderEnvFile(output, { pglite: false })), {
    DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
    SUPABASE_URL: 'http://127.0.0.1:54321',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_abc',
    SUPABASE_SECRET_KEY: secret,
    VITE_SUPABASE_URL: 'http://127.0.0.1:54321',
    VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_abc',
  });
});

test('夾雜不是 KEY=value 的行時略過它們，單引號與 Windows 換行也處理', () => {
  const noisy = `Stopped services: [x y]\r\n${output.replaceAll('\n', '\r\n')}\r\nnot a key=value line\r\n`
    .replace('"sb_publishable_abc"', "'sb_publishable_abc'");
  const result = lines(renderEnvFile(noisy, { pglite: false }));
  assert.equal(result.SUPABASE_PUBLISHABLE_KEY, 'sb_publishable_abc');
  assert.equal(result.SUPABASE_SECRET_KEY, secret);
  assert.equal(Object.keys(result).length, 6);
});

test('缺鍵就丟錯並列出缺哪個', () => {
  assert.throws(() => renderEnvFile(output.replace(/^SECRET_KEY.*$/m, ''), { pglite: false }), /SECRET_KEY/);
  assert.throws(() => renderEnvFile('', { pglite: false }), /API_URL、DB_URL、PUBLISHABLE_KEY、SECRET_KEY/);
  assert.throws(() => renderEnvFile(output.replace(/^API_URL.*$/m, ''), { pglite: true }), /API_URL/);
  assert.throws(() => renderEnvFile(output.replace(/^SECRET_KEY.*$/m, 'SECRET_KEY=""'), { pglite: false }), /SECRET_KEY/);
});

test('pglite 模式：寫 PGLITE_DIR，不寫 DATABASE_URL，也不需要 DB_URL', () => {
  const result = lines(renderEnvFile(output.replace(/^DB_URL.*$/m, ''), { pglite: true }));
  assert.equal(result.PGLITE_DIR, '.data/pglite');
  assert.equal('DATABASE_URL' in result, false);
  assert.equal('PUSH_AUTH_DATABASE_URL' in result, false);
  assert.equal(result.SUPABASE_SECRET_KEY, secret);
});

test('PGlite 的推播查核使用 Supabase 連線，不改變個案資料庫', () => {
  const result = lines(renderEnvFile(output, { pglite: true }));
  assert.equal(result.PUSH_AUTH_DATABASE_URL, 'postgresql://postgres:postgres@127.0.0.1:54322/postgres');
  assert.equal('DATABASE_URL' in result, false);
  assert.equal(result.PGLITE_DIR, '.data/pglite');
});

test('writeEnvFile：既有的 644 檔案寫完是 600、內容是新的，不留暫存檔', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'careproof-env-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, '.env.local');
  writeFileSync(file, 'OLD=1\n');
  chmodSync(file, 0o644);
  writeEnvFile(file, 'NEW=2\n');
  assert.equal(readFileSync(file, 'utf8'), 'NEW=2\n');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(dir), ['.env.local']);
  // 檔案原本不存在也是 600
  const fresh = join(dir, 'fresh');
  writeEnvFile(fresh, 'A=1\n');
  assert.equal(statSync(fresh).mode & 0o777, 0o600);
});

test('writeEnvFile：目標是指向別處的 symlink 時，寫完 .env.local 是一般檔案，symlink 原本指的檔案內容沒變', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'careproof-env-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const elsewhere = join(dir, 'elsewhere');
  writeFileSync(elsewhere, 'ORIGINAL\n');
  const file = join(dir, '.env.local');
  symlinkSync(elsewhere, file);
  writeEnvFile(file, 'NEW=2\n');
  assert(lstatSync(file).isFile(), '.env.local 應該是一般檔案，不是 symlink');
  assert.equal(readFileSync(file, 'utf8'), 'NEW=2\n');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(readFileSync(elsewhere, 'utf8'), 'ORIGINAL\n');
  assert.deepEqual(readdirSync(dir).sort(), ['.env.local', 'elsewhere']);
});

test('statusFailureMessage：先說請執行 npm run db:start，stderr 附在後面，空的就不附', () => {
  assert.equal(statusFailureMessage(''), '讀不到本機 Supabase 的狀態：請先執行 npm run db:start。');
  assert.equal(statusFailureMessage(undefined), '讀不到本機 Supabase 的狀態：請先執行 npm run db:start。');
  assert.equal(statusFailureMessage('  docker not running\n'), '讀不到本機 Supabase 的狀態：請先執行 npm run db:start。（docker not running）');
  assert(statusFailureMessage('x'.repeat(5000)).length < 600);
});

test('envFileMismatches：相同回空；金鑰不同只列鍵名，不含任何值', () => {
  const same = renderEnvFile(output, { pglite: false });
  assert.deepEqual(envFileMismatches(same, output), []);
  const changed = output.replace(secret, 'sb_secret_OTHER').replace('54321', '55555');
  const mismatches = envFileMismatches(same, changed);
  assert.deepEqual(mismatches, ['SUPABASE_URL', 'SUPABASE_SECRET_KEY']);
  for (const value of [secret, 'sb_secret_OTHER', 'sb_publishable_abc', 'postgresql']) {
    assert(!mismatches.join('、').includes(value));
  }
  assert.deepEqual(envFileMismatches(same, output.replace('54322', '54399')), ['DATABASE_URL']);
  // 檔案缺鍵也算不一致
  assert.deepEqual(envFileMismatches(same.replace(/^SUPABASE_PUBLISHABLE_KEY.*$/m, ''), output), ['SUPABASE_PUBLISHABLE_KEY']);
});

test('envFileMismatches：PGlite 模式的檔案沒有 DATABASE_URL，不拿它比', () => {
  const pglite = renderEnvFile(output, { pglite: true });
  assert.deepEqual(envFileMismatches(pglite, output), []);
  assert.deepEqual(envFileMismatches(pglite, output.replace(secret, 'sb_secret_OTHER')), ['SUPABASE_SECRET_KEY']);
});

test('VITE_ 開頭的行絕不含 secret key', () => {
  for (const pglite of [false, true]) {
    const content = renderEnvFile(output, { pglite });
    const vite = content.split('\n').filter((line) => line.startsWith('VITE_'));
    assert.equal(vite.length, 2);
    for (const line of vite) assert(!line.includes(secret), line);
    assert.equal(content.split(secret).length - 1, 1, 'secret key 只出現在 SUPABASE_SECRET_KEY 一行');
  }
});
