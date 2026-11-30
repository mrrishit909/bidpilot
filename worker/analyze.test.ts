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
