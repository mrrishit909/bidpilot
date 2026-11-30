// Creates .dev.vars with a random local SESSION_SECRET when it is missing. Never writes an API key.
import { existsSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
const f = new URL("../.dev.vars", import.meta.url);
if (!existsSync(f)) { writeFileSync(f, `SESSION_SECRET=${randomBytes(32).toString("hex")}\n`); console.log("created .dev.vars (local session secret only)"); }
