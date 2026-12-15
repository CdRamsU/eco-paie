import { Router } from "express";
import type pg from "pg";
import { z } from "zod";
import type { requireRole } from "./auth.ts";
import { audit, emit, pool, sums, tx } from "./db.ts";
import { HttpError } from "./errors.ts";

export const month = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/, "Mois invalide.").transform((m) => `${m}-01`);
export const money = z.number().min(0, "Le montant doit être positif.").max(1_000_000).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, "Deux décimales au maximum.");
const monthStaff = z.object({ month, staffId: z.uuid() });
const adjustmentBody = z.object({ advance: money, otherDeduction: money, note: z.string().trim().max(200) });
const image = z.string().max(500_000).regex(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/, "Signature invalide.");
const signature = z.discriminatedUnion("method", [
  z.object({ method: z.literal("pad"), image, save: z.boolean() }),
  z.object({ method: z.literal("reused") }),
  z.object({ method: z.literal("none") }),
]);
const payBody = z.object({ expectedNet: z.number(), expectedRate: z.number().nullable().optional(), signature });
const groupBody = z.object({
  expectedRate: z.number().nullable(),
  payments: z.array(z.object({ staffId: z.uuid(), expectedNet: z.number() })).min(1, "Choisissez au moins un employé.").max(500)
    .refine((p) => new Set(p.map((x) => x.staffId)).size === p.length, "Un employé apparaît deux fois."),
});
const reason = z.object({ reason: z.string().trim().min(3, "Indiquez la raison.").max(200) });

const LINE = `staff_id AS "staffId", staff_no AS "staffNo", full_name AS "fullName", job_title AS "jobTitle", department,
  gross, advance, other_deduction AS "otherDeduction", school_fee_deduction AS "schoolFeeDeduction",
  total_deductions AS "totalDeductions", net, note, payment_id AS "paymentId", paid_at AS "paidAt",
  signature_method AS "signatureMethod", has_saved_signature AS "hasSavedSignature", cdf_rate AS "cdfRate"`;

/** Same key as guard_adjustment(): a payment and an edit of the same employee's month never overlap. */
async function lockEmployeeMonth(db: pg.PoolClient, m: string, staffId: string) {
  await db.query("INSERT INTO pay_periods (month) VALUES ($1) ON CONFLICT DO NOTHING", [m]);
  await db.query("SELECT assert_month_open($1)", [m]);
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1::date::text || $2::uuid::text, 0))", [m, staffId]);
}
async function line(db: pg.PoolClient, m: string, staffId: string) {
  const row = (await db.query(`SELECT ${LINE} FROM payroll_lines($1) WHERE staff_id = $2`, [m, staffId])).rows[0];
  if (!row) throw new HttpError(404, "Cet employé n’est pas dans la paie de ce mois.");
  return row;
}

async function addSignature(db: pg.PoolClient, paymentId: string, staffId: string, name: string, s: z.infer<typeof signature>, userId: string) {
  if (s.method === "none") return;
  let img: string;
  if (s.method === "pad") {
    img = s.image;
    if (s.save) await db.query("INSERT INTO saved_signatures (staff_id, image_data_url) VALUES ($1, $2) ON CONFLICT (staff_id) DO UPDATE SET image_data_url = $2, captured_at = now()", [staffId, img]);
  } else {
    const saved = (await db.query("SELECT image_data_url FROM saved_signatures WHERE staff_id = $1", [staffId])).rows[0];
    if (!saved) throw new HttpError(409, "Aucune signature enregistrée pour cet employé.");
    img = saved.image_data_url;
  }
  await db.query("INSERT INTO payment_signatures (payment_id, method, signer_name, image_data_url, recorded_by) VALUES ($1, $2, $3, $4, $5)", [paymentId, s.method, name, img, userId]);
}

/** Holds the rate still until the payment is written: what was read out is what is recorded. */
async function holdRate(db: pg.PoolClient, expected?: number | null): Promise<number | null> {
  const { rows: [c] } = await db.query("SELECT cdf_rate FROM school FOR SHARE");
  if (expected !== undefined && expected !== c.cdf_rate) throw new HttpError(409, "Le taux de change a changé. Vérifiez le montant puis recommencez.");
  return c.cdf_rate;
}

