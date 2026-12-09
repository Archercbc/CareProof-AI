import { PGlite } from '@electric-sql/pglite';
import type { Transaction } from '@electric-sql/pglite';
import pg from 'pg';

export type Db = {
  /** 單一敘述，參數用 $1、$2。回傳列的陣列。 */
  query<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  /** 多敘述、沒有參數（migration 用）。 */
  exec(sql: string): Promise<void>;
  /** fn 丟錯就整個回滾並把錯往外丟；fn 拿到的 tx 才是交易內的連線。不支援巢狀：在 tx 上再叫 transaction 要丟錯。交易內只能用 tx；用外層 db 在 PGlite 會卡住、在 pg 會跑在交易外。 */
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
};

const int8 = 20;

// 兩個驅動對 bigint（例如 count(*)）的預設不同：pg 回字串，PGlite 回 number 或 bigint。一律統一成 number。
function toNumber(value: string) {
  return Number(value);
}

function insideTransaction(run: Pick<Db, 'query' | 'exec'>): Db {
  const refuse = async (): Promise<never> => {
    throw new Error('交易內不能再開交易或關閉連線');
  };
  return { ...run, transaction: refuse, close: refuse };
}

function pgliteRunner(target: Pick<Transaction, 'query' | 'exec'>): Pick<Db, 'query' | 'exec'> {
  return {
    async query<T>(sql: string, params?: readonly unknown[]) {
      const result = await target.query<T>(sql, params ? [...params] : undefined);
      return result.rows;
    },
    async exec(sql: string) {
      await target.exec(sql);
    },
  };
}

export function openPg(url: string): Db {
  const pool = new pg.Pool({
    connectionString: url,
    types: { getTypeParser: (id: number) => (id === int8 ? toNumber : pg.types.getTypeParser(id)) },
  });
  // 閒置連線被資料庫斷掉時 pool 會發 error 事件；沒人聽會讓行程崩潰。pool 會自己丟掉那條連線，下次查詢重新連線。
  pool.on('error', () => {});
  const runner = (target: Pick<pg.Pool, 'query'>): Pick<Db, 'query' | 'exec'> => ({
    async query<T>(sql: string, params?: readonly unknown[]) {
      const result = await target.query(sql, params ? [...params] : undefined);
      return result.rows as T[];
    },
    async exec(sql: string) {
      await target.query(sql);
    },
  });
  return {
    ...runner(pool),
    async transaction<T>(fn: (tx: Db) => Promise<T>) {
      const client = await pool.connect();
      // 借出期間斷線：錯誤會從進行中的查詢 reject，這裡只防止沒人聽的 error 事件讓行程崩潰
      const ignoreClientError = () => {};
      client.on('error', ignoreClientError);
      let brokenConnection: Error | undefined;
      try {
        await client.query('begin');
        const result = await fn(insideTransaction(runner(client)));
        await client.query('commit');
        return result;
      } catch (error) {
        try {
          await client.query('rollback');
        } catch (rollbackError) {
          // 回滾失敗代表連線已壞：往外丟的仍是 fn 原本的錯，壞連線交給 pool 丟掉
          brokenConnection = rollbackError as Error;
        }
        throw error;
      } finally {
        client.off('error', ignoreClientError);
        client.release(brokenConnection);
      }
    },
    async close() {
      await pool.end();
    },
  };
}

export async function openPglite(dataDir?: string): Promise<Db> {
  const pglite = await PGlite.create({ dataDir, parsers: { [int8]: toNumber } });
  return {
    ...pgliteRunner(pglite),
    // PGlite 的 transaction 在 fn 丟錯時自己回滾並把錯往外丟
    transaction: (fn) => pglite.transaction((tx) => fn(insideTransaction(pgliteRunner(tx)))),
    close: () => pglite.close(),
  };
}

export async function openDb(env: NodeJS.ProcessEnv = process.env): Promise<Db> {
  if (env.DATABASE_URL) return openPg(env.DATABASE_URL);
  if (env.PGLITE_DIR) return openPglite(env.PGLITE_DIR);
  throw new Error('沒有設定資料庫：請設定 DATABASE_URL（PostgreSQL）或 PGLITE_DIR（PGlite 資料目錄）');
}
