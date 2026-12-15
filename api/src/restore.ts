import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { type NextFunction, type Request, type RequestHandler, type Response, Router } from "express";
import { z } from "zod";
import { login, requireRole, requireUser } from "./auth.ts";
import { backupDir, createBackup, listBackups, pgEnv, pgTool } from "./backup.ts";
import { audit, pool } from "./db.ts";
import { HttpError } from "./errors.ts";
import { addDrive, changePassword, copyNow, externalStatus, listCopies, listDrives, openCopy, readCopy, removeDrive } from "./external.ts";
import { knownMigrations, migrate } from "./migrate.ts";
import { onNetwork } from "./network.ts";

const unreadable = () => new HttpError(409, "Cette sauvegarde est abîmée ou n’est pas une sauvegarde ECO Paie. Rien n’a changé.");

/** Runs a PostgreSQL program without blocking the app, and gives back what it wrote. */
function pgRun(tool: string, args: string[], input?: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn(pgTool(tool), args, { env: { ...pgEnv().env, PGOPTIONS: "-c client_min_messages=warning -c lock_timeout=30s" }, windowsHide: true });
    const out: Buffer[] = [], err: Buffer[] = [];
    p.stdout.on("data", (c) => out.push(c)); p.stderr.on("data", (c) => err.push(c));
    p.on("error", reject); p.stdin.on("error", () => {}); // it stopped reading: the exit code says why
    p.on("close", (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`${tool} (${code}) ${Buffer.concat(err).toString().slice(0, 2000)}`))));
    p.stdin.end(input);
  });
}

