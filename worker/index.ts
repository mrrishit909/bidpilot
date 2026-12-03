// HTTP surface: same-origin /api/* plus the app shell. Contract: docs/API.md.
// Every handler below the session gate reads c.var.s and scopes its SQL by s.ws.
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { d1, newId, readSession, sha256Hex, signSession, type Session } from "./lib";
import { EXTRACT_SYSTEM, Extraction, PROMPT_VERSION, checkExtraction, extractUser } from "./analyze";
import { MATCH_PROMPT_VERSION, MATCH_SYSTEM, Matching, candidatesFor, judgeAssessment, matchUser, type Todo } from "./match";
import { PaidCallRefused, meteredClaude, pricesStale } from "./meter";
import { EXTRACT_MAX_TOKENS, MATCH_MAX_TOKENS, dueAsWritten, failureCode, RECORDED_LABEL, buildSnapshot, draftedDueDates, findRequirement, getJob, listRequirements, recordedFor, runJob, seedDemo, snapshotCsv, wipeWorkspace, type Snapshot, type Sql } from "./domain";

type Env = { ADMIN_TOKEN?: string; DB: D1Database; ASSETS: { fetch(req: Request | URL | string): Promise<Response> }; SESSION_SECRET?: string; ANTHROPIC_API_KEY?: string; CLAUDE_MODEL?: string };
type Who = Session & { name: string; db: Sql };
type App = { Bindings: Env; Variables: { s: Who } };
type C = Context<App>;

const COOKIE = "bp_session";
const DEMO_TTL_MS = 24 * 3600 * 1000;
const MAX_DEMO_WORKSPACES = 400;   // refuse new demos beyond this until old ones expire
const MAX_BODY = 16 * 1024;
const MAX_PDF = 2 * 1024 * 1024;    // schema ceiling for one document
const MAX_PAGES_BODY = 3 * 1024 * 1024;
const CHUNK = 512 * 1024;
const MAX_DOCUMENTS = 25;           // per workspace
const PILOT_TTL_MS = 7 * 24 * 3600 * 1000;
const APP_ROUTES = /^\/(|pricing|login|dossier|evidence|review|export|usage|(brief|shared)\/[A-Za-z0-9_-]{1,64})$/;
const INDEXABLE = /^\/(|pricing)$/;  // marketing routes only
// Same policy public/_headers gives static files; the shell is rebuilt by the Worker, so it is set here too.
const HEADERS = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" };

const fail = (c: C, status: 400 | 401 | 402 | 403 | 404 | 409 | 410 | 413 | 415 | 422 | 429 | 500 | 502 | 503, code: string, message: string, extra: object = {}) =>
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
const limit = (maxSize: number, message: string) => bodyLimit({ maxSize, onError: (c) => c.json({ error: { code: "too_large", message } }, 413) });
const MAX_EVAL_BODY = 64 * 1024;    // the largest development case is about 16.3 KB as a request, just under the 16 KB default with no room to spare
const limits = { evalCase: limit(MAX_EVAL_BODY, "The request body is larger than 64 KB."), small: limit(MAX_BODY, "The request body is larger than 16 KB."), pdf: limit(MAX_PDF, "The file is larger than 2 MB."), pages: limit(MAX_PAGES_BODY, "The extracted text is larger than 3 MB.") };
app.use("/api/*", (c, next) => (c.req.method === "POST" && c.req.path === "/api/admin/eval" ? limits.evalCase : c.req.method === "POST" && c.req.path === "/api/documents" ? limits.pdf : c.req.method === "PUT" && /^\/api\/documents\/[^/]+\/pages$/.test(c.req.path) ? limits.pages : limits.small)(c, next));

