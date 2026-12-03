// One scripted pilot journey on a deployed BidPilot site, for the operator to run once.
// Usage: node scripts/live-pilot-journey.mjs <base URL> <screenshot dir> [--go]
//   Creates a pilot workspace (scripts/create-pilot.mjs, --remote unless the base URL is localhost), signs in, adds three
//   evidence items through the same route the pilot form posts to (not by typing into the form), uploads a synthetic
//   two-page RFP through the form, and reads the live control. Without --go it stops there. With --go it presses
//   "Run the live analysis" exactly ONCE (two metered calls), waits up to 120 s and takes screenshots.
// The invite code stays in memory: never printed, written or put in a URL. All content is synthetic.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
const args = process.argv.slice(2).filter((a) => !a.startsWith("--")), go = process.argv.includes("--go");
if (args.length < 2) { console.error("usage: node scripts/live-pilot-journey.mjs <base URL> <screenshot dir> [--go]"); process.exit(64); }
const repo = new URL("..", import.meta.url).pathname, out = args[1];
fs.mkdirSync(out, { recursive: true });
const { chromium } = createRequire(repo)("@playwright/test");
const BASE = args[0].replace(/\/+$/, ""), local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE);

function makePdf(pages) {
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"], kids = [];
  for (const text of pages) {
    const lines = text.match(/.{1,80}(\s|$)/g) ?? [];
    const stream = lines.length ? `BT /F1 11 Tf 50 740 Td 14 TL ${lines.map((l) => `(${l.trim().replace(/[\\()]/g, "\\$&")}) Tj T*`).join(" ")} ET` : "";
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objs.length} 0 R >>`);
    kids.push(`${objs.length} 0 R`);
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${kids.length} >>`;
  let s = "%PDF-1.4\n";
  const offsets = objs.map((o, i) => { const at = s.length; s += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = s.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(s, "latin1");
}

const made = execFileSync("node", ["scripts/create-pilot.mjs", "Harbourline IT Services (final live run)", "Final Run Owner", ...(local ? [] : ["--remote"])], { encoding: "utf8", cwd: repo, stdio: ["ignore", "pipe", "pipe"] });
const ws = /Workspace ID:\s+(\S+)/.exec(made)[1], code = /Invite code:\s+(\S+)/.exec(made)[1];
console.log("workspace", ws);
const p1 = "SECTION L. INSTRUCTIONS TO OFFERORS. L.1 The Offeror shall provide a Help Desk Manager holding a current ITIL 4 Foundation certificate. L.2 Offers are due by 4:00 PM Eastern Time on March 28, 2027. L.3 Technical proposals shall not exceed twenty (20) pages. L.4 The Offeror shall submit three (3) past performance references for contracts completed within the last five (5) years.";
const p2 = "SECTION C. STATEMENT OF WORK. C.1 The Contractor shall staff the service desk from 7:00 AM to 7:00 PM local time, Monday through Friday. C.2 The Contractor shall resolve Priority 1 incidents within four (4) hours of ticket creation. C.3 All Contractor personnel with administrative access shall hold a current CompTIA Security+ certification. C.4 The Contractor should provide a monthly service report within five (5) business days after the end of each month.";

const b = await chromium.launch();
const page = await (await b.newContext({ viewport: { width: 1440, height: 900 }, baseURL: BASE })).newPage();
const get = async (p) => (await page.request.get(BASE + p)).json();
await page.goto("/login");
await page.getByLabel("Workspace ID").fill(ws);
await page.getByLabel("Invite code").fill(code);
await page.getByRole("button", { name: "Sign in" }).click();
await page.getByRole("heading", { level: 1, name: "No solicitations yet" }).waitFor();
// Evidence goes in through the same route the pilot form posts to.
for (const ev of [
  { kind: "certification", title: "ITIL 4 Foundation certificate", holder: "Priya Ramanathan-Okafor, Help Desk Manager", body: "ITIL 4 Foundation certificate awarded to Priya Ramanathan-Okafor by PeopleCert. Certificate number GR-000-SYNTHETIC. Valid with no expiry stated.", valid_from_date: "2024-06-10", valid_to_date: null },
  { kind: "certification", title: "CompTIA Security+ (two administrators)", holder: "D. Halvorsen; M. Achterberg", body: "CompTIA Security+ certifications held by D. Halvorsen (expires 2027-09-30) and M. Achterberg (expired 2026-08-15, renewal not yet booked).", valid_from_date: "2024-09-30", valid_to_date: "2027-09-30" },
  { kind: "past_performance", title: "Service desk contract, Calloway County Schools", holder: null, body: "Operated a 12-seat service desk for Calloway County Schools from July 2022 to June 2025. Contract completed June 2025. Reference: Director of Technology.", valid_from_date: "2022-07-01", valid_to_date: "2025-06-30" },
]) { const r = await page.request.post(BASE + "/api/evidence", { data: ev }); console.log("evidence", ev.title, r.status()); }
const form = page.getByRole("form", { name: "Upload a solicitation" });
await form.getByLabel(/Title/).fill("Service Desk Support RFP (synthetic)");
await form.getByLabel(/Solicitation PDF/).setInputFiles({ name: "rfp.pdf", mimeType: "application/pdf", buffer: makePdf([p1, p2]) });
await form.getByRole("button", { name: "Upload" }).click();
await page.getByRole("heading", { level: 1, name: "Service Desk Support RFP (synthetic)" }).waitFor();
const runBtn = page.getByRole("button", { name: "Run the live analysis" });
console.log("live control enabled:", await runBtn.isEnabled());
if (!go) { await page.screenshot({ path: out + "/bp-before-live.png" }); console.log("Stopped before the paid step (no --go)."); await b.close(); process.exit(0); }
const t0 = Date.now();
await runBtn.click();
let job;
for (let i = 0; i < 60; i++) { await page.waitForTimeout(2000); const u = await get("/api/usage"); job = u.jobs?.[0]; if (job && !["queued", "running"].includes(job.status)) { console.log("job", job.status, job.mode, job.error ?? "", "after", Date.now() - t0, "ms"); console.log("calls", JSON.stringify(u.calls).slice(0, 700)); break; } }
await page.waitForTimeout(2500);
await page.screenshot({ path: out + "/bp-final-dossier.png" });
await page.screenshot({ path: out + "/bp-final-dossier-full.png", fullPage: true });
console.log("visible labels:", JSON.stringify((await page.locator("body").innerText()).match(/Recorded example[^.\n]*|Live analysis[^.\n]*|claude-[a-z0-9-]+|extract-v\d+|match-v\d+/g)?.slice(0, 8)));
await page.getByRole("navigation").getByRole("link", { name: "Usage", exact: true }).click();
await page.waitForTimeout(1500);
await page.screenshot({ path: out + "/bp-final-usage.png" });
await b.close();
