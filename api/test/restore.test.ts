import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { pool } from "../src/db.ts";
import { copySoon, newKey, openCopy, seal } from "../src/external.ts";

if (!process.env.DATABASE_URL?.endsWith("/eco_paie_test")) throw new Error("Tests réservés à eco_paie_test.");
const root = mkdtempSync(join(tmpdir(), "eco-paie-"));
const volumes = join(root, "volumes"), usb = join(volumes, "CLE USB"), folder = join(usb, "ECO Sauvegardes", "ECO Paie");
process.env.BACKUP_DIR = join(root, "backups");
process.env.ECO_PAIE_VOLUMES = volumes;
const app = createApp(), owner = new pg.Pool({ connectionString: process.env.DATABASE_OWNER_URL });
owner.on("error", () => {});
const PW = "une phrase de test", SECRET = "récupération 2026", WIPE = "TRUNCATE school, users, departments, staff, pay_periods, audit_logs, outbox_events CASCADE";
let admin = "";
const call = (method: "get" | "post" | "put" | "delete", path: string, cookie = admin, body?: object) => { const r = request(app)[method](`/api${path}`).set("x-eco-paie", "1").set("cookie", cookie); return body ? r.send(body) : r; };
const cookieOf = (r: request.Response) => r.headers["set-cookie"]![0]!.split(";")[0]!;
const setup = async () => { admin = cookieOf(await call("post", "/setup", "", { schoolName: "École d’Évêché", location: "", displayName: "Admin", username: "admin", password: PW }).expect(201)); };
const signIn = async () => { admin = cookieOf(await call("post", "/login", "", { username: "admin", password: PW }).expect(200)); };
const hire = (name: string) => call("post", "/staff", admin, { identity: { fullName: name, jobTitle: "", subject: "", contractType: "Temps plein", department: "Primaire" }, terms: { from: "2026-01", base: 100, allowance: 0, schoolFeeDeduction: 0, active: true } }).expect(201);
const names = async () => (await call("get", "/staff")).body.staff.map((s: { fullName: string }) => s.fullName);
const leftovers = () => readdirSync(process.env.BACKUP_DIR!).filter((n) => /\.(tmp|part)$/.test(n));

beforeAll(async () => { mkdirSync(usb, { recursive: true }); await owner.query(WIPE); await setup(); });
afterAll(async () => { await pool.end(); await owner.end(); rmSync(root, { recursive: true, force: true }); });

test("chiffrement : mauvais mot de passe et fichier modifié sont refusés", async () => {
  const data = Buffer.from("salaires secrets ".repeat(100)), file = seal(data, await newKey(SECRET));
  expect(file.includes("salaires")).toBe(false);
  expect((await openCopy(file, SECRET)).equals(data)).toBe(true);
  expect((await openCopy(file, SECRET.normalize("NFD"))).equals(data)).toBe(true); // accents typed on another computer
  await expect(openCopy(file, "autre mot de passe")).rejects.toThrow("incorrect");
  for (const i of [45, 60, file.length - 1]) { const bad = Buffer.from(file); bad[i]! ^= 1; await expect(openCopy(bad, SECRET)).rejects.toThrow("abîmée"); }
  await expect(openCopy(file.subarray(0, 500), SECRET)).rejects.toThrow("abîmée");
  await expect(openCopy(file.subarray(0, 30), SECRET)).rejects.toThrow("abîmée");
  await expect(openCopy(Buffer.from("PGDMP"), SECRET)).rejects.toThrow("ECO Paie");
});

