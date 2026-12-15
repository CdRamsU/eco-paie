import { randomInt } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Router } from "express";
import { z } from "zod";
import { endAllSessions, login, type requireRole, startSession } from "./auth.ts";
import { backupDir, createBackup, listBackups } from "./backup.ts";
import { audit, pool, tx } from "./db.ts";
import { HttpError } from "./errors.ts";
import { sealForDownload } from "./external.ts";
import { hashPassword } from "./password.ts";

export const username = z.string().trim().regex(/^[\w.-]{3,40}$/, "Identifiant : 3 à 40 lettres, chiffres, points ou tirets.");
export const password = z.string().min(12, "Mot de passe : au moins 12 caractères.").max(200);
export const displayName = z.string().trim().min(1, "Indiquez le nom.").max(80);
const role = z.enum(["admin", "comptable", "lecteur"]);
const uuid = z.uuid();
const school = z.object({
  name: z.string().trim().min(1, "Indiquez le nom de l’école.").max(120), location: z.string().trim().max(120),
  signatory: z.string().trim().min(1, "Indiquez le signataire.").max(80),
  staffPrefix: z.string().trim().toUpperCase().regex(/^[A-Z]{2,6}$/, "Préfixe : 2 à 6 lettres."),
  currency: z.enum(["USD", "CDF", "EUR", "XAF", "XOF", "RWF", "BIF", "UGX", "KES", "TZS", "ZMW"]),
  yearStartMonth: z.number().int().min(1).max(12), reportFooter: z.string().trim().max(300),
  logo: z.string().max(400_000, "Logo trop lourd.").regex(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/, "Logo invalide.").nullable(),
});
const department = z.object({ name: z.string().trim().min(1, "Indiquez le département.").max(120) });

/** Short-lived password to read out loud: no 0/O or 1/l. Its owner must replace it at first sign-in. */
export function temporaryPassword() {
  const abc = "abcdefghjkmnpqrstuvwxyz23456789";
  return Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => abc[randomInt(abc.length)]).join("")).join("-");
}

