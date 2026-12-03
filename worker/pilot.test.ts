// Pilot sign-in, uploads, share links, pilot interest, and live analysis with the Anthropic SDK mocked.
// No test here can reach the network: the SDK module is replaced before worker/meter.ts loads it.
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({ create: vi.fn(), count: vi.fn() }));
vi.mock("@anthropic-ai/sdk", () => {
  class APIError extends Error { constructor(public status?: number, m = "api error") { super(m); } }
  class Anthropic { static APIError = APIError; messages = { countTokens: sdk.count, create: sdk.create }; }
  return { default: Anthropic, APIError };
});

import { applyMatches, candidatesFor, matchInputs, type Ev } from "./match";
import { d1 } from "./lib";
import { NOTICE, world } from "./testkit";

const CODE = "pilot-invite-code-1234";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const PAGE = "L.1 The Offeror shall provide a Help Desk Manager holding a current ITIL 4 Foundation certificate. L.2 The Offeror shall propose a Security Lead holding a current Security+ certification.";
const Q1 = "The Offeror shall provide a Help Desk Manager holding a current ITIL 4 Foundation certificate.", Q2 = "The Offeror shall propose a Security Lead holding a current Security+ certification.";

function pilot(env: Record<string, string> = {}) {
  const w = world(env);
  w.raw.exec(`INSERT INTO workspaces VALUES ('pw1','Pilot One','pilot','2026-11-29',NULL);
    INSERT INTO members VALUES ('pw1','p-owner','Pilot Owner','owner','${sha(CODE)}');
    INSERT INTO members VALUES ('pw1','p-reader','Pilot Reader','reader','${sha("reader-invite-code-9999")}');`);
  const login = async (code = CODE, ws = "pw1") => {
    const r = await w.call("POST", "/api/login", undefined, { workspace_id: ws, invite_code: code });
    return { ...r, cookie: r.res.headers.get("set-cookie")?.split(";")[0] ?? "" };
  };
  // A notice with one readable page, a due date, and two certificates: one current, one expired before the due date.
  const withCase = () => w.raw.exec(`INSERT INTO notices (workspace_id, external_id, version, kind, source, fetched_at, title, response_due) VALUES ('pw1','N-1',1,'opportunity','upload','t','Pilot notice','2026-12-18T16:00');
    INSERT INTO documents VALUES ('pw1','d1','N-1',1,'sol.pdf','x',1,1,'text');
    INSERT INTO pages VALUES ('pw1','d1',1,'${PAGE}');
    INSERT INTO evidence_items (workspace_id, id, kind, title, holder, body, valid_to_date) VALUES ('pw1','ev-itil','certification','ITIL 4 Foundation certificate','A. Person','ITIL 4 Foundation certificate held by the Help Desk Manager.','2027-03-14');
    INSERT INTO evidence_items (workspace_id, id, kind, title, holder, body, valid_to_date) VALUES ('pw1','ev-sec','certification','Security+ certificate','B. Person','CompTIA Security+ certification held by the Security Lead.','2025-08-02');`);
  const analyze = (cookie: string, k: string) => w.call("POST", "/api/notices/N-1/versions/1/analyze", cookie, { idempotency_key: `pilot-key-${k}` });
  const ledger = () => w.raw.prepare("SELECT run_id, status, purpose FROM ledger ORDER BY rowid").all() as { run_id: string; status: string; purpose: string }[];
  const budget = () => w.raw.prepare("SELECT settled_nano, reserved_nano FROM budget").get() as { settled_nano: number; reserved_nano: number };
  return { ...w, login, withCase, analyze, ledger, budget };
}
const ob = (quote: string, obligation: string) => ({ document_id: "d1", page_no: 1, quote, obligation, responsible_party: "Offeror", deadline: null, classification: "mandatory" });
// What messages.create returns: the model's JSON as one text block. meteredClaude parses and validates it itself.
const reply = (answer: unknown, stop_reason = "end_turn") => ({ content: [{ type: "text", text: JSON.stringify(answer) }], stop_reason, usage: { input_tokens: 400, output_tokens: 200 }, _request_id: "req_test" });
const EXTRACTED = { obligations: [ob(Q1, "Help Desk Manager with ITIL 4"), ob(Q2, "Security Lead with Security+")], unreadable_pages: [] };
const MATCHED = { assessments: [
  { requirement_id: "V1-001", evidence_id: "ev-itil", assessment: "supports", evidence_quote: "ITIL 4 Foundation certificate held by the Help Desk Manager.", rationale: "Certificate on file." },
  { requirement_id: "V1-002", evidence_id: "ev-sec", assessment: "supports", evidence_quote: "CompTIA Security+ certification held by the Security Lead.", rationale: "Certificate on file." }] };

