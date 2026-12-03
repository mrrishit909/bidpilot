// Demo seed, the requirement view the screens read, export snapshots and the analysis job.
// Every query here is scoped by workspace_id.
import { z } from "zod";
import fixture from "../fixtures/synthetic-case.json";
import recorded from "../fixtures/recorded-extraction.json";
import recordedMatching from "../fixtures/recorded-matching.json";
import { Extraction, EXTRACT_SYSTEM, PROMPT_VERSION, applyExtraction, checkDeadline, expiredBeforeDue, extractUser, hasCalendarDate } from "./analyze";
import { csv, sha256Hex, type d1 } from "./lib";
import { EXPIRING_KINDS, saysLapsed, MATCH_PROMPT_VERSION, MATCH_SYSTEM, Matching, applyMatches, matchInputs, matchUser, type MatchCounts } from "./match";
import { PaidCallRefused, meteredClaude } from "./meter";
import { verifySpan } from "./spans";

export type Sql = ReturnType<typeof d1>;
export const RECORDED_LABEL = recorded.label;
export const DEFAULT_MODEL = "claude-haiku-5-5";
const LIVE_TIMEOUT_MS = 90_000;
// Output allowances of the two calls. The evaluation route uses the same numbers.
export const EXTRACT_MAX_TOKENS = 8000, MATCH_MAX_TOKENS = 6000;
// The response date as the notice states it, for the matching prompt.
export const dueAsWritten = (due: string | null | undefined, tz: string | null | undefined) => (due ? `${due}${tz ? ` (${tz})` : ""}` : null);

// Every table that holds workspace rows, in an order that is safe to delete in.
const WS_TABLES = ["unreadable_pages", "audit_events", "exports", "jobs", "matches", "evidence_items", "requirements", "file_chunks", "pages", "documents", "refresh_state", "notices", "company_profile", "members"];

export async function wipeWorkspace(db: Sql, ws: string, andWorkspace = false) {
  for (const t of WS_TABLES) await db.run(`DELETE FROM ${t} WHERE workspace_id = ?`, ws);
  if (andWorkspace) await db.run("DELETE FROM workspaces WHERE id = ?", ws);
}