test("copie sur un disque, rattrapage quand il est rebranché, puis restauration par-dessus des données", async () => {
  await hire("Zoé Écran");
  expect((await call("get", "/external/drives")).body).toMatchObject([{ name: "CLE USB", path: usb, writable: true, id: null }]);
  expect((await call("post", "/external/drives", admin, { path: usb })).status).toBe(400); // no password
  expect((await call("post", "/external/drives", admin, { path: usb, password: "court" })).status).toBe(400);
  expect((await call("post", "/external/drives", admin, { path: root, password: SECRET })).status).toBe(404); // not a drive
  const added = await call("post", "/external/drives", admin, { path: usb, password: SECRET });
  expect(added.status).toBe(201);
  expect(added.body).toMatchObject({ configured: true, drives: [{ name: "CLE USB", connected: true, error: null }] });
  expect(JSON.stringify(added.body)).not.toContain("key");
  const config = join(process.env.BACKUP_DIR!, "disques.json");
  expect(readFileSync(config, "utf8")).not.toContain(SECRET);
  if (process.platform !== "win32") expect(statSync(config).mode & 0o077).toBe(0);
  const copies = () => readdirSync(folder).filter((n) => n.endsWith(".ecopaie"));
  expect(copies()).toHaveLength(1);
  expect(readFileSync(join(folder, copies()[0]!)).includes("PGDMP")).toBe(false);
  expect((await call("get", "/dashboard")).body.external).toMatchObject({ drives: 1, lastCopy: expect.any(String) });

  // A newer backup is copied once, without being asked.
  await new Promise((r) => setTimeout(r, 1100));
  await call("post", "/backups").expect(201);
  await copySoon(); await copySoon();
  expect(copies()).toHaveLength(2);

  const [newest] = (await call("get", "/restore/copies")).body;
  await hire("Arrivé Après");
  const from = { drive: newest.drive, file: newest.file };
  expect((await call("post", "/restore/open", admin, { from, password: "mauvais mot de passe" })).status).toBe(409);
  expect((await call("post", "/restore/open", admin, { from: { drive: newest.drive, file: "../../../disques.json" }, password: SECRET })).status).toBe(404);
  const opened = await call("post", "/restore/open", admin, { from, password: SECRET });
  expect(opened.body).toMatchObject({ backup: { school: "École d’Évêché", staff: 1, payments: 0 }, current: { staff: 2 } });
  expect((await call("post", "/restore/run", admin, { token: opened.body.token, password: "pas le mien" })).status).toBe(403);
  expect(await names()).toEqual(["Arrivé Après", "Zoé Écran"]);
  expect((await call("post", "/restore/run", admin, { token: opened.body.token, password: PW })).status).toBe(200);
  expect((await call("get", "/me")).status).toBe(401); // everybody signs in again
  await signIn();
  expect(await names()).toEqual(["Zoé Écran"]);
  expect((await call("get", "/audit")).body.rows[0]).toMatchObject({ action: "backup.restored", details: { by: "Admin" } });
  expect(leftovers()).toEqual([]);

  // Going back to the data as it was before.
  const before = (await call("get", "/backups")).body.backups.find((b: { name: string }) => b.name.includes("avant-restauration"));
  const undo = await call("post", "/restore/open", admin, { from: { local: before.name } });
  expect(undo.body.backup.staff).toBe(2);
  await call("post", "/restore/run", admin, { token: undo.body.token, password: PW }).expect(200);
  await signIn();
  expect(await names()).toEqual(["Arrivé Après", "Zoé Écran"]);
});

test("nouvel ordinateur : restaurer un fichier avant de créer un compte", async () => {
  const [copy] = (await call("get", "/restore/copies")).body, file = readFileSync(join(folder, copy.file));
  expect((await call("post", "/restore/open", "", { from: { drive: copy.drive, file: copy.file }, password: SECRET })).status).toBe(401); // there are accounts
  await owner.query(WIPE);
  rmSync(process.env.BACKUP_DIR!, { recursive: true });
  expect((await call("get", "/external", "")).status).toBe(401);
  process.env.ECO_PAIE_NETWORK = "1";
  try { expect((await call("get", "/restore/copies", "")).status).toBe(403); } finally { delete process.env.ECO_PAIE_NETWORK; }
  const send = (b: Buffer) => call("post", "/restore/upload", "").set("content-type", "application/octet-stream").send(b);
  const junk = await send(Buffer.from("rien"));
  expect((await call("post", "/restore/open", "", { from: { upload: junk.body.upload }, password: SECRET })).status).toBe(409);
  const up = await send(file);
  const opened = await call("post", "/restore/open", "", { from: { upload: up.body.upload }, password: SECRET });
  expect(opened.body).toMatchObject({ backup: { school: "École d’Évêché" }, current: null });
  await call("post", "/restore/run", "", { token: opened.body.token }).expect(200);
  await signIn();
  expect(await names()).toContain("Zoé Écran");
  expect((await call("get", "/external")).body).toMatchObject({ configured: false }); // a spare computer never writes on the school's drive by itself
  expect((await call("get", "/backups")).body.backups.some((b: { name: string }) => b.name.includes("avant-restauration"))).toBe(false);
  expect(leftovers()).toEqual([]);
});

test("une sauvegarde illisible ou plus récente ne change rien", async () => {
  const key = await newKey(SECRET), id = "11111111-1111-4111-8111-111111111111";
  writeFileSync(join(folder, "disque.json"), JSON.stringify({ id }));
  writeFileSync(join(folder, "ECO-Paie-2099-01-01-000000.ecopaie"), seal(Buffer.from("PGDMP pas une vraie sauvegarde"), key));
  expect((await call("post", "/restore/open", admin, { from: { drive: id, file: "ECO-Paie-2099-01-01-000000.ecopaie" }, password: SECRET })).body.error).toContain("abîmée");
  await owner.query("INSERT INTO schema_migrations (name) VALUES ('9999_futur.sql')");
  const { body: b } = await call("post", "/backups");
  await owner.query("DELETE FROM schema_migrations WHERE name = '9999_futur.sql'");
  expect((await call("post", "/restore/open", admin, { from: { local: b.name } })).body.error).toContain("plus récente");
  expect(await names()).toContain("Zoé Écran");
  expect(leftovers()).toEqual([]);
});