beforeEach(() => { sdk.create.mockReset(); sdk.count.mockReset(); sdk.count.mockResolvedValue({ input_tokens: 500 }); });

describe("pilot sign-in", () => {
  it("accepts the invite code, rejects anything else the same way, and is rate-capped", async () => {
    const p = pilot();
    expect(p.raw.prepare("SELECT invite_hash FROM members WHERE id = 'p-owner'").get()).toEqual({ invite_hash: sha(CODE) }); // only the hash is stored
    const wrong = await p.login("not-the-right-code");
    const nowhere = await p.login(CODE, "no-such-workspace");
    expect([wrong.status, wrong.json.error.code, nowhere.status, nowhere.json.error.code]).toEqual([401, "bad_login", 401, "bad_login"]);
    const ok = await p.login();
    expect(ok.status).toBe(200);
    expect(ok.res.headers.get("set-cookie")).toMatch(/HttpOnly/i);
    const session = (await p.call("GET", "/api/session", ok.cookie)).json;
    expect(session).toMatchObject({ workspace: { id: "pw1", kind: "pilot" }, member: { id: "p-owner", role: "owner" }, analysis_mode: "live", live: { available: false, reason: "no_key" } });
    expect((await p.call("POST", "/api/demo/reset", ok.cookie)).status).toBe(403);
    const out = await p.call("POST", "/api/logout", ok.cookie);
    expect(out.res.headers.get("set-cookie")).toMatch(/bp_session=;.*Max-Age=0/i);
    // A demo workspace has no invite codes, so it cannot be signed in to.
    const demo = await p.start();
    expect((await p.login(CODE, demo.ws)).status).toBe(401);
    for (let i = 0; i < 4; i++) await p.login("still-wrong-code");
    expect((await p.login()).status).toBe(429); // sixth attempt for this workspace inside the window, even with the right code
  });
});

