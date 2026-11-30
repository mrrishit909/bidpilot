// HTTP surface: same-origin /api/* plus the app shell. Contract: docs/API.md.
// Every handler below the session gate reads c.var.s and scopes its SQL by s.ws.
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { d1, newId, readSession, sha256Hex, signSession, type Session } from "./lib";
import { RECORDED_LABEL, buildSnapshot, findRequirement, getJob, listRequirements, recordedFor, runJob, seedDemo, snapshotCsv, wipeWorkspace, type Snapshot, type Sql } from "./domain";

type Env = { ADMIN_TOKEN?: string; DB: D1Database; ASSETS: { fetch(req: Request | URL | string): Promise<Response> }; SESSION_SECRET?: string; ANTHROPIC_API_KEY?: string; CLAUDE_MODEL?: string };
type Who = Session & { name: string; db: Sql };
type App = { Bindings: Env; Variables: { s: Who } };
type C = Context<App>;

const COOKIE = "bp_session";
const DEMO_TTL_MS = 24 * 3600 * 1000;
const MAX_DEMO_WORKSPACES = 400;   // refuse new demos beyond this until old ones expire
const MAX_BODY = 16 * 1024;
const APP_ROUTES = /^\/(|dossier|evidence|review|export|usage|brief\/[A-Za-z0-9_-]{1,64})$/;
// Same policy public/_headers gives static files; the shell is rebuilt by the Worker, so it is set here too.
const HEADERS = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" };

const fail = (c: C, status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 500 | 503, code: string, message: string, extra: object = {}) =>
  c.json({ error: { code, message, ...extra } }, status);
const now = () => new Date().toISOString();
const canEdit = (s: Who) => s.role === "owner" || s.role === "reviewer";
const audit = (s: Who, action: string, subject: string, detail?: object) =>
  s.db.run("INSERT INTO audit_events (workspace_id, at, actor, action, subject, detail) VALUES (?,?,?,?,?,?)", s.ws, now(), s.member, action, subject, detail ? JSON.stringify(detail) : null);

async function body<S extends z.ZodType>(c: C, schema: S): Promise<{ ok: true; data: z.infer<S> } | { ok: false; res: Response }> {
  const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
  if (parsed.success) return { ok: true, data: parsed.data };
  return { ok: false, res: fail(c, 400, "bad_request", "The request body is not valid.", { issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) }) };
}
const Key = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const Version = z.number().int().min(1);

async function startSession(c: C, s: Session) {
  setCookie(c, COOKIE, await signSession(c.env.SESSION_SECRET!, s), {
    httpOnly: true, sameSite: "Lax", path: "/", maxAge: Math.floor((s.exp - Date.now()) / 1000), secure: new URL(c.req.url).protocol === "https:" });
}

const app = new Hono<App>();

app.onError((e, c) => { console.error(e instanceof Error ? e.message : "error"); return fail(c, 500, "server_error", "Something went wrong on the server. Nothing was changed."); });
app.use("/api/*", bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.json({ error: { code: "too_large", message: "The request body is larger than 16 KB." } }, 413) }));
app.use("/api/*", async (c, next) => {
  if (!c.env.SESSION_SECRET) return fail(c, 500, "not_configured", "SESSION_SECRET is not set on the server.");
  if (c.req.method !== "GET") {
    // Cookie auth: refuse cross-site writes outright.
    const origin = c.req.header("Origin");
    if (origin && new URL(origin).host !== new URL(c.req.url).host) return fail(c, 403, "cross_origin", "Cross-site requests are not accepted.");
  }
  await next();
  c.header("Cache-Control", "no-store");
  for (const [k, v] of Object.entries(HEADERS)) c.header(k, v);
});

/* ---------- public demo, no sign-up ---------- */

