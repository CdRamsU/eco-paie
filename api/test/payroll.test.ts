import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { pool } from "../src/db.ts";
import { networkAddresses } from "../src/network.ts";
import { hashPassword } from "../src/password.ts";

if (!process.env.DATABASE_URL?.endsWith("/eco_paie_test")) throw new Error("Tests réservés à eco_paie_test.");
const app = createApp();
const owner = new pg.Pool({ connectionString: process.env.DATABASE_OWNER_URL });
const PNG = "data:image/png;base64,iVBORw0KGgo=";
const PW = "une phrase de test";
let admin = "", accountant = "", viewer = "";
let n = 0;

const call = (method: "get" | "post" | "put" | "delete", path: string, cookie: string, body?: object) => {
  const r = request(app)[method](`/api${path}`).set("x-eco-paie", "1").set("cookie", cookie);
  return body ? r.send(body) : r;
};
const cookieOf = (r: request.Response) => r.headers["set-cookie"]![0]!.split(";")[0]!;
async function hire(base = 500, fee = 0) {
  const { rows: [s] } = await owner.query("INSERT INTO staff (staff_no, full_name, department_id) SELECT $1, $2, id FROM departments LIMIT 1 RETURNING id", [`T-${++n}`, `Employé ${n}`]);
  await owner.query("INSERT INTO salaries (staff_id, valid_from, base, school_fee_deduction) VALUES ($1, '2026-01-01', $2, $3)", [s.id, base, fee]);
  return s.id as string;
}
const lineOf = async (m: string, id: string) => (await call("get", `/payroll/${m}`, admin)).body.lines.find((l: { staffId: string }) => l.staffId === id);
const pay = (m: string, id: string, net: number, signature: object = { method: "none" }, who = accountant) => call("post", `/payroll/${m}/${id}/pay`, who, { expectedNet: net, signature });

beforeAll(async () => {
  await owner.query("TRUNCATE school, users, departments, staff, pay_periods, audit_logs, outbox_events CASCADE");
  const setup = { schoolName: "École Test", location: "", displayName: "Admin", username: "admin", password: PW };
  expect((await call("post", "/setup", "", { ...setup, password: "court" })).status).toBe(400);
  const r = await call("post", "/setup", "", setup);
  expect(r.status).toBe(201);
  admin = cookieOf(r);
  expect((await call("post", "/setup", "", { ...setup, username: "pirate" })).status).toBe(409);
  for (const role of ["comptable", "lecteur"]) await owner.query("INSERT INTO users (username, display_name, password_hash, role) VALUES ($1, $1, $2, $1)", [role, await hashPassword(PW)]);
  accountant = cookieOf(await call("post", "/login", "", { username: "comptable", password: PW }));
  viewer = cookieOf(await call("post", "/login", "", { username: "lecteur", password: PW }));
  await owner.query("INSERT INTO departments (name) VALUES ('Primaire')");
});
afterAll(async () => { await pool.end(); await owner.end(); });

describe("accès", () => {
  test("rien sans connexion, ni depuis un autre site", async () => {
    expect((await call("get", "/payroll/2026-01", "")).status).toBe(401);
    expect((await call("get", "/payroll/2026-01", admin).set("origin", "https://example.com")).status).toBe(403);
    expect((await call("get", "/payroll/2026-01", admin).set("host", "evil.test")).status).toBe(403);
    for (const a of networkAddresses()) {
      const open = async (host: string) => (await call("get", "/payroll/2026-01", admin).set("host", host)).status;
      expect(await open(`${a}:4101`)).toBe(403);
      process.env.ECO_PAIE_NETWORK = "1";
      try { expect([await open(`${a}:4101`), await open("evil.test")]).toEqual([200, 403]); } finally { delete process.env.ECO_PAIE_NETWORK; }
    }
    expect((await request(app).post("/api/logout").set("cookie", admin)).status).toBe(403);
  });
  test("les rôles limitent les actions", async () => {
    const id = await hire();
    expect((await call("get", "/payroll/2026-01", viewer)).status).toBe(200);
    expect((await pay("2026-01", id, 500, { method: "none" }, viewer)).status).toBe(403);
    const p = await pay("2026-01", id, 500);
    expect((await call("post", `/payments/${p.body.paymentId}/reverse`, accountant, { reason: "erreur" })).status).toBe(403);
    expect((await call("post", "/payroll/2026-01/close", accountant)).status).toBe(403);
  });
  test("le compte se bloque après 5 échecs", async () => {
    await owner.query("INSERT INTO users (username, display_name, password_hash, role) VALUES ('bloque', 'x', $1, 'lecteur')", [await hashPassword(PW)]);
    for (let i = 0; i < 5; i++) expect((await call("post", "/login", "", { username: "bloque", password: "faux" })).status).toBe(401);
    expect((await call("post", "/login", "", { username: "bloque", password: PW })).status).toBe(429);
  });
});

