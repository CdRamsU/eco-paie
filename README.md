# ECO Paie

Payroll for one school: one app and one PostgreSQL database.

**Built:** sign-in and roles, Tableau de bord (this month’s progress, unfinished months, last payments), the Paie page (advances, payment of one person or a department, signature, receipt, cancellation, closing a month), the Personnel page (staff files, raises, departures, returns), Statistiques (one school year at a glance), Rapports (month, school year, employee; print and Excel), Paramètres (school, users, encrypted copies on an external drive, restore, log), and installers for Mac and Windows.

**Design:** [docs/ECO-Paie-System-Design.pdf](docs/ECO-Paie-System-Design.pdf). Edit `docs/system-design.html`, then run `node docs/make-pdf.mjs`.

## Install on a Mac

Put this folder where it will stay, then double-click **Installer ECO Paie.command**. It installs Node and PostgreSQL 16 with [Homebrew](https://brew.sh) if they are missing (it asks first), prepares the database, and puts an **ECO Paie** icon on the Desktop and in `~/Applications`. The icon starts the app if needed and opens the browser.

If macOS blocks the downloaded file, allow it in System Settings > Privacy & Security. The first time, macOS may also ask to let ECO Paie read the folder it is in.

To update or repair, or after moving the folder, double-click the installer again. It restarts the app, keeps the data, and makes a backup before changing the database. The app's messages are in `~/Library/Logs/ECO Paie.log`.

## Install on Windows

Needs 64-bit Windows 10 or newer and an administrator. Run `ECO-Paie-Setup-<version>.exe`: it contains everything and needs no internet. It is not signed, so Windows warns about an unknown publisher.

- The app and its own PostgreSQL start with the computer. The **ECO Paie** icon, on the Desktop and in the Start menu, opens the browser.
- Programs are in `C:\Program Files\ECO Paie`. Data, backups and messages are in `C:\ProgramData\ECO Paie`, which ordinary Windows users cannot read.
- To update or repair, run the installer again. The data is kept. It also picks new ports if another program has taken them.
- Uninstalling keeps the data. Installing again finds it.

Backups are restored in the app (see [Backups](#backups)). To reset a password or restore when the app cannot open, open a Command Prompt as administrator:

```bat
cd "C:\Program Files\ECO Paie"
eco-paie restore eco_paie_db-auto-20261207-090000.dump --remplacer
eco-paie reset-password username
```

To build the installer on a Mac: `npm install`, `brew install makensis`, then `installer/windows/build.sh`. The result is in `dist/`, which is not in Git.

Tested on 7 and 8 December 2026 in a Windows 11 virtual machine on an Apple Silicon Mac, mostly with silent installs: new install, update, uninstall and reinstall without internet, restart, payment, backup, restore, a killed app, ports already in use, encrypted copies on virtual exFAT and NTFS drives, restoring over existing data and on an empty installation, and power cuts right after installing. The backup functions were tested through the server, not by clicking in a Windows browser. Not tested yet: a real PC, a real USB drive, Windows 10, the installer's windows, printing, a PC that lacks the Microsoft runtime, and a PC running EcolePOS.

## Install by hand

Needs Node 24.7+ and PostgreSQL 16 on this computer.

```bash
npm install
npm run db:bootstrap   # roles, databases, api/.env (never commit it)
npm run db:migrate     # makes a backup first if there is data
npm start              # builds the pages, then http://127.0.0.1:4100
```

The first visit asks you to create the administrator.

After an update by hand, stop the app, run `npm install` and `npm run db:migrate`, then `npm start`.

## Try it on a phone

`npm run start:network` starts a second copy on port 4101 that phones on the same Wi-Fi can open, at the address it prints. It uses the same data as the normal app. The connection is not encrypted: use it only on a network you trust, and stop it with Ctrl+C afterwards.

## Backups

The app makes one backup a day while it is open, keeps the last 30 in `backups/`, and can make one on demand. They hold real salaries and signatures and are not encrypted: never commit them. `BACKUP_DIR` in `api/.env` changes the folder.

**Copies on an external drive.** In Paramètres > Sauvegardes, an administrator chooses a drive and a recovery password, then prints a recovery sheet. From then on, the app copies the newest backup to the drive whenever it is plugged in. Copies are encrypted and checked, and the last 30 are kept in `ECO Sauvegardes/ECO Paie`. Several drives can be used in turn. Downloads are encrypted too.

- **Without the recovery password, nobody can open the copies, and it cannot be reset.** Write it on the sheet and keep it away from the drive.
- The password is not stored, but the key made from it is in `backups/disques.json`, so that copies can run alone. Protect the computer too.
- Changing the password does not change the older copies: they keep the old one.

**Restoring.** On a new computer, install ECO Paie, plug in the drive and click **Restaurer mes données** on the first screen. On a computer that has data, the same button is in Paramètres > Sauvegardes. It compares the copy with the current data, asks for the administrator's password, and saves the current data first. **Annuler la restauration** brings it back for seven days. Afterwards, use only one computer for payroll, and choose the drive again on the new one.

These screens only work on the computer itself, not from a phone. If the app cannot open, restore a backup of this computer from the command line, with the app stopped:

```bash
npm run db:restore -- eco_paie_db-auto-20261207-090000.dump --remplacer
```

If the only administrator forgets their password:

```bash
npm run user:reset -- username
```

## Develop

```bash
npm run dev        # web on :5180, API on :4100
npm run typecheck
npm test           # wipes and rebuilds eco_paie_test only
```

## Rules kept by the database

- Pay is calculated in one place: the SQL function `payroll_lines(month)` (latest version in `api/migrations/0004_second_currency.sql`).
- A payment is never edited or deleted, only cancelled with a reason.
- A closed month refuses every change until an administrator reopens it.
- Salaries, departures and returns are dated: a change never alters earlier months, and cannot reach into a closed one.
- The audit log can only be added to.
- Salaries in USD can also be shown in Congolese francs, at a rate the administrator sets in Paramètres. Amounts stay stored in USD; each payment keeps the rate of its day.

Migrations are plain SQL, because these rules are triggers and functions. Add a new numbered file; never edit one already applied.

## Connecting other apps later

Nothing is connected today. What is ready: stable UUIDs for staff, an empty `school.eco_school_id`, and `outbox_events`, which records payments, cancellations, closings and staff changes without names or signatures. Other apps should read events or an API, never these tables.