describe("pilot upload", () => {
  const pdf = (n: number) => { const b = new Uint8Array(n).fill(32); b.set(new TextEncoder().encode("%PDF-1.7\n")); return b; };
  const put = (p: ReturnType<typeof pilot>, cookie: string, body: Uint8Array, q = "filename=sol.pdf&title=Pilot%20solicitation") =>
    p.call("POST", `/api/documents?${q}`, cookie, body, { "Content-Type": "application/pdf" });

  it("checks role, signature and size; stores the file in chunks; pages carry a text-quality flag", async () => {
    const p = pilot({ ANTHROPIC_API_KEY: "test-key-never-used" }), { cookie } = await p.login();
    const demo = await p.start();
    expect((await put(p, demo.cookie, pdf(100))).json.error.code).toBe("pilot_only");
    expect((await put(p, (await p.login("reader-invite-code-9999")).cookie, pdf(100))).status).toBe(403);
    expect((await put(p, cookie, new Uint8Array(0))).json.error).toMatchObject({ code: "empty_file", message: "The file is empty." });
    const notPdf = await put(p, cookie, new TextEncoder().encode("PK\u0003\u0004 this is a zip renamed to .pdf"));
    expect([notPdf.status, notPdf.json.error.code]).toEqual([415, "not_pdf"]);
    expect((await put(p, cookie, pdf(2 * 1024 * 1024 + 1))).status).toBe(413);
    expect((await put(p, cookie, pdf(100), "filename=sol.pdf")).status).toBe(400); // a new solicitation needs a title

    const file = pdf(1_200_000);
    const up = await put(p, cookie, file);
    expect(up.status).toBe(201);
    expect(up.json).toMatchObject({ version: 1, reused: false });
    expect(p.raw.prepare("SELECT COUNT(*) AS n, SUM(LENGTH(data)) AS bytes FROM file_chunks WHERE workspace_id = 'pw1'").get()).toEqual({ n: 3, bytes: 1_200_000 });
    const back = await (await import("./index")).default.request(`/api/documents/${up.json.document_id}/file`, { headers: { Cookie: cookie } }, p.env);
    expect(new Uint8Array(await back.arrayBuffer())).toEqual(file);
    expect((await put(p, cookie, file)).json).toMatchObject({ document_id: up.json.document_id, reused: true });
    expect((await p.call("GET", `/api/documents/${up.json.document_id}/file`, demo.cookie)).status).toBe(404); // another workspace

    // Until page text arrives the document is held as unreadable and cannot be analysed.
    const held = await p.call("POST", `/api/notices/${up.json.notice_id}/versions/1/analyze`, cookie, { idempotency_key: "pilot-key-held" });
    expect([held.status, held.json.error.code]).toEqual([422, "unreadable_document"]);
    const pages = await p.call("PUT", `/api/documents/${up.json.document_id}/pages`, cookie, { pages: [{ page_no: 1, text: PAGE }, { page_no: 2, text: " . " }] });
    expect(pages.json).toMatchObject({ page_count: 2, text_quality: "ocr_low", unreadable_pages: [2] });
    expect((await p.call("PUT", `/api/documents/${up.json.document_id}/pages`, cookie, { pages: [{ page_no: 1, text: "replaced" }] })).status).toBe(409);
    const detail = (await p.call("GET", `/api/notices/${up.json.notice_id}`, cookie)).json;
    expect(detail.unreadable_pages).toMatchObject([{ page_no: 2 }]);
    expect(detail.versions[0]).toMatchObject({ source: "upload", is_current: 1 });

    // A scan with no text at all: flagged for manual review, never sent for analysis.
    const scan = await put(p, cookie, pdf(5000), `filename=scan.pdf&notice_id=${up.json.notice_id}`);
    expect(scan.json).toMatchObject({ notice_id: up.json.notice_id, version: 2 });
    expect((await p.call("PUT", `/api/documents/${scan.json.document_id}/pages`, cookie, { pages: [{ page_no: 1, text: "" }, { page_no: 2, text: "~" }] })).json.text_quality).toBe("unreadable");
    const refused = await p.call("POST", `/api/notices/${up.json.notice_id}/versions/2/analyze`, cookie, { idempotency_key: "pilot-key-scan" });
    expect([refused.status, refused.json.error.code]).toEqual([422, "unreadable_document"]);
    expect((await p.call("GET", `/api/notices/${up.json.notice_id}`, cookie)).json.versions.map((v: { is_current: number }) => v.is_current)).toEqual([0, 1]);
    expect(sdk.create).not.toHaveBeenCalled();
  });
});

