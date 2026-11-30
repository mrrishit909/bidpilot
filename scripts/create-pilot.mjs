// Creates a pilot workspace with one owner and prints the invite code ONCE. Only its SHA-256 hash is stored.
// Usage: node scripts/create-pilot.mjs "Workspace name" "Owner name" [--remote]
// Local D1 by default. --remote writes to the deployed database and needs wrangler to be signed in.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";

const args = process.argv.slice(2), remote = args.includes("--remote");
const [name, owner] = args.filter((a) => !a.startsWith("--"));
if (!name || !owner) { console.error('usage: node scripts/create-pilot.mjs "Workspace name" "Owner name" [--remote]'); process.exit(1); }
const q = (s) => `'${String(s).slice(0, 200).replace(/'/g, "''")}'`;   // SQL string literal
const ws = `pilot_${randomBytes(6).toString("hex")}`, member = `m_${randomBytes(6).toString("hex")}`;
const code = randomBytes(18).toString("base64url");                    // 144 bits
const hash = createHash("sha256").update(code).digest("hex");
const now = new Date().toISOString();
const sql = `INSERT INTO workspaces (id, name, kind, created_at, expires_at) VALUES (${q(ws)}, ${q(name)}, 'pilot', ${q(now)}, NULL);
INSERT INTO members (workspace_id, id, display_name, role, invite_hash) VALUES (${q(ws)}, ${q(member)}, ${q(owner)}, 'owner', ${q(hash)});
INSERT INTO company_profile (workspace_id, legal_name) VALUES (${q(ws)}, ${q(name)});`;
try {
  // BIDPILOT_PERSIST points a local run at a specific wrangler state directory (the e2e suite uses its own).
  const where = remote ? ["--remote"] : ["--local", ...(process.env.BIDPILOT_PERSIST ? ["--persist-to", process.env.BIDPILOT_PERSIST] : [])];
  execFileSync("npx", ["wrangler", "d1", "execute", "bidpilot", ...where, "--yes", "--command", sql], { stdio: ["ignore", "pipe", "pipe"] });
} catch (e) { console.error("wrangler d1 execute failed:\n" + (e.stderr?.toString() || e.message)); process.exit(1); }
console.log(`Pilot workspace created in the ${remote ? "REMOTE" : "local"} database.
  Workspace ID: ${ws}
  Owner:        ${owner}
  Invite code:  ${code}
The invite code is shown only now. Send both values to the owner; they sign in at /login.`);
