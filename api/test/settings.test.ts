import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { pool } from "../src/db.ts";
import { hashPassword } from "../src/password.ts";

if (!process.env.DATABASE_URL?.endsWith("/eco_paie_test")) throw new Error("Tests réservés à eco_paie_test.");
const app = createApp();
const owner = new pg.Pool({ connectionString: process.env.DATABASE_OWNER_URL });
const PW = "une phrase de test", NEXT = "une autre phrase de test";
const dir = mkdtempSync(join(tmpdir(), "eco-paie-"));
process.env.BACKUP_DIR = dir;
let root = "", accountant = "";
const call = (method: "get" | "post" | "put" | "delete", path: string, cookie: string, body?: object) => {
  const r = request(app)[method](`/api${path}`).set("x-eco-paie", "1").set("cookie", cookie);
  return body ? r.send(body) : r;
};
const signIn = (username: string, password: string) => call("post", "/login", "", { username, password });
const cookieOf = (r: request.Response) => r.headers["set-cookie"]![0]!.split(";")[0]!;
const idOf = async (name: string) => (await call("get", "/users", root)).body.find((u: { username: string }) => u.username === name).id as string;

beforeAll(async () => {
  await owner.query("TRUNCATE school, users, departments, staff, pay_periods, audit_logs, outbox_events CASCADE");
  await owner.query("INSERT INTO school (name) VALUES ('École Test') ON CONFLICT DO NOTHING");
  for (const [name, role] of [["chef", "admin"], ["compta2", "comptable"]]) await owner.query("INSERT INTO users (username, display_name, password_hash, role) VALUES ($1, $1, $2, $3)", [name, await hashPassword(PW), role]);
  root = cookieOf(await signIn("chef", PW)); accountant = cookieOf(await signIn("compta2", PW));
});
afterAll(async () => { await pool.end(); await owner.end(); rmSync(dir, { recursive: true }); });

test("les paramètres sont réservés à l’administrateur", async () => {
  for (const path of ["/school", "/users", "/backups", "/audit"]) expect((await call("get", path, accountant)).status).toBe(403);
  expect((await call("post", "/users", accountant, { username: "intrus", displayName: "x", role: "admin" })).status).toBe(403);
  expect((await call("post", "/backups", accountant)).status).toBe(403);
});

describe("utilisateurs", () => {
  test("le mot de passe temporaire doit être changé avant tout", async () => {
    const made = await call("post", "/users", root, { username: "nouveau", displayName: "Nouveau Compte", role: "comptable" });
    expect(made.status).toBe(201);
    expect((await call("post", "/users", root, { username: "NOUVEAU", displayName: "x", role: "lecteur" })).status).toBe(409);
    const first = cookieOf(await signIn("nouveau", made.body.password));
    expect((await call("get", "/me", first)).body.mustChangePassword).toBe(true);
    expect((await call("get", "/staff", first)).status).toBe(403);
    expect((await call("post", "/password", first, { current: "faux", next: NEXT })).status).toBe(400);
    const changed = await call("post", "/password", first, { current: made.body.password, next: NEXT });
    expect(changed.status).toBe(200);
    expect((await call("get", "/me", first)).status).toBe(401); // the old session is over
    expect((await call("get", "/staff", cookieOf(changed))).status).toBe(200);
    expect((await signIn("nouveau", made.body.password)).status).toBe(401);
  });
  test("réinitialiser ou désactiver déconnecte immédiatement", async () => {
    const id = await idOf("nouveau");
    const a = cookieOf(await signIn("nouveau", NEXT));
    const reset = await call("post", `/users/${id}/reset-password`, root);
    expect((await call("get", "/me", a)).status).toBe(401);
    const b = cookieOf(await signIn("nouveau", reset.body.password));
    expect((await call("put", `/users/${id}`, root, { displayName: "Nouveau Compte", role: "comptable", isActive: false })).status).toBe(200);
    expect((await call("get", "/me", b)).status).toBe(401);
    expect((await signIn("nouveau", reset.body.password)).status).toBe(401);
  });
  test("un administrateur ne retire pas ses propres droits", async () => {
    const id = await idOf("chef");
    expect((await call("put", `/users/${id}`, root, { displayName: "chef", role: "lecteur", isActive: true })).status).toBe(409);
    expect((await call("put", `/users/${id}`, root, { displayName: "chef", role: "admin", isActive: false })).status).toBe(409);
    expect((await call("post", `/users/${id}/reset-password`, root)).status).toBe(409);
  });
});

