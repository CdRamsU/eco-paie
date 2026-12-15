import pg from "pg";

// Money reaches the browser as numbers for display only; every calculation happens in SQL (payroll_lines).
pg.types.setTypeParser(pg.types.builtins.NUMERIC, Number);
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
export type Db = pg.Pool | pg.PoolClient;

export async function tx<T>(run: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await run(db);
    await db.query("COMMIT");
    return result;
  } catch (e) {
    await db.query("ROLLBACK").catch(() => {});
    throw e;
  } finally { db.release(); }
}

export async function audit(db: Db, userId: string | null, action: string, entityId: string | null, details: object = {}) {
  await db.query("INSERT INTO audit_logs (user_id, action, entity_id, details) VALUES ($1, $2, $3, $4)", [userId, action, entityId, details]);
}

/** Sums of USD amounts, each with its equivalent in francs: every line at its own rate, rounded to the franc. */
export const sums = (columns: Record<string, string>, rate: string, filter = "") => Object.entries(columns)
  .map(([name, col]) => `coalesce(sum(${col})${filter}, 0) AS "${name}", sum(round(${col} * ${rate}))${filter} AS "${name}Cdf"`).join(", ");

/** Events for future connections (EcolePOS, ECO Appel). Ids and amounts only: never names or signatures. */
export async function emit(db: Db, type: string, payload: object) {
  await db.query("INSERT INTO outbox_events (event_type, payload) VALUES ($1, $2)", [type, payload]);
}