// Fixed-window counter in D1. Returns false once the key has been used more than max times in the window.
async function allow(db: Sql, key: string, max: number, windowSec: number): Promise<boolean> {
  const t = Math.floor(Date.now() / 1000);
  await db.run(`INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1) ON CONFLICT(key) DO UPDATE SET
    count = CASE WHEN window_start + ?3 <= ?2 THEN 1 ELSE count + 1 END, window_start = CASE WHEN window_start + ?3 <= ?2 THEN ?2 ELSE window_start END`, key, t, windowSec);
  return ((await db.first<{ count: number }>("SELECT count FROM rate_limits WHERE key = ?", key))?.count ?? 0) <= max;
}
const ip = (c: C) => c.req.header("CF-Connecting-IP") ?? "local";
const sameText = (a: string, b: string) => { let d = a.length ^ b.length; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ (b.charCodeAt(i) || 0); return d === 0; };
const token = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
app.use("/api/*", async (c, next) => {
  if (!c.env.SESSION_SECRET) return fail(c, 500, "not_configured", "SESSION_SECRET is not set on the server.");
  if (c.req.method !== "GET") {
    // Cookie auth: refuse cross-site writes outright.
    const origin = c.req.header("Origin");
    if (origin && new URL(origin).host !== new URL(c.req.url).host) return fail(c, 403, "cross_origin", "Cross-site requests are not accepted.");
  }
  await next();
  c.header("Cache-Control", "no-store");
  c.header("X-Robots-Tag", "noindex");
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

/* ---------- pilot sign-in ---------- */

// Invite codes are stored as SHA-256 hashes. Unknown workspace and wrong code get the same answer.
app.post("/api/login", async (c) => {
  const b = await body(c, z.object({ workspace_id: z.string().trim().min(1).max(64), invite_code: z.string().trim().min(8).max(128) }));
  if (!b.ok) return b.res;
  const db = d1(c.env.DB);
  if (!(await allow(db, `login:${ip(c)}:${b.data.workspace_id}`, 5, 900))) return fail(c, 429, "rate_limited", "Too many sign-in attempts. Wait 15 minutes and try again.");
  const members = await db.all<{ id: string; display_name: string; role: Session["role"]; invite_hash: string }>(
    "SELECT m.id, m.display_name, m.role, m.invite_hash FROM members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.workspace_id = ? AND w.kind = 'pilot' AND m.invite_hash IS NOT NULL", b.data.workspace_id);
  const given = await sha256Hex(b.data.invite_code);
  let m: (typeof members)[number] | undefined;
  for (const x of members) if (sameText(x.invite_hash, given)) m = x;   // every row is compared: no early exit
  if (!m) return fail(c, 401, "bad_login", "That workspace and invite code do not match.");
  const s: Session = { ws: b.data.workspace_id, member: m.id, role: m.role, kind: "pilot", exp: Date.now() + PILOT_TTL_MS };
  await startSession(c, s);
  await audit({ ...s, name: m.display_name, db }, "auth.login", m.id);
  return c.json({ workspace_id: s.ws, member: { id: m.id, display_name: m.display_name, role: m.role } });
});

app.post("/api/logout", (c) => { deleteCookie(c, COOKIE, { path: "/" }); return c.json({ ok: true }); });

/* ---------- pilot interest: write-only, there is no route that reads it back ---------- */

app.post("/api/pilot-interest", async (c) => {
  const b = await body(c, z.object({ email: z.string().trim().max(200).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Enter an email address."), organisation: z.string().trim().max(200).optional(),
    note: z.string().trim().max(1000).optional(), consent: z.literal(true, "Consent is required to store your details.") }));
  if (!b.ok) return b.res;
  const db = d1(c.env.DB);
  if (!(await allow(db, `interest:${ip(c)}`, 5, 3600)) || !(await allow(db, "interest:all", 300, 86400))) return fail(c, 429, "rate_limited", "Too many requests. Try again later.");
  await db.run("INSERT INTO pilot_interest (at, email, company, note, consent) VALUES (?,?,?,?,1)", now(), b.data.email, b.data.organisation || null, b.data.note || null);
  return c.json({ ok: true }, 201);
});

/* ---------- shared export: read-only, by unguessable link ---------- */

app.get("/api/shared/:token", async (c) => {
  const db = d1(c.env.DB);
  if (!(await allow(db, `shared:${ip(c)}`, 60, 60))) return fail(c, 429, "rate_limited", "Too many requests. Try again in a minute.");
  const e = await db.first<{ id: string; created_at: string; snapshot: string; share_expires_at: string | null; share_revoked: number }>(
    "SELECT id, created_at, snapshot, share_expires_at, share_revoked FROM exports WHERE share_token_hash = ?", await sha256Hex(c.req.param("token")));
  if (!e) return fail(c, 404, "not_found", "This link does not open anything.");
  if (e.share_revoked) return fail(c, 410, "revoked", "This link was revoked by the workspace that created it.");
  if (!e.share_expires_at || e.share_expires_at <= now()) return fail(c, 410, "expired", "This link has expired. Ask the sender for a new one.");
  return c.json({ id: e.id, created_at: e.created_at, expires_at: e.share_expires_at, snapshot: JSON.parse(e.snapshot) });
});

/* ---------- operator only: the product-wide spend ledger ---------- */

// Not part of any workspace and never linked from the app. Disabled (404) unless ADMIN_TOKEN is set as a secret.
// Both operator routes: absent (404) unless ADMIN_TOKEN is set, and 401 without the right header.
async function notOperator(c: C): Promise<Response | null> {
  if (!c.env.ADMIN_TOKEN) return fail(c, 404, "not_found", "No such endpoint.");
  // Compare digests so the comparison does not depend on where the strings differ.
  if (await sha256Hex(c.req.header("X-Admin-Token") ?? "") !== await sha256Hex(c.env.ADMIN_TOKEN)) return fail(c, 401, "bad_token", "A valid X-Admin-Token header is required.");
  return null;
}

app.get("/api/admin/ledger", async (c) => {
  const no = await notOperator(c);
  if (no) return no;
  const db = d1(c.env.DB);
  return c.json({
    budget: await db.first("SELECT cap_nano, settled_nano, reserved_nano, kill FROM budget WHERE id = 1"),
    by_status: await db.all("SELECT status, COUNT(*) AS runs, COALESCE(SUM(reserved_nano), 0) AS reserved_nano, COALESCE(SUM(settled_nano), 0) AS settled_nano FROM ledger GROUP BY status ORDER BY status"),
    recent: await db.all("SELECT run_id, created_at, purpose, model, prompt_version, status, reserved_nano, settled_nano, input_tokens, output_tokens, stop_reason FROM ledger ORDER BY created_at DESC LIMIT 50"),
    key_configured: !!c.env.ANTHROPIC_API_KEY,
  });
});

// Operator evaluation: one labeled case through the same two metered calls and the same checks as a live job.
// It reads and writes no workspace data. Only the spend ledger is touched, by meteredClaude. Never linked from the app.
const EvalEvidence = z.object({ id: z.string().min(1).max(64), kind: z.string().max(64), title: z.string().max(300), holder: z.string().max(300).nullable().optional(),
  body: z.string().max(8000), valid_to_date: z.string().max(32).nullable().optional() });
const EvalBody = z.object({
  run_id: z.string().regex(/^[A-Za-z0-9_.:-]{4,100}$/),
  model: z.string().min(1).max(64),
  // The `extract` and `match` objects of a case file, as they are. Keys the product does not use (`user`, `prompt_version`,
  // `sent_to_model`) are ignored: prompts are rebuilt here with the product's own builders. `gold` is never sent.
  input: z.object({
    extract: z.object({ pages: z.array(z.object({ document_id: z.string().min(1).max(64), page_no: z.number().int().min(1), text: z.string().max(60_000) })).min(1).max(100) }),
    match: z.object({ response_due: z.string().max(40).nullable().optional(), response_due_tz: z.string().max(64).nullable().optional(), evidence_file: z.array(EvalEvidence).max(200),
      requirements: z.array(z.object({ id: z.string().min(1).max(64), text: z.string().max(2000), quote: z.string().max(4000), candidates: z.array(z.object({ id: z.string() })).optional() })).max(60) }).optional(),
    notice: z.object({ response_due_tz: z.string().max(64).nullable().optional() }).optional(),
  }),
});

app.post("/api/admin/eval", async (c) => {
  const no = await notOperator(c);
  if (no) return no;
  const b = await body(c, EvalBody);
  if (!b.ok) return b.res;
  const { run_id, model, input } = b.data, db = d1(c.env.DB), started = Date.now();
  let cost = 0, step: "extract" | "match" = "extract";
  let kept: ((matching_error: string) => object) | null = null;   // set once the extraction has been checked
  try {
    // Step 1: the extraction call, exactly as runJob makes it.
    const ex = await meteredClaude(c.env, db, { runId: run_id, purpose: "eval", model, promptVersion: PROMPT_VERSION, system: EXTRACT_SYSTEM,
      user: extractUser(input.extract.pages), schema: Extraction, maxTokens: EXTRACT_MAX_TOKENS });
    cost += ex.costNano;
    if (!ex.ok) return c.json({ ok: false, step, reason: ex.reason, detail: ex.detail ?? null, cost_nano: cost });
    const checked = checkExtraction(ex.data, new Map(input.extract.pages.map((p) => [`${p.document_id}|${p.page_no}`, p.text])));
    const keys = [...checked.drafts.keys()];
    const extraction = {
      obligations: [...checked.drafts.values()].map((d) => ({ document_id: d.document_id, page_no: d.page_no, quote: d.quote, obligation: d.obligation, responsible_party: d.responsible_party,
        deadline: d.deadline, classification: d.classification, conflicts_with: (d.conflicts ?? []).map((x) => ({ index: keys.indexOf(x.key), reason: x.reason })),
        span_status: d.span_status, span_count: d.span_count ?? 0, deadline_status: d.deadline_status ?? null,
        // What change detection compares across versions: the stored sentence or sentences around the verified span.
        span_start: d.span_start, span_end: d.span_end, clause: d.clause ?? null })),
      unreadable_pages: checked.unreadable_pages,
    };

    const partial = (matching_error: string) => ({ output: { extraction, matching: { assessments: [], not_sent: [] }, matching_error, usage: null, latency_ms: Date.now() - started },
      raw: { extraction: ex.data, matching: null }, model, prompt_version: `${PROMPT_VERSION}+${MATCH_PROMPT_VERSION}` });
    kept = partial;
    // Step 2: the matching call. Candidates are picked by the product's own keyword rule from the evidence file.
    const m = input.match;
    let rawMatching: Matching = { assessments: [] };
    const matching: { assessments: object[]; not_sent: string[] } = { assessments: [], not_sent: [] };
    const candidate_mismatches: string[] = [];
    if (m) {
      step = "match";
      const evidence = m.evidence_file.map((e) => ({ ...e, holder: e.holder ?? null, valid_to_date: e.valid_to_date ?? null }));
      const todo: Todo[] = m.requirements.map((r) => ({ id: r.id, text: r.text, quote: r.quote, candidates: candidatesFor(`${r.text} ${r.quote}`, evidence) }));
      for (const [i, r] of m.requirements.entries()) if (r.candidates && r.candidates.map((x) => x.id).join("|") !== todo[i]!.candidates.map((x) => x.id).join("|")) candidate_mismatches.push(r.id);
      const asked = todo.filter((t) => t.candidates.length);
      matching.not_sent = todo.filter((t) => !t.candidates.length).map((t) => t.id);
      if (asked.length) {
        const ma = await meteredClaude(c.env, db, { runId: `${run_id}:match`, purpose: "eval", model, promptVersion: MATCH_PROMPT_VERSION, system: MATCH_SYSTEM,
          user: matchUser(asked, dueAsWritten(m.response_due, m.response_due_tz ?? input.notice?.response_due_tz)), schema: Matching, maxTokens: MATCH_MAX_TOKENS });
        cost += ma.costNano;
        // The extraction was paid for and checked. A live job keeps it and records that matching did not run; so does this.
        if (!ma.ok) return c.json({ ok: false, step, reason: ma.reason, detail: ma.detail ?? null, cost_nano: cost, ...partial(ma.reason) });
        rawMatching = ma.data;
        const said = new Map(ma.data.assessments.map((a) => [a.requirement_id, a]));
        matching.assessments = asked.map((t) => {
          const v = judgeAssessment(t, said.get(t.id), m.response_due ?? null);
          return { requirement_id: t.id, evidence_id: v.evidence?.id ?? null, assessment: v.assessment, evidence_quote: v.evidence_quote, rationale: v.rationale,
            origin: v.origin, quote_status: v.quote_status, rule: v.flag };
        });
      }
    }
    const tokens = async (id: string) => (await db.first<{ input_tokens: number; output_tokens: number }>("SELECT input_tokens, output_tokens FROM ledger WHERE run_id = ? AND status = 'settled'", id)) ?? { input_tokens: 0, output_tokens: 0 };
    const latency_ms = Date.now() - started;
    return c.json({ ok: true,
      // One file per case for the scorer: write `output` to <outputs-dir>/<case id>.json.
      output: { extraction, matching, usage: { extract: await tokens(run_id), match: await tokens(`${run_id}:match`) }, latency_ms },
      raw: { extraction: ex.data, matching: rawMatching },
      checks: { unverified: checked.unverified, deadlines_dropped: checked.deadlines_dropped, conflicts: checked.conflicts, candidate_mismatches },
      model, prompt_version: `${PROMPT_VERSION}+${MATCH_PROMPT_VERSION}`, prompt_versions: { extract: PROMPT_VERSION, match: MATCH_PROMPT_VERSION }, cost_nano: cost, latency_ms });
  } catch (e) {
    // Refused before anything was sent for this step: no key, stale prices, unknown model, prompt too large, cap, kill switch, or a run ID already used.
    // When this happens at the matching step, the checked extraction is returned with the error.
    if (e instanceof PaidCallRefused) return fail(c, 402, e.reason, `The paid call was refused: ${e.reason}.`, { step, cost_nano: cost, ...(kept ? kept(e.reason) : {}) });
    // The provider failed or timed out. The ledger row is left as meteredClaude recorded it (released or unknown).
    return fail(c, 502, failureCode(e), "The provider call did not complete.", { step, cost_nano: cost, ...(kept ? kept(failureCode(e)) : {}) });
  }
});

/* ---------- session gate ---------- */

app.use("/api/*", async (c, next) => {
  if (/^\/api\/(demo\/start|login|logout|pilot-interest|admin\/|shared\/)/.test(c.req.path)) return next();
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

// Live analysis exists only for a pilot workspace. The public sample is always recorded, whatever is bound.
const LIVE_OFF: Record<string, string> = {
  demo: "The sample workspace never makes a paid call. It replays a recorded example.",
  no_key: "Live analysis is off: no Claude API key is bound to this deployment.",
  kill_switch: "Live analysis is off: the operator has switched paid analysis off.",
  cap_reached: "Live analysis is off: the product's spending cap has been reached.",
  stale_prices: "Live analysis is off: the pinned price table is too old and must be rechecked before any paid call.",
  ledger_unavailable: "Live analysis is off: the spend ledger could not be read.",
};
async function liveState(c: C): Promise<{ available: boolean; reason: string | null; message: string | null }> {
  const off = (reason: string) => ({ available: false, reason, message: LIVE_OFF[reason]! });
  if (c.var.s.kind !== "pilot") return off("demo");
  if (!c.env.ANTHROPIC_API_KEY) return off("no_key");
  if (pricesStale()) return off("stale_prices");
  const b = await c.var.s.db.first<{ cap_nano: number; settled_nano: number; reserved_nano: number; kill: number }>("SELECT cap_nano, settled_nano, reserved_nano, kill FROM budget WHERE id = 1");
  if (!b) return off("ledger_unavailable");
  if (b.kill) return off("kill_switch");
  if (b.settled_nano + b.reserved_nano >= b.cap_nano) return off("cap_reached");
  return { available: true, reason: null, message: null };
}
const mode = (c: C) => (c.var.s.kind === "pilot" ? "live" : "recorded");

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
    members, analysis_mode: mode(c), live: await liveState(c), recorded_label: RECORDED_LABEL });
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
  // For a notice that states no due date of its own (an upload): the offer due date the analysis drafted, if it found one.
  const drafted = await draftedDueDates(s.db, s.ws, id);
  return c.json({ id, versions: versions.map((v) => ({ ...v, recorded_available: recordedFor(id, v.version), drafted_due: drafted.get(v.version) ?? null })), documents, unreadable_pages, jobs, company, analysis_mode: mode(c) });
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
  const live = await liveState(c);
  return c.json({ analysis_mode: mode(c), live_available: live.available, live, jobs, calls });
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
  if (m === "live") {
    // Refused before a job exists, with the exact reason. Nothing is queued and nothing is faked.
    const live = await liveState(c);
    if (!live.available) return fail(c, 422, "live_unavailable", live.message!, { reason: live.reason });
    const readable = await s.db.first<{ n: number }>(
      `SELECT COUNT(*) AS n FROM pages p JOIN documents d ON d.workspace_id = p.workspace_id AND d.id = p.document_id
       WHERE p.workspace_id = ? AND d.notice_external_id = ? AND d.notice_version = ? AND d.text_quality != 'unreadable'`, s.ws, noticeId, v);
    if (!readable?.n) return fail(c, 422, "unreadable_document", "No readable text is stored for this version. A scanned document is held for manual review and is not analysed.");
  }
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
  const rows = await s.db.all<{ snapshot: string }>(`SELECT id, notice_external_id AS notice_id, notice_version, created_at, snapshot, share_expires_at,
    CASE WHEN share_token_hash IS NULL THEN 'none' WHEN share_revoked = 1 THEN 'revoked' WHEN share_expires_at <= ?2 THEN 'expired' ELSE 'active' END AS share_state
    FROM exports WHERE workspace_id = ?1 ORDER BY created_at DESC LIMIT 50`, s.ws, now());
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

/* ---------- share link for an export ---------- */

app.post("/api/exports/:id/share", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ expires_in_days: z.number().int().min(1).max(30).default(7) }).default({ expires_in_days: 7 }));
  if (!b.ok) return b.res;
  if (!(await exportRow(s, id))) return fail(c, 404, "not_found", "No such export in this workspace.");
  // The token is returned once and only its hash is kept. Creating a new link replaces the old one.
  const t = token(), expires = new Date(Date.now() + b.data.expires_in_days * 86_400_000).toISOString();
  await s.db.run("UPDATE exports SET share_token_hash = ?, share_expires_at = ?, share_revoked = 0 WHERE workspace_id = ? AND id = ?", await sha256Hex(t), expires, s.ws, id);
  await audit(s, "export.share", id, { expires_at: expires });
  return c.json({ token: t, path: `/shared/${t}`, expires_at: expires }, 201);
});

