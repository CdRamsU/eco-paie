import { createHash, randomBytes } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { type Db, pool } from "./db.ts";
import { HttpError } from "./errors.ts";
import { burnDummyVerify, verifyPassword } from "./password.ts";

export type Role = "admin" | "comptable" | "lecteur";
export interface User { id: string; username: string; displayName: string; role: Role; mustChangePassword: boolean }
declare module "express-serve-static-core" { interface Request { user?: User } }

const COOKIE = "eco_paie_session";
const SESSION_HOURS = 12;
const IDLE_MINUTES = 60;
const hash = (token: string) => createHash("sha256").update(token).digest();
const readToken = (req: Request) => /(?:^|;\s*)eco_paie_session=([\w-]{43})(?:;|$)/.exec(req.headers.cookie ?? "")?.[1];

export async function startSession(db: Db, res: Response, userId: string) {
  const token = randomBytes(32).toString("base64url");
  await db.query("DELETE FROM sessions WHERE expires_at < now()");
  await db.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(hours => $3))", [hash(token), userId, SESSION_HOURS]);
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: "strict", path: "/", maxAge: SESSION_HOURS * 3_600_000 });
}

export async function endSession(req: Request, res: Response) {
  const token = readToken(req);
  if (token) await pool.query("DELETE FROM sessions WHERE token_hash = $1", [hash(token)]);
  res.clearCookie(COOKIE, { path: "/" });
}

export const endAllSessions = (db: Db, userId: string) => db.query("DELETE FROM sessions WHERE user_id = $1", [userId]);

export async function login(username: string, password: string): Promise<string> {
  const refused = new HttpError(401, "Identifiant ou mot de passe incorrect.");
  const u = (await pool.query("SELECT id, password_hash, is_active, locked_until > now() AS locked FROM users WHERE lower(username) = lower($1)", [username])).rows[0];
  if (!u || !u.is_active) { await burnDummyVerify(password); throw refused; }
  if (u.locked) throw new HttpError(429, "Trop d’essais. Réessayez dans 15 minutes.");
  if (!(await verifyPassword(password, u.password_hash))) {
    await pool.query(`UPDATE users SET failed_logins = CASE WHEN failed_logins >= 4 THEN 0 ELSE failed_logins + 1 END,
      locked_until = CASE WHEN failed_logins >= 4 THEN now() + interval '15 minutes' END WHERE id = $1`, [u.id]);
    throw refused;
  }
  await pool.query("UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1", [u.id]);
  return u.id;
}

export async function requireUser(req: Request, _res: Response, next: NextFunction) {
  const token = readToken(req);
  const row = token && (await pool.query(
    `UPDATE sessions s SET last_seen_at = now() FROM users u
     WHERE s.token_hash = $1 AND u.id = s.user_id AND u.is_active AND s.expires_at > now()
       AND s.last_seen_at > now() - make_interval(mins => $2)
     RETURNING u.id, u.username, u.display_name, u.role, u.must_change_password`, [hash(token), IDLE_MINUTES])).rows[0];
  if (!row) throw new HttpError(401, "Connectez-vous pour continuer.");
  req.user = { id: row.id, username: row.username, displayName: row.display_name, role: row.role, mustChangePassword: row.must_change_password };
  if (row.must_change_password && !["/me", "/password"].includes(req.path)) throw new HttpError(403, "Choisissez d’abord votre mot de passe.");
  next();
}

export const requireRole = (...roles: Role[]) => (req: Request, _res: Response, next: NextFunction) => {
  if (!req.user || !roles.includes(req.user.role)) throw new HttpError(403, "Votre compte ne permet pas cette action.");
  next();
};