app.post("/api/demo/start", async (c) => {
  const b = await body(c, z.object({ role: z.enum(["owner", "reviewer", "reader"]).default("owner") }).default({ role: "owner" }));
  if (!b.ok) return b.res;
  const db = d1(c.env.DB);
  // Sweep expired demo workspaces, then refuse if the table is still full.
  const stale = await db.all<{ id: string }>("SELECT id FROM workspaces WHERE kind = 'demo' AND expires_at < ? LIMIT 20", now());
  for (const w of stale) await wipeWorkspace(db, w.id, true);
  const live = await db.first<{ n: number }>("SELECT COUNT(*) AS n FROM workspaces WHERE kind = 'demo'");
  if ((live?.n ?? 0) >= MAX_DEMO_WORKSPACES) return fail(c, 503, "demo_full", "The sample is at capacity. Try again later.");
  const ws = newId("demo"), exp = Date.now() + DEMO_TTL_MS;
  await db.run("INSERT INTO workspaces (id, name, kind, created_at, expires_at) VALUES (?, 'Sample workspace', 'demo', ?, ?)", ws, now(), new Date(exp).toISOString());
  const counts = await seedDemo(db, ws);
  const m = (await db.first<{ id: string; display_name: string; role: Session["role"] }>("SELECT id, display_name, role FROM members WHERE workspace_id = ? AND role = ? ORDER BY id LIMIT 1", ws, b.data.role))!;
  const s: Session = { ws, member: m.id, role: m.role, kind: "demo", exp };
  await startSession(c, s);
  await audit({ ...s, name: m.display_name, db }, "demo.start", ws);
  return c.json({ workspace_id: ws, member: m, counts, expires_at: new Date(exp).toISOString() }, 201);
});

/* ---------- operator only: the product-wide spend ledger ---------- */

// Not part of any workspace and never linked from the app. Disabled (404) unless ADMIN_TOKEN is set as a secret.
app.get("/api/admin/ledger", async (c) => {
  if (!c.env.ADMIN_TOKEN) return fail(c, 404, "not_found", "No such endpoint.");
  // Compare digests so the comparison does not depend on where the strings differ.
  if (await sha256Hex(c.req.header("X-Admin-Token") ?? "") !== await sha256Hex(c.env.ADMIN_TOKEN)) return fail(c, 401, "bad_token", "A valid X-Admin-Token header is required.");
  const db = d1(c.env.DB);
  return c.json({
    budget: await db.first("SELECT cap_nano, settled_nano, reserved_nano, kill FROM budget WHERE id = 1"),
    by_status: await db.all("SELECT status, COUNT(*) AS runs, COALESCE(SUM(reserved_nano), 0) AS reserved_nano, COALESCE(SUM(settled_nano), 0) AS settled_nano FROM ledger GROUP BY status ORDER BY status"),
    recent: await db.all("SELECT run_id, created_at, purpose, model, prompt_version, status, reserved_nano, settled_nano, input_tokens, output_tokens, stop_reason FROM ledger ORDER BY created_at DESC LIMIT 50"),
    key_configured: !!c.env.ANTHROPIC_API_KEY,
  });
});

/* ---------- session gate ---------- */

app.use("/api/*", async (c, next) => {
  if (c.req.path === "/api/demo/start" || c.req.path.startsWith("/api/admin/")) return next();
  const s = await readSession(c.env.SESSION_SECRET!, getCookie(c, COOKIE));
  if (!s) return fail(c, 401, "no_session", "No session. Start the sample to continue.");
  const db = d1(c.env.DB);
  // Role and membership come from the database on every request, not from the cookie alone.
  const m = await db.first<{ display_name: string; role: Session["role"]; kind: Session["kind"] }>(
    "SELECT m.display_name, m.role, w.kind FROM members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.workspace_id = ? AND m.id = ?", s.ws, s.member);
  if (!m) return fail(c, 401, "no_session", "This sample workspace has expired. Start a new one.");
  c.set("s", { ...s, role: m.role, kind: m.kind, name: m.display_name, db });
  await next();
});

const mode = (c: C) => (c.var.s.kind === "pilot" && c.env.ANTHROPIC_API_KEY ? "live" : "recorded");

app.post("/api/demo/reset", async (c) => {
  const s = c.var.s;
  if (s.kind !== "demo") return fail(c, 403, "not_demo", "Only a sample workspace can be reset.");
  const counts = await seedDemo(s.db, s.ws);
  await audit(s, "demo.reset", s.ws);
  return c.json({ workspace_id: s.ws, counts });
});