// Restores the committed synthetic case. Safe to run again; refuses anything that is not a demo workspace.
export async function seedDemo(db: Sql, ws: string): Promise<Record<string, number>> {
  const w = await db.first<{ kind: string }>("SELECT kind FROM workspaces WHERE id = ?", ws);
  if (w?.kind !== "demo") throw new Error("seed refused: not a demo workspace");
  await wipeWorkspace(db, ws);
  // One statement per table: rows travel as a single JSON parameter (D1 allows 100 bound parameters per statement).
  const load = (table: string, cols: string[], rows: object[]) => db.run(
    `INSERT INTO ${table} (workspace_id, ${cols.join(", ")}) SELECT ?1, ${cols.map((c) => `json_extract(value, '$.${c}')`).join(", ")} FROM json_each(?2)`,
    ws, JSON.stringify(rows));
  const f = fixture;
  const textOf = new Map(f.pages.map((p) => [`${p.document_id}|${p.page_no}`, p.text]));
  const documents = await Promise.all(f.documents.map(async (d) => {
    const text = f.pages.filter((p) => p.document_id === d.id).map((p) => p.text).join("\n");
    return { ...d, sha256: await sha256Hex(text), bytes: new TextEncoder().encode(text).length };
  }));
  // Spans are computed here, by the same check a live result passes through. The fixture cannot assert its own verification.
  const requirements = f.requirements.map((r) => {
    const page = textOf.get(`${r.document_id}|${r.page_no}`) ?? "", span = verifySpan(page, r.quote);
    const dl = checkDeadline(r.deadline, r.quote, page), deadline_status = dl.status;
    return { ...r, notice_external_id: f.clause_sample.notice, span_start: span.ok ? span.start : null, span_end: span.ok ? span.end : null,
      span_count: span.ok ? span.count : null, deadline_status, deadline: dl.deadline,
      span_status: span.ok ? "verified" : span.reason, classification: span.ok ? r.classification : "uncertain",
      origin: "model", run_id: "fixture", model: recorded.model, prompt_version: PROMPT_VERSION };
  });
  const n = {
    members: await load("members", ["id", "display_name", "role"], f.members),
    notices: await load("notices", ["external_id", "version", "kind", "source", "source_url", "fetched_at", "title", "agency", "solicitation_number", "amendment_number",
      "amendment_summary", "posted_date", "response_due", "response_due_tz", "response_due_has_time", "is_current", "restates_full_text"], f.notices),
    refresh_state: await load("refresh_state", ["source", "last_ok_at", "last_attempt_at", "last_error"], f.refresh_state),
    documents: await load("documents", ["id", "notice_external_id", "notice_version", "filename", "sha256", "bytes", "page_count", "text_quality"], documents),
    pages: await load("pages", ["document_id", "page_no", "text"], f.pages),
    evidence: await load("evidence_items", ["id", "kind", "title", "holder", "body", "valid_from_date", "valid_to_date"], f.evidence),
    requirements: await load("requirements", ["id", "notice_external_id", "notice_version", "document_id", "page_no", "span_start", "span_end", "span_status", "quote", "obligation",
      "responsible_party", "deadline", "classification", "change", "supersedes_id", "origin", "run_id", "model", "prompt_version", "span_count", "deadline_status"], requirements),
    matches: await load("matches", ["requirement_id", "evidence_id", "assessment", "rationale", "origin", "run_id", "assigned_to"],
      f.matches.map((m) => ({ ...m, origin: "model", run_id: "fixture" }))),
  };
  await db.run("INSERT INTO company_profile (workspace_id, legal_name, uei, naics, set_asides, summary) VALUES (?,?,?,?,?,?)",
    ws, f.profile.legal_name, f.profile.uei, f.profile.naics, f.profile.set_asides, f.profile.summary);
  return n;
}

export function recordedFor(noticeId: string, version: number): boolean {
  return recorded.notice_external_id === noticeId && recorded.notice_version === version;
}

/* ---------- the requirement view ---------- */

type Row = {
  id: string; notice_external_id: string; notice_version: number; document_id: string; page_no: number;
  span_start: number | null; span_end: number | null; span_status: string; quote: string; obligation: string;
  responsible_party: string | null; deadline: string | null; classification: string; change: string; supersedes_id: string | null;
  origin: string; run_id: string | null; model: string | null; prompt_version: string | null; stale: number;
  reviewer_edit: string | null; ignored_by: string | null; ignored_at: string | null; version: number;
  filename: string; page_count: number; text_quality: string; doc_version: number; response_due: string | null;
  evidence_id: string | null; assessment: string | null; rationale: string | null; review_status: string | null;
  reviewed_by: string | null; reviewed_at: string | null; assigned_to: string | null; match_version: number | null;
  evidence_quote: string | null; evidence_quote_status: string | null; match_origin: string | null;
  span_count: number | null; deadline_status: string | null; conflicts: string | null; evidence_kind: string | null; evidence_body: string | null;
  evidence_title: string | null; evidence_holder: string | null; valid_to_date: string | null;
};

export type Requirement = ReturnType<typeof shape>;

