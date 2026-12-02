// POST /api/admin/eval: operator only, same prompts and checks as a live job, no workspace data. SDK mocked: no network.
import { beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({ create: vi.fn(), count: vi.fn() }));
vi.mock("@anthropic-ai/sdk", () => {
  class APIError extends Error { constructor(public status?: number, m = "api error") { super(m); } }
  class Anthropic { static APIError = APIError; messages = { countTokens: sdk.count, create: sdk.create }; }
  return { default: Anthropic, APIError };
});

import { EXTRACT_SYSTEM } from "./analyze";
import { MATCH_SYSTEM } from "./match";
import { world } from "./testkit";

const TOKEN = "operator-secret";
const PAGE = "L.1 The Offeror shall propose a Help Desk Manager holding a current ITIL 4 Foundation certificate. L.2 The Offeror shall propose a Security Lead holding a current Security+ certification. L.3 Offers are due by 2:00 PM on June 3, 2027.";
const Q1 = "The Offeror shall propose a Help Desk Manager holding a current ITIL 4 Foundation certificate.", Q2 = "The Offeror shall propose a Security Lead holding a current Security+ certification.";
const INPUT = {
  extract: { prompt_version: "ignored", user: "ignored: the prompt is rebuilt", pages: [{ document_id: "doc-1", page_no: 1, text: PAGE }] },
  match: { response_due: "2027-06-03T14:00", evidence_file: [
      { id: "ev-itil", kind: "certification", title: "ITIL 4 Foundation certificate", holder: "A. Person", body: "ITIL 4 Foundation certificate held by the Help Desk Manager.", valid_to_date: "2028-01-31" },
      { id: "ev-sec", kind: "certification", title: "Security+ certificate", holder: "B. Person", body: "CompTIA Security+ certification held by the Security Lead.", valid_to_date: "2026-08-02" },
      { id: "ev-lease", kind: "record", title: "Office lease", holder: null, body: "Lease for the Harlan Street office.", valid_to_date: null }],
    requirements: [
      { id: "V1-001", text: "Help Desk Manager with ITIL 4 Foundation", quote: Q1, sent_to_model: true },
      { id: "V1-002", text: "Security Lead with Security+", quote: Q2, sent_to_model: true },
      { id: "V1-003", text: "Offers through the portal", quote: "Offers shall be submitted through the portal.", sent_to_model: false }] },
};
const ob = (quote: string, extra: object = {}) => ({ document_id: "doc-1", page_no: 1, quote, obligation: "o", responsible_party: "Offeror", deadline: null, classification: "mandatory", ...extra });
// What the "model" says: one sound obligation, one with a deadline that is nowhere on the page, one invented quote.
const RAW_EXTRACTION = { obligations: [ob(Q1), ob(Q2, { deadline: "June 10, 2027" }), ob("The Offeror shall hold an ISO 27001 certificate.")], unreadable_pages: [{ document_id: "doc-9", page_no: 4 }] };
// And: a sound match, a claim of support resting on an expired certificate, with an answer for a requirement that was never asked.
const RAW_MATCHING = { assessments: [
  { requirement_id: "V1-001", evidence_id: "ev-itil", assessment: "supports", evidence_quote: "ITIL 4 Foundation certificate held by the Help Desk Manager.", rationale: "On file." },
  { requirement_id: "V1-002", evidence_id: "ev-sec", assessment: "supports", evidence_quote: "CompTIA Security+ certification held by the Security Lead.", rationale: "On file." },
  { requirement_id: "V1-003", evidence_id: "ev-lease", assessment: "supports", evidence_quote: "Lease for the Harlan Street office.", rationale: "Stray." }] };
// What messages.create returns: the model's JSON as one text block. meteredClaude parses and validates it itself.
const reply = (answer: unknown, stop_reason = "end_turn") => ({ content: [{ type: "text", text: JSON.stringify(answer) }], stop_reason, usage: { input_tokens: 400, output_tokens: 200 }, _request_id: "req_test" });

