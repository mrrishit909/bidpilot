# Deployment

Target: one Cloudflare Worker with static assets and one D1 database, on the free plan, at a `workers.dev` subdomain. **Nothing has been deployed yet and the script below has not been run.**

## Secrets (names only)

| Name | Needed | Purpose |
|---|---|---|
| `SESSION_SECRET` | always | Signs session cookies. Set once by the deploy script; changing it signs everyone out |
| `ANTHROPIC_API_KEY` | only for live analysis | Used only by `worker/meter.ts`, only for pilot workspaces |
| `ADMIN_TOKEN` | optional | Enables `GET /api/admin/ledger` |
| `CLAUDE_MODEL` | optional | Overrides the default model; must exist in the price table in `worker/meter.ts` |

Set by hand with `npx wrangler secret put <NAME>`. Values never go in the repository, in `wrangler.jsonc` or in a shell history. Locally they live in `.dev.vars`, which is ignored by git.

## First deploy and redeploy

```
npx wrangler login
bash scripts/deploy.sh
```

The script is the same for both. It refuses to run when not logged in, runs typecheck, tests and the build, creates the D1 database `bidpilot` if it is missing and writes its ID into `wrangler.jsonc` (commit that change), applies migrations remotely (applied ones are skipped), deploys, sets `SESSION_SECRET` if it is absent without printing it, and then requests `/`, `/dossier`, `/walkthrough/`, `/no-such-page` (expects 404) and `/api/session` (expects 401), printing each status code.

After a deploy, by hand: run the demo journey in a browser, download the CSV, open the brief, check a phone, and confirm `GET /api/admin/ledger` (if enabled) shows no spend.

## Enabling live analysis (later, deliberately)

1. Confirm the model IDs and prices in `worker/meter.ts` against the provider's current documentation and update `checkedOn`.
2. `npx wrangler secret put ANTHROPIC_API_KEY`, and `ADMIN_TOKEN` to watch the ledger.
3. `node scripts/create-pilot.mjs "Workspace" "Owner" --remote` and sign in at `/login`.
4. Run one analysis inside the 2 USD smoke budget and read the ledger before doing anything else.

The public demo stays recorded whatever is bound.

## Rollback

**Code.** `npx wrangler deployments list`, then `npx wrangler rollback <deployment-id>`. Or check out the last good commit and run the script again. A rollback does not touch the database.

**Data.** Migrations only add tables, columns and indexes (`0003` to `0005`); none rewrites or drops data, so older code keeps working against a newer schema and no down-migration is needed for a code rollback. Before applying a migration to a database that holds pilot data, test it on a copy: `npx wrangler d1 export bidpilot --remote --output backup.sql`, load that into a scratch database, apply the migration there. D1 also offers point-in-time recovery (`npx wrangler d1 time-travel restore bidpilot --timestamp=<ISO time>`); restoring rewinds every workspace, so use it only for a failed migration, never to undo one customer's change. If a migration must be undone, restore to the time just before it and redeploy the previous code.

**Budget.** To stop all paid calls at once: `npx wrangler d1 execute bidpilot --remote --command "UPDATE budget SET kill = 1"`. Removing the `ANTHROPIC_API_KEY` secret has the same effect.

## Data deletion and retention for a pilot customer

- **What is kept.** For a pilot workspace: uploaded PDFs, their page text, obligations, evidence items, matches, reviewer decisions, the audit log, export snapshots and members' names. Nothing is sent to analytics. Provider error text is not stored.
- **Retention.** Demo workspaces expire 24 hours after creation and are deleted on the next demo start. Pilot workspaces have no automatic expiry: they are kept until the customer asks for deletion or the pilot ends, whichever is first. Pilot-interest submissions are kept until answered and should be deleted after 12 months at the latest; this is a manual step today.
- **Deleting one pilot workspace.** There is no button yet. The operator runs, for the workspace ID:

  ```
  for t in unreadable_pages audit_events exports jobs matches evidence_items requirements file_chunks pages documents refresh_state notices company_profile members; do
    npx wrangler d1 execute bidpilot --remote --command "DELETE FROM $t WHERE workspace_id = '<WORKSPACE_ID>'"
  done
  npx wrangler d1 execute bidpilot --remote --command "DELETE FROM workspaces WHERE id = '<WORKSPACE_ID>'"
  ```

  This is the same list `wipeWorkspace` uses in `worker/domain.ts`. Share links stop working because their export rows are gone. Ledger rows are kept for accounting; they hold a run ID, token counts and cost, and no document text.
- **Deleting a pilot-interest entry.** `DELETE FROM pilot_interest WHERE email = '<address>'`.
- **Backups.** D1 time-travel keeps earlier states for the plan's retention window, so deleted data can persist there until that window passes. Say so to a customer who asks.
