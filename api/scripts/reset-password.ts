// For an administrator who is locked out. Needs access to this computer and to api/.env.
//   npm run user:reset -- <identifiant>
import { endAllSessions } from "../src/auth.ts";
import { audit, pool, tx } from "../src/db.ts";
import { hashPassword } from "../src/password.ts";
import { temporaryPassword } from "../src/settings.ts";

const temporary = temporaryPassword(), hash = await hashPassword(temporary);
await tx(async (db) => {
  const { rows: [u] } = await db.query("UPDATE users SET password_hash = $2, must_change_password = true, failed_logins = 0, locked_until = NULL WHERE lower(username) = lower($1) RETURNING id", [process.argv[2] ?? "", hash]);
  if (!u) throw new Error("Identifiant introuvable.");
  await endAllSessions(db, u.id);
  await audit(db, null, "user.password_reset", u.id);
});
console.log(`Mot de passe temporaire : ${temporary}\nIl devra être changé à la prochaine connexion.`);
await pool.end();
