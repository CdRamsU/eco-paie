// Encrypted copies of the backups on external drives. The recovery password is never stored: only the key made from it,
// in a file that never leaves this computer, so that the daily copy needs nobody. The drive alone is useless to a thief.
import { execFile } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { access, mkdir, open, readFile, readdir, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { type Backup, backupDir, createBackup, listBackups } from "./backup.ts";
import { HttpError } from "./errors.ts";
import { deriveKey } from "./password.ts";

// File: magic (8) · salt (16) · check (16) · iv (12) · encrypted backup · tag (16). The first 52 bytes are authenticated too.
const MAGIC = Buffer.from("ECOPAIE1"), HEAD = 52, TAG = 16;
const KDF = { memory: 65_536, passes: 3, parallelism: 1, tagLength: 48 }; // 32 bytes to encrypt, 16 to recognise a wrong password
const KEEP = 30;
const FOLDER = join("ECO Sauvegardes", "ECO Paie"), MARKER = "disque.json";
const COPY = /^ECO-Paie-(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})(\d{2})\.ecopaie$/;

interface Key { salt: string; key: string }
interface Known { id: string; name: string; copiedAt: string | null; last: string | null; error: string | null }
interface Config extends Key { drives: Known[] }
export interface Drive { path: string; name: string; writable: boolean; id: string | null }

// ----- Encryption
const derive = (password: string, salt: Buffer) => deriveKey(password.normalize("NFKC"), salt, KDF);
export async function newKey(password: string): Promise<Key> {
  const salt = randomBytes(16);
  return { salt: salt.toString("base64"), key: (await derive(password, salt)).toString("base64") };
}
export function seal(data: Buffer, k: Key): Buffer {
  const key = Buffer.from(k.key, "base64"), iv = randomBytes(12);
  const head = Buffer.concat([MAGIC, Buffer.from(k.salt, "base64"), key.subarray(32), iv]);
  const c = createCipheriv("aes-256-gcm", key.subarray(0, 32), iv).setAAD(head);
  return Buffer.concat([head, c.update(data), c.final(), c.getAuthTag()]);
}
const damaged = () => new HttpError(409, "Cette sauvegarde est abîmée. Choisissez-en une autre. Rien n’a changé.");
function unseal(file: Buffer, key: Buffer): Buffer {
  if (!timingSafeEqual(file.subarray(24, 40), key.subarray(32))) throw new HttpError(409, "Mot de passe de récupération incorrect. Rien n’a changé.");
  try {
    const d = createDecipheriv("aes-256-gcm", key.subarray(0, 32), file.subarray(40, HEAD), { authTagLength: TAG }).setAAD(file.subarray(0, HEAD)).setAuthTag(file.subarray(-TAG));
    return Buffer.concat([d.update(file.subarray(HEAD, -TAG)), d.final()]);
  } catch { throw damaged(); }
}
export async function openCopy(file: Buffer, password: string): Promise<Buffer> {
  if (!file.subarray(0, 8).equals(MAGIC)) throw new HttpError(409, "Ce fichier n’est pas une copie ECO Paie (.ecopaie).");
  if (file.length < HEAD + TAG) throw damaged();
  return unseal(file, await derive(password, file.subarray(8, 24)));
}