export function settings(only: typeof requireRole) {
  const r = Router();
  const admin = only("admin");

  // ----- My account (every role)
  r.post("/password", async (req, res) => {
    const b = z.object({ current: z.string().max(200), next: password }).parse(req.body);
    if (b.current === b.next) throw new HttpError(400, "Choisissez un mot de passe différent de l’actuel.");
    await login(req.user!.username, b.current).catch((e) => { throw e instanceof HttpError && e.status === 401 ? new HttpError(400, "Le mot de passe actuel est incorrect.") : e; });
    const hash = await hashPassword(b.next);
    await tx(async (db) => {
      await db.query("UPDATE users SET password_hash = $2, must_change_password = false WHERE id = $1", [req.user!.id, hash]);
      await endAllSessions(db, req.user!.id);
      await audit(db, req.user!.id, "password.changed", req.user!.id);
      await startSession(db, res, req.user!.id);
    });
    res.json({ ok: true });
  });

  // ----- School
  r.get("/school", admin, async (_req, res) => {
    const { rows: [s] } = await pool.query(`SELECT name, location, signatory, staff_prefix AS "staffPrefix", currency, year_start_month AS "yearStartMonth", report_footer AS "reportFooter", cdf_rate AS "cdfRate", cdf_first AS "cdfFirst", logo_data_url AS logo, EXISTS (SELECT 1 FROM payments) AS "hasPayments" FROM school`);
    const { rows: departments } = await pool.query("SELECT d.id, d.name, count(s.id)::int AS staff FROM departments d LEFT JOIN staff s ON s.department_id = d.id GROUP BY d.id ORDER BY d.name");
    res.json({ ...s, departments });
  });
  r.put("/school", admin, async (req, res) => {
    const b = school.parse(req.body);
    await tx(async (db) => {
      const { rows: [before] } = await db.query(`SELECT name, location, signatory, staff_prefix AS "staffPrefix", currency, year_start_month AS "yearStartMonth", report_footer AS "reportFooter", logo_data_url AS logo FROM school FOR UPDATE`);
      if (b.currency !== before.currency && (await db.query("SELECT 1 FROM payments LIMIT 1")).rowCount) throw new HttpError(409, "La devise ne peut plus changer : des paiements existent déjà.");
      await db.query(`UPDATE school SET name = $1, location = $2, signatory = $3, staff_prefix = $4, currency = $5::text, logo_data_url = $6, year_start_month = $7, report_footer = $8,
        cdf_rate = CASE WHEN $5::text = 'USD' THEN cdf_rate END, cdf_first = cdf_first AND $5::text = 'USD'`, [b.name, b.location, b.signatory, b.staffPrefix, b.currency, b.logo, b.yearStartMonth, b.reportFooter]);
      const { logo: was, ...old } = before, { logo: now, ...after } = b;
      await audit(db, req.user!.id, "school.updated", null, { before: old, after, logoChanged: was !== now });
    });
    res.json({ ok: true });
  });
  r.put("/school/francs", admin, async (req, res) => {
    const b = z.object({
      cdfRate: z.number().min(1, "Indiquez le taux : combien de francs pour 1 dollar.").max(1_000_000, "Taux trop élevé.").multipleOf(0.01, "Deux décimales au maximum.").nullable(),
      cdfFirst: z.boolean(),
    }).parse(req.body);
    await tx(async (db) => {
      const { rows: [before] } = await db.query(`SELECT currency, cdf_rate AS "cdfRate", cdf_first AS "cdfFirst" FROM school FOR UPDATE`);
      if (before.currency !== "USD") throw new HttpError(409, "L’équivalent en francs n’existe que pour des salaires en dollars.");
      const after = { cdfRate: b.cdfRate, cdfFirst: b.cdfRate !== null && b.cdfFirst };
      await db.query("UPDATE school SET cdf_rate = $1, cdf_first = $2", [after.cdfRate, after.cdfFirst]);
      await audit(db, req.user!.id, "rate.changed", null, { before: before.cdfRate, after: after.cdfRate, cdfFirst: after.cdfFirst });
    });
    res.json({ ok: true });
  });
  r.put("/departments/:id", admin, async (req, res) => {
    const id = uuid.parse(req.params.id), b = department.parse(req.body);
    await tx(async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('departments'))");
      const { rows: [before] } = await db.query("SELECT name FROM departments WHERE id = $1", [id]);
      if (!before) throw new HttpError(404, "Département introuvable.");
      if ((await db.query("SELECT 1 FROM departments WHERE lower(name) = lower($1) AND id <> $2", [b.name, id])).rowCount) throw new HttpError(409, "Ce département existe déjà.");
      await db.query("UPDATE departments SET name = $2 WHERE id = $1", [id, b.name]);
      await audit(db, req.user!.id, "department.renamed", id, { before: before.name, after: b.name });
    });
    res.json({ ok: true });
  });
  r.delete("/departments/:id", admin, async (req, res) => {
    const id = uuid.parse(req.params.id);
    await tx(async (db) => {
      const { rows: [d] } = await db.query("SELECT name, EXISTS (SELECT 1 FROM staff WHERE department_id = d.id) AS used FROM departments d WHERE id = $1 FOR UPDATE", [id]);
      if (!d) throw new HttpError(404, "Département introuvable.");
      if (d.used) throw new HttpError(409, "Des employés sont encore dans ce département.");
      await db.query("DELETE FROM departments WHERE id = $1", [id]);
      await audit(db, req.user!.id, "department.deleted", id, { name: d.name });
    });
    res.json({ ok: true });
  });

  // ----- Users. Never deleted: their name stays on what they did.
  r.get("/users", admin, async (_req, res) => {
    const { rows } = await pool.query(`SELECT u.id, username, display_name AS "displayName", role, is_active AS "isActive", must_change_password AS "mustChangePassword",
      locked_until > now() AS locked FROM users u ORDER BY is_active DESC, display_name`);
    res.json(rows);
  });
  r.post("/users", admin, async (req, res) => {
    const b = z.object({ username, displayName, role }).parse(req.body);
    const temporary = temporaryPassword(), hash = await hashPassword(temporary);
    await tx(async (db) => {
      const made = await db.query("INSERT INTO users (username, display_name, role, password_hash, must_change_password) VALUES ($1, $2, $3, $4, true) ON CONFLICT DO NOTHING RETURNING id", [b.username, b.displayName, b.role, hash]);
      if (!made.rowCount) throw new HttpError(409, "Cet identifiant est déjà utilisé.");
      await audit(db, req.user!.id, "user.created", made.rows[0].id, b);
    });
    res.status(201).json({ password: temporary });
  });
  r.put("/users/:id", admin, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const b = z.object({ displayName, role, isActive: z.boolean() }).parse(req.body);
    if (id === req.user!.id && (b.role !== "admin" || !b.isActive)) throw new HttpError(409, "Vous ne pouvez pas retirer vos propres droits. Demandez à un autre administrateur.");
    await tx(async (db) => {
      await db.query("LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE"); // two administrators cannot remove each other at once
      const { rows: [before] } = await db.query(`SELECT display_name AS "displayName", role, is_active AS "isActive" FROM users WHERE id = $1`, [id]);
      if (!before) throw new HttpError(404, "Utilisateur introuvable.");
      await db.query("UPDATE users SET display_name = $2, role = $3, is_active = $4 WHERE id = $1", [id, b.displayName, b.role, b.isActive]);
      if (!(await db.query("SELECT 1 FROM users WHERE role = 'admin' AND is_active LIMIT 1")).rowCount) throw new HttpError(409, "Il faut au moins un administrateur actif.");
      if (!b.isActive) await endAllSessions(db, id);
      await audit(db, req.user!.id, "user.updated", id, { before, after: b });
    });
    res.json({ ok: true });
  });
  r.post("/users/:id/reset-password", admin, async (req, res) => {
    const id = uuid.parse(req.params.id);
    if (id === req.user!.id) throw new HttpError(409, "Changez votre propre mot de passe dans « Mon compte ».");
    const temporary = temporaryPassword(), hash = await hashPassword(temporary);
    await tx(async (db) => {
      const done = await db.query("UPDATE users SET password_hash = $2, must_change_password = true, failed_logins = 0, locked_until = NULL WHERE id = $1", [id, hash]);
      if (!done.rowCount) throw new HttpError(404, "Utilisateur introuvable.");
      await endAllSessions(db, id);
      await audit(db, req.user!.id, "user.password_reset", id);
    });
    res.json({ password: temporary });
  });

  // ----- Backups
  r.get("/backups", admin, async (_req, res) => { res.json({ folder: backupDir(), backups: await listBackups() }); });
  r.post("/backups", admin, async (req, res) => {
    const name = await createBackup("manuel").catch((e) => { console.error(e); throw new HttpError(500, "La sauvegarde a échoué. Vérifiez l’espace disque et l’installation de PostgreSQL."); });
    await audit(pool, req.user!.id, "backup.created", null, { name });
    res.status(201).json({ name });
  });
  r.get("/backups/:name", admin, async (req, res) => {
    const found = (await listBackups()).find((b) => b.name === req.params.name); // only names we listed ourselves
    if (!found) throw new HttpError(404, "Sauvegarde introuvable.");
    await audit(pool, req.user!.id, "backup.downloaded", null, { name: found.name });
    const sealed = await sealForDownload(await readFile(join(backupDir(), found.name)));
    if (sealed) res.attachment(found.name.replace(/\.dump$/, ".ecopaie")).type("application/octet-stream").send(sealed);
    else res.download(found.name, found.name, { root: backupDir() });
  });

  // ----- Log
  r.get("/audit", admin, async (req, res) => {
    const before = z.coerce.number().int().positive().optional().parse(req.query.before);
    const { rows } = await pool.query(`SELECT a.id::int, a.at, u.display_name AS "by", a.action, a.details, coalesce(s.full_name, p.full_name, t.display_name) AS subject,
        coalesce(to_char(p.month, 'YYYY-MM'), CASE WHEN a.action LIKE 'period.%' THEN left(a.entity_id, 7) END) AS month, p.net
      FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN staff s ON s.id::text = a.entity_id
      LEFT JOIN payments p ON p.id::text = a.entity_id LEFT JOIN users t ON t.id::text = a.entity_id
      WHERE $1::bigint IS NULL OR a.id < $1 ORDER BY a.id DESC LIMIT 51`, [before ?? null]);
    res.json({ rows: rows.slice(0, 50), more: rows.length > 50 });
  });
  return r;
}