// Lets a visitor try each role. Demo only: a pilot member's role is set by the owner, not chosen.
app.post("/api/demo/actor", async (c) => {
  const s = c.var.s;
  if (s.kind !== "demo") return fail(c, 403, "not_demo", "Only a sample workspace can switch actor.");
  const b = await body(c, z.object({ member_id: z.string().max(64) }));
  if (!b.ok) return b.res;
  const m = await s.db.first<{ id: string; display_name: string; role: Session["role"] }>("SELECT id, display_name, role FROM members WHERE workspace_id = ? AND id = ?", s.ws, b.data.member_id);
  if (!m) return fail(c, 404, "not_found", "No such member in this workspace.");
  await startSession(c, { ws: s.ws, member: m.id, role: m.role, kind: "demo", exp: s.exp });
  await audit(s, "demo.actor", m.id);
  return c.json({ member: m });
});

/* ---------- reads ---------- */

app.get("/api/session", async (c) => {
  const s = c.var.s;
  const members = await s.db.all("SELECT id, display_name, role FROM members WHERE workspace_id = ? ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'reviewer' THEN 1 ELSE 2 END, display_name", s.ws);
  const w = await s.db.first<{ name: string; expires_at: string | null }>("SELECT name, expires_at FROM workspaces WHERE id = ?", s.ws);
  return c.json({ workspace: { id: s.ws, kind: s.kind, name: w?.name, expires_at: w?.expires_at }, member: { id: s.member, display_name: s.name, role: s.role },
    members, analysis_mode: mode(c), recorded_label: RECORDED_LABEL });
});

app.get("/api/notices", async (c) => {
  const s = c.var.s;
  const rows = await s.db.all<{ kind: string }>(
    `SELECT n.external_id, n.version, n.kind, n.source, n.fetched_at, n.title, n.agency, n.solicitation_number, n.amendment_number, n.posted_date,
       n.response_due, n.response_due_tz, n.response_due_has_time,
       (SELECT COUNT(*) FROM notices v WHERE v.workspace_id = n.workspace_id AND v.external_id = n.external_id) AS version_count,
       (SELECT COUNT(*) FROM documents d WHERE d.workspace_id = n.workspace_id AND d.notice_external_id = n.external_id) AS document_count
     FROM notices n WHERE n.workspace_id = ? AND n.is_current = 1 ORDER BY n.response_due IS NULL, n.response_due, n.posted_date DESC LIMIT 100`, s.ws);
  const refresh = await s.db.all("SELECT source, last_ok_at, last_attempt_at, last_error FROM refresh_state WHERE workspace_id = ? ORDER BY source", s.ws);
  return c.json({ opportunities: rows.filter((r) => r.kind === "opportunity"), awards: rows.filter((r) => r.kind === "award"), refresh });
});

app.get("/api/notices/:id", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  const versions = await s.db.all<{ version: number }>(
    `SELECT n.version, n.kind, n.source, n.fetched_at, n.title, n.agency, n.solicitation_number, n.amendment_number, n.amendment_summary, n.posted_date,
       n.response_due, n.response_due_tz, n.response_due_has_time, n.is_current,
       (SELECT COUNT(*) FROM requirements r WHERE r.workspace_id = n.workspace_id AND r.notice_external_id = n.external_id AND r.notice_version = n.version) AS requirement_count
     FROM notices n WHERE n.workspace_id = ? AND n.external_id = ? ORDER BY n.version`, s.ws, id);
  if (!versions.length) return fail(c, 404, "not_found", "No such notice in this workspace.");
  const documents = await s.db.all("SELECT id, notice_version, filename, bytes, page_count, text_quality, sha256 FROM documents WHERE workspace_id = ? AND notice_external_id = ? ORDER BY notice_version, id", s.ws, id);
  const jobs = await s.db.all("SELECT id, kind, status, mode, input, error, result, created_at, updated_at FROM jobs WHERE workspace_id = ? AND json_extract(input, '$.notice_id') = ? ORDER BY created_at DESC LIMIT 20", s.ws, id);
  const company = await s.db.first("SELECT legal_name FROM company_profile WHERE workspace_id = ?", s.ws);
  const unreadable_pages = await s.db.all(
    `SELECT u.document_id, u.page_no, d.filename, d.page_count, d.notice_version FROM unreadable_pages u JOIN documents d ON d.workspace_id = u.workspace_id AND d.id = u.document_id
     WHERE u.workspace_id = ? AND d.notice_external_id = ? ORDER BY d.notice_version, u.document_id, u.page_no`, s.ws, id);
  return c.json({ id, versions: versions.map((v) => ({ ...v, recorded_available: recordedFor(id, v.version) })), documents, unreadable_pages, jobs, company, analysis_mode: mode(c) });
});