function op(env: Record<string, string> = { ADMIN_TOKEN: TOKEN, ANTHROPIC_API_KEY: "test-key" }) {
  const w = world(env);
  const run = (run_id: string, extra: { model?: string; input?: object; token?: string | null } = {}) =>
    w.call("POST", "/api/admin/eval", undefined, { run_id, model: extra.model ?? "claude-haiku-5-5", input: extra.input ?? INPUT }, extra.token === null ? {} : { "X-Admin-Token": extra.token ?? TOKEN });
  const ledger = () => w.raw.prepare("SELECT run_id, status, purpose FROM ledger ORDER BY rowid").all();
  const budget = () => w.raw.prepare("SELECT settled_nano, reserved_nano FROM budget").get();
  return { ...w, run, ledger, budget };
}
beforeEach(() => { sdk.create.mockReset(); sdk.count.mockReset(); sdk.count.mockResolvedValue({ input_tokens: 500 }); });

describe("POST /api/admin/eval", () => {
  it("does not exist without ADMIN_TOKEN, and refuses a missing or wrong token whatever session is presented", async () => {
    const off = op({ ANTHROPIC_API_KEY: "test-key" });
    expect((await off.run("eval-run-0001")).status).toBe(404);
    const on = op(), owner = await on.start("owner");
    expect((await on.run("eval-run-0001", { token: null })).status).toBe(401);
    expect((await on.run("eval-run-0001", { token: "operator-secre" })).status).toBe(401);
    const withCookie = await on.call("POST", "/api/admin/eval", owner.cookie, { run_id: "eval-run-0001", model: "claude-haiku-5-5", input: INPUT });
    expect([withCookie.status, withCookie.json.error.code]).toEqual([401, "bad_token"]);
    expect(sdk.create).not.toHaveBeenCalled();
    expect(on.ledger()).toEqual([]);
  });

  it("runs both calls with the live prompts, applies the live checks to the answer, and writes no workspace data", async () => {
    const t = op();
    sdk.create.mockResolvedValueOnce(reply(RAW_EXTRACTION)).mockResolvedValueOnce(reply(RAW_MATCHING));
    const r = await t.run("eval-run-0001"); // no session cookie: the admin routes are outside the session gate
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, model: "claude-haiku-5-5", prompt_version: "extract-v3+match-v3", cost_nano: 2 * (400 * 100 + 200 * 500) });
    expect(typeof r.json.latency_ms).toBe("number");

    // raw is what the model said; output is what the product would keep.
    expect(r.json.raw.extraction).toEqual(RAW_EXTRACTION);
    expect(r.json.raw.matching).toEqual(RAW_MATCHING);
    const [o1, o2, o3] = r.json.output.extraction.obligations;
    expect(o1).toMatchObject({ quote: Q1, classification: "mandatory", span_status: "verified", span_count: 1 });
    expect(o2).toMatchObject({ quote: Q2, deadline: null, deadline_status: "not_found" });               // the drafted deadline is not on the page
    expect(r.json.raw.extraction.obligations[1].deadline).toBe("June 10, 2027");
    expect(o3).toMatchObject({ classification: "uncertain", span_status: "not_found" });                 // the invented quote is kept but never as settled
    expect(r.json.raw.extraction.obligations[2].classification).toBe("mandatory");
    expect(r.json.output.extraction.unreadable_pages).toEqual([]);                                       // a page that was not in the input
    expect(r.json.checks).toMatchObject({ unverified: 1, deadlines_dropped: 1, conflicts: 0, candidate_mismatches: [] });
    const a = r.json.output.matching.assessments;
    expect(a.map((x: { requirement_id: string }) => x.requirement_id)).toEqual(["V1-001", "V1-002"]);     // the stray answer for V1-003 is gone
    expect(a[0]).toMatchObject({ evidence_id: "ev-itil", assessment: "supports", origin: "model", quote_status: "verified" });
    expect(a[1]).toMatchObject({ evidence_id: "ev-sec", assessment: "does_not_support", origin: "rule", rule: "expired" }); // expiry rule over the model
    expect(r.json.raw.matching.assessments[1].assessment).toBe("supports");
    expect(r.json.output.matching.not_sent).toEqual(["V1-003"]);
    expect(r.json.output.usage).toEqual({ extract: { input_tokens: 400, output_tokens: 200 }, match: { input_tokens: 400, output_tokens: 200 } });

    // The same system prompts, builders and output allowances as the live job.
    const [ex, ma] = sdk.create.mock.calls.map((c) => c[0]);
    expect(ex).toMatchObject({ model: "claude-haiku-5-5", system: EXTRACT_SYSTEM, max_tokens: 8000 });
    expect(ex.messages[0].content).toBe(`<page document_id="doc-1" page_no="1">\n${PAGE}\n</page>`);
    expect(ma).toMatchObject({ system: MATCH_SYSTEM, max_tokens: 6000 });
    expect(ma.messages[0].content.startsWith("<offers_due>2027-06-03T14:00</offers_due>")).toBe(true);
    expect(ma.messages[0].content).toContain('<evidence id="ev-itil" kind="certification" valid_to="2028-01-31" on_due_date="valid">');
    expect(ma.messages[0].content).toContain('<evidence id="ev-sec" kind="certification" valid_to="2026-08-02" on_due_date="expired">');
    expect(ma.messages[0].content).not.toContain("V1-003");                                               // no candidates, so it is not sent
    expect(t.ledger()).toEqual([{ run_id: "eval-run-0001", status: "settled", purpose: "eval" }, { run_id: "eval-run-0001:match", status: "settled", purpose: "eval" }]);
    for (const table of ["workspaces", "requirements", "matches", "pages", "documents", "evidence_items", "jobs", "audit_events"])
      expect(t.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
  });

  it("a repeated run_id is refused with 402 and reserves nothing more", async () => {
    const t = op();
    sdk.create.mockResolvedValueOnce(reply(RAW_EXTRACTION)).mockResolvedValueOnce(reply(RAW_MATCHING));
    expect((await t.run("eval-run-0002")).status).toBe(200);
    const before = t.budget();
    const again = await t.run("eval-run-0002");
    expect([again.status, again.json.error.code, again.json.error.step]).toEqual([402, "duplicate_run", "extract"]);
    expect(t.budget()).toEqual(before);
    expect(t.ledger()).toHaveLength(2);
    expect(sdk.create).toHaveBeenCalledTimes(2);
  });

  it("cap reached returns 402 and never calls the SDK; so do the kill switch, an unknown model and a missing key", async () => {
    const t = op();
    t.raw.exec("UPDATE budget SET cap_nano = 1000");
    const capped = await t.run("eval-run-0003");
    expect([capped.status, capped.json.error.code]).toEqual([402, "cap_reached"]);
    expect(t.budget()).toEqual({ settled_nano: 0, reserved_nano: 0 });
    t.raw.exec("UPDATE budget SET cap_nano = 45000000000, kill = 1");
    expect((await t.run("eval-run-0004")).json.error.code).toBe("kill_switch");
    t.raw.exec("UPDATE budget SET kill = 0");
    expect((await t.run("eval-run-0005", { model: "not-a-model" })).json.error.code).toBe("unknown_model");
    const noKey = op({ ADMIN_TOKEN: TOKEN });
    const refused = await noKey.run("eval-run-0006");
    expect([refused.status, refused.json.error.code]).toEqual([402, "no_key"]);
    expect(sdk.create).not.toHaveBeenCalled();
  });

  it("a model-side failure is 200 with ok false, the reason and what it cost; a provider failure is 502", async () => {
    const t = op();
    sdk.create.mockResolvedValueOnce(reply(null, "refusal"));
    expect((await t.run("eval-run-0007")).json).toEqual({ ok: false, step: "extract", reason: "refusal", detail: null, cost_nano: 400 * 100 + 200 * 500 });
    sdk.create.mockResolvedValueOnce(reply(RAW_EXTRACTION)).mockResolvedValueOnce(reply(RAW_MATCHING, "max_tokens"));
    // A failed matching call does not throw the checked extraction away: it comes back with the failure, as a live job would keep it.
    const half = (await t.run("eval-run-0008")).json;
    expect(half).toMatchObject({ ok: false, step: "match", reason: "truncated", cost_nano: 2 * (400 * 100 + 200 * 500),
      output: { matching: { assessments: [], not_sent: [] }, matching_error: "truncated" }, raw: { extraction: RAW_EXTRACTION, matching: null } });
    expect(half.output.extraction.obligations.map((o: { span_status: string }) => o.span_status)).toEqual(["verified", "verified", "not_found"]);
    // The same when the matching call is refused by the ledger after the extraction was paid for.
    sdk.create.mockResolvedValueOnce(reply(RAW_EXTRACTION));
    sdk.count.mockResolvedValueOnce({ input_tokens: 500 }).mockResolvedValueOnce({ input_tokens: 999_999 });
    const refusedLate = await t.run("eval-run-0008b");
    expect([refusedLate.status, refusedLate.json.error.code, refusedLate.json.error.step]).toEqual([402, "prompt_too_large", "match"]);
    expect(refusedLate.json.error.output.extraction.obligations).toHaveLength(3);
    sdk.count.mockResolvedValue({ input_tokens: 500 });
    sdk.create.mockResolvedValueOnce(reply(null));
    expect((await t.run("eval-run-0009")).json).toMatchObject({ ok: false, reason: "malformed" });
    sdk.create.mockRejectedValueOnce(Object.assign(new Error("Request timed out."), { name: "APIConnectionTimeoutError" }));
    const slow = await t.run("eval-run-0010");
    expect([slow.status, slow.json.error.code]).toEqual([502, "timeout"]);
    expect(t.raw.prepare("SELECT status FROM ledger WHERE run_id = 'eval-run-0010'").get()).toEqual({ status: "unknown" });
  });

  it("an answer whose JSON breaks a schema rule is settled and comes back as malformed with a detail, not as an exception", async () => {
    const t = op();
    const SECRET_TEXT = "The Offeror shall provide a confidential widget.";
    sdk.create.mockResolvedValueOnce(reply({ obligations: [{ document_id: "doc-1", page_no: 1, quote: SECRET_TEXT, obligation: "o", responsible_party: null, deadline: null, classification: "maybe" }], unreadable_pages: [] }));
    const r = await t.run("eval-run-0020");
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: false, step: "extract", reason: "malformed", detail: "schema: obligations.0.classification invalid_value", cost_nano: 400 * 100 + 200 * 500 });
    expect(JSON.stringify(r.json)).not.toContain("confidential");                                       // paths and rule codes only, never model text
    // The response arrived and was billed: the reservation became a settlement, nothing is left unknown.
    expect(t.budget()).toEqual({ settled_nano: 400 * 100 + 200 * 500, reserved_nano: 0 });
    expect(t.ledger()).toEqual([{ run_id: "eval-run-0020", status: "settled", purpose: "eval" }]);
    // Text that is not JSON at all, and a response with no text block, are the same kind of result.
    sdk.create.mockResolvedValueOnce({ content: [{ type: "text", text: "{\"obligations\": [" }], stop_reason: "end_turn", usage: { input_tokens: 400, output_tokens: 200 } });
    expect((await t.run("eval-run-0021")).json).toMatchObject({ ok: false, reason: "malformed", detail: "not_json" });
    sdk.create.mockResolvedValueOnce({ content: [], stop_reason: "end_turn", usage: { input_tokens: 400, output_tokens: 200 } });
    expect((await t.run("eval-run-0022")).json).toMatchObject({ ok: false, reason: "malformed", detail: "no_text_block" });
    expect(t.ledger().map((x) => (x as { status: string }).status)).toEqual(["settled", "settled", "settled"]);
  });

  it("validates the body, and accepts a case larger than the 16 KB default", async () => {
    const t = op();
    expect((await t.run("x")).status).toBe(400);                                                        // run_id too short
    expect((await t.run("eval-run-0011", { input: { extract: { pages: [] } } })).status).toBe(400);
    sdk.create.mockResolvedValueOnce(reply({ obligations: [], unreadable_pages: [] }));
    const big = await t.run("eval-run-0012", { input: { extract: { pages: [{ document_id: "doc-1", page_no: 1, text: "The Offeror shall comply. ".repeat(1200) }] } } }); // about 31 KB
    expect(big.status).toBe(200);
    expect(big.json.output).toMatchObject({ extraction: { obligations: [], unreadable_pages: [] }, matching: { assessments: [], not_sent: [] } });
    expect((await t.run("eval-run-0013", { input: { extract: { pages: [{ document_id: "doc-1", page_no: 1, text: "x".repeat(59_000) }, { document_id: "doc-1", page_no: 2, text: "x".repeat(10_000) }] } } })).status).toBe(413);
  });
});