describe("share link", () => {
  it("opens one export by an unguessable token until it expires or is revoked, and only its own workspace can manage it", async () => {
    const w = world(), a = await w.start(), b = await w.start();
    await w.call("POST", "/api/requirements/R-11/review", a.cookie, { version: 1, decision: "approved" });
    await w.call("POST", "/api/exports", a.cookie, { idempotency_key: "share-export-1", notice_id: NOTICE, version: 3 });
    const made = await w.call("POST", "/api/exports/share-export-1/share", a.cookie, { expires_in_days: 7 });
    expect(made.status).toBe(201);
    const token: string = made.json.token;
    expect(token.length).toBeGreaterThanOrEqual(43); // 32 random bytes
    expect(w.raw.prepare("SELECT share_token_hash FROM exports WHERE id = 'share-export-1'").get()).toEqual({ share_token_hash: sha(token) });
    // After the snapshot, R-05 is approved in the workspace. The shared copy must not change.
    await w.call("POST", "/api/requirements/R-05/review", a.cookie, { version: 1, decision: "approved" });
    const open = await w.call("GET", `/api/shared/${token}`); // no cookie
    expect(open.status).toBe(200);
    expect(open.json.snapshot.notice.id).toBe(NOTICE);
    // The public copy shows open gaps as open: only the one row approved before the snapshot is a fact.
    const shared = open.json.snapshot.rows as { id: string; status: string; approved_evidence: string | null; reviewed_by: string | null }[];
    expect(shared.filter((r) => r.status === "approved_fact").map((r) => r.id)).toEqual(["R-11"]);
    expect(shared.find((r) => r.id === "R-12")).toMatchObject({ status: "open_gap", approved_evidence: null, reviewed_by: null });
    expect(shared.find((r) => r.id === "R-05")).toMatchObject({ status: "open_gap", approved_evidence: null });
    expect(shared.every((r) => (r.status === "approved_fact") === (r.approved_evidence != null))).toBe(true);
    expect((await w.call("GET", `/api/shared/${token.slice(0, -1)}x`)).status).toBe(404);
    // The other workspace can neither create, replace nor revoke the link, and listing shows only its own exports.
    expect((await w.call("POST", "/api/exports/share-export-1/share", b.cookie, {})).status).toBe(404);
    expect((await w.call("DELETE", "/api/exports/share-export-1/share", b.cookie)).status).toBe(404);
    expect((await w.call("GET", "/api/exports", b.cookie)).json.exports).toEqual([]);
    expect((await w.call("GET", `/api/shared/${token}`)).status).toBe(200);
    expect((await w.call("POST", "/api/exports/share-export-1/share", (await w.start("reader")).cookie, {})).status).toBe(403);

    w.raw.exec("UPDATE exports SET share_expires_at = '2020-01-01T00:00:00.000Z' WHERE id = 'share-export-1'");
    const expired = await w.call("GET", `/api/shared/${token}`);
    expect([expired.status, expired.json.error.code]).toEqual([410, "expired"]);
    const again = await w.call("POST", "/api/exports/share-export-1/share", a.cookie, { expires_in_days: 1 });
    expect((await w.call("GET", `/api/shared/${token}`)).status).toBe(404); // a new link replaces the old token
    expect((await w.call("DELETE", "/api/exports/share-export-1/share", a.cookie)).json).toEqual({ revoked: true });
    const revoked = await w.call("GET", `/api/shared/${again.json.token}`);
    expect([revoked.status, revoked.json.error.code]).toEqual([410, "revoked"]);
    expect((await w.call("GET", "/api/exports", a.cookie)).json.exports[0].share_state).toBe("revoked");
  });
});

describe("pilot interest", () => {
  it("stores a consented request privately, has no read route, and is rate-capped", async () => {
    const w = world();
    const send = (b: object) => w.call("POST", "/api/pilot-interest", undefined, b);
    expect((await send({ email: "lead@example.com", consent: false })).status).toBe(400);
    expect((await send({ email: "not-an-email", consent: true })).status).toBe(400);
    expect((await send({ email: "lead@example.com", organisation: "Example IT LLC", note: "Two bids a month", consent: true })).status).toBe(201);
    expect(w.raw.prepare("SELECT email, company, note, consent FROM pilot_interest").all()).toEqual([{ email: "lead@example.com", company: "Example IT LLC", note: "Two bids a month", consent: 1 }]);
    const s = await w.start("owner");
    for (const cookie of [undefined, s.cookie]) expect((await w.call("GET", "/api/pilot-interest", cookie)).status).toBe(404);
    for (let i = 0; i < 4; i++) await send({ email: `a${i}@example.com`, consent: true });
    expect((await send({ email: "sixth@example.com", consent: true })).status).toBe(429);
    expect(w.raw.prepare("SELECT COUNT(*) AS n FROM pilot_interest").get()).toEqual({ n: 5 });
  });
});

