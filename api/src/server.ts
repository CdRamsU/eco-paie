import { createApp } from "./app.ts";
import { startDailyBackup } from "./backup.ts";
import { startExternalCopies } from "./external.ts";
import { networkAddresses, onNetwork } from "./network.ts";
import { cleanRestoreFiles } from "./restore.ts";

const port = Number(process.env.PORT ?? 4100);
createApp().listen(port, onNetwork() ? "0.0.0.0" : "127.0.0.1", (err) => {
  if (["EADDRINUSE", "EACCES"].includes((err as NodeJS.ErrnoException | undefined)?.code ?? "")) { console.error(`ECO Paie est déjà ouvert, ou un autre programme utilise le port ${port} : http://127.0.0.1:${port}`); process.exit(1); }
  if (err) throw err;
  console.log(`ECO Paie : http://127.0.0.1:${port}`);
  if (onNetwork()) for (const a of networkAddresses()) console.log(`Sur le même réseau : http://${a}:${port} (connexion non chiffrée)`);
  startDailyBackup();
  if (!onNetwork()) { startExternalCopies(); void cleanRestoreFiles(); } // the second copy of the app leaves this to the first
});
