// Brings the database up to date. --reset wipes first, on *_test databases only.
import { migrate } from "../src/migrate.ts";

await migrate({ reset: process.argv.includes("--reset") });