describe("live analysis (SDK mocked)", () => {
  it("is refused with the exact reason when the key is absent, the kill switch is on or the cap is spent", async () => {
    const off = pilot(); off.withCase();
    const noKey = await off.analyze((await off.login()).cookie, "nokey");
    expect([noKey.status, noKey.json.error.code, noKey.json.error.reason]).toEqual([422, "live_unavailable", "no_key"]);
    expect(noKey.json.error.message).toBe("Live analysis is off: no Claude API key is bound to this deployment.");
    const p = pilot({ ANTHROPIC_API_KEY: "test-key" }); p.withCase();
    const { cookie } = await p.login();
    p.raw.exec("UPDATE budget SET kill = 1");
    expect((await p.analyze(cookie, "kill")).json.error.reason).toBe("kill_switch");
    p.raw.exec("UPDATE budget SET kill = 0, settled_nano = cap_nano");
    expect((await p.analyze(cookie, "cap")).json.error.reason).toBe("cap_reached");
    expect((await p.call("GET", "/api/session", cookie)).json.live).toMatchObject({ available: false, reason: "cap_reached" });
    expect(p.raw.prepare("SELECT COUNT(*) AS n FROM jobs").get()).toEqual({ n: 0 });
    expect(sdk.create).not.toHaveBeenCalled();
  });

  it("success: obligations are verified, matches are proposed, the expiry rule overrides the model, nothing is approved, both calls are settled", async () => {
    const p = pilot({ ANTHROPIC_API_KEY: "test-key" }); p.withCase();
    const { cookie } = await p.login();
    sdk.create.mockResolvedValueOnce(reply(EXTRACTED)).mockResolvedValueOnce(reply(MATCHED));
    const r = await p.analyze(cookie, "ok");
    expect(r.json.job).toMatchObject({ status: "reviewable", mode: "live", error: null });
    expect(JSON.parse(r.json.job.result)).toMatchObject({ inserted: 2, unverified: 0, model: "claude-haiku-5-5", matching: { proposed: 2, supports: 1, expired: 1 }, matching_error: null });
    const rows = (await p.call("GET", "/api/notices/N-1/versions/1/requirements", cookie)).json.requirements;
    expect(rows[0]).toMatchObject({ id: "V1-001", span_status: "verified", status: "supported", approved_fact: false, provenance: { recorded: false }, match: { assessment: "supports", review_status: "proposed", evidence_id: "ev-itil" } });
    expect(rows[1]).toMatchObject({ id: "V1-002", status: "unassigned", approvable: false, match: { assessment: "does_not_support", review_status: "proposed", evidence_id: "ev-sec" } });
    expect(rows[1].match.rationale).toMatch(/^Rule: "Security\+ certificate" expires 2025-08-02, before the offer is due\./);
    expect(p.raw.prepare("SELECT COUNT(*) AS n FROM matches WHERE review_status != 'proposed'").get()).toEqual({ n: 0 });
    expect(p.ledger()).toEqual([{ run_id: "pw1:pilot-key-ok", status: "settled", purpose: "extract" }, { run_id: "pw1:pilot-key-ok:match", status: "settled", purpose: "match" }]);
    expect(p.budget()).toEqual({ settled_nano: 2 * (400 * 100 + 200 * 500), reserved_nano: 0 });
    // Page text and evidence reach the model as tagged content; a retry with the same key spends nothing more.
    expect(sdk.create.mock.calls[0]![0].messages[0].content).toContain('<page document_id="d1" page_no="1">');
    expect(sdk.create.mock.calls[1]![0].messages[0].content).toContain('<evidence id="ev-itil"');
    expect((await p.analyze(cookie, "ok")).json.reused).toBe(true);
    expect(sdk.create).toHaveBeenCalledTimes(2);
  });

  it.each([["refusal", reply(null, "refusal")], ["truncated", reply(EXTRACTED, "max_tokens")], ["malformed", reply(null)]] as const)(
    "%s: the job fails with that code, the call is still billed, and no obligation is stored", async (code, res) => {
      const p = pilot({ ANTHROPIC_API_KEY: "test-key" }); p.withCase();
      sdk.create.mockResolvedValueOnce(res);
      const r = await p.analyze((await p.login()).cookie, code);
      expect(r.json.job).toMatchObject({ status: "failed", error: code, mode: "live", result: null });
      expect(p.ledger()).toEqual([{ run_id: `pw1:pilot-key-${code}`, status: "settled", purpose: "extract" }]);
      expect(p.raw.prepare("SELECT COUNT(*) AS n FROM requirements").get()).toEqual({ n: 0 });
      expect(p.budget().reserved_nano).toBe(0); // settled, not left unknown
    });

  it("timeout: the job fails as timeout, the ledger row is unknown and its reservation stays held", async () => {
    const p = pilot({ ANTHROPIC_API_KEY: "test-key" }); p.withCase();
    sdk.create.mockRejectedValueOnce(Object.assign(new Error("Request timed out."), { name: "APIConnectionTimeoutError" }));
    const r = await p.analyze((await p.login()).cookie, "slow");
    expect(r.json.job).toMatchObject({ status: "failed", error: "timeout" });
    expect(p.ledger()).toEqual([{ run_id: "pw1:pilot-key-slow", status: "unknown", purpose: "extract" }]);
    expect(p.budget()).toEqual({ settled_nano: 0, reserved_nano: 500 * 100 + 8000 * 500 });
    expect(p.raw.prepare("SELECT COUNT(*) AS n FROM requirements").get()).toEqual({ n: 0 });
  });

  it("cap reached at reservation: the call is never sent", async () => {
    const p = pilot({ ANTHROPIC_API_KEY: "test-key" }); p.withCase();
    p.raw.exec("UPDATE budget SET cap_nano = 1000"); // room left on paper, not enough for one worst case
    const r = await p.analyze((await p.login()).cookie, "tight");
    expect(r.json.job).toMatchObject({ status: "failed", error: "cap_reached" });
    expect(p.ledger()).toEqual([{ run_id: "pw1:pilot-key-tight", status: "refused", purpose: "extract" }]);
    expect(p.budget()).toEqual({ settled_nano: 0, reserved_nano: 0 });
    expect(sdk.create).not.toHaveBeenCalled();
  });

  it("a failed matching step keeps the verified obligations and says matching did not run", async () => {
    const p = pilot({ ANTHROPIC_API_KEY: "test-key" }); p.withCase();
    sdk.create.mockResolvedValueOnce(reply(EXTRACTED)).mockResolvedValueOnce(reply(null, "refusal"));
    const r = await p.analyze((await p.login()).cookie, "half");
    expect(r.json.job.status).toBe("reviewable");
    expect(JSON.parse(r.json.job.result)).toMatchObject({ inserted: 2, matching: null, matching_error: "refusal" });
    expect(p.raw.prepare("SELECT COUNT(*) AS n FROM matches").get()).toEqual({ n: 0 });
  });

  it("the public sample never reaches the SDK, even with a key bound", async () => {
    const w = world({ ANTHROPIC_API_KEY: "test-key" }), s = await w.start();
    const r = await w.call("POST", `/api/notices/${NOTICE}/versions/2/analyze`, s.cookie, { idempotency_key: "demo-key-0001" });
    expect(r.json.job).toMatchObject({ status: "reviewable", mode: "recorded" });
    expect(sdk.create).not.toHaveBeenCalled();
    expect(sdk.count).not.toHaveBeenCalled();
    // The recorded matching went through the same checks: the invented evidence quote is not counted as support.
    const rows = (await w.call("GET", `/api/notices/${NOTICE}/versions/2/requirements`, s.cookie)).json.requirements as { quote: string; match: { assessment: string; evidence_id: string | null; rationale: string; review_status: string } | null }[];
    const by = (q: string) => rows.find((x) => x.quote.includes(q))!;
    expect(by("staffing plan").match).toMatchObject({ assessment: "gap", evidence_id: "ev-staffing-plan", review_status: "proposed" });
    expect(by("staffing plan").match!.rationale).toMatch(/^The quoted evidence text was not found/);
    expect(by("acknowledge receipt").match).toMatchObject({ assessment: "does_not_support", evidence_id: "ev-cover-letter" });
    expect(by("site visit").match).toMatchObject({ assessment: "gap", evidence_id: null });
    expect(by("remains responsible").match!.rationale).toBe("No evidence item shares terms with this requirement.");
    expect(by("ISO 27001").match).toBeNull(); // an unverified obligation is not matched at all
    expect(JSON.parse(r.json.job.result).matching).toEqual({ proposed: 5, supports: 0, downgraded: 1, expired: 0, undated: 0, lapsed: 0, no_candidates: 1 });
  });
});

