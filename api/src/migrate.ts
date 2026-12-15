import { readFileSync, readdirSync } from "node:fs";
import pg from "pg";
import { createBackup } from "./backup.ts";

const dir = new URL("../migrations/", import.meta.url);
export const knownMigrations = () => readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();

/** Applies api/migrations/*.sql in order, each in its own transaction, after a backup of any existing data. */
export async function migrate({ reset = false, backup = true } = {}) {
  const url = process.env.DATABASE_OWNER_URL;
  if (!url) throw new Error("DATABASE_OWNER_URL manquant : lancez npm run db:bootstrap.");
  const dbName = new URL(url).pathname.slice(1), isTest = dbName.endsWith("_test");
  if (!/^eco_paie_/.test(dbName)) throw new Error(`Refus : ${dbName} n'est pas une base ECO Paie.`);
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  try {
    if (reset) {
      if (!isTest) throw new Error("--reset est réservé à la base de test.");
      await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
    }
    await db.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    const done = new Set((await db.query("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
    const pending = knownMigrations().filter((f) => !done.has(f));
    if (backup && pending.length && done.size && !isTest) console.log(`Sauvegarde : ${await createBackup("avant-mise-a-jour")}`);
    for (const name of pending) {
      await db.query("BEGIN");
      try {
        await db.query(readFileSync(new URL(name, dir), "utf8"));
        await db.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
        await db.query("COMMIT");
      } catch (e) { await db.query("ROLLBACK"); throw e; }
      console.log(`[migrate] ${dbName} ← ${name}`);
    }
  } finally { await db.end(); }
}