describe("école", () => {
  const school = { name: "École Test", location: "Ville Test", signatory: "DG", staffPrefix: "emp", currency: "USD", logo: null, yearStartMonth: 9, reportFooter: "" };
  test("enregistre, refuse un logo SVG", async () => {
    expect((await call("put", "/school", root, school)).status).toBe(200);
    expect((await call("get", "/school", root)).body).toMatchObject({ signatory: "DG", staffPrefix: "EMP" });
    expect((await call("put", "/school", root, { ...school, logo: "data:image/svg+xml;base64,AAAA" })).status).toBe(400);
  });
  test("la devise est figée dès le premier paiement", async () => {
    const { rows: [d] } = await owner.query("INSERT INTO departments (name) VALUES ('Devise') RETURNING id");
    const { rows: [s] } = await owner.query("INSERT INTO staff (staff_no, full_name, department_id) VALUES ('S-1', 'Employé S', $1) RETURNING id", [d.id]);
    await owner.query("INSERT INTO salaries (staff_id, valid_from, base) VALUES ($1, '2030-01-01', 10)", [s.id]);
    expect((await call("post", `/payroll/2030-01/${s.id}/pay`, root, { expectedNet: 10, signature: { method: "none" } })).status).toBe(201);
    expect((await call("put", "/school", root, { ...school, currency: "CDF" })).status).toBe(409);
    expect((await call("delete", `/departments/${d.id}`, root)).status).toBe(409);
    const { rows: [empty] } = await owner.query("INSERT INTO departments (name) VALUES ('Vide') RETURNING id");
    expect((await call("put", `/departments/${empty.id}`, root, { name: "devise" })).status).toBe(409);
    expect((await call("delete", `/departments/${empty.id}`, root)).status).toBe(200);
  });
});

test("rapports : totaux exacts, annulés exclus, année scolaire respectée", async () => {
  const { rows: [d] } = await owner.query("INSERT INTO departments (name) VALUES ('Rapports') RETURNING id");
  const people: string[] = [];
  for (const i of [1, 2]) {
    const { rows: [s] } = await owner.query("INSERT INTO staff (staff_no, full_name, department_id) VALUES ($1, $1, $2) RETURNING id", [`R-${i}`, d.id]);
    await owner.query("INSERT INTO salaries (staff_id, valid_from, base, school_fee_deduction) VALUES ($1, '2040-08-01', $2, 10.10)", [s.id, 100.2 * i]);
    people.push(s.id);
  }
  const pay = (m: string, who: string, net: number) => call("post", `/payroll/${m}/${who}/pay`, accountant, { expectedNet: net, signature: { method: "none" } });
  await pay("2040-08", people[0]!, 90.1); await pay("2040-09", people[0]!, 90.1); await pay("2041-08", people[0]!, 90.1); await pay("2041-09", people[0]!, 90.1); await pay("2040-09", people[1]!, 190.3);
  const wrong = await pay("2040-10", people[1]!, 190.3);
  expect((await call("post", `/payments/${wrong.body.paymentId}/reverse`, root, { reason: "erreur" })).status).toBe(200);

  expect((await call("get", "/reports/years", accountant)).body).toEqual(expect.arrayContaining([2041, 2040, 2039]));
  const year = (await call("get", "/reports/year/2040", accountant)).body;
  expect(year.months.map((m: { month: string; net: number }) => [m.month, m.net])).toEqual([["2040-09", 280.4], ["2041-08", 90.1]]);
  expect(year.total).toMatchObject({ payments: 3, gross: 400.8, deductions: 30.3, net: 370.5 });
  expect(year.staff.map((s: { net: object; total: { net: number } }) => [s.net, s.total.net])).toMatchObject([[{ "2040-09": { net: 90.1 }, "2041-08": { net: 90.1 } }, 180.2], [{ "2040-09": { net: 190.3 } }, 190.3]]);
  expect((await call("get", `/reports/year/2040/${people[0]}`, accountant)).body.total).toMatchObject({ payments: 2, net: 180.2 });

  const stats = (await call("get", "/reports/stats/2040", accountant)).body;
  expect(stats.total).toMatchObject({ payments: 3, staff: 2, signed: 0, net: 370.5, deductions: 30.3, schoolFee: 30.3, advance: 0, unexplained: 0 });
  expect(stats.months.map((x: { month: string; net: number }) => [x.month, x.net])).toEqual([["2040-09", 280.4], ["2041-08", 90.1]]);
  expect(stats.departments).toMatchObject([{ department: "Rapports", payments: 3, staff: 2, net: 370.5 }]);
  expect((await call("get", "/reports/stats/2050", accountant)).body).toMatchObject({ months: [], departments: [], total: { payments: 0, net: 0 } });
  expect((await call("get", "/reports/stats/2040", "")).status).toBe(401);

  const m = (await call("get", "/reports/month/2040-10", accountant)).body;
  const dept = m.departments.find((x: { department: string }) => x.department === "Rapports");
  expect(dept).toMatchObject({ staff: 2, paid: 0, netPaid: 0, netRemaining: 280.4 });
  expect(m.total.net).toBeCloseTo(m.departments.reduce((sum: number, x: { net: number }) => sum + x.net, 0), 2);
  expect((await call("get", "/reports/year/2040", "")).status).toBe(401);
  expect((await call("get", "/reports/year/2050", accountant)).body).toMatchObject({ months: [], staff: [] });
});