describe("offer due date for an upload", () => {
  it("is taken from a verified obligation that says offers are due, and never from a questions deadline", async () => {
    const { isOfferDueClause } = await import("./domain");
    for (const yes of ["Offers are due by 4:00 PM Eastern Time on March 28, 2027.", "Proposals shall be submitted no later than 3:00 PM on December 28, 2026.", "Sealed bids must be received at the Business Office no later than January 6, 2027.", "The due date for quotations is May 2, 2027."])
      expect(isOfferDueClause(yes), yes).toBe(true);
    for (const no of ["Questions shall be submitted in writing no later than December 4, 2026.", "The Contractor shall deliver a monthly report by the fifth business day.", "Offers shall remain valid for 120 calendar days."])
      expect(isOfferDueClause(no), no).toBe(false);

    const p = pilot(); p.withCase();
    const { cookie } = await p.login();
    const versions = async () => (await p.call("GET", "/api/notices/N-1", cookie)).json.versions;
    expect((await versions())[0]).toMatchObject({ requirement_count: 0, drafted_due: null });           // before any analysis
    const row = (id: string, page: number, quote: string, deadline: string | null, status = "verified") => p.raw.prepare(
      `INSERT INTO requirements (workspace_id, id, notice_external_id, notice_version, document_id, page_no, span_start, span_end, span_status, quote, obligation, classification, origin, deadline, deadline_status)
       VALUES ('pw1', ?, 'N-1', 1, 'd1', ?, 0, 10, ?, ?, 'o', 'mandatory', 'model', ?, ?)`).run(id, page, status, quote, deadline, deadline ? "verified" : null);
    row("Q-1", 1, "Questions shall be submitted in writing no later than March 10, 2027.", "March 10, 2027");
    row("Q-2", 1, "Offers shall remain valid for 120 calendar days.", "120 calendar days");
    row("Q-3", 2, "Offers are due by 2:00 PM on April 9, 2027.", "2:00 PM on April 9, 2027", "not_found");  // not verified: cannot be the due date
    expect((await versions())[0].drafted_due).toBeNull();
    row("Q-4", 1, "Offers are due by 4:00 PM Eastern Time on March 28, 2027.", "4:00 PM Eastern Time on March 28, 2027");
    row("Q-5", 2, "Proposals must be received by 4:00 PM on March 30, 2027.", "4:00 PM on March 30, 2027");
    expect((await versions())[0].drafted_due).toEqual({ requirement_id: "Q-4", deadline: "4:00 PM Eastern Time on March 28, 2027", page_no: 1, filename: "sol.pdf", other_dates: 1 });
    // An export of this notice carries the same draft, marked as one.
    await p.call("POST", "/api/exports", cookie, { idempotency_key: "upload-export-1", notice_id: "N-1", version: 1 });
    p.raw.exec("UPDATE notices SET response_due = NULL WHERE workspace_id = 'pw1'");
    await p.call("POST", "/api/exports", cookie, { idempotency_key: "upload-export-2", notice_id: "N-1", version: 1 });
    expect((await p.call("GET", "/api/exports/upload-export-1", cookie)).json.snapshot.drafted_due).toBeNull();   // the notice stated its own date
    expect((await p.call("GET", "/api/exports/upload-export-2", cookie)).json.snapshot.drafted_due).toMatchObject({ requirement_id: "Q-4", page_no: 1 });
  });
});

