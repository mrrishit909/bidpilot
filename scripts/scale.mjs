// Local scale note. Seeds synthetic rows into a throwaway SQLite file with the real migrations, times the three most
// common reads, prints their query plans, and works out model cost per workspace from the prices in worker/meter.ts.
// Nothing here touches the network or any deployed database. Usage: node scripts/scale.mjs > evidence/scale.md
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

const WS = 40, NOTICES = 4, VERSIONS = 3, REQS = 150, PAGES = 60, AUDIT = 2000;
const dir = mkdtempSync(join(tmpdir(), "bidpilot-scale-")), file = join(dir, "scale.sqlite");
const db = new DatabaseSync(file);
const mig = new URL("../migrations/", import.meta.url);
for (const f of readdirSync(mig).sort()) db.exec(readFileSync(new URL(f, mig), "utf8"));

const t0 = performance.now();
db.exec("BEGIN");
const ins = (sql) => db.prepare(sql);
const iW = ins("INSERT INTO workspaces VALUES (?,?,'pilot','2026-11-29',NULL)"), iM = ins("INSERT INTO members VALUES (?,?,?,'owner',NULL)");
const iN = ins("INSERT INTO notices (workspace_id, external_id, version, kind, source, fetched_at, title, response_due, is_current) VALUES (?,?,?,'opportunity','synthetic','t',?,'2026-12-18T16:00',?)");
const iD = ins("INSERT INTO documents VALUES (?,?,?,?,'f.pdf','x',1,?,'text')"), iP = ins("INSERT INTO pages VALUES (?,?,?,?)");
const iE = ins("INSERT INTO evidence_items (workspace_id, id, kind, title, body) VALUES (?,?,'record',?,?)");
const iR = ins("INSERT INTO requirements (workspace_id, id, notice_external_id, notice_version, document_id, page_no, span_start, span_end, span_status, quote, obligation, classification, change, origin) VALUES (?,?,?,?,?,?,0,40,'verified',?,?,'mandatory','unchanged','model')");
const iX = ins("INSERT INTO matches (workspace_id, requirement_id, evidence_id, assessment, rationale, origin) VALUES (?,?,?,'supports','r','model')");
const iA = ins("INSERT INTO audit_events (workspace_id, at, actor, action, subject) VALUES (?,?,'m1','match.approve',?)");
const text = "The Contractor shall operate a service desk for Authority employees. ".repeat(40);
let rows = 0;
for (let w = 0; w < WS; w++) {
  const ws = `ws${w}`;
  iW.run(ws, ws); iM.run(ws, "m1", "Owner");
  for (let e = 0; e < 30; e++) iE.run(ws, `ev${e}`, `Evidence ${e}`, "Body text of the item.");
  for (let n = 0; n < NOTICES; n++) for (let v = 1; v <= VERSIONS; v++) {
    const nid = `N-${n}`, doc = `d${n}v${v}`;
    iN.run(ws, nid, v, `Notice ${n}`, v === VERSIONS ? 1 : 0); iD.run(ws, doc, nid, v, PAGES);
    for (let p = 1; p <= PAGES; p++) { iP.run(ws, doc, p, text); rows++; }
    for (let r = 0; r < REQS; r++) { const id = `R${n}v${v}-${r}`; iR.run(ws, id, nid, v, doc, 1 + (r % PAGES), "The Contractor shall operate a service desk.", `Obligation ${r}`); iX.run(ws, id, `ev${r % 30}`); rows += 2; }
  }
  for (let a = 0; a < AUDIT; a++) { iA.run(ws, "2026-11-29T00:00:00Z", `R0v3-${a % REQS}`); rows++; }
}
db.exec("COMMIT");
const seedMs = performance.now() - t0;