describe("calcul et paiement", () => {
  test("net = brut − avance − autre retenue − scolarité", async () => {
    const id = await hire(500.5, 20.2);
    const r = await call("put", `/payroll/2026-02/${id}`, accountant, { advance: 100.1, otherDeduction: 0.2, note: "avance" });
    expect(r.body).toMatchObject({ gross: 500.5, totalDeductions: 120.5, net: 380 });
    expect((await pay("2026-02", id, 999)).status).toBe(409);
    expect((await pay("2026-02", id, 380)).status).toBe(201);
  });
  test("les retenues ne peuvent pas dépasser le salaire", async () => {
    const id = await hire(100);
    expect((await call("put", `/payroll/2026-02/${id}`, accountant, { advance: 101, otherDeduction: 0, note: "" })).status).toBe(409);
    expect((await lineOf("2026-02", id)).net).toBe(100);
  });
  test("une augmentation ne change ni les mois passés ni les paiements", async () => {
    const id = await hire(500);
    await pay("2026-02", id, 500);
    await owner.query("INSERT INTO salaries (staff_id, valid_from, base) VALUES ($1, '2026-04-01', 700)", [id]);
    await owner.query("UPDATE staff SET full_name = 'Nouveau nom' WHERE id = $1", [id]);
    expect(await lineOf("2026-02", id)).toMatchObject({ net: 500, fullName: expect.stringContaining("Employé") });
    expect((await lineOf("2026-03", id)).net).toBe(500);
    expect((await lineOf("2026-04", id)).net).toBe(700);
  });
  test("deux clics simultanés ne paient qu’une fois", async () => {
    const id = await hire();
    const codes = (await Promise.all([1, 2, 3].map(() => pay("2026-02", id, 500)))).map((r) => r.status).sort();
    expect(codes).toEqual([201, 409, 409]);
  });
  test("paiement groupé : tous ou personne, chacun à signer", async () => {
    const group = (payments: object[], who = accountant, expectedRate: number | null = null) => call("post", "/payroll/2027-03/pay", who, { expectedRate, payments });
    const [a, b, c] = [await hire(300), await hire(400, 25), await hire(500)] as [string, string, string];
    const both = [{ staffId: a, expectedNet: 300 }, { staffId: b, expectedNet: 375 }];
    expect((await group(both, viewer)).status).toBe(403);
    expect((await group([])).status).toBe(400);
    expect((await group([both[0]!, both[0]!])).status).toBe(400);
    expect((await group(both, accountant, 2400)).body.error).toMatch(/^Le taux de change a changé/); // concerns everyone: names nobody
    const wrong = await group([both[0]!, { staffId: b, expectedNet: 400 }]);
    expect(wrong.status).toBe(409);
    expect(wrong.body.error).toMatch(/^Employé \d+ : Le montant a changé.*Personne n’a été payé\.$/);
    expect((await lineOf("2027-03", a)).paymentId).toBeNull();

    const twice = await Promise.all([group(both), group(both.toReversed())]);
    expect(twice.map((r) => r.status).sort()).toEqual([201, 409]);
    for (const [id, net] of [[a, 300], [b, 375]] as const) expect(await lineOf("2027-03", id)).toMatchObject({ net, paymentId: expect.any(String), signatureMethod: null });
    expect((await lineOf("2027-03", c)).paymentId).toBeNull();
    expect((await group([{ staffId: c, expectedNet: 500 }, both[0]!])).status).toBe(409);
    expect((await lineOf("2027-03", c)).paymentId).toBeNull();
    const { rows: [log] } = await owner.query("SELECT count(*)::int AS n FROM payments p JOIN audit_logs l ON l.entity_id = p.id::text AND l.action = 'payment.recorded' WHERE p.month = '2027-03-01'");
    expect(log.n).toBe(2);
    await call("post", "/payroll/2027-03/close", admin);
    expect((await group([{ staffId: c, expectedNet: 500 }])).status).toBe(409);
    expect((await call("post", "/payroll/2027-03/reopen", admin, { reason: "suite des tests" })).status).toBe(200);
  });
  test("après paiement, retenues bloquées ; annulation avec raison, puis nouveau paiement", async () => {
    const id = await hire();
    const { body } = await pay("2026-02", id, 500);
    const edit = { advance: 50, otherDeduction: 0, note: "" };
    expect((await call("put", `/payroll/2026-02/${id}`, accountant, edit)).status).toBe(409);
    expect((await call("post", `/payments/${body.paymentId}/reverse`, admin, { reason: "" })).status).toBe(400);
    expect((await call("post", `/payments/${body.paymentId}/reverse`, admin, { reason: "mauvais montant" })).status).toBe(200);
    expect((await call("post", `/payments/${body.paymentId}/reverse`, admin, { reason: "encore" })).status).toBe(409);
    expect((await call("put", `/payroll/2026-02/${id}`, accountant, edit)).status).toBe(200);
    expect((await pay("2026-02", id, 450)).status).toBe(201);
  });
});

