import { Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { listBackups } from "./backup.ts";
import { sums, tx } from "./db.ts";
import { externalStatus } from "./external.ts";
import { HttpError } from "./errors.ts";
import { month } from "./payroll.ts";

const yearParam = z.coerce.number().int().min(2000).max(2099);
const HEAD = `currency, signatory, report_footer AS footer, year_start_month AS "startMonth"`;
const RATE = "(CASE WHEN c.cdf_rate IS NOT NULL THEN coalesce(p.cdf_rate, c.cdf_rate) END)"; // like payroll_lines
const AMOUNTS = `count(*)::int AS payments, ${sums({ gross: "p.gross", deductions: "p.total_deductions", net: "p.net" }, RATE)}`;
// Payments of the school year that starts in year $1. Cancelled payments never count.
const IN_YEAR = `p.reversed_at IS NULL AND p.month >= make_date($1, (SELECT year_start_month FROM school), 1) AND p.month < make_date($1 + 1, (SELECT year_start_month FROM school), 1)`;

/** Every figure of a report comes from the same instant, even if somebody is paying meanwhile. */
const snapshot = <T>(run: (db: pg.PoolClient) => Promise<T>) => tx(async (db) => { await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"); return run(db); });

/** Read-only, for every role. Totals are always added up by the database. */
export function reports() {
  const r = Router();

  // What to do now: this calendar month, and earlier months (one year back) that are not closed.
  r.get("/dashboard", async (req, res) => {
    const lastBackup = req.user!.role === "admin" ? (await listBackups())[0]?.at ?? null : undefined; // only administrators manage backups
    const ext = req.user!.role === "admin" ? await externalStatus(false) : undefined; // false: does not wake the drives
    res.json(await snapshot(async (db) => {
      const { rows: months } = await db.query(`WITH now_is AS (SELECT date_trunc('month', now())::date AS cur), first AS (SELECT cur, greatest(least(coalesce((SELECT min(month) FROM pay_periods), cur), cur), cur - interval '11 months') AS start FROM now_is)
        SELECT to_char(m, 'YYYY-MM') AS month, coalesce((SELECT closed_at IS NOT NULL FROM pay_periods p WHERE p.month = m), false) AS closed, l.*
        FROM first, generate_series(start, cur, interval '1 month') m, LATERAL (SELECT count(*)::int AS staff, count(x.payment_id)::int AS paid,
          count(*) FILTER (WHERE p.source = 'app' AND x.signature_method IS NULL)::int AS unsigned, ${sums({ gross: "x.gross", deductions: "x.total_deductions", net: "x.net" }, "x.cdf_rate")},
          ${sums({ netPaid: "x.net" }, "x.cdf_rate", " FILTER (WHERE x.payment_id IS NOT NULL)")}, ${sums({ netRemaining: "x.net" }, "x.cdf_rate", " FILTER (WHERE x.payment_id IS NULL)")}
          FROM payroll_lines(m::date) x LEFT JOIN payments p ON p.id = x.payment_id) l ORDER BY m`);
      const current = months.pop();
      const { rows: departments } = await db.query(`SELECT department, count(*)::int AS staff, count(payment_id)::int AS paid, ${sums({ netRemaining: "net" }, "cdf_rate", " FILTER (WHERE payment_id IS NULL)")}
        FROM payroll_lines($1) GROUP BY department ORDER BY department`, [`${current.month}-01`]);
      const { rows: recent } = await db.query(`SELECT p.id, p.full_name AS "fullName", to_char(p.month, 'YYYY-MM') AS month, p.net, p.paid_at AS "paidAt", ${RATE} AS "cdfRate"
        FROM payments p CROSS JOIN school c WHERE p.reversed_at IS NULL ORDER BY p.paid_at DESC, p.full_name LIMIT 6`);
      return { current, departments, unfinished: months.filter((m) => m.staff > 0 && !m.closed), recent, lastBackup, external: ext && { drives: ext.drives.length, lastCopy: ext.lastCopy } };
    }));
  });

  r.get("/reports/years", async (_req, res) => {
    res.json(await snapshot(async (db) => (await db.query(
      `SELECT DISTINCT extract(year FROM p.month - make_interval(months => s.year_start_month - 1))::int AS year FROM payments p, school s WHERE p.reversed_at IS NULL ORDER BY 1 DESC`)).rows.map((x) => x.year)));
  });

  r.get("/reports/month/:month", async (req, res) => {
    const m = month.parse(req.params.month);
    res.json(await snapshot(async (db) => {
      const { rows: [school] } = await db.query(`SELECT ${HEAD} FROM school`);
      const { rows: [period] } = await db.query(`SELECT closed_at AS "closedAt" FROM pay_periods WHERE month = $1`, [m]);
      const { rows: lines } = await db.query(`SELECT staff_id AS "staffId", staff_no AS "staffNo", full_name AS "fullName", job_title AS "jobTitle", department, gross, advance, other_deduction AS "otherDeduction",
        school_fee_deduction AS "schoolFeeDeduction", total_deductions AS deductions, net, note, paid_at AS "paidAt", signature_method AS "signatureMethod", cdf_rate AS "cdfRate", net <> gross - total_deductions AS unbalanced FROM payroll_lines($1)`, [m]);
      const { rows: totals } = await db.query(`SELECT department, count(*)::int AS staff, count(payment_id)::int AS paid, ${sums({ gross: "gross", deductions: "total_deductions", net: "net" }, "cdf_rate")},
        ${sums({ netPaid: "net" }, "cdf_rate", " FILTER (WHERE payment_id IS NOT NULL)")}, ${sums({ netRemaining: "net" }, "cdf_rate", " FILTER (WHERE payment_id IS NULL)")}
        FROM payroll_lines($1) GROUP BY GROUPING SETS ((department), ()) ORDER BY grouping(department), department`, [m]);
      return { ...school, month: m.slice(0, 7), closedAt: period?.closedAt ?? null, lines, departments: totals.slice(0, -1), total: totals.at(-1) };
    }));
  });

  r.get("/reports/year/:year", async (req, res) => {
    const year = yearParam.parse(req.params.year);
    res.json(await snapshot(async (db) => {
      const { rows: [school] } = await db.query(`SELECT ${HEAD} FROM school`);
      const { rows: people } = await db.query(`SELECT s.id, s.staff_no AS "staffNo", s.full_name AS "fullName", d.name AS department FROM staff s JOIN departments d ON d.id = s.department_id
        WHERE EXISTS (SELECT 1 FROM payments p WHERE p.staff_id = s.id AND ${IN_YEAR}) ORDER BY d.name, s.full_name`, [year]);
      const { rows } = await db.query(`SELECT p.staff_id AS "staffId", to_char(p.month, 'YYYY-MM') AS month, grouping(p.staff_id) = 1 AS "allStaff", grouping(p.month) = 1 AS "allMonths", ${AMOUNTS}
        FROM payments p CROSS JOIN school c WHERE ${IN_YEAR} GROUP BY GROUPING SETS ((p.staff_id, p.month), (p.staff_id), (p.month), ()) ORDER BY p.month`, [year]);
      const of = new Map<string, { net: Record<string, { net: number; netCdf: number | null }>; total: object }>(people.map((p) => [p.id, { net: {}, total: {} }]));
      for (const x of rows) if (!x.allStaff) { const p = of.get(x.staffId)!; if (x.allMonths) p.total = x; else p.net[x.month] = { net: x.net, netCdf: x.netCdf }; }
      return { ...school, year, months: rows.filter((x) => x.allStaff && !x.allMonths), total: rows.find((x) => x.allStaff && x.allMonths), staff: people.map((p) => ({ ...p, ...of.get(p.id)! })) };
    }));
  });

  r.get("/reports/stats/:year", async (req, res) => {
    const year = yearParam.parse(req.params.year);
    res.json(await snapshot(async (db) => {
      const { rows: [school] } = await db.query(`SELECT year_start_month AS "startMonth" FROM school`);
      // "unexplained": imported payments may have a total larger than its details.
      const { rows } = await db.query(`SELECT to_char(p.month, 'YYYY-MM') AS month, p.department, grouping(p.month) = 0 AS "byMonth", grouping(p.department) = 0 AS "byDepartment", ${AMOUNTS},
        count(DISTINCT p.staff_id)::int AS staff, count(g.payment_id)::int AS signed,
        ${sums({ advance: "p.advance", schoolFee: "p.school_fee_deduction", other: "p.other_deduction", unexplained: "(p.total_deductions - p.advance - p.school_fee_deduction - p.other_deduction)" }, RATE)}
        FROM payments p CROSS JOIN school c LEFT JOIN payment_signatures g ON g.payment_id = p.id WHERE ${IN_YEAR}
        GROUP BY GROUPING SETS ((p.month), (p.department), ()) ORDER BY p.month, sum(p.net) DESC, p.department`, [year]);
      return { year, startMonth: school.startMonth, months: rows.filter((x) => x.byMonth), departments: rows.filter((x) => x.byDepartment), total: rows.find((x) => !x.byMonth && !x.byDepartment) };
    }));
  });

  r.get("/reports/year/:year/:staffId", async (req, res) => {
    const year = yearParam.parse(req.params.year), id = z.uuid("Employé introuvable.").parse(req.params.staffId);
    res.json(await snapshot(async (db) => {
      const { rows: [school] } = await db.query(`SELECT ${HEAD} FROM school`);
      const { rows: [person] } = await db.query(`SELECT s.staff_no AS "staffNo", s.full_name AS "fullName", s.job_title AS "jobTitle", d.name AS department FROM staff s JOIN departments d ON d.id = s.department_id WHERE s.id = $1`, [id]);
      if (!person) throw new HttpError(404, "Employé introuvable.");
      const { rows: payments } = await db.query(`SELECT to_char(p.month, 'YYYY-MM') AS month, p.gross, p.total_deductions AS deductions, p.net, p.note, p.paid_at AS "paidAt", g.method AS "signatureMethod", p.net <> p.gross - p.total_deductions AS unbalanced, ${RATE} AS "cdfRate"
        FROM payments p CROSS JOIN school c LEFT JOIN payment_signatures g ON g.payment_id = p.id WHERE p.staff_id = $2 AND ${IN_YEAR} ORDER BY p.month`, [year, id]);
      const { rows: [total] } = await db.query(`SELECT ${AMOUNTS} FROM payments p CROSS JOIN school c WHERE p.staff_id = $2 AND ${IN_YEAR}`, [year, id]);
      return { ...school, year, ...person, payments, total };
    }));
  });
  return r;
}
