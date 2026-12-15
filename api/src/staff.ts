import { Router } from "express";
import type pg from "pg";
import { z } from "zod";
import type { requireRole } from "./auth.ts";
import { audit, emit, pool, tx } from "./db.ts";
import { HttpError } from "./errors.ts";
import { money, month } from "./payroll.ts";

const text = z.string().trim().max(120);
const identity = z.object({
  fullName: text.min(1, "Indiquez le nom."), jobTitle: text, subject: text,
  contractType: text.min(1, "Indiquez le type de contrat."), department: text.min(1, "Indiquez le département."),
});
const terms = z.object({ from: month, base: money, allowance: money, schoolFeeDeduction: money, active: z.boolean() })
  .refine((t) => !t.active || t.base + t.allowance > 0, "Indiquez le salaire.")
  .refine((t) => t.schoolFeeDeduction <= t.base + t.allowance, "La retenue de scolarité dépasse le salaire.");
const id = z.uuid("Employé introuvable.");

const TERMS = `to_char(valid_from, 'YYYY-MM') AS "from", base, allowance, school_fee_deduction AS "schoolFeeDeduction", active`;
// Terms in force this month, or the first ones for somebody who has not started yet.
const STAFF = `SELECT s.id, s.staff_no AS "staffNo", s.full_name AS "fullName", s.job_title AS "jobTitle", s.subject, s.contract_type AS "contractType", d.name AS department,
    t.base, t.allowance, t.school_fee_deduction AS "schoolFeeDeduction",
    t.active AND t.valid_from <= now() AS active,
    to_char(n.valid_from, 'YYYY-MM') AS "nextFrom", n.active AS "nextActive"
  FROM staff s JOIN departments d ON d.id = s.department_id
  JOIN LATERAL (SELECT * FROM salaries x WHERE x.staff_id = s.id ORDER BY x.valid_from > now(), CASE WHEN x.valid_from <= now() THEN x.valid_from END DESC, x.valid_from LIMIT 1) t ON true
  LEFT JOIN LATERAL (SELECT * FROM salaries x WHERE x.staff_id = s.id AND x.valid_from > now() ORDER BY x.valid_from LIMIT 1) n ON true`;

async function departmentId(db: pg.PoolClient, name: string): Promise<string> {
  await db.query("SELECT pg_advisory_xact_lock(hashtext('departments'))");
  const found = (await db.query("SELECT id FROM departments WHERE lower(name) = lower($1)", [name])).rows[0];
  return (found ?? (await db.query("INSERT INTO departments (name) VALUES ($1) RETURNING id", [name])).rows[0]).id;
}
/** Locks the employee so that two changes to the same timeline never overlap. */
async function lockStaff(db: pg.PoolClient, staffId: string) {
  if (!(await db.query("SELECT 1 FROM staff WHERE id = $1 FOR UPDATE", [staffId])).rowCount) throw new HttpError(404, "Employé introuvable.");
}
const saveTerms = (db: pg.PoolClient, staffId: string, t: z.infer<typeof terms>) =>
  db.query(`INSERT INTO salaries (staff_id, valid_from, base, allowance, school_fee_deduction, active) VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (staff_id, valid_from) DO UPDATE SET base = $3, allowance = $4, school_fee_deduction = $5, active = $6`,
  [staffId, t.from, t.base, t.allowance, t.schoolFeeDeduction, t.active]);