app.get("/api/notices/:id/versions/:v/requirements", async (c) => {
  const s = c.var.s, v = Number(c.req.param("v"));
  if (!Number.isInteger(v)) return fail(c, 400, "bad_request", "Version must be a whole number.");
  const exists = await s.db.first("SELECT 1 AS x FROM notices WHERE workspace_id = ? AND external_id = ? AND version = ?", s.ws, c.req.param("id"), v);
  if (!exists) return fail(c, 404, "not_found", "No such notice version in this workspace.");
  return c.json({ notice_id: c.req.param("id"), version: v, requirements: await listRequirements(s.db, s.ws, c.req.param("id"), v) });
});

app.get("/api/documents/:id/pages/:n", async (c) => {
  const s = c.var.s;
  const p = await s.db.first(
    `SELECT d.id AS document_id, d.filename, d.page_count, d.text_quality, d.notice_external_id AS notice_id, d.notice_version, n.amendment_number, n.posted_date, n.is_current, p.page_no, p.text,
       EXISTS (SELECT 1 FROM unreadable_pages u WHERE u.workspace_id = p.workspace_id AND u.document_id = p.document_id AND u.page_no = p.page_no) AS unreadable
     FROM pages p JOIN documents d ON d.workspace_id = p.workspace_id AND d.id = p.document_id
     JOIN notices n ON n.workspace_id = d.workspace_id AND n.external_id = d.notice_external_id AND n.version = d.notice_version
     WHERE p.workspace_id = ? AND p.document_id = ? AND p.page_no = ?`, s.ws, c.req.param("id"), Number(c.req.param("n")));
  return p ? c.json(p) : fail(c, 404, "not_found", "That page is not stored for this document.");
});

app.get("/api/evidence", async (c) => {
  const s = c.var.s;
  const profile = await s.db.first("SELECT legal_name, uei, naics, set_asides, summary, version FROM company_profile WHERE workspace_id = ?", s.ws);
  const items = await s.db.all<{ id: string }>("SELECT id, kind, title, holder, body, valid_from_date, valid_to_date, version FROM evidence_items WHERE workspace_id = ? ORDER BY kind, title", s.ws);
  const uses = await s.db.all<{ evidence_id: string; requirement_id: string; assessment: string }>(
    `SELECT m.evidence_id, m.requirement_id, m.assessment FROM matches m JOIN requirements r ON r.workspace_id = m.workspace_id AND r.id = m.requirement_id
     JOIN notices n ON n.workspace_id = r.workspace_id AND n.external_id = r.notice_external_id AND n.version = r.notice_version
     WHERE m.workspace_id = ? AND m.evidence_id IS NOT NULL AND n.is_current = 1 ORDER BY m.requirement_id`, s.ws);
  return c.json({ profile, items: items.map((i) => ({ ...i, used_by: uses.filter((u) => u.evidence_id === i.id).map((u) => ({ requirement_id: u.requirement_id, assessment: u.assessment })) })) });
});

// The dossier a workspace is working: its current opportunity that has obligations.
const workingNotice = (s: Who) => s.db.first<{ external_id: string; version: number; title: string }>(
  `SELECT n.external_id, n.version, n.title FROM notices n WHERE n.workspace_id = ? AND n.kind = 'opportunity' AND n.is_current = 1
   AND EXISTS (SELECT 1 FROM requirements r WHERE r.workspace_id = n.workspace_id AND r.notice_external_id = n.external_id AND r.notice_version = n.version)
   ORDER BY n.response_due LIMIT 1`, s.ws);

