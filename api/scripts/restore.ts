// Replaces the whole ECO Paie database with a backup. The current data is backed up first.
//   npm run db:restore -- <file.dump> --remplacer
// All or nothing: if anything fails, the current data stays as it was.
import { existsSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { parseArgs } from "node:util";
import { backupDir, pgEnv } from "../src/backup.ts";
import { pool } from "../src/db.ts";
import { restoreDump } from "../src/restore.ts";

const { positionals: [arg], values } = parseArgs({ allowPositionals: true, options: { remplacer: { type: "boolean" } } });
const file = [arg ?? "", join(backupDir(), basename(arg ?? "")), join(process.env.INIT_CWD ?? "", arg ?? "")].find((f) => arg && isAbsolute(f) && existsSync(f));
if (!file) { console.error("Indiquez un fichier de sauvegarde (.dump)."); process.exit(1); }
const { database } = pgEnv();
if (!values.remplacer) { console.error(`Toutes les données de ${database} seront remplacées par ${file}.\nPour confirmer, relancez avec --remplacer.`); process.exit(1); }

try {
  console.log(`Données actuelles sauvegardées : ${await restoreDump(file)}`);
  console.log("Restauration terminée. Redémarrez ECO Paie et reconnectez-vous.");
} catch (e) { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; } finally { await pool.end(); }