/** Accountants manage staff and salaries too (the school's choice). Every change is in the audit log with its author. */
export function staff(role: typeof requireRole) {
  const r = Router();

  r.get("/staff", async (_req, res) => {
    const [list, departments, school] = await Promise.all([
      pool.query(`${STAFF} ORDER BY s.full_name`), pool.query("SELECT name FROM departments ORDER BY name"), pool.query("SELECT currency FROM school"),
    ]);
    res.json({ currency: school.rows[0].currency, departments: departments.rows.map((d) => d.name), staff: list.rows });
  });

  r.get("/staff/:id", async (req, res) => {
    const staffId = id.parse(req.params.id);
    const [person, history, payments, signature] = await Promise.all([
      pool.query(`${STAFF} WHERE s.id = $1`, [staffId]),
      pool.query(`SELECT ${TERMS} FROM salaries WHERE staff_id = $1 ORDER BY valid_from DESC`, [staffId]),
      pool.query(`SELECT p.id, to_char(p.month, 'YYYY-MM') AS month, p.net, CASE WHEN c.cdf_rate IS NOT NULL THEN coalesce(p.cdf_rate, c.cdf_rate) END AS "cdfRate", g.method AS "signatureMethod" FROM payments p CROSS JOIN school c
        LEFT JOIN payment_signatures g ON g.payment_id = p.id WHERE p.staff_id = $1 AND p.reversed_at IS NULL ORDER BY p.month DESC`, [staffId]),
      pool.query(`SELECT image_data_url AS image FROM saved_signatures WHERE staff_id = $1`, [staffId]),
    ]);
    if (!person.rows[0]) throw new HttpError(404, "Employé introuvable.");
    res.json({ ...person.rows[0], history: history.rows, payments: payments.rows, savedSignature: signature.rows[0]?.image ?? null });
  });

  r.post("/staff", role("admin", "comptable"), async (req, res) => {
    const b = z.object({ identity, terms }).parse(req.body);
    if (!b.terms.active) throw new HttpError(400, "Saisie invalide.");
    const created = await tx(async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('staff_no'))");
      const { rows: [n] } = await db.query(`SELECT c.staff_prefix || '-' || lpad(v.n::text, greatest(3, length(v.n::text)), '0') AS no FROM school c, LATERAL (
        SELECT coalesce(max(substr(staff_no, length(c.staff_prefix) + 2)::bigint), 0) + 1 AS n FROM staff
        WHERE starts_with(staff_no, c.staff_prefix || '-') AND substr(staff_no, length(c.staff_prefix) + 2) ~ '^[0-9]{1,9}$') v`);
      const { rows: [s] } = await db.query(
        "INSERT INTO staff (staff_no, full_name, job_title, subject, contract_type, department_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
        [n.no, b.identity.fullName, b.identity.jobTitle, b.identity.subject, b.identity.contractType, await departmentId(db, b.identity.department)]);
      await saveTerms(db, s.id, b.terms);
      await audit(db, req.user!.id, "staff.created", s.id, { staffNo: n.no, ...b });
      await emit(db, "staff.created", { staffId: s.id, from: b.terms.from });
      return { id: s.id, staffNo: n.no };
    });
    res.status(201).json(created);
  });

  r.put("/staff/:id", role("admin", "comptable"), async (req, res) => {
    const staffId = id.parse(req.params.id);
    const b = identity.parse(req.body);
    await tx(async (db) => {
      await lockStaff(db, staffId);
      const { rows: [before] } = await db.query(`SELECT full_name AS "fullName", job_title AS "jobTitle", subject, contract_type AS "contractType", d.name AS department
        FROM staff s JOIN departments d ON d.id = s.department_id WHERE s.id = $1`, [staffId]);
      await db.query("UPDATE staff SET full_name = $2, job_title = $3, subject = $4, contract_type = $5, department_id = $6 WHERE id = $1",
        [staffId, b.fullName, b.jobTitle, b.subject, b.contractType, await departmentId(db, b.department)]);
      await audit(db, req.user!.id, "staff.updated", staffId, { before, after: b });
      await emit(db, "staff.updated", { staffId });
    });
    res.json({ ok: true });
  });

  // A raise, a departure (active: false) or a return: same timeline, same rule.
  r.post("/staff/:id/terms", role("admin", "comptable"), async (req, res) => {
    const staffId = id.parse(req.params.id);
    const t = terms.parse(req.body);
    await tx(async (db) => {
      await lockStaff(db, staffId);
      const { rows: [later] } = await db.query("SELECT 1 FROM salaries WHERE staff_id = $1 AND valid_from > $2 LIMIT 1", [staffId, t.from]);
      if (later) throw new HttpError(409, "Un changement plus récent existe déjà. Supprimez-le d’abord dans l’historique.");
      const { rows: [before] } = await db.query(`SELECT ${TERMS} FROM salaries WHERE staff_id = $1 ORDER BY valid_from DESC LIMIT 1`, [staffId]);
      await saveTerms(db, staffId, t);
      await audit(db, req.user!.id, "staff.terms_changed", staffId, { before, after: t });
      await emit(db, "staff.terms_changed", { staffId, from: t.from, active: t.active });
    });
    res.json({ ok: true });
  });

  r.delete("/staff/:id/terms/:month", role("admin", "comptable"), async (req, res) => {
    const staffId = id.parse(req.params.id), m = month.parse(req.params.month);
    await tx(async (db) => {
      await lockStaff(db, staffId);
      const rows = (await db.query(`SELECT ${TERMS} FROM salaries WHERE staff_id = $1 ORDER BY valid_from DESC`, [staffId])).rows;
      if (rows[0]?.from !== m.slice(0, 7)) throw new HttpError(409, "Seul le changement le plus récent peut être supprimé.");
      if (rows.length === 1) throw new HttpError(409, "Le salaire de départ ne peut pas être supprimé.");
      await db.query("DELETE FROM salaries WHERE staff_id = $1 AND valid_from = $2", [staffId, m]);
      await audit(db, req.user!.id, "staff.terms_deleted", staffId, { before: rows[0] });
      await emit(db, "staff.terms_changed", { staffId, from: m, active: rows[1].active });
    });
    res.json({ ok: true });
  });

  r.delete("/staff/:id/signature", role("admin", "comptable"), async (req, res) => {
    const staffId = id.parse(req.params.id);
    await tx(async (db) => {
      if (!(await db.query("DELETE FROM saved_signatures WHERE staff_id = $1", [staffId])).rowCount) throw new HttpError(404, "Aucune signature enregistrée.");
      await audit(db, req.user!.id, "signature.deleted", staffId);
    });
    res.json({ ok: true });
  });
  return r;
}
