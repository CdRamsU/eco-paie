import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const KEEP_AUTO = 30;
export const backupDir = () => process.env.BACKUP_DIR || fileURLToPath(new URL("../../backups", import.meta.url));

export function pgTool(name: string) {
  const dirs = [process.env.PG_BIN, "/opt/homebrew/opt/postgresql@16/bin", "/usr/local/opt/postgresql@16/bin", "/usr/lib/postgresql/16/bin", "C:\\Program Files\\PostgreSQL\\16\\bin"];
  for (const d of dirs) for (const ext of ["", ".exe"]) if (d && existsSync(join(d, name + ext))) return join(d, name + ext);
  return name; // on PATH
}
/** Connection through the environment, so the password never appears in the process list. */
export function pgEnv() {
  const u = new URL(process.env.DATABASE_OWNER_URL!);
  return { database: u.pathname.slice(1), env: { ...process.env, PGHOST: u.hostname, PGPORT: u.port || "5432", PGUSER: u.username, PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: u.pathname.slice(1) } };
}

export interface Backup { name: string; at: string; size: number; auto: boolean }
export async function listBackups(): Promise<Backup[]> {
  const prefix = `${pgEnv().database}-`;
  const names = (await readdir(backupDir()).catch(() => [])).filter((n) => n.startsWith(prefix) && /^[\w-]+\.dump$/.test(n));
  const all = await Promise.all(names.map(async (name) => { const s = await stat(join(backupDir(), name)); return { name, at: s.mtime.toISOString(), size: s.size, auto: name.startsWith(`${prefix}auto-`) }; }));
  return all.sort((a, b) => b.at.localeCompare(a.at));
}

/** Writes to a temporary name, checks that the file can be read back, then gives it its final name. */
export async function createBackup(kind: "auto" | "manuel" | "avant-restauration" | "avant-mise-a-jour"): Promise<string> {
  const { database, env } = pgEnv(), dir = backupDir();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const d = new Date(), two = (n: number) => String(n).padStart(2, "0");
  const nameAt = () => `${database}-${kind}-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}.dump`;
  while (existsSync(join(dir, nameAt()))) d.setSeconds(d.getSeconds() + 1); // never over an existing backup
  const name = nameAt();
  const part = join(dir, `${name}.part`);
  try {
    await run(pgTool("pg_dump"), ["-Fc", "--exclude-table-data=sessions", "-f", part], { env });
    const { stdout } = await run(pgTool("pg_restore"), ["-l", part], { env });
    if (!/TABLE DATA public payments /.test(stdout)) throw new Error("Sauvegarde incomplète.");
    await chmod(part, 0o600);
    await rename(part, join(dir, name));
  } catch (e) { await rm(part, { force: true }); throw e; }
  if (kind === "auto") for (const old of (await listBackups()).filter((b) => b.auto).slice(KEEP_AUTO)) await rm(join(dir, old.name));
  return name;
}

/** One automatic backup per day, taken while the application runs. */
export function startDailyBackup() {
  const tick = async () => {
    try {
      const today = new Date().toDateString();
      if (!(await listBackups()).some((b) => b.auto && new Date(b.at).toDateString() === today)) console.log(`Sauvegarde automatique : ${await createBackup("auto")}`);
    } catch (e) { console.error("Échec de la sauvegarde automatique :", e); }
  };
  void tick();
  setInterval(tick, 3_600_000).unref();
}