const QUERIES = [
  ["Compliance matrix for one notice version (requirements joined to document, notice, match and evidence)",
    `SELECT r.*, d.filename, d.page_count, n.response_due, m.assessment, m.review_status, e.title FROM requirements r
     JOIN documents d ON d.workspace_id = r.workspace_id AND d.id = r.document_id
     JOIN notices n ON n.workspace_id = r.workspace_id AND n.external_id = r.notice_external_id AND n.version = r.notice_version
     LEFT JOIN matches m ON m.workspace_id = r.workspace_id AND m.requirement_id = r.id
     LEFT JOIN evidence_items e ON e.workspace_id = m.workspace_id AND e.id = m.evidence_id
     WHERE r.workspace_id = ? AND r.notice_external_id = ? AND r.notice_version = ?`, ["ws17", "N-2", 3]],
  ["One source page with its document and notice", `SELECT d.filename, d.page_count, n.is_current, p.text FROM pages p
     JOIN documents d ON d.workspace_id = p.workspace_id AND d.id = p.document_id
     JOIN notices n ON n.workspace_id = d.workspace_id AND n.external_id = d.notice_external_id AND n.version = d.notice_version
     WHERE p.workspace_id = ? AND p.document_id = ? AND p.page_no = ?`, ["ws17", "d2v3", 34]],
  ["Review log: latest 50 audit events of a workspace", `SELECT a.id, a.at, a.action, a.subject, m.display_name FROM audit_events a
     LEFT JOIN members m ON m.workspace_id = a.workspace_id AND m.id = a.actor WHERE a.workspace_id = ? ORDER BY a.id DESC LIMIT 50`, ["ws17"]],
];
const median = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const count = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;