/** Records one payment, or refuses if it is not exactly what was shown on screen. */
async function payOne(db: pg.PoolClient, m: string, staffId: string, b: z.infer<typeof payBody>, userId: string) {
  await lockEmployeeMonth(db, m, staffId);
  const l = await line(db, m, staffId);
  if (l.paymentId) throw new HttpError(409, "Cet employé est déjà payé pour ce mois.");
  if (l.net < 0) throw new HttpError(409, "Les retenues dépassent le salaire brut.");
  if (l.net !== b.expectedNet) throw new HttpError(409, "Le montant a changé. Vérifiez-le puis recommencez.");
  const rate = await holdRate(db, b.expectedRate);
  const { rows: [p] } = await db.query(
    `INSERT INTO payments (month, staff_id, full_name, job_title, department, gross, advance, other_deduction, school_fee_deduction, total_deductions, net, note, paid_by, cdf_rate)
     SELECT $1, staff_id, full_name, job_title, department, gross, advance, other_deduction, school_fee_deduction, total_deductions, net, note, $3, $5
     FROM payroll_lines($1) WHERE staff_id = $2 AND net = $4 RETURNING id`, [m, staffId, userId, b.expectedNet, rate]);
  if (!p) throw new HttpError(409, "Le montant a changé. Vérifiez-le puis recommencez."); // salary changed at the same instant
  await addSignature(db, p.id, staffId, l.fullName, b.signature, userId);
  await audit(db, userId, "payment.recorded", p.id, { month: m, staffId, net: l.net, cdfRate: rate, signature: b.signature.method });
  await emit(db, "payment.recorded", { paymentId: p.id, month: m, staffId, gross: l.gross, advance: l.advance, net: l.net });
  return line(db, m, staffId);
}

