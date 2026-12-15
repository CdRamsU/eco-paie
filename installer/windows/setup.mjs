// Run by the installer, as administrator, with the Node it installed. Safe to run again: existing data is kept.
//   setup.mjs stop | install | uninstall
// Accounts are named by SID: their names change with the language of Windows.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(dirname(fileURLToPath(import.meta.url))); // …\ECO Paie
const DATA = join(process.env.ProgramData, "ECO Paie");
const [PGDATA, CONFIG, BACKUPS, LOGS] = ["pgdata", "config", "backups", "logs"].map((d) => join(DATA, d));
const ENV = join(CONFIG, "eco-paie.env"), SUPER = join(CONFIG, "postgres.txt"), PORT_FILE = join(DIR, "port.txt");
const DB = "ECOPaieDB", TASK = "ECO Paie";
const ADMINS = "*S-1-5-32-544", SYSTEM = "*S-1-5-18", LOCAL_SERVICE = "*S-1-5-19";
const sys = (exe) => join(process.env.SystemRoot, "System32", exe);
const pgBin = (exe) => join(DIR, "pgsql", "bin", `${exe}.exe`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(exe, args, { env = {}, input, ok = [0] } = {}) {
  const r = spawnSync(exe, args, { env: { ...process.env, ...env }, input, encoding: "utf8", windowsHide: true, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
  if (r.error) throw r.error;
  if (!ok.includes(r.status) && ok.length) throw new Error(`${exe.split("\\").at(-1)} (${r.status}) ${r.stdout}${r.stderr}`.trim());
  return r;
}
const quiet = (exe, args) => run(exe, args, { ok: [] });
const serviceState = () => { const r = quiet(sys("sc.exe"), ["query", DB]); return r.status === 0 ? Number(/:\s+(\d)\s+[A-Z_]+\s*\r?\n\s+\(/.exec(r.stdout)?.[1] ?? /STATE\s+:\s+(\d)/.exec(r.stdout)?.[1]) : 0; }; // 0 absent, 1 stopped, 4 running
async function until(test, seconds, text) {
  for (let i = 0; i < seconds * 2; i++) { if (await test()) return; await sleep(500); }
  throw new Error(text);
}
// Windows lets two programs share a port when one listens on every address, so look for an answer before trying to listen.
const isUsed = (port) => new Promise((r) => { const s = connect({ port, host: "127.0.0.1", timeout: 2000 }); const end = (v) => { s.destroy(); r(v); }; s.once("connect", () => end(true)).once("error", () => end(false)).once("timeout", () => end(false)); });
const canListen = (port) => new Promise((r) => { const s = createServer().once("error", () => r(false)).once("listening", () => s.close(() => r(true))); s.listen({ port, host: "127.0.0.1", exclusive: true }); });
const isFree = async (port) => !(await isUsed(port)) && canListen(port);
async function freePort(from) { for (let p = from; p < from + 50; p++) if (await isFree(p)) return p; throw new Error("Aucun port libre."); }
const readEnv = () => Object.fromEntries(readFileSync(ENV, "utf8").split("\n").filter(Boolean).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^'|'$/g, "")]));
const answers = (port) => fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json()).then((s) => "needsSetup" in s).catch(() => false);

const dbRuns = () => existsSync(join(PGDATA, "postmaster.pid")) && existsSync(pgBin("pg_ctl")) && quiet(pgBin("pg_ctl"), ["status", "-D", PGDATA]).status === 0;

async function stop() {
  const restart = "Redémarrez l’ordinateur, puis recommencez.";
  quiet(sys("schtasks.exe"), ["/Change", "/TN", TASK, "/DISABLE"]); // or Windows starts it again within a minute
  try {
    quiet(sys("schtasks.exe"), ["/End", "/TN", TASK]);
    if (existsSync(ENV)) { const { PORT } = readEnv(); await until(async () => !(await answers(PORT)), 20, `ECO Paie ne s’arrête pas. ${restart}`); }
    if (serviceState() > 1) { quiet(sys("sc.exe"), ["stop", DB]); await until(() => serviceState() <= 1, 60, `La base de données ne s’arrête pas. ${restart}`); }
    // The service can be stopped while PostgreSQL still runs: ask PostgreSQL itself.
    if (dbRuns()) { quiet(pgBin("pg_ctl"), ["stop", "-D", PGDATA, "-m", "fast", "-w", "-t", "60"]); if (dbRuns()) throw new Error(`La base de données ne s’arrête pas. ${restart}`); }
  } catch (e) { quiet(sys("schtasks.exe"), ["/Change", "/TN", TASK, "/ENABLE"]); throw e; }
}

/** Only these accounts may enter. Ordinary Windows users cannot read salaries or passwords. */
function lock(path, ...extra) {
  run(sys("icacls.exe"), [path, "/setowner", ADMINS, "/T", "/C", "/Q"]);
  run(sys("icacls.exe"), [path, "/inheritance:r", "/grant:r", `${SYSTEM}:(OI)(CI)F`, `${ADMINS}:(OI)(CI)F`, ...extra, "/Q"]);
}

