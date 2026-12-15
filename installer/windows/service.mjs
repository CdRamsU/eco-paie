// Started by the Windows task « ECO Paie »: no window, so messages go to a file.
import { appendFileSync, renameSync, statSync } from "node:fs";
import { format } from "node:util";

const log = process.env.ECO_PAIE_LOG;
try { if (statSync(log).size > 5_000_000) renameSync(log, `${log}.old`); } catch { /* first start */ }
const write = (...a) => { try { appendFileSync(log, `${new Date().toISOString()} ${format(...a)}\n`); } catch { /* disk full: keep working */ } };
console.log = console.info = console.warn = console.error = write;
process.on("uncaughtException", (e) => { write(e); process.exit(1); }); // Windows starts it again
await import("./api/src/server.mjs");