describe("signature", () => {
  test("au stylet, puis réutilisée, et les deux restent distinctes", async () => {
    const id = await hire();
    expect((await pay("2026-01", id, 500, { method: "reused" })).status).toBe(409);
    expect((await lineOf("2026-01", id)).paymentId).toBeNull();
    expect((await pay("2026-01", id, 500, { method: "pad", image: PNG, save: true })).body.signatureMethod).toBe("pad");
    const again = await pay("2026-02", id, 500, { method: "reused" });
    expect(again.body.signatureMethod).toBe("reused");
    expect((await call("get", `/payments/${again.body.paymentId}`, viewer)).body.signatureImage).toBe(PNG);
  });
  test("non enregistrée si l’employé ne le veut pas ; peut signer plus tard, une seule fois", async () => {
    const id = await hire();
    await pay("2026-01", id, 500, { method: "pad", image: PNG, save: false });
    expect((await lineOf("2026-01", id)).hasSavedSignature).toBe(false);
    const { body } = await pay("2026-02", id, 500);
    const sign = () => call("post", `/payments/${body.paymentId}/sign`, accountant, { method: "pad", image: PNG, save: false });
    expect((await sign()).status).toBe(200);
    expect((await sign()).status).toBe(409);
  });
  test("refuse une image qui n’est pas un PNG", async () => {
    expect((await pay("2026-01", await hire(), 500, { method: "pad", image: "data:image/svg+xml;base64,AAAA", save: false })).status).toBe(400);
  });
});

describe("personnel", () => {
  const identity = { fullName: "Nouvelle Personne", jobTitle: "Enseignante", subject: "", contractType: "Temps plein", department: "primaire" };
  const terms = { from: "2027-03", base: 400, allowance: 50, schoolFeeDeduction: 20, active: true };
  const add = (t: object = {}, who = admin) => call("post", "/staff", who, { identity, terms: { ...terms, ...t } });
  const change = (id: string, t: object) => call("post", `/staff/${id}/terms`, admin, { ...terms, ...t });

  test("administrateur et comptable modifient, la lecture seule non", async () => {
    expect((await add({}, viewer)).status).toBe(403);
    const { body, status } = await add({}, accountant);
    expect(status).toBe(201);
    for (const [who, expected] of [[viewer, 403], [accountant, 200]] as const) {
      expect((await call("put", `/staff/${body.id}`, who, identity)).status).toBe(expected);
      expect((await call("post", `/staff/${body.id}/terms`, who, { ...terms, from: "2027-04" })).status).toBe(expected);
      expect((await call("delete", `/staff/${body.id}/terms/2027-04`, who)).status).toBe(expected);
      expect((await call("get", `/staff/${body.id}`, who)).status).toBe(200);
    }
  });
  test("matricules uniques même en même temps, département existant réutilisé", async () => {
    const made = await Promise.all([add(), add(), add()]);
    expect(new Set(made.map((m) => m.body.staffNo)).size).toBe(3);
    expect(made[0]!.body.staffNo).toMatch(/^EMP-\d{3}$/);
    expect((await call("get", "/staff", admin)).body.departments.filter((d: string) => /primaire/i.test(d))).toEqual(["Primaire"]);
  });
  test("augmentation, départ et retour ne changent pas les mois précédents", async () => {
    const { body: { id } } = await add();
    expect((await change(id, { from: "2027-05", base: 600 })).status).toBe(200);
    expect((await change(id, { from: "2027-07", active: false })).status).toBe(200);
    expect((await change(id, { from: "2027-09", base: 700 })).status).toBe(200);
    expect(await lineOf("2027-02", id)).toBeUndefined();
    expect((await lineOf("2027-04", id)).net).toBe(430);
    expect((await lineOf("2027-06", id)).net).toBe(630);
    expect(await lineOf("2027-08", id)).toBeUndefined();
    expect((await lineOf("2027-09", id)).net).toBe(730);
    expect((await change(id, { from: "2027-08" })).status).toBe(409);
    expect((await call("delete", `/staff/${id}/terms/2027-05`, admin)).status).toBe(409);
    expect((await call("delete", `/staff/${id}/terms/2027-09`, admin)).status).toBe(200);
    expect(await lineOf("2027-09", id)).toBeUndefined();
  });
  test("un paiement reste figé après une augmentation ou un changement de nom", async () => {
    const { body: { id } } = await add();
    expect((await pay("2027-03", id, 430)).status).toBe(201);
    await change(id, { base: 900 });
    await call("put", `/staff/${id}`, admin, { ...identity, fullName: "Autre Nom" });
    expect(await lineOf("2027-03", id)).toMatchObject({ net: 430, fullName: "Nouvelle Personne" });
    expect(await lineOf("2027-04", id)).toMatchObject({ net: 930, fullName: "Autre Nom" });
  });
  test("aucun changement ne touche un mois clôturé", async () => {
    const { body: { id } } = await add({ from: "2028-01" });
    await pay("2028-02", id, 430);
    expect((await call("post", "/payroll/2028-02/close", admin)).status).toBe(200);
    expect((await change(id, { from: "2028-02", base: 1 })).status).toBe(409);
    expect((await add({ from: "2028-01" })).status).toBe(409);
    expect((await change(id, { from: "2028-03", base: 500 })).status).toBe(200);
    await expect(owner.query("DELETE FROM salaries WHERE staff_id = $1 AND valid_from = '2028-01-01'", [id])).rejects.toThrow("clôturé");
    await call("post", "/payroll/2028-02/reopen", admin, { reason: "fin du test" });
  });
  test("liste : présent, parti, pas encore arrivé", async () => {
    const status = async (id: string) => (await call("get", `/staff/${id}`, admin)).body;
    const here = await hire(); // since 2026-01
    expect(await status(here)).toMatchObject({ active: true, nextFrom: null });
    expect(await status((await add({ from: "2099-01" })).body.id)).toMatchObject({ active: false, nextFrom: "2099-01", nextActive: true });
    await owner.query("INSERT INTO salaries (staff_id, valid_from, base, active) VALUES ($1, '2026-02-01', 500, false)", [here]);
    expect((await status(here)).active).toBe(false);
  });
  test("refuse un salaire vide ou une scolarité plus grande que le salaire", async () => {
    expect((await add({ base: 0, allowance: 0, schoolFeeDeduction: 0 })).status).toBe(400);
    expect((await add({ schoolFeeDeduction: 451 })).status).toBe(400);
  });
  test("la signature enregistrée peut être retirée, les reçus la gardent", async () => {
    const id = await hire();
    const { body } = await pay("2026-01", id, 500, { method: "pad", image: PNG, save: true });
    expect((await call("get", `/staff/${id}`, admin)).body.savedSignature).toBe(PNG);
    expect((await call("delete", `/staff/${id}/signature`, accountant)).status).toBe(200);
    expect((await lineOf("2026-01", id)).hasSavedSignature).toBe(false);
    expect((await call("get", `/payments/${body.paymentId}`, admin)).body.signatureImage).toBe(PNG);
  });
});