function shape(r: Row, old: Map<string, { id: string; quote: string; obligation: string; deadline: string | null; document_id: string; page_no: number; notice_version: number }>) {
  const expired = r.assessment != null && expiredBeforeDue(r.valid_to_date, r.response_due);
  // An item of a kind that lapses whose own text says it has: never support, whatever was stored.
  const lapsed = r.assessment === "supports" && r.evidence_kind != null && EXPIRING_KINDS.has(r.evidence_kind) && saysLapsed(r.evidence_body ?? "");
  // Evidence of a kind that lapses, with no validity date on file, is never full support.
  const undated = r.assessment === "supports" && r.evidence_kind != null && EXPIRING_KINDS.has(r.evidence_kind) && !r.valid_to_date;
  const ignored = r.ignored_by != null;
  const verified = r.span_status === "verified";
  // The only route to an approved fact. Code decides this; the model and the fixture cannot.
  const blocked =
    r.change === "deleted" ? "This obligation was deleted by the amendment. No evidence is needed."
    : r.assessment == null ? "No evidence match has been assessed for this row."
    : ignored ? "Restore the requirement before reviewing it."
    : !verified ? "The quoted passage was not verified against the page."
    : r.assessment !== "supports" ? "The company file does not support this requirement, so it cannot be approved as a fact. Assign the gap instead."
    : expired ? "The evidence expires before the offer is due."
    : lapsed ? "The evidence text says it is no longer in force."
    : undated ? "The evidence has no validity date on file, so it cannot be approved as full support."
    : null;
  const status = r.change === "deleted" ? "deleted" : r.assessment == null ? "not_assessed" : r.assessment === "supports" && !expired && !undated && !lapsed ? "supported" : r.assigned_to ? "gap" : "unassigned";
  return {
    id: r.id, notice_id: r.notice_external_id, notice_version: r.notice_version, version: r.version,
    obligation: r.obligation, reviewer_edit: r.reviewer_edit, quote: r.quote,
    classification: r.classification, change: r.change, responsible_party: r.responsible_party, deadline: r.deadline,
    span: verified ? { start: r.span_start!, end: r.span_end! } : null, span_status: r.span_status, span_count: r.span_count ?? (verified ? 1 : 0),
    deadline_dropped: r.deadline_status === "not_found" || r.deadline_status === "not_a_deadline", deadline_drop_reason: r.deadline_status === "verified" ? null : r.deadline_status,
    conflicts: (r.conflicts ? JSON.parse(r.conflicts) : []) as { id: string; reason: string }[],
    source: { document_id: r.document_id, filename: r.filename, page_no: r.page_no, page_count: r.page_count, text_quality: r.text_quality, notice_version: r.doc_version },
    supersedes: r.supersedes_id ? old.get(r.supersedes_id) ?? null : null,
    ignored: ignored ? { by: r.ignored_by!, at: r.ignored_at } : null, stale: r.stale === 1,
    provenance: { origin: r.origin, run_id: r.run_id, model: r.model, prompt_version: r.prompt_version, recorded: r.model === recorded.model },
    status,
    match: r.assessment == null ? null : {
      version: r.match_version!, evidence_id: r.evidence_id, evidence_title: r.evidence_title, evidence_holder: r.evidence_holder,
      evidence_valid_to: r.valid_to_date, expired_before_due: expired, assessment: r.assessment, rationale: r.rationale!,
      review_status: r.review_status!, reviewed_by: r.reviewed_by, reviewed_at: r.reviewed_at, assigned_to: r.assigned_to,
      evidence_quote: r.evidence_quote, evidence_quote_verified: (r.evidence_quote_status ?? "").startsWith("verified"), validity_date_missing: undated, decided_by_rule: r.match_origin === "rule",
    },
    approvable: blocked == null, approval_blocked: blocked,
    // An approved fact needs a human approval AND a supporting assessment that still passes the rules.
    approved_fact: blocked == null && r.review_status === "approved",
  };
}