export function payroll(role: typeof requireRole) {
  const r = Router();

  r.get("/payroll/latest", async (_req, res) => {
    const { rows: [p] } = await pool.query("SELECT to_char(coalesce(max(month) FILTER (WHERE month <= now()), date_trunc('month', now())::date), 'YYYY-MM') AS month FROM pay_periods");
    res.json(p);
  });

  r.get("/payroll/:month", async (req, res) => {
    const m = month.parse(req.params.month);
    const [lines, totals, period, school] = await Promise.all([
      pool.query(`SELECT ${LINE} FROM payroll_lines($1)`, [m]),
      pool.query(`SELECT count(*)::int AS staff, count(payment_id)::int AS paid,
          count(*) FILTER (WHERE payment_id IS NOT NULL AND signature_method IS NULL)::int AS unsigned,
          count(*) FILTER (WHERE net <> gross - total_deductions)::int AS unbalanced,
          ${sums({ gross: "gross", deductions: "total_deductions", net: "net" }, "cdf_rate")},
          ${sums({ netPaid: "net" }, "cdf_rate", " FILTER (WHERE payment_id IS NOT NULL)")},
          ${sums({ netRemaining: "net" }, "cdf_rate", " FILTER (WHERE payment_id IS NULL)")}
        FROM payroll_lines($1)`, [m]),
      pool.query(`SELECT p.closed_at AS "closedAt", u.display_name AS "closedBy" FROM pay_periods p LEFT JOIN users u ON u.id = p.closed_by WHERE month = $1`, [m]),
      pool.query("SELECT currency, signatory FROM school"),
    ]);
    res.json({ month: m.slice(0, 7), closedAt: null, closedBy: null, ...period.rows[0], ...school.rows[0], totals: totals.rows[0], lines: lines.rows });
  });

  r.put("/payroll/:month/:staffId", role("admin", "comptable"), async (req, res) => {
    const { month: m, staffId } = monthStaff.parse(req.params);
    const b = adjustmentBody.parse(req.body);
    res.json(await tx(async (db) => {
      await lockEmployeeMonth(db, m, staffId);
      const before = await line(db, m, staffId);
      await db.query(`INSERT INTO adjustments (month, staff_id, advance, other_deduction, note) VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (month, staff_id) DO UPDATE SET advance = $3, other_deduction = $4, note = $5`, [m, staffId, b.advance, b.otherDeduction, b.note]);
      const after = await line(db, m, staffId);
      if (after.net < 0) throw new HttpError(409, "Les retenues dépassent le salaire brut.");
      await audit(db, req.user!.id, "adjustment.saved", staffId, { month: m, before: { advance: before.advance, otherDeduction: before.otherDeduction, note: before.note }, after: b });
      return after;
    }));
  });

  r.post("/payroll/:month/:staffId/pay", role("admin", "comptable"), async (req, res) => {
    const { month: m, staffId } = monthStaff.parse(req.params);
    const b = payBody.parse(req.body);
    const paid = await tx((db) => payOne(db, m, staffId, b, req.user!.id));
    res.status(201).json(paid);
  });

  // Several employees at once, to sign later. All are recorded, or none.
  r.post("/payroll/:month/pay", role("admin", "comptable"), async (req, res) => {
    const m = month.parse(req.params.month);
    const b = groupBody.parse(req.body);
    const payments = b.payments.toSorted((x, y) => (x.staffId < y.staffId ? -1 : 1)); // same order for everyone: two groups never block each other
    await tx(async (db) => {
      await holdRate(db, b.expectedRate);
      for (const p of payments) {
        try { await payOne(db, m, p.staffId, { expectedNet: p.expectedNet, expectedRate: b.expectedRate, signature: { method: "none" } }, req.user!.id); }
        catch (e) {
          if (!(e instanceof HttpError)) throw e;
          const { rows: [s] } = await db.query("SELECT full_name FROM staff WHERE id = $1", [p.staffId]);
          throw new HttpError(e.status, `${s ? `${s.full_name} : ` : ""}${e.message} Personne n’a été payé.`);
        }
      }
    });
    res.status(201).json({ paid: payments.length });
  });

  r.get("/payments/:id", async (req, res) => {
    const { rows: [p] } = await pool.query(
      `SELECT p.id, to_char(p.month, 'YYYY-MM') AS month, s.staff_no AS "staffNo", p.full_name AS "fullName", p.job_title AS "jobTitle", p.department,
         p.gross, p.advance, p.other_deduction AS "otherDeduction", p.school_fee_deduction AS "schoolFeeDeduction", p.total_deductions AS "totalDeductions",
         p.net, p.cdf_rate AS "cdfRate", p.note, p.source, p.paid_at AS "paidAt", u.display_name AS "paidBy", p.reversed_at AS "reversedAt", p.reversal_reason AS "reversalReason",
         g.method AS "signatureMethod", g.image_data_url AS "signatureImage", g.signed_at AS "signedAt", ss.staff_id IS NOT NULL AS "hasSavedSignature"
       FROM payments p JOIN staff s ON s.id = p.staff_id LEFT JOIN users u ON u.id = p.paid_by
       LEFT JOIN payment_signatures g ON g.payment_id = p.id LEFT JOIN saved_signatures ss ON ss.staff_id = p.staff_id
       WHERE p.id = $1`, [z.uuid().parse(req.params.id)]);
    if (!p) throw new HttpError(404, "Paiement introuvable.");
    res.json(p);
  });

  r.post("/payments/:id/sign", role("admin", "comptable"), async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const s = signature.parse(req.body);
    if (s.method === "none") throw new HttpError(400, "Signature manquante.");
    await tx(async (db) => {
      const p = (await db.query("SELECT staff_id, full_name FROM payments WHERE id = $1 FOR UPDATE", [id])).rows[0];
      if (!p) throw new HttpError(404, "Paiement introuvable.");
      await addSignature(db, id, p.staff_id, p.full_name, s, req.user!.id);
      await audit(db, req.user!.id, "payment.signed", id, { signature: s.method });
    });
    res.json({ ok: true });
  });

  r.post("/payments/:id/reverse", role("admin"), async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const b = reason.parse(req.body);
    await tx(async (db) => {
      const { rows: [p] } = await db.query(
        "UPDATE payments SET reversed_at = now(), reversed_by = $2, reversal_reason = $3 WHERE id = $1 RETURNING month, staff_id, net", [id, req.user!.id, b.reason]);
      if (!p) throw new HttpError(404, "Paiement introuvable.");
      await audit(db, req.user!.id, "payment.reversed", id, { month: p.month, staffId: p.staff_id, net: p.net, reason: b.reason });
      await emit(db, "payment.reversed", { paymentId: id, month: p.month, staffId: p.staff_id, net: p.net });
    });
    res.json({ ok: true });
  });

  r.post("/payroll/:month/close", role("admin"), async (req, res) => {
    const m = month.parse(req.params.month);
    await tx(async (db) => {
      const { rows: [p] } = await db.query("SELECT closed_at FROM pay_periods WHERE month = $1 FOR UPDATE", [m]);
      if (!p) throw new HttpError(409, "Aucune paie n’a été saisie pour ce mois.");
      if (p.closed_at) throw new HttpError(409, "Ce mois est déjà clôturé.");
      await db.query("UPDATE pay_periods SET closed_at = now(), closed_by = $2 WHERE month = $1", [m, req.user!.id]);
      await audit(db, req.user!.id, "period.closed", m);
      const { rows: [t] } = await db.query("SELECT count(*)::int AS payments, coalesce(sum(gross), 0) AS gross, coalesce(sum(advance), 0) AS advances, coalesce(sum(net), 0) AS net FROM payments WHERE month = $1 AND reversed_at IS NULL", [m]);
      await emit(db, "period.closed", { month: m, ...t });
    });
    res.json({ ok: true });
  });

  r.post("/payroll/:month/reopen", role("admin"), async (req, res) => {
    const m = month.parse(req.params.month);
    const b = reason.parse(req.body);
    await tx(async (db) => {
      const done = await db.query("UPDATE pay_periods SET closed_at = NULL, closed_by = NULL WHERE month = $1 AND closed_at IS NOT NULL", [m]);
      if (!done.rowCount) throw new HttpError(409, "Ce mois n’est pas clôturé.");
      await audit(db, req.user!.id, "period.reopened", m, { reason: b.reason });
      await emit(db, "period.reopened", { month: m });
    });
    res.json({ ok: true });
  });
  return r;
}