test("francs : le taux du jour reste sur le paiement", async () => {
  const set = (cdfRate: number | null, cdfFirst = false, who = root) => call("put", "/school/francs", who, { cdfRate, cdfFirst });
  const { rows: [d] } = await owner.query("INSERT INTO departments (name) VALUES ('Francs') RETURNING id");
  const { rows: [s] } = await owner.query("INSERT INTO staff (staff_no, full_name, department_id) VALUES ('F-1', 'F-1', $1) RETURNING id", [d.id]);
  await owner.query("INSERT INTO salaries (staff_id, valid_from, base) VALUES ($1, '2060-01-01', 100.50)", [s.id]);
  const pay = (m: string, expectedRate?: number | null) => call("post", `/payroll/${m}/${s.id}/pay`, accountant, { expectedNet: 100.5, expectedRate, signature: { method: "none" } });
  const line = async (m: string) => (await call("get", `/payroll/${m}`, accountant)).body.lines.find((l: { staffId: string }) => l.staffId === s.id);

  expect((await line("2060-01")).cdfRate).toBeNull();
  const before = await pay("2060-01", null);
  expect((await set(2400, false, accountant)).status).toBe(403);
  for (const bad of [0, -5, 2400.123]) expect((await set(bad)).status).toBe(400);
  expect((await set(2400, true)).status).toBe(200);
  expect((await call("get", "/status", "")).body.school).toMatchObject({ currency: "USD", cdfRate: 2400, cdfFirst: true });
  expect((await pay("2060-02", null)).status).toBe(409); // the screen still showed no rate
  const paid = await pay("2060-02", 2400);
  expect(paid.status).toBe(201);
  await set(2500);
  expect((await line("2060-02")).cdfRate).toBe(2400);
  expect((await line("2060-03")).cdfRate).toBe(2500);
  expect((await call("get", `/payments/${paid.body.paymentId}`, accountant)).body.cdfRate).toBe(2400);
  expect((await call("get", `/payments/${before.body.paymentId}`, accountant)).body.cdfRate).toBeNull(); // none is invented on the receipt
  await expect(owner.query("UPDATE payments SET cdf_rate = 1 WHERE id = $1", [paid.body.paymentId])).rejects.toThrow("modifié");
  await pay("2060-03", 2500);
  const year = (await call("get", `/reports/year/2059/${s.id}`, accountant)).body;
  expect(year.total).toMatchObject({ net: 301.5, netCdf: 251_250 + 241_200 + 251_250 }); // January had no rate: today's
  await set(null, true);
  expect((await call("get", "/school", root)).body).toMatchObject({ cdfRate: null, cdfFirst: false });
  expect((await line("2060-02")).cdfRate).toBeNull();
});