app.get("/api/review", async (c) => {
  const s = c.var.s, n = await workingNotice(s);
  if (!n) return c.json({ notice: null, awaiting: [], gaps: [], decided: [] });
  const rows = (await listRequirements(s.db, s.ws, n.external_id, n.version)).filter((r) => r.match && !r.ignored && r.change !== "deleted");
  return c.json({ notice: n,
    awaiting: rows.filter((r) => r.match!.review_status === "proposed" && r.approvable),
    gaps: rows.filter((r) => !r.approvable && r.match!.review_status !== "rejected"),
    decided: rows.filter((r) => r.match!.review_status !== "proposed" && (r.approvable || r.match!.review_status === "rejected")) });
});

app.get("/api/audit", async (c) => {
  const s = c.var.s;
  return c.json({ events: await s.db.all(
    `SELECT a.id, a.at, a.action, a.subject, a.detail, COALESCE(m.display_name, a.actor) AS actor_name FROM audit_events a
     LEFT JOIN members m ON m.workspace_id = a.workspace_id AND m.id = a.actor WHERE a.workspace_id = ? ORDER BY a.id DESC LIMIT 50`, s.ws) });
});

app.get("/api/usage", async (c) => {
  const s = c.var.s;
  const jobs = await s.db.all("SELECT id, kind, status, mode, error, created_at, updated_at FROM jobs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 50", s.ws);
  // Ledger rows carry the workspace as a run ID prefix; recorded runs never reach the ledger.
  const calls = await s.db.first("SELECT COUNT(*) AS runs, COALESCE(SUM(settled_nano), 0) AS settled_nano, COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens FROM ledger WHERE run_id LIKE ? || ':%'", s.ws);
  // A workspace sees its own runs and whether live analysis is available to it. Product-wide budget figures are operator only: GET /api/admin/ledger.
  return c.json({ analysis_mode: mode(c), live_available: mode(c) === "live", jobs, calls });
});

/* ---------- reviewer mutations: role check, optimistic concurrency, audit ---------- */

const denied = (c: C) => fail(c, 403, "forbidden", `${c.var.s.name} has the ${c.var.s.role} role, which can read but not change this workspace.`);
const conflict = (c: C, current: number | null) => fail(c, 409, "version_conflict", "Someone else changed this row first. Reload it and try again.", { current_version: current });

app.patch("/api/requirements/:id", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ version: Version, reviewer_edit: z.string().trim().min(1).max(500).nullable().optional(), ignored: z.boolean().optional() })
    .refine((v) => v.reviewer_edit !== undefined || v.ignored !== undefined, "Send reviewer_edit or ignored."));
  if (!b.ok) return b.res;
  const cur = await s.db.first<{ version: number; reviewer_edit: string | null; ignored_by: string | null; ignored_at: string | null }>(
    "SELECT version, reviewer_edit, ignored_by, ignored_at FROM requirements WHERE workspace_id = ? AND id = ?", s.ws, id);
  if (!cur) return fail(c, 404, "not_found", "No such requirement in this workspace.");
  const edit = b.data.reviewer_edit !== undefined ? b.data.reviewer_edit : cur.reviewer_edit;
  const ignore = b.data.ignored ?? (cur.ignored_by != null);
  const changed = await s.db.run("UPDATE requirements SET reviewer_edit = ?, ignored_by = ?, ignored_at = ?, version = version + 1 WHERE workspace_id = ? AND id = ? AND version = ?",
    edit, ignore ? cur.ignored_by ?? s.member : null, ignore ? cur.ignored_at ?? now() : null, s.ws, id, b.data.version);
  if (changed !== 1) return conflict(c, cur.version);
  if (edit !== cur.reviewer_edit) await audit(s, "requirement.edit", id, { from: cur.reviewer_edit, to: edit });
  if (ignore !== (cur.ignored_by != null)) await audit(s, ignore ? "requirement.ignore" : "requirement.restore", id);
  return c.json({ requirement: await findRequirement(s.db, s.ws, id) });
});

type MatchRow = { evidence_id: string | null; version: number; review_status: string; assigned_to: string | null };
const matchOf = (s: Who, reqId: string) => s.db.first<MatchRow>(
  "SELECT evidence_id, version, review_status, assigned_to FROM matches WHERE workspace_id = ? AND requirement_id = ? ORDER BY rowid LIMIT 1", s.ws, reqId);