app.delete("/api/exports/:id/share", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const changed = await s.db.run("UPDATE exports SET share_revoked = 1 WHERE workspace_id = ? AND id = ? AND share_token_hash IS NOT NULL AND share_revoked = 0", s.ws, id);
  if (changed !== 1) return fail(c, 404, "not_found", "This export has no active link in this workspace.");
  await audit(s, "export.unshare", id);
  return c.json({ revoked: true });
});

/* ---------- pilot uploads: one PDF, at most 2 MB, text extracted in the browser ---------- */

const pilotEditor = (c: C) => (c.var.s.kind !== "pilot" ? fail(c, 403, "pilot_only", "Uploads are available in a pilot workspace, not in the public sample.") : canEdit(c.var.s) ? null : denied(c));

app.post("/api/documents", async (c) => {
  const s = c.var.s, no = pilotEditor(c);
  if (no) return no;
  const q = z.object({ filename: z.string().trim().min(1).max(120), title: z.string().trim().min(1).max(200).optional(), notice_id: z.string().max(64).optional() }).safeParse(c.req.query());
  if (!q.success) return fail(c, 400, "bad_request", "Give a file name, and a title for a new solicitation.");
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (!bytes.length) return fail(c, 400, "empty_file", "The file is empty.");
  if (bytes.length > MAX_PDF) return fail(c, 413, "too_large", "The file is larger than 2 MB.");
  // File signature, not the name or the declared type.
  if (String.fromCharCode(...bytes.subarray(0, 5)) !== "%PDF-") return fail(c, 415, "not_pdf", "This is not a PDF: the file does not start with the PDF signature.");
  const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((x) => x.toString(16).padStart(2, "0")).join("");
  const dup = await s.db.first<{ id: string; notice_external_id: string; notice_version: number }>("SELECT id, notice_external_id, notice_version FROM documents WHERE workspace_id = ? AND sha256 = ?", s.ws, sha);
  if (dup) return c.json({ document_id: dup.id, notice_id: dup.notice_external_id, version: dup.notice_version, reused: true });
  if (((await s.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM documents WHERE workspace_id = ?", s.ws))?.n ?? 0) >= MAX_DOCUMENTS)
    return fail(c, 422, "quota", `This workspace already holds ${MAX_DOCUMENTS} documents, the limit for a pilot.`);

  let noticeId = q.data.notice_id, version = 1;
  if (noticeId) {
    // A new file for an existing notice is its next version; the earlier versions stay.
    const last = await s.db.first<{ version: number; title: string; agency: string | null; solicitation_number: string | null }>(
      "SELECT version, title, agency, solicitation_number FROM notices WHERE workspace_id = ? AND external_id = ? ORDER BY version DESC LIMIT 1", s.ws, noticeId);
    if (!last) return fail(c, 404, "not_found", "No such notice in this workspace.");
    version = last.version + 1;
    await s.db.run("UPDATE notices SET is_current = 0 WHERE workspace_id = ? AND external_id = ?", s.ws, noticeId);
    await s.db.run("INSERT INTO notices (workspace_id, external_id, version, kind, source, fetched_at, title, agency, solicitation_number, amendment_number, is_current) VALUES (?,?,?, 'opportunity', 'upload', ?,?,?,?,?, 1)",
      s.ws, noticeId, version, now(), q.data.title ?? last.title, last.agency, last.solicitation_number, String(version - 1).padStart(4, "0"));
  } else {
    if (!q.data.title) return fail(c, 400, "bad_request", "Give a title for the new solicitation.");
    noticeId = newId("UPL").toUpperCase().replace("_", "-");
    await s.db.run("INSERT INTO notices (workspace_id, external_id, version, kind, source, fetched_at, title, is_current) VALUES (?,?,1, 'opportunity', 'upload', ?,?, 1)", s.ws, noticeId, now(), q.data.title);
  }
  const docId = newId("doc");
  // Stored as unreadable until page text arrives, so a file without text can never be analysed by default.
  await s.db.run("INSERT INTO documents (workspace_id, id, notice_external_id, notice_version, filename, sha256, bytes, page_count, text_quality) VALUES (?,?,?,?,?,?,?,0,'unreadable')",
    s.ws, docId, noticeId, version, q.data.filename.replace(/[^\w. ()-]+/g, "_"), sha, bytes.length);
  for (let i = 0, seq = 0; i < bytes.length; i += CHUNK, seq++)
    await s.db.run("INSERT INTO file_chunks (workspace_id, sha256, seq, data) VALUES (?,?,?,?)", s.ws, sha, seq, bytes.subarray(i, i + CHUNK));
  await audit(s, "document.upload", docId, { notice_id: noticeId, version, bytes: bytes.length });
  return c.json({ document_id: docId, notice_id: noticeId, version, reused: false }, 201);
});

app.put("/api/documents/:id/pages", async (c) => {
  const s = c.var.s, id = c.req.param("id"), no = pilotEditor(c);
  if (no) return no;
  const b = await body(c, z.object({ pages: z.array(z.object({ page_no: z.number().int().min(1).max(2000), text: z.string().max(60_000) })).min(1).max(500) }));
  if (!b.ok) return b.res;
  const doc = await s.db.first<{ page_count: number }>("SELECT page_count FROM documents WHERE workspace_id = ? AND id = ?", s.ws, id);
  if (!doc) return fail(c, 404, "not_found", "No such document in this workspace.");
  if (doc.page_count > 0) return fail(c, 409, "already_stored", "Page text for this document is already stored and is not replaced.");
  if (new Set(b.data.pages.map((p) => p.page_no)).size !== b.data.pages.length) return fail(c, 400, "bad_request", "A page number is repeated.");
  // A page with almost no letters or digits is a scan or a blank: held for a person, never sent for analysis.
  const blank = b.data.pages.filter((p) => (p.text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 20).map((p) => p.page_no);
  const quality = blank.length === b.data.pages.length ? "unreadable" : blank.length ? "ocr_low" : "text";
  await s.db.run("INSERT INTO pages (workspace_id, document_id, page_no, text) SELECT ?1, ?2, json_extract(value, '$.page_no'), json_extract(value, '$.text') FROM json_each(?3)", s.ws, id, JSON.stringify(b.data.pages));
  for (const n of blank) await s.db.run("INSERT OR IGNORE INTO unreadable_pages (workspace_id, document_id, page_no, run_id) VALUES (?,?,?, 'upload')", s.ws, id, n);
  await s.db.run("UPDATE documents SET page_count = ?, text_quality = ? WHERE workspace_id = ? AND id = ?", b.data.pages.length, quality, s.ws, id);
  await audit(s, "document.pages", id, { pages: b.data.pages.length, text_quality: quality, unreadable: blank.length });
  return c.json({ document_id: id, page_count: b.data.pages.length, text_quality: quality, unreadable_pages: blank });
});

app.get("/api/documents/:id/file", async (c) => {
  const s = c.var.s;
  const doc = await s.db.first<{ filename: string; sha256: string }>("SELECT filename, sha256 FROM documents WHERE workspace_id = ? AND id = ?", s.ws, c.req.param("id"));
  const chunks = doc ? await s.db.all<{ data: ArrayLike<number> }>("SELECT data FROM file_chunks WHERE workspace_id = ? AND sha256 = ? ORDER BY seq", s.ws, doc.sha256) : [];
  if (!doc || !chunks.length) return fail(c, 404, "not_found", "No stored file for that document in this workspace.");
  const parts = chunks.map((x) => new Uint8Array(x.data));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return c.body(out, 200, { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${doc.filename}"` });
});

// A pilot keeps its own evidence file. Entries are plain text; the matcher quotes from the body.
app.post("/api/evidence", async (c) => {
  const s = c.var.s, no = pilotEditor(c);
  if (no) return no;
  const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional();
  const b = await body(c, z.object({ kind: z.enum(["certification", "clearance", "insurance", "past_performance", "policy", "record", "resume"]), title: z.string().trim().min(1).max(200),
    holder: z.string().trim().max(200).nullable().optional(), body: z.string().trim().min(1).max(4000), valid_from_date: date, valid_to_date: date }));
  if (!b.ok) return b.res;
  if (((await s.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM evidence_items WHERE workspace_id = ?", s.ws))?.n ?? 0) >= 200) return fail(c, 422, "quota", "This workspace already holds 200 evidence items.");
  const id = newId("ev");
  await s.db.run("INSERT INTO evidence_items (workspace_id, id, kind, title, holder, body, valid_from_date, valid_to_date) VALUES (?,?,?,?,?,?,?,?)",
    s.ws, id, b.data.kind, b.data.title, b.data.holder || null, b.data.body, b.data.valid_from_date ?? null, b.data.valid_to_date ?? null);
  await audit(s, "evidence.add", id);
  return c.json({ id }, 201);
});

app.all("/api/*", (c) => fail(c, 404, "not_found", "No such endpoint."));

// App shell: known routes get it with 200, everything else gets the same shell with a real 404 status.
app.get("*", async (c) => {
  const shell = await c.env.ASSETS.fetch(new URL("/", c.req.url));
  const path = new URL(c.req.url).pathname, known = APP_ROUTES.test(path);
  return new Response(shell.body, { status: known ? 200 : 404, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", ...HEADERS,
    ...(INDEXABLE.test(path) ? {} : { "X-Robots-Tag": "noindex" }) } });
});

export default app;