// ----- What this computer remembers
const configFile = () => join(backupDir(), "disques.json");
async function readConfig(): Promise<Config | null> {
  try { return JSON.parse(await readFile(configFile(), "utf8")); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
}
async function writeConfig(c: Config) {
  await mkdir(backupDir(), { recursive: true, mode: 0o700 });
  const part = `${configFile()}.${randomUUID()}.part`;
  await writeFile(part, JSON.stringify(c), { mode: 0o600 });
  await rename(part, configFile());
}
/** One change or copy at a time. */
let queue: Promise<unknown> = Promise.resolve();
function alone<T>(run: () => Promise<T>): Promise<T> { const next = queue.then(run, run); queue = next.catch(() => {}); return next; }

/** The download of a backup is encrypted too, once there is a recovery password. */
export async function sealForDownload(data: Buffer): Promise<Buffer | null> { const c = await readConfig(); return c && seal(data, c); }

// ----- Drives
/** The names people gave their drives on Windows, such as « CLEUSB ». Slow: only for the screens. Without an answer, the letter is enough. */
async function windowsLabels(): Promise<Map<string, string>> {
  const script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; [IO.DriveInfo]::GetDrives() | Where-Object IsReady | ForEach-Object { \"$($_.Name)|$($_.VolumeLabel)\" }";
  const exe = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const out = await promisify(execFile)(exe, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { timeout: 20_000, windowsHide: true }).then((r) => r.stdout, () => "");
  return new Map(out.split(/\r?\n/).filter((l) => l.includes("|")).map((l) => { const i = l.indexOf("|"); return [l.slice(0, i).replace(/^\uFEFF/, ""), l.slice(i + 1).trim()]; }));
}
export async function listDrives(names = false): Promise<Drive[]> {
  const found: { path: string; name: string }[] = [];
  const test = process.env.ECO_PAIE_VOLUMES; // tests: plain folders instead of drives
  if (process.platform === "win32" && !test) {
    const system = (process.env.SystemDrive ?? "C:").toUpperCase();
    for (const l of "DEFGHIJKLMNOPQRSTUVWXYZ") if (`${l}:` !== system) { const s = await statfs(`${l}:\\`).catch(() => null); if (s?.blocks) found.push({ path: `${l}:\\`, name: `Disque ${l}:` }); }
    if (names && found.length) { const labels = await windowsLabels(); for (const d of found) { const label = labels.get(d.path); if (label) d.name = `${label} (${d.path.slice(0, 2)})`; } }
  } else {
    const root = test ?? "/Volumes", system = (await stat("/")).dev;
    for (const name of await readdir(root).catch(() => [])) {
      const path = join(root, name), s = await stat(path).catch(() => null);
      if (!name.startsWith(".") && s?.isDirectory() && (test || s.dev !== system)) found.push({ path, name });
    }
  }
  return Promise.all(found.map(async (d) => ({
    ...d, writable: await access(d.path, constants.W_OK).then(() => true, () => false),
    id: await readFile(join(d.path, FOLDER, MARKER), "utf8").then((t) => { const { id } = JSON.parse(t); return typeof id === "string" ? id : null; }).catch(() => null),
  })));
}

export interface Copy { drive: string; driveName: string; file: string; at: string; size: number }
const copyNames = async (d: Drive) => (await readdir(join(d.path, FOLDER)).catch(() => [])).filter((n) => COPY.test(n)).sort().reverse();
export async function listCopies(): Promise<Copy[]> {
  const all: Copy[] = [];
  for (const d of await listDrives(true)) if (d.id) for (const file of await copyNames(d)) {
    const [, day, h, m, s] = COPY.exec(file)!, info = await stat(join(d.path, FOLDER, file)).catch(() => null);
    if (info) all.push({ drive: d.id, driveName: d.name, file, at: `${day}T${h}:${m}:${s}`, size: info.size });
  }
  return all.sort((a, b) => b.at.localeCompare(a.at));
}
/** Only files we listed ourselves: never a path sent by the browser. */
export async function readCopy(drive: string, file: string): Promise<Buffer> {
  const d = COPY.test(file) ? (await listDrives()).find((x) => x.id === drive) : undefined;
  if (!d) throw new HttpError(404, "Cette copie est introuvable. Rebranchez le disque.");
  return readFile(join(d.path, FOLDER, file)).catch(() => { throw new HttpError(409, "Cette copie ne peut pas être lue. Rebranchez le disque ou choisissez-en une autre."); });
}

function explain(e: unknown): string {
  if (e instanceof HttpError) return e.message;
  console.error("Copie sur le disque externe :", e);
  switch ((e as NodeJS.ErrnoException).code) {
    case "ENOSPC": return "Le disque est plein.";
    case "EROFS": return "Ce disque est en lecture seule sur cet ordinateur.";
    case "EPERM": case "EACCES": return process.platform === "darwin" ? "macOS empêche ECO Paie d’écrire sur ce disque. Autorisez-le dans Réglages Système > Confidentialité et sécurité > Fichiers et dossiers." : "Windows empêche ECO Paie d’écrire sur ce disque.";
    default: return "La copie a échoué. Rebranchez le disque puis réessayez.";
  }
}

/** The newest real state of the data. Backups taken before a restore or an update hold data that was replaced. */
const newest = async (): Promise<Backup | undefined> => (await listBackups()).find((b) => /-(auto|manuel)-\d{8}-\d{6}\.dump$/.test(b.name));
const nameOf = (b: Backup) => { const [, y, mo, d, t] = /-(\d{4})(\d{2})(\d{2})-(\d{6})\.dump$/.exec(b.name)!; return `ECO-Paie-${y}-${mo}-${d}-${t}.ecopaie`; };

/** Writes under a temporary name, reads the file back from the drive, decrypts it, and only then gives it its name. */
async function copyTo(d: Drive, b: Backup, k: Key) {
  const dir = join(d.path, FOLDER), part = join(dir, `${randomUUID()}.part`), data = await readFile(join(backupDir(), b.name));
  try {
    for (const old of (await readdir(dir)).filter((n) => n.endsWith(".part"))) await rm(join(dir, old), { force: true });
    const f = await open(part, "wx", 0o600);
    try { await f.writeFile(seal(data, k)); await f.sync(); } finally { await f.close(); }
    if (!unseal(await readFile(part), Buffer.from(k.key, "base64")).equals(data)) throw damaged();
    await rename(part, join(dir, nameOf(b)));
  } catch (e) { await rm(part, { force: true }).catch(() => {}); throw e; }
  for (const old of (await copyNames(d)).slice(KEEP)) await rm(join(dir, old), { force: true });
}

const retryAt = new Map<string, number>(); // after a failure, not every minute
/** Copies the newest backup to every known drive that is connected and does not have it yet. */
async function copyAll(force: boolean) {
  const c = await readConfig(), b = c?.drives.length ? await newest() : undefined;
  if (!c || !b) return;
  const waiting = c.drives.filter((k) => force || (k.last !== b.name && (retryAt.get(k.id) ?? 0) < Date.now()));
  if (!waiting.length) return;
  const connected = await listDrives();
  let changed = false;
  for (const k of waiting) {
    const d = connected.find((x) => x.id === k.id);
    if (!d) continue;
    changed = true;
    try { await copyTo(d, b, c); Object.assign(k, { copiedAt: new Date().toISOString(), last: b.name, error: null }); }
    catch (e) { k.error = explain(e); retryAt.set(k.id, Date.now() + 15 * 60_000); }
  }
  if (changed) await writeConfig(c);
}

// ----- Used by the screens
export interface External { configured: boolean; lastCopy: string | null; drives: (Omit<Known, "last"> & { connected: boolean })[] }
export async function externalStatus(look = true): Promise<External> {
  const c = await readConfig(), here = new Set(look && c?.drives.length ? (await listDrives()).map((d) => d.id) : []);
  const drives = (c?.drives ?? []).map(({ last: _, ...d }) => ({ ...d, connected: here.has(d.id) }));
  return { configured: !!c, drives, lastCopy: drives.map((d) => d.copiedAt).filter((x) => x !== null).sort().at(-1) ?? null };
}
export const addDrive = (path: string, password?: string) => alone(async () => {
  const d = (await listDrives(true)).find((x) => x.path === path);
  if (!d) throw new HttpError(404, "Ce disque n’est plus branché.");
  const c = (await readConfig()) ?? (password ? { ...(await newKey(password)), drives: [] } : null);
  if (!c) throw new HttpError(400, "Choisissez un mot de passe de récupération.");
  try {
    if (!d.id) { await mkdir(join(d.path, FOLDER), { recursive: true }); d.id = randomUUID(); await writeFile(join(d.path, FOLDER, MARKER), JSON.stringify({ id: d.id })); }
    await createBackup("manuel"); // the first copy holds the data as it is now
    const b = (await newest())!;
    await copyTo(d, b, c);
    await writeConfig({ ...c, drives: [...c.drives.filter((k) => k.id !== d.id), { id: d.id, name: d.name, copiedAt: new Date().toISOString(), last: b.name, error: null }] });
  } catch (e) { throw new HttpError(409, explain(e)); }
});
export const removeDrive = (id: string) => alone(async () => { const c = await readConfig(); if (c) await writeConfig({ ...c, drives: c.drives.filter((d) => d.id !== id) }); });
export const copyNow = () => alone(async () => {
  if (!(await externalStatus()).drives.some((d) => d.connected)) throw new HttpError(409, "Branchez d’abord le disque de sauvegarde.");
  await createBackup("manuel"); await copyAll(true);
});
/** Older copies keep the password they were made with. */
export const changePassword = (password: string) => alone(async () => {
  const c = await readConfig();
  if (!c) throw new HttpError(409, "Choisissez d’abord un disque.");
  await writeConfig({ ...c, ...(await newKey(password)), drives: c.drives.map((d) => ({ ...d, last: null })) });
  await copyAll(true);
});
export const copySoon = () => alone(() => copyAll(false)).catch((e) => console.error("Copies externes :", e));
export function startExternalCopies() { setTimeout(copySoon, 15_000).unref(); setInterval(copySoon, 60_000).unref(); }