describe("clôture et journal", () => {
  test("un mois clôturé refuse tout, même en SQL direct", async () => {
    const [a, b] = [await hire(), await hire()];
    const { body } = await pay("2026-05", a, 500);
    expect((await call("post", "/payroll/2026-05/close", admin)).status).toBe(200);
    expect((await pay("2026-05", b, 500)).status).toBe(409);
    expect((await call("put", `/payroll/2026-05/${b}`, admin, { advance: 1, otherDeduction: 0, note: "" })).status).toBe(409);
    expect((await call("post", `/payments/${body.paymentId}/reverse`, admin, { reason: "erreur" })).status).toBe(409);
    await expect(owner.query("INSERT INTO adjustments (month, staff_id) VALUES ('2026-05-01', $1)", [b])).rejects.toThrow("clôturé");
    expect((await call("post", "/payroll/2026-05/reopen", admin, { reason: "oubli d’un employé" })).status).toBe(200);
    expect((await pay("2026-05", b, 500)).status).toBe(201);
  });
  test("une avance payée pour un mois futur ne change pas le mois d’ouverture", async () => {
    await pay("2099-01", await hire(), 500);
    expect((await call("get", "/payroll/latest", viewer)).body.month < "2099-01").toBe(true);
  });
  test("paiements et journal ne peuvent être ni modifiés ni supprimés", async () => {
    await expect(owner.query("UPDATE payments SET net = 1, gross = 1, total_deductions = 0")).rejects.toThrow("modifié");
    await expect(owner.query("DELETE FROM payments")).rejects.toThrow("supprimé");
    await expect(owner.query("DELETE FROM audit_logs")).rejects.toThrow("journal");
    await expect(pool.query("DELETE FROM audit_logs")).rejects.toThrow("permission denied");
  });
  test("les événements de connexion ne contiennent ni nom ni signature", async () => {
    const { rows } = await owner.query("SELECT event_type, payload::text AS p FROM outbox_events");
    expect(rows.map((r) => r.event_type)).toEqual(expect.arrayContaining(["payment.recorded", "payment.reversed", "period.closed"]));
    for (const r of rows) expect(r.p).not.toMatch(/Employé|Personne|data:image/);
  });
});
