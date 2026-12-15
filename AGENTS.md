# ECO Paie — coding agent guide

This repository contains a local-first payroll application for one school. It uses a React/Vite web client, an Express API, and PostgreSQL 16. Never commit payroll records, signatures, database dumps, backups, `.env` files, generated installers, or downloaded runtimes.

## Repository layout

- `web/`: React user interface.
- `api/`: Express API, PostgreSQL access, tests, and numbered SQL migrations.
- `installer/`: macOS launcher assets and Windows installer sources.
- `docs/`: system-design source and rendered PDF.
- `backups/`, `dist/`, `node_modules/`, `api/.env`: local/generated and intentionally ignored.

## Required versions

- Node.js 24.7 or newer.
- npm from the matching Node.js installation.
- PostgreSQL 16, including `psql`, `pg_dump`, `pg_restore`, and `pg_isready`.

## Install for development on macOS

1. Install Homebrew from <https://brew.sh> if it is not already installed.
2. Install dependencies:

   ```bash
   brew install node postgresql@16
   brew services start postgresql@16
   npm ci
   npm run db:bootstrap
   npm run db:migrate
   ```

3. Start the development servers:

   ```bash
   npm run dev
   ```

   The web client uses `http://127.0.0.1:5180`; the API uses `http://127.0.0.1:4100`.

For a normal local installation, double-click `Installer ECO Paie.command`. It installs or checks prerequisites, prepares PostgreSQL, builds the client, and creates the ECO Paie launcher.

## Install for development on Windows

1. Install 64-bit Node.js 24.7+, PostgreSQL 16, and Git for Windows. Add PostgreSQL's `bin` directory to `PATH`.
2. Open **Git Bash** in the repository as an administrator when database-role creation requires it. The bootstrap command is a POSIX shell script and should not be run directly from plain PowerShell.
3. Install and initialize from Git Bash:

   ```powershell
   npm ci
   npm run db:bootstrap
   npm run db:migrate
   ```

4. Start the application:

   ```powershell
   npm run dev
   ```

For end users, build or use `ECO-Paie-Setup-<version>.exe`. The installer source is under `installer/windows/`. Building the offline Windows installer is currently performed on macOS with:

```bash
brew install makensis
installer/windows/build.sh
```

The generated installer belongs in `dist/` and must not be committed.

## Checks required before committing

Run all of these from the repository root:

```bash
npm run typecheck
npm test
npm run build
```

Tests reset only the dedicated `eco_paie_test` database. Do not point `.env.test` at development or production data.

## Database and security rules

- Add schema changes as a new numbered file in `api/migrations/`; never rewrite an applied migration.
- Payment records are append/cancel records, not mutable history.
- Closed months must reject payroll changes until explicitly reopened.
- Keep authentication, authorization, audit logging, backup encryption, and path validation intact.
- Never log passwords, session cookies, database URLs, signature images, or payroll amounts unnecessarily.
- Treat `api/.env`, `api/.env.test`, `backups/`, external-drive copies, and PostgreSQL data directories as secrets.

## Coding conventions

- TypeScript is strict; keep `npm run typecheck` clean.
- Keep UI text in French unless a task explicitly changes the product language.
- Prefer small, reversible changes and cover API behavior with Vitest/Supertest tests.
- Preserve offline/local operation; do not introduce a cloud dependency without an explicit product decision.
