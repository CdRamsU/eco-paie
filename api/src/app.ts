import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { z } from "zod";
import { endSession, login, requireRole, requireUser, startSession } from "./auth.ts";
import { pool, tx } from "./db.ts";
import { HttpError } from "./errors.ts";
import { networkAddresses, onNetwork } from "./network.ts";
import { hashPassword } from "./password.ts";
import { payroll } from "./payroll.ts";
import { reports } from "./reports.ts";
import { isRestoring, sauvegardes } from "./restore.ts";
import { displayName, password, settings, username } from "./settings.ts";
import { staff } from "./staff.ts";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Only this computer (or its own network address, if allowed), and only our own pages: blocks other websites (Origin, custom header) and DNS rebinding (Host). */
function onlyOwnPages(req: Request, _res: Response, next: NextFunction) {
  const host = req.headers.host ?? "";
  const name = host.replace(/:\d+$/, "");
  if (!LOCAL_HOSTS.has(name) && !(onNetwork() && networkAddresses().includes(name))) throw new HttpError(403, "Adresse refusée.");
  const origin = req.headers.origin;
  if (origin && origin !== `http://${host}`) throw new HttpError(403, "Origine refusée.");
  if (req.method !== "GET" && req.method !== "HEAD" && req.headers["x-eco-paie"] !== "1") throw new HttpError(403, "Requête refusée.");
  next();
}

const setupBody = z.object({
  schoolName: z.string().trim().min(1).max(120),
  location: z.string().trim().max(120).default(""),
  displayName, username, password,
});
const loginBody = z.object({ username: z.string().max(100), password: z.string().max(200) });

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], imgSrc: ["'self'", "data:"], styleSrc: ["'self'", "'unsafe-inline'"], upgradeInsecureRequests: null } },
    strictTransportSecurity: false, // local HTTP
  }));
  app.use(onlyOwnPages);
  app.use("/api", express.json({ limit: "600kb" }), (_req, res, next) => { res.set("cache-control", "no-store"); next(); });

  app.use("/api", (_req, _res, next) => { if (isRestoring()) throw new HttpError(503, "Restauration en cours. Réessayez dans une minute."); next(); });

  app.get("/api/status", async (_req, res) => {
    const { rows: [r] } = await pool.query(`SELECT (SELECT count(*)::int FROM users) AS users, (SELECT name FROM school) AS name, (SELECT location FROM school) AS location, (SELECT logo_data_url FROM school) AS logo,
      (SELECT currency FROM school) AS currency, (SELECT cdf_rate FROM school) AS "cdfRate", (SELECT cdf_first FROM school) AS "cdfFirst"`);
    res.json({ needsSetup: r.users === 0, school: r.name ? { name: r.name, location: r.location, logo: r.logo, currency: r.currency, cdfRate: r.cdfRate, cdfFirst: r.cdfFirst } : null });
  });

  // First run only: creates the first administrator, and the school if it was not imported.
  app.post("/api/setup", async (req, res) => {
    if (onNetwork()) throw new HttpError(403, "Créez d’abord l’administrateur sur l’ordinateur, sans l’accès réseau.");
    const b = setupBody.parse(req.body);
    const passwordHash = await hashPassword(b.password);
    await tx(async (db) => {
      await db.query("LOCK TABLE users IN EXCLUSIVE MODE");
      if ((await db.query("SELECT 1 FROM users LIMIT 1")).rowCount) throw new HttpError(409, "L’application est déjà configurée.");
      await db.query("INSERT INTO school (name, location) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET name = $1, location = $2", [b.schoolName, b.location]);
      const { rows: [u] } = await db.query("INSERT INTO users (username, display_name, password_hash, role) VALUES ($1, $2, $3, 'admin') RETURNING id", [b.username, b.displayName, passwordHash]);
      await startSession(db, res, u.id);
    });
    res.status(201).json({ ok: true });
  });

  app.post("/api/login", async (req, res) => {
    const b = loginBody.parse(req.body);
    await startSession(pool, res, await login(b.username, b.password));
    res.json({ ok: true });
  });
  app.post("/api/logout", async (req, res) => { await endSession(req, res); res.json({ ok: true }); });

  app.use("/api", sauvegardes()); // before requireUser: a new computer can be restored before it has any account
  app.use("/api", requireUser);
  app.get("/api/me", (req, res) => { res.json(req.user); });
  app.use("/api", payroll(requireRole));
  app.use("/api", staff(requireRole));
  app.use("/api", reports());
  app.use("/api", settings(requireRole));
  app.use("/api", () => { throw new HttpError(404, "Adresse introuvable."); });

  const dist = fileURLToPath(new URL("../../web/dist", import.meta.url));
  if (existsSync(dist)) app.use(express.static(dist));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues[0]?.message ?? "Saisie invalide." });
    const e = err as { code?: string; status?: number; message?: string };
    if (e.code === "P0001") return res.status(409).json({ error: e.message }); // a rule enforced by the database
    if (e.code === "23505") return res.status(409).json({ error: "Déjà enregistré. Actualisez la page." });
    if (e.status && e.status < 500) return res.status(e.status).json({ error: "Requête invalide." });
    console.error(err);
    return res.status(500).json({ error: "Erreur interne. Rien n’a été enregistré." });
  });
  return app;
}