async function install() {
  const known = existsSync(ENV), hasData = existsSync(join(PGDATA, "PG_VERSION"));
  if (known !== hasData && !(hasData === false && !existsSync(PGDATA))) throw new Error(`Le dossier ${DATA} est incomplet. Rien n’a été changé. Gardez-le et demandez de l’aide.`);
  if (known && !hasData) throw new Error(`Les données manquent dans ${PGDATA}. Rien n’a été changé. Restaurez ce dossier, ou renommez ${DATA} pour repartir de zéro.`);
  if (hasData && readFileSync(join(PGDATA, "PG_VERSION"), "utf8").trim() !== "16") throw new Error("Les données viennent d’une autre version de PostgreSQL. Rien n’a été changé.");
  mkdirSync(DATA, { recursive: true });
  lock(DATA, `${LOCAL_SERVICE}:(RX)`);
  for (const d of [CONFIG, BACKUPS, LOGS]) mkdirSync(d, { recursive: true });
  lock(CONFIG);
  lock(BACKUPS, `${LOCAL_SERVICE}:(OI)(CI)M`);
  lock(LOGS, `${LOCAL_SERVICE}:(OI)(CI)M`);

  if (!hasData) {
    console.log("Création de la base de données");
    const superPw = randomBytes(24).toString("hex"), ownerPw = randomBytes(24).toString("hex"), appPw = randomBytes(24).toString("hex");
    const port = await freePort(4100), dbPort = await freePort(5442);
    // initdb gives up its administrator rights, so this very user needs access until the service takes over.
    const me = `*${/S-1-[\d-]+/.exec(run(sys("whoami.exe"), ["/user", "/fo", "csv", "/nh"]).stdout)[0]}`;
    const fresh = join(DATA, "pgdata-nouveau"), pw = join(fresh, "..", "initdb.txt");
    rmSync(fresh, { recursive: true, force: true });
    try {
      run(sys("icacls.exe"), [DATA, "/grant", `${me}:(OI)(CI)F`, "/Q"]);
      mkdirSync(fresh);
      writeFileSync(pw, superPw);
      run(pgBin("initdb"), ["-D", fresh, "-U", "postgres", "-A", "scram-sha-256", `--pwfile=${pw}`, "-E", "UTF8", "--locale=C", "--locale-provider=icu", "--icu-locale=fr-FR"]);
      writeFileSync(join(fresh, "postgresql.conf"), `${readFileSync(join(fresh, "postgresql.conf"), "utf8")}
# ECO Paie
listen_addresses = '127.0.0.1'
port = ${dbPort}
logging_collector = on
log_filename = 'postgresql-%a.log'
log_truncate_on_rotation = on
`);
    } finally { rmSync(pw, { force: true }); lock(DATA, `${LOCAL_SERVICE}:(RX)`); if (me !== SYSTEM) quiet(sys("icacls.exe"), [DATA, "/remove:g", me, "/Q"]); }
    writeFileSync(SUPER, superPw);
    const url = (user, pass) => `postgresql://${user}:${pass}@127.0.0.1:${dbPort}/eco_paie_db`;
    writeFileSync(`${ENV}.nouveau`, `${[["OWNER_PASSWORD", ownerPw], ["APP_PASSWORD", appPw], ["DATABASE_OWNER_URL", url("eco_paie_owner", ownerPw)], ["DATABASE_URL", url("eco_paie_app", appPw)], ["PORT", port],
      ["PG_BIN", `'${join(DIR, "pgsql", "bin")}'`], ["BACKUP_DIR", `'${BACKUPS}'`], ["ECO_PAIE_LOG", `'${join(LOGS, "eco-paie.log")}'`]].map((l) => l.join("=")).join("\n")}\n`);
    renameSync(fresh, PGDATA); renameSync(`${ENV}.nouveau`, ENV);
  }
  await stop();
  let env = readEnv();
  const oldPort = env.PORT, oldDb = new URL(env.DATABASE_URL).port;
  if (!(await isFree(Number(oldPort)))) { // taken by another program since the last installation
    writeFileSync(ENV, readFileSync(ENV, "utf8").replace(/^PORT=.*$/m, `PORT=${await freePort(4100)}`));
  }
  if (!(await isFree(Number(oldDb)))) {
    const port = await freePort(5442), conf = join(PGDATA, "postgresql.conf");
    writeFileSync(conf, readFileSync(conf, "utf8").replace(/^port = \d+/m, `port = ${port}`));
    writeFileSync(ENV, readFileSync(ENV, "utf8").replaceAll(`@127.0.0.1:${oldDb}/`, `@127.0.0.1:${port}/`));
  }
  env = readEnv();
  if (env.PG_BIN !== join(DIR, "pgsql", "bin")) writeFileSync(ENV, readFileSync(ENV, "utf8").replace(/^PG_BIN=.*$/m, () => `PG_BIN='${join(DIR, "pgsql", "bin")}'`)); // installed elsewhere this time
  run(sys("icacls.exe"), [ENV, "/grant", `${LOCAL_SERVICE}:R`, "/Q"]);

  console.log("Démarrage de la base de données");
  if (serviceState()) { run(sys("sc.exe"), ["delete", DB]); await until(() => serviceState() === 0, 20, "L’ancien service est encore utilisé. Redémarrez l’ordinateur, puis relancez l’installation."); }
  // -W: with -w, a clock corrected during startup makes pg_ctl give up and leave PostgreSQL running without its service.
  run(pgBin("pg_ctl"), ["register", "-N", DB, "-D", PGDATA, "-S", "auto", "-W"]);
  run(sys("sc.exe"), ["config", DB, "obj=", `NT SERVICE\\${DB}`, "DisplayName=", "ECO Paie (base de données)"]);
  run(sys("sc.exe"), ["failure", DB, "reset=", "86400", "actions=", "restart/5000/restart/30000/restart/60000"]);
  run(sys("icacls.exe"), [DATA, "/grant", `NT SERVICE\\${DB}:(RX)`, "/Q"]);
  lock(PGDATA, `NT SERVICE\\${DB}:(OI)(CI)F`);
  for (const f of readdirSync(PGDATA)) run(sys("icacls.exe"), [join(PGDATA, f), "/reset", "/T", "/C", "/Q"]); // inherit from the folder
  run(sys("sc.exe"), ["start", DB]);
  const dbPort = new URL(env.DATABASE_URL).port, pg = { PGHOST: "127.0.0.1", PGPORT: dbPort, PGUSER: "postgres", PGPASSWORD: readFileSync(SUPER, "utf8").trim(), PGDATABASE: "postgres", PGCLIENTENCODING: "UTF8" };
  await until(() => quiet(pgBin("pg_isready"), ["-q", "-h", "127.0.0.1", "-p", dbPort]).status === 0, 90, `La base de données ne démarre pas. Détails : ${join(PGDATA, "log")}`);
  run(pgBin("psql"), ["-X", "-q", "-v", "ON_ERROR_STOP=1"], { env: pg, input: `\\set owner_pw '${env.OWNER_PASSWORD}'\n\\set app_pw '${env.APP_PASSWORD}'\n${readFileSync(join(DIR, "app", "bootstrap.sql"), "utf8")}` });

  console.log("Mise à jour des données");
  const node = { env };
  process.stdout.write(run(process.execPath, [join(DIR, "app", "api", "scripts", "migrate.mjs")], node).stdout);

  console.log("Démarrage d’ECO Paie");
  const xml = (s) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
  // Every minute Windows starts the app unless it already runs. Its own « restart on failure » ignores programs that crash.
  const task = join(CONFIG, "tache.xml");
  writeFileSync(task, `\ufeff<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Fait fonctionner ECO Paie sur cet ordinateur.</Description></RegistrationInfo>
  <Triggers>
    <BootTrigger><Repetition><Interval>PT1M</Interval></Repetition><Enabled>true</Enabled></BootTrigger>
    <TimeTrigger><Repetition><Interval>PT1M</Interval></Repetition><StartBoundary>2020-01-01T00:00:00</StartBoundary><Enabled>true</Enabled></TimeTrigger>
  </Triggers>
  <Principals><Principal id="Author"><UserId>S-1-5-19</UserId><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate><StartWhenAvailable>true</StartWhenAvailable><ExecutionTimeLimit>PT0S</ExecutionTimeLimit><Priority>5</Priority>
  </Settings>
  <Actions Context="Author"><Exec><Command>${xml(`"${process.execPath}"`)}</Command><Arguments>${xml(`--env-file="${ENV}" "${join(DIR, "app", "service.mjs")}"`)}</Arguments><WorkingDirectory>${xml(join(DIR, "app"))}</WorkingDirectory></Exec></Actions>
</Task>`, "utf16le");
  run(sys("schtasks.exe"), ["/Create", "/F", "/TN", TASK, "/XML", task]);
  rmSync(task);
  run(sys("schtasks.exe"), ["/Run", "/TN", TASK]);
  await until(() => answers(env.PORT), 60, `ECO Paie ne répond pas. Détails : ${LOGS}`);
  writeFileSync(PORT_FILE, env.PORT);
  // Windows writes new services and files to the disk when it likes: a power cut minutes later made the service vanish.
  quiet(join(sys("WindowsPowerShell"), "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", `'SYSTEM','SOFTWARE' | ForEach-Object { [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($_).Flush() }; Write-VolumeCache -DriveLetter ${DATA[0]}`]);
  console.log(`ECO Paie fonctionne : http://127.0.0.1:${env.PORT}`);
}

async function uninstall() {
  await stop();
  quiet(sys("schtasks.exe"), ["/Delete", "/F", "/TN", TASK]);
  if (serviceState()) run(sys("sc.exe"), ["delete", DB]);
  console.log(`Les données et les sauvegardes restent dans ${DATA}`);
}

try { await { stop, install, uninstall }[process.argv[2]](); }
catch (e) { console.error(`\n${e.message}`); process.exitCode = 1; }