// ponytail: one match per requirement. Several matches per row would need a list here and a chosen primary.
export async function listRequirements(db: Sql, ws: string, noticeId: string, version: number, onlyId?: string) {
  const rows = await db.all<Row>(
    `SELECT r.*, d.filename, d.page_count, d.text_quality, d.notice_version AS doc_version, n.response_due,
       m.evidence_id, m.assessment, m.rationale, m.review_status, m.reviewed_by, m.reviewed_at, m.assigned_to, m.version AS match_version, m.evidence_quote, m.evidence_quote_status, m.origin AS match_origin,
       e.title AS evidence_title, e.holder AS evidence_holder, e.valid_to_date, e.kind AS evidence_kind, e.body AS evidence_body
     FROM requirements r
     JOIN documents d ON d.workspace_id = r.workspace_id AND d.id = r.document_id
     JOIN notices n ON n.workspace_id = r.workspace_id AND n.external_id = r.notice_external_id AND n.version = r.notice_version
     LEFT JOIN matches m ON m.workspace_id = r.workspace_id AND m.requirement_id = r.id
     LEFT JOIN evidence_items e ON e.workspace_id = m.workspace_id AND e.id = m.evidence_id
     WHERE r.workspace_id = ?1 AND r.notice_external_id = ?2 AND r.notice_version = ?3 AND (?4 IS NULL OR r.id = ?4)`, ws, noticeId, version, onlyId ?? null);
  // Sorted here, not in SQL: ORDER BY r.id made the planner walk every requirement of the workspace by primary key
  // instead of using the requirements_notice index (measured in evidence/scale.md).
  rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const old = await db.all<{ id: string; quote: string; obligation: string; deadline: string | null; document_id: string; page_no: number; notice_version: number }>(
    `SELECT id, quote, obligation, deadline, document_id, page_no, notice_version FROM requirements WHERE workspace_id = ?1 AND id IN
       (SELECT supersedes_id FROM requirements WHERE workspace_id = ?1 AND notice_external_id = ?2 AND notice_version = ?3)`, ws, noticeId, version);
  const byId = new Map(old.map((o) => [o.id, o]));
  const seen = new Set<string>();
  return rows.filter((r) => !seen.has(r.id) && seen.add(r.id)).map((r) => shape(r, byId));
}

export async function findRequirement(db: Sql, ws: string, id: string) {
  const r = await db.first<{ notice_external_id: string; notice_version: number }>("SELECT notice_external_id, notice_version FROM requirements WHERE workspace_id = ? AND id = ?", ws, id);
  return r ? (await listRequirements(db, ws, r.notice_external_id, r.notice_version, id))[0] ?? null : null;
}

/* ---------- the offer due date an analysis found, for a notice that states none ---------- */

// The rule, checkable against stored data: the clause names what is handed in (offers, proposals, bids, quotes, responses,
// submissions) and, in the same sentence, says it is due or must be received, submitted or delivered (either order). "Questions shall be
// submitted by ..." does not qualify: questions are not the offer.
const HANDED_IN = "(?:offers?|proposals?|bids?|quot(?:e|ation)s?|responses?|submissions?)";
export const isOfferDueClause = (quote: string) =>
  new RegExp(`\\b${HANDED_IN}\\b[^.;]{0,80}\\b(?:due|received|submitted|delivered)\\b|\\bdue\\b[^.;]{0,40}\\b${HANDED_IN}\\b`, "i").test(quote);

export type DraftedDue = { requirement_id: string; deadline: string; page_no: number; filename: string; other_dates: number };

// Per version: the first obligation, in page order, that passes the rule AND is verified, not deleted, not ignored, and carries
// a verified deadline with a calendar date. other_dates counts further qualifying rows whose deadline differs (a conflict to read).
export async function draftedDueDates(db: Sql, ws: string, noticeId: string): Promise<Map<number, DraftedDue>> {
  const rows = await db.all<{ id: string; notice_version: number; quote: string; deadline: string; page_no: number; filename: string }>(
    `SELECT r.id, r.notice_version, r.quote, r.deadline, r.page_no, d.filename FROM requirements r
     JOIN documents d ON d.workspace_id = r.workspace_id AND d.id = r.document_id
     WHERE r.workspace_id = ? AND r.notice_external_id = ? AND r.span_status = 'verified' AND r.change != 'deleted' AND r.ignored_by IS NULL
       AND r.deadline IS NOT NULL AND r.deadline_status = 'verified' ORDER BY r.notice_version, r.page_no, r.span_start`, ws, noticeId);
  const out = new Map<number, DraftedDue>();
  for (const r of rows) {
    if (!isOfferDueClause(r.quote) || !hasCalendarDate(r.deadline)) continue;
    const first = out.get(r.notice_version);
    if (!first) out.set(r.notice_version, { requirement_id: r.id, deadline: r.deadline, page_no: r.page_no, filename: r.filename, other_dates: 0 });
    else if (first.deadline !== r.deadline) first.other_dates++;
  }
  return out;
}

