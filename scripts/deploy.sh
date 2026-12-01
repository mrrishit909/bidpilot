#!/usr/bin/env bash
# First deploy and redeploy of BidPilot to Cloudflare Workers + D1. Safe to run again: every step checks before it acts.
# It never prints a secret value. It does not set ANTHROPIC_API_KEY or ADMIN_TOKEN: bind those by hand when live mode
# is being enabled (see DEPLOYMENT.md). Usage: bash scripts/deploy.sh
set -euo pipefail
cd "$(dirname "$0")/.."

DB_NAME="bidpilot"
PLACEHOLDER="00000000-0000-0000-0000-000000000000"
W="npx wrangler"

echo "1/7 Checking the Cloudflare login"
if ! $W whoami >/dev/null 2>&1; then
  echo "Not logged in to Cloudflare. Run 'npx wrangler login' (or set CLOUDFLARE_API_TOKEN) and try again." >&2
  exit 1
fi

echo "2/7 Checks and production build"
npm run typecheck
npm test
npm run build

echo "3/7 D1 database"
db_id() { $W d1 list --json | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const r=JSON.parse(s).find((d)=>d.name===process.argv[1]);process.stdout.write(r?r.uuid:"")})' "$DB_NAME"; }
ID="$(db_id)"
if [ -z "$ID" ]; then
  echo "    creating $DB_NAME"
  $W d1 create "$DB_NAME" >/dev/null
  ID="$(db_id)"
fi
if [ -z "$ID" ]; then echo "Could not create or find the D1 database." >&2; exit 1; fi
# Write the real id into wrangler.jsonc if it still holds the placeholder or a different id.
node -e '
const fs = require("fs"), id = process.argv[1], f = "wrangler.jsonc";
const s = fs.readFileSync(f, "utf8"), out = s.replace(/("database_id":\s*")[0-9a-f-]{36}(")/, `$1${id}$2`);
if (!out.includes(id)) { console.error("database_id not found in wrangler.jsonc"); process.exit(1); }
if (out !== s) { fs.writeFileSync(f, out); console.log("    wrote the database id into wrangler.jsonc (commit this change)"); }
' "$ID"
if grep -q "$PLACEHOLDER" wrangler.jsonc; then echo "wrangler.jsonc still holds the placeholder database id." >&2; exit 1; fi

echo "4/7 Migrations (remote). Applied ones are skipped."
$W d1 migrations apply "$DB_NAME" --remote

echo "5/7 Deploy"
OUT="$($W deploy 2>&1)" || { echo "$OUT" >&2; exit 1; }
URL="$(printf '%s\n' "$OUT" | grep -Eo 'https://[A-Za-z0-9.-]+\.workers\.dev' | head -1 || true)"
if [ -z "$URL" ]; then echo "Deployed, but no workers.dev URL was found in the output. Set URL by hand and check the routes." >&2; printf '%s\n' "$OUT" | tail -5 >&2; exit 1; fi
echo "    $URL"

echo "6/7 Session secret"
if $W secret list 2>/dev/null | grep -q '"SESSION_SECRET"'; then
  echo "    SESSION_SECRET is already set; left as it is (changing it signs everyone out)"
else
  # Generated and piped straight to wrangler: the value never reaches the terminal, a file or the shell history.
  node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))' | $W secret put SESSION_SECRET >/dev/null
  sleep 30 # a new secret is a new version: let it reach every edge before the route checks
  echo "    SESSION_SECRET set (value not shown)"
fi

echo "7/7 Checking the deployed routes"
FAIL=0
check() { # path, expected status
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$URL$1" || echo 000)"
  if [ "$code" = "$2" ]; then echo "    $code  $1"; else echo "    $code  $1  (expected $2)"; FAIL=1; fi
}
check "/" 200
check "/dossier" 200
check "/walkthrough/" 200
check "/no-such-page" 404
check "/api/session" 401
if [ "$FAIL" -ne 0 ]; then echo "One or more routes did not answer as expected. See DEPLOYMENT.md for rollback." >&2; exit 1; fi
echo "Done. Deployed version: $(git rev-parse --short HEAD) at $URL"