test("sauvegarde lisible, privée, téléchargeable", async () => {
  const { body, status } = await call("post", "/backups", root);
  expect(status).toBe(201);
  expect(statSync(join(dir, body.name)).mode & 0o077).toBe(0);
  expect((await call("get", "/backups", root)).body.backups.map((b: { name: string }) => b.name)).toEqual([body.name]);
  const file = await call("get", `/backups/${body.name}`, root).buffer(true).parse((res, done) => { const c: Buffer[] = []; res.on("data", (x) => c.push(x)); res.on("end", () => done(null, Buffer.concat(c))); });
  expect(file.body.subarray(0, 5).toString()).toBe("PGDMP");
  expect((await call("get", `/backups/${encodeURIComponent("../.env")}`, root)).status).toBe(404);
});

test("le journal nomme l’auteur et ne contient aucun mot de passe", async () => {
  const { rows } = (await call("get", "/audit", root)).body;
  expect(rows.find((r: { action: string }) => r.action === "user.created")).toMatchObject({ by: "chef", subject: "Nouveau Compte" });
  expect(JSON.stringify(rows)).not.toMatch(/argon2|phrase de test/);
});

test("tableau de bord : le mois en cours, les mois à terminer, la sauvegarde pour l’administrateur", async () => {
  const { rows: [t] } = await owner.query("SELECT to_char(now(), 'YYYY-MM') AS cur, to_char(now() - interval '1 month', 'YYYY-MM') AS prev, (date_trunc('month', now()) - interval '1 month')::date::text AS start");
  const { rows: [d] } = await owner.query("INSERT INTO departments (name) VALUES ('Tableau') RETURNING id");
  const ids: string[] = [];
  for (const i of [1, 2]) {
    const { rows: [s] } = await owner.query("INSERT INTO staff (staff_no, full_name, department_id) VALUES ($1, $1, $2) RETURNING id", [`D-${i}`, d.id]);
    await owner.query("INSERT INTO salaries (staff_id, valid_from, base) VALUES ($1, $2, 100.10)", [s.id, t.start]);
    ids.push(s.id);
  }
  const get = async (who = accountant) => (await call("get", "/dashboard", who)).body;
  const prev = async () => (await get()).unfinished.find((m: { month: string }) => m.month === t.prev);
  const pay = (m: string, id: string) => call("post", `/payroll/${m}/${id}/pay`, accountant, { expectedNet: 100.1, signature: { method: "none" } });
  expect((await pay(t.prev, ids[0]!)).status).toBe(201);
  const before = await prev();
  expect((await pay(t.cur, ids[0]!)).status).toBe(201);
  const wrong = await pay(t.cur, ids[1]!);
  expect((await call("post", `/payments/${wrong.body.paymentId}/reverse`, root, { reason: "erreur" })).status).toBe(200);

  const board = await get(), month = (await call("get", `/payroll/${t.cur}`, accountant)).body.totals;
  expect(board.current).toMatchObject({ month: t.cur, closed: false, staff: month.staff, paid: month.paid, unsigned: month.unsigned, gross: month.gross, deductions: month.deductions, net: month.net, netPaid: month.netPaid, netRemaining: month.netRemaining });
  expect(board.departments.find((x: { department: string }) => x.department === "Tableau")).toMatchObject({ staff: 2, paid: 1, netRemaining: 100.1 });
  expect(board.recent.filter((p: { fullName: string }) => p.fullName.startsWith("D-")).map((p: { month: string; fullName: string }) => [p.fullName, p.month])).toEqual([["D-1", t.cur], ["D-1", t.prev]]);
  expect(board.unfinished.some((m: { month: string }) => m.month >= t.cur)).toBe(false);
  expect(before.unsigned).toBeGreaterThan(0);
  expect(before.staff - before.paid).toBeGreaterThan(0);
  await owner.query("UPDATE pay_periods SET closed_at = now() WHERE month = $1", [t.start]);
  expect(await prev()).toBeUndefined();
  await owner.query("UPDATE pay_periods SET closed_at = NULL WHERE month = $1", [t.start]);

  expect(board).not.toHaveProperty("lastBackup");
  expect(await get(root)).toHaveProperty("lastBackup");
  expect((await call("get", "/dashboard", "")).status).toBe(401);
});