/* ---------- export snapshot ---------- */

export type Snapshot = Awaited<ReturnType<typeof buildSnapshot>>;

export async function buildSnapshot(db: Sql, ws: string, noticeId: string, version: number, by: string, at: string) {
  const versions = await db.all<{ version: number; title: string; agency: string | null; amendment_number: string | null; response_due: string | null; response_due_tz: string | null; response_due_has_time: number; posted_date: string | null }>(
    "SELECT version, title, agency, amendment_number, response_due, response_due_tz, response_due_has_time, posted_date FROM notices WHERE workspace_id = ? AND external_id = ? ORDER BY version", ws, noticeId);
  const notice = versions.find((v) => v.version === version);
  if (!notice) return null;
  const names = new Map((await db.all<{ id: string; display_name: string }>("SELECT id, display_name FROM members WHERE workspace_id = ?", ws)).map((m) => [m.id, m.display_name]));
  const name = (id: string | null | undefined) => (id ? names.get(id) ?? id : null);
  const profile = await db.first<{ legal_name: string }>("SELECT legal_name FROM company_profile WHERE workspace_id = ?", ws);
  const ws_kind = await db.first<{ kind: string }>("SELECT kind FROM workspaces WHERE id = ?", ws);
  const rows = (await listRequirements(db, ws, noticeId, version)).map((r) => {
    const m = r.match;
    const status = r.change === "deleted" ? "deleted" : r.ignored ? "ignored" : r.approved_fact ? "approved_fact" : m ? "open_gap" : "not_assessed";
    return {
      id: r.id, requirement: r.reviewer_edit ?? r.obligation, reviewer_worded: r.reviewer_edit != null, quote: r.quote,
      classification: r.classification, change: r.change, deadline: r.deadline,
      source_document: r.source.filename, source_version: r.source.notice_version, page_no: r.source.page_no, page_count: r.source.page_count,
      passage_verified: r.span_status === "verified", status,
      // Evidence is named as a fact only on approved rows.
      approved_evidence: status === "approved_fact" ? m!.evidence_title : null,
      open_gap: status !== "open_gap" ? null
        : m!.assessment === "supports" ? (m!.review_status === "rejected" ? "Match rejected by the reviewer." : r.approval_blocked ?? "Proposed match, not yet approved by a reviewer.")
        : m!.rationale,
      owner: status === "open_gap" ? name(m!.assigned_to) : null,
      reviewed_by: status === "approved_fact" ? name(m!.reviewed_by) : null,
      reviewed_at: status === "approved_fact" ? m!.reviewed_at : null,
    };
  });
  const count = (s: string) => rows.filter((r) => r.status === s).length;
  return {
    // A pilot export must not carry the sample's wording, and the sample must never read as live.
    label: ws_kind?.kind === "pilot" ? "Pilot workspace. Drafted with AI assistance, reviewed by the people named." : "Synthetic sample. " + RECORDED_LABEL + ".",
    notice: { id: noticeId, ...notice }, superseded: versions.filter((v) => v.version < version),
    // Only when the notice states no due date of its own: what the analysis drafted, to be shown as a draft.
    drafted_due: notice.response_due ? null : (await draftedDueDates(db, ws, noticeId)).get(version) ?? null,
    prepared_for: profile?.legal_name ?? null, created_by: name(by), created_at: at,
    summary: { total: rows.length, approved_facts: count("approved_fact"), open_gaps: count("open_gap"), gaps_without_owner: rows.filter((r) => r.status === "open_gap" && !r.owner).length,
      not_assessed: count("not_assessed"), ignored: count("ignored"), deleted: count("deleted"),
      changed_or_new: rows.filter((r) => r.change === "changed" || r.change === "new").length, unverified_passages: rows.filter((r) => !r.passage_verified).length },
    rows,
  };
}