// ----- What a backup contains
export interface Summary { school: string | null; staff: number; payments: number; lastPayment: string | null; at: string | null }
/** Read from the backup itself, so it is what would really be restored. */
async function inspect(file: string): Promise<Summary> {
  const [list, data] = await Promise.all([pgRun("pg_restore", ["-l", file]), pgRun("pg_restore", ["-a", "-n", "public", "-t", "school", "-t", "staff", "-t", "payments", "-t", "schema_migrations", "-f", "-", file])]).catch(() => { throw unreadable(); });
  const tables = new Map<string, Record<string, string | null>[]>();
  let rows: Record<string, string | null>[] | null = null, columns: string[] = [];
  const unescape = (v: string) => (v === "\\N" ? null : v.replace(/\\(.)/g, (_, c: string) => ({ n: "\n", r: "\r", t: "\t" })[c] ?? c));
  for (const line of data.toString("utf8").split(/\r?\n/)) {
    const head = /^COPY public\.(\w+) \((.+)\) FROM stdin;$/.exec(line);
    if (head) { rows = []; tables.set(head[1]!, rows); columns = head[2]!.split(", "); }
    else if (line === "\\.") rows = null;
    else if (rows) { const v = line.split("\t"); rows.push(Object.fromEntries(columns.map((c, i) => [c, unescape(v[i] ?? "\\N")]))); }
  }
  const done = tables.get("schema_migrations"), payments = tables.get("payments")?.filter((p) => !p.reversed_at), known = new Set(knownMigrations());
  if (!done?.length || !payments) throw unreadable();
  if (done.some((m) => !known.has(m.name!))) throw new HttpError(409, "Cette sauvegarde vient d’une version plus récente. Installez d’abord la dernière version d’ECO Paie.");
  const when = /Archive created at (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})/.exec(list.toString("utf8"));
  const last = payments.map((p) => Date.parse(p.paid_at!.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00"))).reduce((a, b) => Math.max(a, b), 0);
  return { school: tables.get("school")?.[0]?.name ?? null, staff: tables.get("staff")?.length ?? 0, payments: payments.length, lastPayment: last ? new Date(last).toISOString() : null, at: when ? `${when[1]}T${when[2]}` : null };
}
async function current(): Promise<Summary> {
  const { rows: [r] } = await pool.query(`SELECT (SELECT name FROM school) AS school, (SELECT count(*)::int FROM staff) AS staff, (SELECT count(*)::int FROM payments WHERE reversed_at IS NULL) AS payments, (SELECT max(paid_at) FROM payments WHERE reversed_at IS NULL) AS "lastPayment"`);
  return { ...r, at: null };
}

// ----- Replacing the data
const HEAD = "DROP SCHEMA public CASCADE;\nCREATE SCHEMA public;\nGRANT USAGE ON SCHEMA public TO eco_paie_app;\n";
/** In one transaction: everything is replaced, or nothing is. */
async function replaceWith(file: string) {
  const sql = await pgRun("pg_restore", ["-n", "public", "-f", "-", file]).catch(() => { throw unreadable(); });
  if (!/CREATE TABLE public\.payments /.test(sql.toString("latin1"))) throw unreadable();
  await pgRun("psql", ["-X", "-q", "-o", process.platform === "win32" ? "NUL" : "/dev/null", "--single-transaction", "-v", "ON_ERROR_STOP=1"], Buffer.concat([Buffer.from(HEAD), sql, Buffer.from("\nDELETE FROM public.sessions;\n")]));
}
let busy = false;
export const isRestoring = () => busy;
/** Saves the current data, replaces it, and brings an older backup up to date. Returns the name of the safety backup. */
export async function restoreDump(file: string): Promise<string> {
  if (busy) throw new HttpError(409, "Une restauration est déjà en cours.");
  busy = true;
  try {
    const safety = await createBackup("avant-restauration");
    try { await replaceWith(file); } catch (e) { if (e instanceof HttpError) throw e; console.error(e); throw new HttpError(500, "La restauration a échoué. Les données actuelles n’ont pas changé."); }
    try { await migrate({ backup: false }); } catch (e) {
      console.error(e);
      await replaceWith(join(backupDir(), safety));
      throw new HttpError(500, "Cette sauvegarde n’a pas pu être mise à jour. Les données d’avant ont été remises.");
    }
    return safety;
  } finally { busy = false; }
}

// ----- Screens
// Between « this is what it contains » and « restore it », the decrypted backup waits here, for ten minutes at most.
const TEMP = /^restauration-.*\.tmp$/;
const temp = () => join(backupDir(), `restauration-${randomUUID()}.tmp`);
let pending: { token: string; file: string; summary: Summary; owner: string | null; own: boolean; timer: NodeJS.Timeout } | null = null;
async function forget() { const p = pending; pending = null; if (p) { clearTimeout(p.timer); if (p.own) await rm(p.file, { force: true }); } }
/** Nothing decrypted is left behind if the computer was switched off meanwhile. */
export async function cleanRestoreFiles() { for (const n of (await readdir(backupDir()).catch(() => [])).filter((x) => TEMP.test(x))) await rm(join(backupDir(), n), { force: true }); }

/** An administrator, or anyone in front of a new installation that has no account yet. Never over the network. */
async function inCharge(req: Request, res: Response, next: NextFunction) {
  if (onNetwork()) throw new HttpError(403, "Pour votre sécurité, faites ceci sur l’ordinateur où ECO Paie est installé.");
  if (!(await pool.query("SELECT 1 FROM users LIMIT 1")).rowCount) return next();
  await requireUser(req, res, () => requireRole("admin")(req, res, next));
}
const recovery = z.string().min(12, "Le mot de passe de récupération doit avoir au moins 12 caractères.").max(200);
const uploads = new Set<string>();
const openBody = z.object({
  from: z.union([z.object({ drive: z.string().max(100), file: z.string().max(100) }), z.object({ upload: z.uuid() }), z.object({ local: z.string().max(200) })]),
  password: z.string().max(200).default(""),
});
const MAX_UPLOAD = 1024 ** 3;

export function sauvegardes() {
  const r = Router(), admin: RequestHandler = (req, res, next) => inCharge(req, res, () => { if (!req.user) throw new HttpError(401, "Connectez-vous pour continuer."); next(); });

  r.get("/external", admin, async (_req, res) => { res.json(await externalStatus()); });
  r.get("/external/drives", admin, async (_req, res) => { res.json(await listDrives(true)); });
  r.post("/external/drives", admin, async (req, res) => {
    const b = z.object({ path: z.string().min(1).max(500), password: recovery.optional() }).parse(req.body);
    await addDrive(b.path, b.password);
    const s = await externalStatus();
    await audit(pool, req.user!.id, "external.added", null, { name: s.drives.at(-1)?.name });
    res.status(201).json(s);
  });
  r.delete("/external/drives/:id", admin, async (req, res) => {
    const name = (await externalStatus(false)).drives.find((d) => d.id === req.params.id)?.name;
    if (!name) throw new HttpError(404, "Disque introuvable.");
    await removeDrive(req.params.id as string);
    await audit(pool, req.user!.id, "external.removed", null, { name });
    res.json(await externalStatus());
  });
  r.post("/external/copy", admin, async (_req, res) => { await copyNow(); res.json(await externalStatus()); });
  r.put("/external/password", admin, async (req, res) => {
    await changePassword(z.object({ password: recovery }).parse(req.body).password);
    await audit(pool, req.user!.id, "external.password_changed", null);
    res.json(await externalStatus());
  });

  r.get("/restore/copies", inCharge, async (_req, res) => { res.json(await listCopies()); });
  r.post("/restore/upload", inCharge, async (req, res) => {
    if (!req.is("application/octet-stream")) throw new HttpError(400, "Choisissez un fichier .ecopaie.");
    await mkdir(backupDir(), { recursive: true, mode: 0o700 });
    for (const old of uploads) { uploads.delete(old); await rm(join(backupDir(), `restauration-${old}.tmp`), { force: true }); }
    const id = randomUUID(), file = join(backupDir(), `restauration-${id}.tmp`);
    let size = 0;
    const limit = new Transform({ transform(c, _e, done) { size += c.length; done(size > MAX_UPLOAD ? new HttpError(413, "Ce fichier est trop grand.") : null, c); } });
    try { await pipeline(req, limit, createWriteStream(file, { mode: 0o600 })); } catch (e) { await rm(file, { force: true }); throw e; }
    uploads.add(id);
    res.status(201).json({ upload: id });
  });
  r.post("/restore/open", inCharge, async (req, res) => {
    const { from, password } = openBody.parse(req.body);
    await forget();
    let file: string, own = true;
    if ("local" in from) {
      if (!req.user || !(await listBackups()).some((b) => b.name === from.local)) throw new HttpError(404, "Sauvegarde introuvable.");
      file = join(backupDir(), from.local); own = false;
    } else {
      if ("upload" in from && !uploads.has(from.upload)) throw new HttpError(404, "Choisissez de nouveau le fichier.");
      const data = await openCopy("upload" in from ? await readFile(join(backupDir(), `restauration-${from.upload}.tmp`)) : await readCopy(from.drive, from.file), password);
      await mkdir(backupDir(), { recursive: true, mode: 0o700 });
      file = temp();
      await writeFile(file, data, { mode: 0o600 });
    }
    try {
      const summary = await inspect(file), token = randomUUID();
      await forget(); // another window may have opened one meanwhile
      pending = { token, file, summary, owner: req.user?.id ?? null, own, timer: setTimeout(() => void forget(), 10 * 60_000).unref() };
      if ("upload" in from) { uploads.delete(from.upload); await rm(join(backupDir(), `restauration-${from.upload}.tmp`), { force: true }); }
      res.json({ token, backup: summary, current: req.user ? await current() : null });
    } catch (e) { if (own) await rm(file, { force: true }); throw e; }
  });
  r.post("/restore/run", inCharge, async (req, res) => {
    const b = z.object({ token: z.uuid(), password: z.string().max(200).default("") }).parse(req.body);
    if (req.user) await login(req.user.username, b.password).catch((e) => { throw e instanceof HttpError && e.status === 401 ? new HttpError(403, "Votre mot de passe est incorrect. Rien n’a changé.") : e; });
    const p = pending;
    if (!p || p.token !== b.token || p.owner !== (req.user?.id ?? null)) throw new HttpError(409, "Le délai est dépassé. Choisissez de nouveau la sauvegarde.");
    pending = null; clearTimeout(p.timer);
    try {
      const empty = !req.user && (await current()).staff === 0, safety = await restoreDump(p.file);
      await audit(pool, null, "backup.restored", null, { by: req.user?.displayName ?? null, at: p.summary.at });
      if (empty) await rm(join(backupDir(), safety), { force: true }); // a new computer: there was nothing to keep
      await createBackup("manuel").catch((e) => console.error("Sauvegarde après restauration :", e)); // so the next copy holds the restored data
    } finally { if (p.own) await rm(p.file, { force: true }); }
    res.json({ ok: true });
  });
  return r;
}