app.put("/api/requirements/:id/assignment", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ version: Version, member_id: z.string().max(64).nullable() }));
  if (!b.ok) return b.res;
  const m = await matchOf(s, id);
  if (!m) return fail(c, 404, "not_found", "This requirement has no assessed match to assign.");
  if (b.data.member_id && !(await s.db.first("SELECT 1 AS x FROM members WHERE workspace_id = ? AND id = ?", s.ws, b.data.member_id)))
    return fail(c, 422, "unknown_member", "That person is not a member of this workspace.");
  const changed = await s.db.run("UPDATE matches SET assigned_to = ?, version = version + 1 WHERE workspace_id = ? AND requirement_id = ? AND evidence_id IS ? AND version = ?",
    b.data.member_id, s.ws, id, m.evidence_id, b.data.version);
  if (changed !== 1) return conflict(c, m.version);
  await audit(s, "match.assign", id, { from: m.assigned_to, to: b.data.member_id });
  return c.json({ requirement: await findRequirement(s.db, s.ws, id) });
});

app.post("/api/requirements/:id/review", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ version: Version, decision: z.enum(["approved", "rejected", "proposed"]) }));
  if (!b.ok) return b.res;
  const req = await findRequirement(s.db, s.ws, id);
  if (!req?.match) return fail(c, 404, "not_found", "This requirement has no assessed match to review.");
  if (b.data.decision === "approved" && !req.approvable) return fail(c, 422, "not_approvable", req.approval_blocked!);
  const decided = b.data.decision !== "proposed";
  const changed = await s.db.run("UPDATE matches SET review_status = ?, reviewed_by = ?, reviewed_at = ?, version = version + 1 WHERE workspace_id = ? AND requirement_id = ? AND evidence_id IS ? AND version = ?",
    b.data.decision, decided ? s.member : null, decided ? now() : null, s.ws, id, req.match.evidence_id, b.data.version);
  if (changed !== 1) return conflict(c, req.match.version);
  await audit(s, { approved: "match.approve", rejected: "match.reject", proposed: "match.reopen" }[b.data.decision], id, { from: req.match.review_status });
  return c.json({ requirement: await findRequirement(s.db, s.ws, id) });
});

/* ---------- analysis job ---------- */

app.post("/api/notices/:id/versions/:v/analyze", async (c) => {
  const s = c.var.s, noticeId = c.req.param("id"), v = Number(c.req.param("v"));
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ idempotency_key: Key }));
  if (!b.ok) return b.res;
  // The same key, or any run still in flight for this version, returns the existing job.
  const existing = await getJob(s.db, s.ws, b.data.idempotency_key)
    ?? await s.db.first("SELECT id, kind, status, mode, input, error, result, created_at, updated_at FROM jobs WHERE workspace_id = ? AND status IN ('queued','running') AND input = ?",
      s.ws, JSON.stringify({ notice_id: noticeId, version: v }));
  if (existing) {
    // A queued job whose first request died is picked up here; runJob ignores anything not queued.
    try { c.executionCtx.waitUntil(runJob(s.db, c.env, s.ws, (existing as { id: string }).id)); } catch { /* tests: jobs run inline */ }
    return c.json({ job: existing, reused: true });
  }
  if (!(await s.db.first("SELECT 1 AS x FROM notices WHERE workspace_id = ? AND external_id = ? AND version = ?", s.ws, noticeId, v)))
    return fail(c, 404, "not_found", "No such notice version in this workspace.");
  const m = mode(c);
  if (m === "recorded" && !recordedFor(noticeId, v)) return fail(c, 422, "no_recording", "No recorded example exists for this version, and live analysis is not available in this workspace.");
  const t = now();
  await s.db.run("INSERT OR IGNORE INTO jobs (workspace_id, id, kind, status, input, mode, created_at, updated_at) VALUES (?, ?, 'extract', 'queued', ?, ?, ?, ?)",
    s.ws, b.data.idempotency_key, JSON.stringify({ notice_id: noticeId, version: v }), m, t, t);
  await audit(s, "job.create", b.data.idempotency_key, { notice_id: noticeId, version: v, mode: m });
  const work = runJob(s.db, c.env, s.ws, b.data.idempotency_key);
  let background = true;
  try { c.executionCtx.waitUntil(work); } catch { background = false; }   // no execution context outside the Workers runtime
  if (!background) await work;
  return c.json({ job: await getJob(s.db, s.ws, b.data.idempotency_key), reused: false }, 202);
});