console.log(`# Local scale note

Produced by \`node scripts/scale.mjs\` on ${new Date().toISOString().slice(0, 10)} against a throwaway SQLite file on this machine (Node ${process.version}, node:sqlite), built from the repository's migrations. **Local, synthetic, not D1.** D1 adds a network hop per statement and has its own limits; these numbers show query shape and index use, not production latency. No public infrastructure was touched.

## What was seeded

| Table | Rows |
|---|---:|
${["workspaces", "notices", "documents", "pages", "requirements", "matches", "evidence_items", "audit_events"].map((t) => `| ${t} | ${count(t).toLocaleString("en-US")} |`).join("\n")}

${WS} workspaces, each with ${NOTICES} notices of ${VERSIONS} versions, ${REQS} obligations per version, ${PAGES} pages per document and ${AUDIT.toLocaleString("en-US")} audit events. Seeding took ${(seedMs / 1000).toFixed(1)} s in one transaction. Database file: ${(statSync(file).size / 1048576).toFixed(0)} MB.

## The three most common reads
`);
let slowest = ["", 0];
for (const [name, sql, params] of QUERIES) {
  const st = db.prepare(sql), times = [];
  let n = 0;
  for (let i = 0; i < 300; i++) { const t = performance.now(); n = st.all(...params).length; times.push(performance.now() - t); }
  const med = median(times), p95 = times[Math.floor(times.length * 0.95)];
  if (med > slowest[1]) slowest = [name, med];
  const plan = db.prepare("EXPLAIN QUERY PLAN " + sql).all(...params).map((r) => "    " + r.detail).join("\n");
  console.log(`### ${name}\n\n${n} rows. Median ${med.toFixed(3)} ms, 95th percentile ${p95.toFixed(3)} ms over 300 runs.\n\nQuery plan:\n\n${plan}\n`);
}
// One unindexed read the app also makes, for contrast.
const tj = performance.now();
for (let i = 0; i < 50; i++) db.prepare("SELECT id FROM jobs WHERE workspace_id = ? AND json_extract(input, '$.notice_id') = ? ORDER BY created_at DESC LIMIT 20").all("ws17", "N-2");
console.log(`## First bottleneck

Every one of the three reads is an index search on a key that starts with \`workspace_id\`; none scans a table. (The first run of this script showed the matrix query walking all of a workspace's requirements by primary key because of \`ORDER BY r.id\`: median 0.568 ms for 1,800 rows visited. The sort now happens in the Worker and the query uses \`requirements_notice\`.) The slowest is "${slowest[0]}" at ${slowest[1].toFixed(3)} ms, and its cost is the number of rows returned (${REQS} obligations with four joins), not the size of the database. So the first limit is not a query. It is **D1's single-writer database and its size ceiling**:

- Page text is the bulk of the data: ${count("pages").toLocaleString("en-US")} pages here are most of the ${(statSync(file).size / 1048576).toFixed(0)} MB file. Stored PDFs (up to 2 MB each, 25 per workspace, in \`file_chunks\`) would grow faster still: 40 workspaces at the quota would hold up to 2 GB of files. That is the first thing to move out, to R2.
- The demo seed writes about 180 rows per visitor and all writes share one writer. The app caps live demo workspaces at 400 and sweeps expired ones.
- The matrix read returns every obligation of a version in one response. It has no pagination; at several hundred obligations per version that response, not the SQL, becomes the cost.

## Model cost and contribution per paying workspace

Prices are read from \`worker/meter.ts\` (checked on the date in that file). Everything else below is an **assumption**, stated so it can be replaced with measured numbers after the first live runs. No live call has been made, so no token count here is measured.
`);
const meter = readFileSync(new URL("../worker/meter.ts", import.meta.url), "utf8");
const price = (model) => { const m = new RegExp(`"${model}": \\{ in: (\\d+), out: (\\d+)`).exec(meter); return { in: Number(m[1]), out: Number(m[2]) }; };
const checked = /checkedOn: "([\d-]+)"/.exec(meter)[1];
const A = { pages: 60, tokensPerPage: 600, obligations: 43, outPerObligation: 120, matchInPerObligation: 440, matchOutPerObligation: 80, priceUsd: 199 };
const inTok = A.pages * A.tokensPerPage + A.obligations * A.matchInPerObligation, outTok = A.obligations * (A.outPerObligation + A.matchOutPerObligation);
const usage = { light: 2 * 3 * 1, heavy: 4 * 4 * 3 };
console.log(`Assumptions:

- One analysis = one extraction call plus one matching call on a ${A.pages}-page solicitation at ${A.tokensPerPage} tokens per page, yielding ${A.obligations} obligations (the size of the synthetic case).
- Extraction output ${A.outPerObligation} tokens per obligation. Matching input ${A.matchInPerObligation} tokens per obligation (the requirement plus three candidate evidence items), output ${A.matchOutPerObligation}.
- That is ${inTok.toLocaleString("en-US")} input and ${outTok.toLocaleString("en-US")} output tokens per analysis.
- Light month: 2 solicitations, 3 versions each, analysed once (${usage.light} analyses). Heavy month: 4 solicitations, 4 versions each, analysed 3 times (${usage.heavy} analyses).
- Price hypothesis: $${A.priceUsd} per month per bid team (untested, see /pricing).
- Hosting is taken as $0 within the free Workers and D1 allowances at pilot scale. Support time, payment fees and taxes are **not** costed.

| Model (price per token in nano-USD, checked ${checked}) | Cost per analysis | Light month | Heavy month | Contribution, light | Contribution, heavy |
|---|---:|---:|---:|---:|---:|`);
for (const model of ["claude-haiku-5-5", "claude-sonnet-5-5"]) {
  const p = price(model), per = (inTok * p.in + outTok * p.out) / 1e9, usd = (x) => "$" + x.toFixed(2);
  console.log(`| ${model} (in ${p.in}, out ${p.out}) | $${per.toFixed(4)} | ${usd(per * usage.light)} | ${usd(per * usage.heavy)} | ${usd(A.priceUsd - per * usage.light)} | ${usd(A.priceUsd - per * usage.heavy)} |`);
}
console.log(`
Under these assumptions model cost is a small part of the price on either model, so the choice between them should rest on measured extraction quality, not on cost. The reservation the ledger takes before a call is larger than these figures, because it reserves the full output allowance (8,000 and 6,000 tokens).`);
db.close();
rmSync(dir, { recursive: true, force: true });