describe("matching rules", () => {
  const ev = (id: string, title: string, body: string, valid_to_date: string | null = null): Ev => ({ id, kind: "record", title, holder: null, body, valid_to_date });
  it("offers at most three candidates, by shared terms, and none when nothing is shared", () => {
    const lib = [ev("a", "Insurance certificate", "Commercial general liability insurance, $1,000,000 per occurrence."), ev("b", "Cyber policy", "Cyber liability insurance policy."),
      ev("c", "Liability memo", "General liability review."), ev("d", "Insurance broker letter", "Liability insurance renewal."), ev("e", "Training records", "Security awareness training.")];
    expect(candidatesFor("The Contractor shall maintain commercial general liability insurance", lib).map((e) => e.id)).toEqual(["a", "b", "c"]); // b, c and d tie on two shared terms; ties go by ID
    expect(candidatesFor("Offers shall be submitted through the supplier portal", lib)).toEqual([]);
  });

  it("rejects an evidence ID outside the candidates and leaves a reviewer's decision alone", async () => {
    const p = pilot(); p.withCase();
    const db = d1(p.env.DB);
    p.raw.exec(`INSERT INTO requirements (workspace_id, id, notice_external_id, notice_version, document_id, page_no, span_start, span_end, span_status, quote, obligation, classification, origin)
      VALUES ('pw1','R-1','N-1',1,'d1',1,4,98,'verified','${Q1}','Help Desk Manager with ITIL 4','mandatory','model'),
             ('pw1','R-2','N-1',1,'d1',1,103,187,'verified','${Q2}','Security Lead with Security+','mandatory','model');
      INSERT INTO matches (workspace_id, requirement_id, evidence_id, assessment, rationale, origin, review_status, reviewed_by) VALUES ('pw1','R-2','ev-sec','does_not_support','Checked by hand.','model','rejected','p-owner');`);
    const todo = await matchInputs(db, "pw1", "N-1", 1);
    expect(todo.map((t) => t.id)).toEqual(["R-1"]); // R-2 already has a human decision
    const counts = await applyMatches(db, { ws: "pw1", runId: "t", responseDue: "2026-12-18T16:00" },
      { assessments: [{ requirement_id: "R-1", evidence_id: "ev-not-offered", assessment: "supports", evidence_quote: "anything at all", rationale: "Invented." }] }, todo);
    expect(counts).toMatchObject({ proposed: 1, supports: 0 });
    expect(p.raw.prepare("SELECT requirement_id, evidence_id, assessment, review_status FROM matches ORDER BY requirement_id").all()).toEqual([
      { requirement_id: "R-1", evidence_id: null, assessment: "gap", review_status: "proposed" },
      { requirement_id: "R-2", evidence_id: "ev-sec", assessment: "does_not_support", review_status: "rejected" }]);
  });
});