app.get("/api/jobs/:id", async (c) => {
  const job = await getJob(c.var.s.db, c.var.s.ws, c.req.param("id"));
  return job ? c.json({ job }) : fail(c, 404, "not_found", "No such job in this workspace.");
});

app.post("/api/jobs/:id/cancel", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const job = await getJob(s.db, s.ws, id);
  if (!job) return fail(c, 404, "not_found", "No such job in this workspace.");
  const changed = await s.db.run("UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE workspace_id = ? AND id = ? AND status IN ('queued','running')", now(), s.ws, id);
  if (changed !== 1) return fail(c, 409, "already_finished", `This job is already ${job.status}.`);
  await audit(s, "job.cancel", id);
  return c.json({ job: await getJob(s.db, s.ws, id) });
});

/* ---------- export: immutable snapshots ---------- */

const exportRow = (s: Who, id: string) => s.db.first<{ id: string; notice_external_id: string; notice_version: number; created_at: string; snapshot: string }>(
  "SELECT id, notice_external_id, notice_version, created_at, snapshot FROM exports WHERE workspace_id = ? AND id = ?", s.ws, id);

app.post("/api/exports", async (c) => {
  const s = c.var.s;
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ idempotency_key: Key, notice_id: z.string().max(64), version: Version }));
  if (!b.ok) return b.res;
  const had = await exportRow(s, b.data.idempotency_key);
  if (had) return c.json({ id: had.id, created_at: had.created_at, reused: true });
  const t = now();
  const snap = await buildSnapshot(s.db, s.ws, b.data.notice_id, b.data.version, s.member, t);
  if (!snap) return fail(c, 404, "not_found", "No such notice version in this workspace.");
  await s.db.run("INSERT OR IGNORE INTO exports (workspace_id, id, notice_external_id, notice_version, created_by, created_at, snapshot) VALUES (?,?,?,?,?,?,?)",
    s.ws, b.data.idempotency_key, b.data.notice_id, b.data.version, s.member, t, JSON.stringify(snap));
  await audit(s, "export.create", b.data.idempotency_key, snap.summary);
  return c.json({ id: b.data.idempotency_key, created_at: t, reused: false }, 201);
});

app.get("/api/exports", async (c) => {
  const s = c.var.s;
  const rows = await s.db.all<{ snapshot: string }>("SELECT id, notice_external_id AS notice_id, notice_version, created_at, snapshot FROM exports WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 50", s.ws);
  const n = await workingNotice(s);
  return c.json({ notice: n, exports: rows.map(({ snapshot, ...r }) => { const p = JSON.parse(snapshot) as NonNullable<Snapshot>; return { ...r, created_by: p.created_by, summary: p.summary }; }) });
});

app.get("/api/exports/:id", async (c) => {
  const e = await exportRow(c.var.s, c.req.param("id"));
  return e ? c.json({ id: e.id, created_at: e.created_at, snapshot: JSON.parse(e.snapshot) }) : fail(c, 404, "not_found", "No such export in this workspace.");
});

app.get("/api/exports/:id/csv", async (c) => {
  const e = await exportRow(c.var.s, c.req.param("id"));
  if (!e) return fail(c, 404, "not_found", "No such export in this workspace.");
  return c.body(snapshotCsv(JSON.parse(e.snapshot)), 200, {
    "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="bidpilot-${e.notice_external_id}-v${e.notice_version}-${e.id.slice(0, 8)}.csv"` });
});

app.all("/api/*", (c) => fail(c, 404, "not_found", "No such endpoint."));

// App shell: known routes get it with 200, everything else gets the same shell with a real 404 status.
app.get("*", async (c) => {
  const shell = await c.env.ASSETS.fetch(new URL("/", c.req.url));
  const known = APP_ROUTES.test(new URL(c.req.url).pathname);
  return new Response(shell.body, { status: known ? 200 : 404, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", ...HEADERS } });
});

export default app;