const STATUS_WORDS: Record<string, string> = { approved_fact: "Approved fact", open_gap: "Open gap", not_assessed: "Not assessed", ignored: "Ignored", deleted: "Deleted by amendment" };

export function snapshotCsv(s: NonNullable<Snapshot>): string {
  return csv([
    ["ID", "Requirement", "Class", "Change", "Deadline as written", "Source document", "Page", "Passage verified", "Status", "Approved evidence", "Open gap", "Owner", "Reviewed by", "Reviewed at"],
    ...s.rows.map((r) => [r.id, r.requirement, r.classification, r.change, r.deadline, r.source_document, r.page_no, r.passage_verified ? "yes" : "no",
      STATUS_WORDS[r.status], r.approved_evidence, r.open_gap, r.owner, r.reviewed_by, r.reviewed_at]),
  ]);
}

/* ---------- analysis job ---------- */

export type Job = { id: string; kind: string; status: string; mode: string; input: string; error: string | null; result: string | null; created_at: string; updated_at: string };
export const getJob = (db: Sql, ws: string, id: string) =>
  db.first<Job>("SELECT id, kind, status, mode, input, error, result, created_at, updated_at FROM jobs WHERE workspace_id = ? AND id = ?", ws, id);

// Runs a queued job to reviewable or failed. A job that is no longer queued (finished, cancelled, already running) is left alone,
// so a retried request cannot run it twice. Live mode goes through meteredClaude; nothing else may call the provider.
// Two steps: extract obligations, then assess each against candidate evidence. Recorded mode replays committed files through the same code.
export async function runJob(db: Sql, env: { ANTHROPIC_API_KEY?: string; CLAUDE_MODEL?: string }, ws: string, id: string): Promise<void> {
  const now = () => new Date().toISOString();
  if (await db.run("UPDATE jobs SET status = 'running', updated_at = ? WHERE workspace_id = ? AND id = ? AND status = 'queued'", now(), ws, id) !== 1) return;
  const job = (await getJob(db, ws, id))!;
  const input = JSON.parse(job.input) as { notice_id: string; version: number };
  const live = job.mode === "live", model = live ? env.CLAUDE_MODEL ?? DEFAULT_MODEL : recorded.model;
  // The SDK times out at 60 s and records the ledger row as unknown; this outer limit only covers a hung runtime.
  const metered = async <S extends z.ZodType>(a: Omit<Parameters<typeof meteredClaude<S>>[2], "model">) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const r = await Promise.race([
      meteredClaude(env, db, { ...a, model }),
      new Promise<never>((_, no) => { timer = setTimeout(() => no(new JobFailure("timeout")), LIVE_TIMEOUT_MS); }),
    ]).finally(() => clearTimeout(timer));
    if (!r.ok) throw new JobFailure(r.reason);
    return r.data;
  };
  try {
    let ex: Extraction;
    const runId = live ? `${ws}:${id}` : `recorded:${id}`;
    if (!live) {
      if (!recordedFor(input.notice_id, input.version)) throw new JobFailure("no_recording");
      ex = Extraction.parse(recorded.extraction);
    } else {
      // Pages flagged unreadable are held for manual review and are not sent.
      const pages = await db.all<{ document_id: string; page_no: number; text: string }>(
        `SELECT p.document_id, p.page_no, p.text FROM pages p JOIN documents d ON d.workspace_id = p.workspace_id AND d.id = p.document_id
         WHERE p.workspace_id = ? AND d.notice_external_id = ? AND d.notice_version = ? AND d.text_quality != 'unreadable'
           AND NOT EXISTS (SELECT 1 FROM unreadable_pages u WHERE u.workspace_id = p.workspace_id AND u.document_id = p.document_id AND u.page_no = p.page_no)
         ORDER BY p.document_id, p.page_no`, ws, input.notice_id, input.version);
      if (!pages.length) throw new JobFailure("no_pages");
      ex = await metered({ runId, purpose: "extract", promptVersion: PROMPT_VERSION, system: EXTRACT_SYSTEM, user: extractUser(pages), schema: Extraction, maxTokens: EXTRACT_MAX_TOKENS });
    }
    // Cancelled while the work was in flight: the draft is not applied.
    if ((await getJob(db, ws, id))?.status !== "running") return;
    const before = await db.first<{ n: number }>("SELECT COUNT(*) AS n FROM requirements WHERE workspace_id = ? AND notice_external_id = ? AND notice_version = ?", ws, input.notice_id, input.version);
    let k = before?.n ?? 0;
    const counts = await applyExtraction(db, { ws, noticeId: input.notice_id, noticeVersion: input.version, runId, model, promptVersion: PROMPT_VERSION }, ex,
      () => `V${input.version}-${String(++k).padStart(3, "0")}`);

    // Step two. A failure here keeps the verified obligations and says plainly that matching did not run.
    let matching: MatchCounts | null = null, matching_error: string | null = null;
    try {
      const todo = await matchInputs(db, ws, input.notice_id, input.version);
      const due = await db.first<{ response_due: string | null; response_due_tz: string | null }>("SELECT response_due, response_due_tz FROM notices WHERE workspace_id = ? AND external_id = ? AND version = ?", ws, input.notice_id, input.version);
      const asked = todo.filter((t) => t.candidates.length);
      let out: Matching = { assessments: [] };
      if (!live) out = Matching.parse({ assessments: recordedMatching.assessments.flatMap((a) => {
        const t = todo.find((x) => x.quote === a.requirement_quote);          // the recording names requirements by their quote; IDs are assigned at run time
        return t ? [{ requirement_id: t.id, evidence_id: a.evidence_id, assessment: a.assessment, evidence_quote: a.evidence_quote, rationale: a.rationale }] : [];
      }) });
      else if (asked.length) out = await metered({ runId: `${runId}:match`, purpose: "match", promptVersion: MATCH_PROMPT_VERSION, system: MATCH_SYSTEM,
        user: matchUser(asked, dueAsWritten(due?.response_due, due?.response_due_tz)), schema: Matching, maxTokens: MATCH_MAX_TOKENS });
      if ((await getJob(db, ws, id))?.status !== "running") return;
      matching = await applyMatches(db, { ws, runId: `${runId}:match`, responseDue: due?.response_due ?? null }, out, todo);
    } catch (e) { matching_error = failureCode(e); }

    await db.run("UPDATE jobs SET status = 'reviewable', result = ?, updated_at = ? WHERE workspace_id = ? AND id = ? AND status = 'running'",
      JSON.stringify({ ...counts, run_id: runId, model, prompt_version: PROMPT_VERSION, match_prompt_version: MATCH_PROMPT_VERSION, unreadable_pages: ex.unreadable_pages.length, matching, matching_error }), now(), ws, id);
  } catch (e) {
    await db.run("UPDATE jobs SET status = 'failed', error = ?, updated_at = ? WHERE workspace_id = ? AND id = ? AND status = 'running'", failureCode(e), now(), ws, id);
  }
}
// Only a short code is stored: provider messages can carry document text.
export const failureCode = (e: unknown) => e instanceof JobFailure ? e.code : e instanceof PaidCallRefused ? e.reason : e instanceof z.ZodError ? "malformed"
  : e instanceof Error && /timeout/i.test(e.name + e.message) ? "timeout" : "provider_error";
class JobFailure extends Error { constructor(public code: string) { super(code); } }
