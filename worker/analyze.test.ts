import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { applyExtraction, expiredBeforeDue, type Extraction } from "./analyze";
import { csvCell } from "./lib";

function db() {
  const raw = new DatabaseSync(":memory:");
  for (const f of readdirSync(new URL("../migrations", import.meta.url)).sort()) raw.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
  raw.exec(`INSERT INTO workspaces VALUES ('w','Demo','demo','2026-11-29',NULL);
    INSERT INTO documents VALUES ('w','d1','N1',1,'sol.pdf','x',1,1,'text');
    INSERT INTO pages VALUES ('w','d1',1,'The Offeror shall provide a Help Desk Manager with a current Security+ certification. Offers are due 14 March 2027.');`);
  return {
    raw,
    run: async (sql: string, ...p: unknown[]) => Number(raw.prepare(sql).run(...(p as never[])).changes),
    first: async (sql: string, ...p: unknown[]) => (raw.prepare(sql).get(...(p as never[])) as never) ?? null,
    all: async (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as never,
  };
}
const ob = (quote: string, obligation = "o"): Extraction["obligations"][number] =>
  ({ document_id: "d1", page_no: 1, quote, obligation, responsible_party: null, deadline: null, classification: "mandatory" });
const meta = { ws: "w", noticeId: "N1", noticeVersion: 1, runId: "r1", model: "claude-haiku-5-5", promptVersion: "extract-v1" };
let n = 0; const mkId = () => `req_${++n}`;

it("a quote that is not on the page is stored unverified and downgraded to uncertain", async () => {
  const d = db();
  const r = await applyExtraction(d, meta, { obligations: [
    ob("The Offeror shall provide a Help Desk Manager with a current Security+ certification."),
    ob("The Offeror shall hold an ISO 27001 certificate."), // invented by the model
  ], unreadable_pages: [] }, mkId);
  expect(r).toMatchObject({ inserted: 2, unverified: 1 });
  const rows = d.raw.prepare("SELECT span_status, classification, span_start FROM requirements ORDER BY rowid").all();
  expect(rows[0]).toMatchObject({ span_status: "verified", classification: "mandatory", span_start: 0 });
  expect(rows[1]).toMatchObject({ span_status: "not_found", classification: "uncertain", span_start: null });
});

it("reanalysis keeps reviewer wording and ignore flags, and marks dropped drafts stale", async () => {
  const d = db();
  const q1 = "The Offeror shall provide a Help Desk Manager with a current Security+ certification.";
  await applyExtraction(d, meta, { obligations: [ob(q1), ob("Offers are due 14 March 2027.")], unreadable_pages: [] }, mkId);
  d.raw.exec("UPDATE requirements SET reviewer_edit = 'Named manager, Sec+ current on due date', ignored_by = 'ana' WHERE quote LIKE 'The Offeror%'");
  const r = await applyExtraction(d, { ...meta, runId: "r2" }, { obligations: [ob(q1, "reworded by model")], unreadable_pages: [] }, mkId);
  expect(r.carried).toBe(1);
  const kept = d.raw.prepare("SELECT reviewer_edit, ignored_by, run_id, stale FROM requirements WHERE quote LIKE 'The Offeror%'").get();
  expect(kept).toMatchObject({ reviewer_edit: "Named manager, Sec+ current on due date", ignored_by: "ana", run_id: "r2", stale: 0 });
  expect(d.raw.prepare("SELECT stale FROM requirements WHERE quote LIKE 'Offers%'").get()).toMatchObject({ stale: 1 });
});

it("an amendment marks obligations it did not carry over as new", async () => {
  const d = db();
  d.raw.exec(`INSERT INTO documents VALUES ('w','d2','N1',2,'amend.pdf','y',1,1,'text');
    INSERT INTO pages VALUES ('w','d2',1,'The Offeror shall provide a Help Desk Manager with a current Security+ certification. Offers are due 28 March 2027.');`);
  const q = "The Offeror shall provide a Help Desk Manager with a current Security+ certification.";
  await applyExtraction(d, meta, { obligations: [ob(q)], unreadable_pages: [] }, mkId);
  await applyExtraction(d, { ...meta, noticeVersion: 2, runId: "r3" }, { obligations: [{ ...ob(q), document_id: "d2" }, { ...ob("Offers are due 28 March 2027."), document_id: "d2" }], unreadable_pages: [] }, mkId);
  const v2 = d.raw.prepare("SELECT change, supersedes_id FROM requirements WHERE notice_version = 2 ORDER BY rowid").all() as { change: string; supersedes_id: string | null }[];
  expect(v2.map((x) => x.change)).toEqual(["unchanged", "new"]);
  expect(v2[0]!.supersedes_id).toBeTruthy();
});

it("rules and CSV safety", () => {
  expect(expiredBeforeDue("2027-03-01", "2027-03-14T17:00")).toBe(true);
  expect(expiredBeforeDue("2027-06-01", "2027-03-14")).toBe(false);
  expect(expiredBeforeDue(null, "2027-03-14")).toBe(false);
  expect(csvCell("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
  expect(csvCell("plain")).toBe("plain");
});

// ---- change detection across versions, in-place reanalysis, unreadable pages ----
const Q = {
  mgr: "The Offeror shall provide a Help Desk Manager with a current Security+ certification.",
  due1: "Offers are due by 2:00 PM Eastern Time on March 14, 2027.",
  due2: "Offers are due by 4:00 PM Eastern Time on March 28, 2027.",
  paper: "Offerors shall submit five bound paper copies of the technical volume to the Procurement Office.",
  portal: "Offers shall be submitted through the supplier portal.",
};
function versions() {
  const d = db();
  d.raw.exec(`UPDATE pages SET text = '${Q.mgr} ${Q.due1} ${Q.paper}' WHERE document_id = 'd1';
    INSERT INTO notices (workspace_id, external_id, version, kind, source, fetched_at, title) VALUES ('w','N1',1,'opportunity','synthetic','t','T');
    INSERT INTO notices (workspace_id, external_id, version, kind, source, fetched_at, title, restates_full_text) VALUES ('w','N1',2,'opportunity','synthetic','t','T',0);
    INSERT INTO notices (workspace_id, external_id, version, kind, source, fetched_at, title) VALUES ('w','N1',3,'opportunity','synthetic','t','T');
    INSERT INTO documents VALUES ('w','dqa','N1',2,'answers.pdf','y',1,2,'text');
    INSERT INTO pages VALUES ('w','dqa',1,'A1. The Offeror shall acknowledge each amendment on the cover page of its offer.');
    INSERT INTO pages VALUES ('w','dqa',2,'~~ sc4n n0ise ~~');
    INSERT INTO documents VALUES ('w','d3','N1',3,'conformed.pdf','z',1,1,'text');
    INSERT INTO pages VALUES ('w','d3',1,'${Q.mgr} ${Q.due2} ${Q.portal}');`);
  return d;
}
const on = (doc: string, quote: string, page = 1) => ({ ...ob(quote), document_id: doc, page_no: page });
const rowsOf = (d: ReturnType<typeof db>, v: number) => d.raw.prepare("SELECT id, change, supersedes_id, document_id, page_no, quote, span_start, version FROM requirements WHERE notice_version = ? ORDER BY rowid").all(v) as
  { id: string; change: string; supersedes_id: string | null; document_id: string; page_no: number; quote: string; span_start: number | null; version: number }[];

it("a reworded deadline is 'changed' and supersedes the original; an obligation with no counterpart becomes a 'deleted' row that still cites the original page", async () => {
  const d = versions();
  await applyExtraction(d, meta, { obligations: [on("d1", Q.mgr), on("d1", Q.due1), on("d1", Q.paper)], unreadable_pages: [] }, mkId);
  const v1 = rowsOf(d, 1);
  const r = await applyExtraction(d, { ...meta, noticeVersion: 3, runId: "r3" }, { obligations: [on("d3", Q.mgr), on("d3", Q.due2), on("d3", Q.portal)], unreadable_pages: [] }, mkId);
  expect(r).toMatchObject({ inserted: 3, changed: 1, deleted: 1 });
  const v3 = rowsOf(d, 3);
  expect(v3.map((x) => x.change)).toEqual(["unchanged", "changed", "new", "deleted"]);
  expect(v3[1]).toMatchObject({ quote: Q.due2, supersedes_id: v1[1]!.id, document_id: "d3" });
  // The deleted row points at version 1's document and page, with offsets that still select the quote there.
  expect(v3[3]).toMatchObject({ quote: Q.paper, supersedes_id: v1[2]!.id, document_id: "d1", page_no: 1 });
  const page1 = (d.raw.prepare("SELECT text FROM pages WHERE document_id = 'd1'").get() as { text: string }).text;
  expect(page1.slice(v3[3]!.span_start!, v3[3]!.span_start! + Q.paper.length)).toBe(Q.paper);
  // Unrelated clauses that share boilerplate are not paired.
  expect(v3[2]).toMatchObject({ quote: Q.portal, change: "new", supersedes_id: null });
});

it("an answers-only amendment deletes nothing and is skipped as a baseline by the next version", async () => {
  const d = versions();
  await applyExtraction(d, meta, { obligations: [on("d1", Q.mgr), on("d1", Q.due1), on("d1", Q.paper)], unreadable_pages: [] }, mkId);
  const qa = await applyExtraction(d, { ...meta, noticeVersion: 2, runId: "r2" },
    { obligations: [on("dqa", "The Offeror shall acknowledge each amendment on the cover page of its offer.")], unreadable_pages: [] }, mkId);
  expect(qa).toMatchObject({ inserted: 1, deleted: 0, changed: 0 });
  expect(rowsOf(d, 2).map((x) => x.change)).toEqual(["new"]);
  // Version 3 is compared with version 1, not with the answers: the manager clause is unchanged and the Q&A row is not "deleted".
  await applyExtraction(d, { ...meta, noticeVersion: 3, runId: "r3" }, { obligations: [on("d3", Q.mgr), on("d3", Q.due2), on("d3", Q.portal)], unreadable_pages: [] }, mkId);
  expect(rowsOf(d, 3).map((x) => x.change)).toEqual(["unchanged", "changed", "new", "deleted"]);
  expect(rowsOf(d, 3).every((x) => x.supersedes_id == null || rowsOf(d, 1).some((o) => o.id === x.supersedes_id))).toBe(true);
});

it("reanalysis updates rows in place: same ID, version bumped, attached review work untouched", async () => {
  const d = versions();
  await applyExtraction(d, meta, { obligations: [on("d1", Q.mgr), on("d1", Q.due1), on("d1", Q.paper)], unreadable_pages: [] }, mkId);
  const run = (id: string) => applyExtraction(d, { ...meta, noticeVersion: 3, runId: id }, { obligations: [on("d3", Q.mgr), on("d3", Q.due2), on("d3", Q.portal)], unreadable_pages: [] }, mkId);
  await run("a");
  const first = rowsOf(d, 3);
  d.raw.exec("UPDATE requirements SET reviewer_edit = 'kept', version = version + 1 WHERE notice_version = 3 AND change = 'changed'");
  expect(await run("b")).toMatchObject({ carried: 4, deleted: 1 });
  const second = rowsOf(d, 3);
  expect(second.map((x) => x.id)).toEqual(first.map((x) => x.id));
  expect(second.map((x) => x.version)).toEqual([2, 3, 2, 2]);
  expect(d.raw.prepare("SELECT reviewer_edit, run_id FROM requirements WHERE notice_version = 3 AND change = 'changed'").get()).toEqual({ reviewer_edit: "kept", run_id: "b" });
});

it("pages the model could not read are stored and lower the document's text quality", async () => {
  const d = versions();
  const r = await applyExtraction(d, { ...meta, noticeVersion: 2, runId: "r2" }, { obligations: [],
    unreadable_pages: [{ document_id: "dqa", page_no: 2 }, { document_id: "d1", page_no: 1 }, { document_id: "nope", page_no: 9 }] }, mkId);
  expect(r.unreadable).toBe(1); // pages of other versions or unknown documents are ignored
  expect(d.raw.prepare("SELECT document_id, page_no, run_id FROM unreadable_pages").all()).toEqual([{ document_id: "dqa", page_no: 2, run_id: "r2" }]);
  expect(d.raw.prepare("SELECT text_quality FROM documents WHERE id = 'dqa'").get()).toEqual({ text_quality: "ocr_low" });
  expect(d.raw.prepare("SELECT text_quality FROM documents WHERE id = 'd1'").get()).toEqual({ text_quality: "text" });
  // A later run that reads the page clears the flag.
  await applyExtraction(d, { ...meta, noticeVersion: 2, runId: "r2b" }, { obligations: [], unreadable_pages: [] }, mkId);
  expect(d.raw.prepare("SELECT COUNT(*) AS n FROM unreadable_pages").get()).toEqual({ n: 0 });
});

it("csv: negative numbers are data, formulas are neutralised", () => {
  expect(csvCell(-5)).toBe("-5");
  expect(csvCell("-12.50")).toBe("-12.50");
  expect(csvCell("-1+cmd")).toBe("'-1+cmd");
});
