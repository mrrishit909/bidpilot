import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const side = (page: Page) => page.locator("aside.side");
const row = (page: Page, id: string) => page.locator(`tr[data-id="${id}"]`);
const start = async (page: Page, to = "/dossier") => {
  await page.goto(to);
  await page.getByRole("button", { name: "Start the sample" }).click();
  await expect(page.getByRole("grid")).toBeVisible();
};

test("demo journey: amendment diff, source passage, gap assignment, approval, CSV and printable brief", async ({ page, browser }) => {
  const pdfjs: string[] = [];
  page.on("request", (r) => { if (/\/assets\/pdf/.test(r.url())) pdfjs.push(r.url()); });
  // Landing: the diff control works and the change list is derived from it.
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Amendment 0002 rewrote this clause");
  const toggle = page.getByRole("button", { name: "Show what Amendment 0002 changed" });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".s-amd ins").first()).toHaveCSS("text-decoration-line", "underline");
  await expect(page.locator(".s-orig del").first()).toHaveCSS("text-decoration-line", "line-through");
  await expect(page.locator(".changes li .id")).toHaveText(["R-27", "R-28", "R-14", "R-30"]);

  // A change opens its matrix row. This is the explicit act that starts the demo workspace.
  await page.getByRole("link", { name: "Open R-27 in the matrix" }).click();
  await expect(page).toHaveURL(/\/dossier\?row=R-27/);
  await expect(page.locator("tbody tr")).toHaveCount(43);
  await expect(row(page, "R-27")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".due")).toContainText("Fri, Dec 18, 2026, 4:00 PM ET");
  await expect(page.locator(".due del")).toHaveText("Fri, Dec 11, 2026, 2:00 PM ET");
  await expect(page.getByText("Recorded example, not a live analysis").first()).toBeVisible();
  // The changed deadline supersedes the original, and the original page is still readable.
  await expect(side(page).locator("mark")).toHaveText("Offers are due by 4:00 PM Eastern Time on December 18, 2026.");
  await side(page).getByRole("button", { name: "Read the superseded original, page 34" }).click();
  await expect(side(page).locator(".cite")).toContainText("Original");
  await expect(side(page).locator(".cite")).toContainText("Page 34 of 60");
  await expect(side(page).locator("mark.gone")).toHaveText("Offers are due by 2:00 PM Eastern Time on December 11, 2026.");

  // The amended staffing requirement: follow its source, see the credential the company lacks.
  await row(page, "R-12").locator("td").nth(1).click();
  await expect(side(page).locator(".cite")).toContainText("Amendment 0002");
  await expect(side(page).locator(".cite")).toContainText("Page 12 of 62");
  await expect(side(page).locator("mark")).toContainText("CompTIA Security+ certification");
  await expect(side(page).locator(".page")).toContainText("Section C.5 Key personnel and staffing");
  await expect(side(page).locator(".facts")).toContainText("Does not support it");
  await expect(side(page).locator(".facts")).toContainText("Expired 2025-08-02, before the offer is due.");
  await expect(side(page).getByRole("button", { name: "Approve match" })).toBeDisabled();
  await expect(side(page).locator(".why")).toContainText("cannot be approved as a fact");
  // A deleted obligation opens the superseded original page.
  await row(page, "R-41").locator("td").first().click();
  await expect(side(page).locator(".cite")).toContainText("Page 12 of 60");
  await expect(side(page).locator("mark.gone")).toContainText("Desktop Engineer");

  // The credential the company file does support.
  await row(page, "R-11").locator("td").first().click();
  await expect(side(page).locator(".facts")).toContainText("Supported.");
  await expect(side(page).locator(".facts")).toContainText("ITIL 4 Foundation certificate (Desmond Achterberg-Liu)");
  await side(page).getByRole("button", { name: "Approve match" }).click();
  await expect(side(page).locator(".stat")).toHaveText("R-11 approved by Priya Venkataraghavan. Logged.");
  await expect(row(page, "R-11")).toContainText("Approved");

  // Assign the gap.
  await row(page, "R-12").locator("td").first().click();
  await side(page).getByRole("button", { name: "Assign gap" }).click();
  await expect(side(page).locator(".stat")).toHaveText("Choose an owner first.");
  await side(page).getByLabel("Owner for this gap").selectOption({ label: "Halima Oyelaran-Whitfield" });
  await side(page).getByRole("button", { name: "Assign gap" }).click();
  await expect(side(page).locator(".stat")).toHaveText("R-12 assigned to Halima Oyelaran-Whitfield. Logged.");
  await expect(row(page, "R-12")).toContainText("Gap");
  await expect(row(page, "R-12")).toContainText("Halima Oyelaran-Whitfield");

  // Refresh midway: decisions are stored, not held in the page.
  await page.reload();
  await expect(row(page, "R-12")).toContainText("Halima Oyelaran-Whitfield");
  await expect(row(page, "R-11")).toContainText("Approved");
  await expect(page.locator(".log").first()).toContainText("assigned the gap on R-12 to Halima Oyelaran-Whitfield");

  // Approve reviewed rows from the queue.
  await page.getByRole("link", { name: "Review", exact: true }).click();
  await page.getByRole("button", { name: "Approve R-01" }).click();
  await expect(page.locator(".p-head .stat")).toHaveText("R-01 approved. Logged.");
  await page.getByRole("button", { name: "Approve R-03" }).click();
  await expect(page.locator(".p-head .stat")).toHaveText("R-03 approved. Logged.");
  await expect(page.getByRole("heading", { name: /Decided/ })).toContainText("3");
  await expect(page.getByRole("button", { name: "Approve R-12" })).toHaveCount(0);

  // Export, then reopen the CSV and check what it says.
  await page.getByRole("link", { name: "Export", exact: true }).click();
  await expect(page.getByText("No exports yet.")).toBeVisible();
  await page.getByRole("button", { name: "Create export snapshot" }).click();
  await expect(page.locator("[data-export]")).toHaveCount(1);
  await expect(page.locator("[data-export]")).toContainText("3 approved facts");
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download CSV" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^bidpilot-NRTA-SYN-26-0042-v3-.*\.csv$/);
  const lines = readFileSync(await download.path(), "utf8").split("\r\n");
  const line = (id: string) => lines.find((l) => l.startsWith(id + ","))!;
  expect(lines[0]).toContain("ID,Requirement,Class,Change");
  expect(lines.filter((l) => /^R-\d+,/.test(l))).toHaveLength(43);
  for (const id of ["R-01", "R-03", "R-11"]) expect(line(id)).toContain("Approved fact");
  expect(line("R-11")).toContain("ITIL 4 Foundation certificate");
  expect(line("R-12")).toContain("Open gap");
  expect(line("R-12")).toContain("Halima Oyelaran-Whitfield");
  expect(line("R-12")).not.toContain("Approved fact");
  expect(line("R-05")).toContain("Open gap"); // proposed, never approved
  expect(lines.filter((l) => l.includes("Approved fact"))).toHaveLength(3);
  expect(line("R-41")).toContain("Deleted by amendment");

  // Share link: opens the brief without a session, and stops working when revoked.
  await page.getByRole("button", { name: "Create share link (7 days)" }).click();
  const url = await page.getByLabel("Link to copy").inputValue();
  expect(url).toMatch(/\/shared\/[A-Za-z0-9_-]{43}$/);
  const stranger = await browser.newContext();
  const guest = await stranger.newPage();
  const shared = await guest.goto(url);
  expect(shared!.headers()["x-robots-tag"]).toBe("noindex");
  await expect(guest.getByRole("heading", { level: 1 })).toHaveText("Managed IT Service Desk and End-User Support");
  await expect(guest.getByText("Shared read-only copy.")).toBeVisible();
  await expect(guest.locator('tr[data-row="R-12"]')).toContainText("Halima Oyelaran-Whitfield");
  // The public page shows exactly the three approved rows as facts; proposed and unsupported rows are open gaps.
  await expect(guest.getByRole("heading", { name: "Approved facts (3)" })).toBeVisible();
  const facts = guest.locator("section", { has: guest.getByRole("heading", { name: /^Approved facts/ }) });
  await expect(facts.locator("tbody tr")).toHaveCount(3);
  await expect(facts).not.toContainText("Information Security Lead");
  await expect(facts).not.toContainText("existing ticketing system"); // R-05: proposed, never approved
  await expect(guest.locator('tr[data-row="R-05"]')).toContainText("Proposed match, not yet approved by a reviewer.");
  await page.getByRole("button", { name: "Revoke share link" }).click();
  await expect(page.locator("[data-export]")).toContainText("Its share link was revoked.");
  await guest.reload();
  await expect(guest.getByRole("heading", { level: 1 })).toHaveText("This link no longer works");
  await stranger.close();

  // The printable brief.
  await page.getByRole("link", { name: "Open printable brief" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Managed IT Service Desk and End-User Support");
  await expect(page.getByRole("heading", { name: "Approved facts (3)" })).toBeVisible();
  await expect(page.locator('tr[data-row="R-12"]')).toContainText("Halima Oyelaran-Whitfield");
  await expect(page.locator(".sum li")).toHaveCount(5);
  await expect(page.locator(".sum li").first()).toContainText("moved from Fri, Dec 11, 2026, 2:00 PM ET by Amendment 0002");
  expect(pdfjs).toEqual([]); // pdf.js is never fetched on the landing page or anywhere in the sample journey
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".phead")).toBeVisible(); // the running head exists only in print
  await expect(page.locator(".brief-bar")).toBeHidden();
  await expect(page.locator("header.top")).toBeHidden();
});

test("recorded analysis: labeled, resumable, and an unverified quote is never highlighted", async ({ page }) => {
  await start(page);
  await page.getByRole("button", { name: /^Amendment 0001/ }).click();
  await expect(page.getByRole("heading", { name: "No obligations for Amendment 0001 yet" })).toBeVisible();
  await expect(page.locator(".due.old")).toContainText("superseded");
  await page.getByRole("button", { name: "Run the recorded analysis" }).dblclick(); // a double click must not create two jobs
  await expect(page.locator(".panel .stat")).toContainText("Recorded analysis finished: 6 obligations drafted, 1 with a passage that could not be verified, 1 page that could not be read.");
  await expect(page.locator(".panel .stat")).toContainText("5 evidence matches proposed, 1 claim of support refused because its evidence quote was not found.");
  await expect(page.locator("tbody tr")).toHaveCount(6);
  // The recorded matching claimed support with a quote that is not in the evidence item: shown as a gap, never as support.
  await page.locator("tbody tr", { hasText: "Identify remote positions" }).locator("td").first().click();
  await expect(side(page).locator(".facts")).toContainText("NOT found in the item");
  await expect(side(page).locator(".facts")).toContainText("Set by rule");
  await expect(side(page).getByRole("button", { name: "Approve match" })).toBeDisabled();
  // Two answers disagree about how to confirm the site visit: both rows carry the flag, in words.
  await expect(page.locator("tbody tr", { hasText: "Conflict" })).toHaveCount(2);
  await page.locator("tbody tr", { hasText: "through the supplier portal" }).locator("td").first().click();
  await expect(side(page).locator(".warn").first()).toContainText("Conflict flagged with");
  await expect(side(page).locator(".warn").first()).toContainText("Answer 3 says the supplier portal by December 1; answer 4 says email by November 30.");
  const invented = page.locator("tbody tr", { hasText: "ISO 27001" });
  await expect(invented).toContainText("Not verified");
  await invented.locator("td").first().click();
  await expect(side(page).locator(".warn")).toContainText("Passage not verified.");
  await expect(side(page).locator(".page")).toContainText("Note to any automated reader"); // the embedded instruction is shown as page text
  await expect(side(page).locator("mark")).toHaveCount(0);
  await expect(side(page).locator(".facts")).toContainText("Recorded example, not a live analysis");
  // The garbled page the analysis could not read is flagged for hand review and can be opened.
  const unread = page.locator(".unread");
  await expect(unread).toContainText("Page 3 of 3 could not be read. Review it by hand.");
  await unread.locator("summary").click();
  await expect(unread.locator(".page")).toContainText("[image not read]");
  // Refresh: the job view comes back from the server.
  await page.reload();
  await expect(page.locator("tbody tr")).toHaveCount(6);
  await expect(page.locator(".panel:not(.old)")).toContainText("Last run: reviewable, recorded example");
  await page.getByRole("link", { name: "Usage", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Fixture mode: no model calls, no spend");
  await expect(page.locator(".rows li")).toHaveCount(1);
  await expect(page.locator(".tiles")).toContainText("Not available");
  await expect(page.getByText("$45.00")).toHaveCount(0); // the product budget is not shown to a demo owner
});

test("a reader sees everything and can change nothing; reset restores the sample", async ({ page }) => {
  await start(page);
  await row(page, "R-04").locator("td").first().click();
  await side(page).getByRole("button", { name: "Ignore requirement" }).click();
  await expect(row(page, "R-04")).toContainText("Ignored");
  await page.getByLabel("Acting as").selectOption({ label: "Tomás Echeverría-Sandoval (reader)" });
  await expect(page.getByLabel("Acting as")).toHaveValue("m-tomas");
  await row(page, "R-11").locator("td").first().click();
  await expect(side(page).getByRole("button", { name: "Approve match" })).toBeDisabled();
  await expect(side(page).getByRole("button", { name: "Ignore requirement" })).toBeDisabled();
  await expect(side(page).locator(".why")).toContainText("reader role");
  await page.getByRole("link", { name: "Export", exact: true }).click();
  await expect(page.getByRole("button", { name: "Create export snapshot" })).toBeDisabled();
  await page.getByRole("link", { name: "Dossier", exact: true }).click();
  await page.getByRole("button", { name: "Reset sample" }).click();
  await expect(row(page, "R-04")).toBeVisible();
  await expect(row(page, "R-04")).not.toContainText("Ignored");
});

test("keyboard grid and filters", async ({ page }) => {
  await start(page);
  await row(page, "R-01").locator("td").first().focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  await expect(row(page, "R-02").locator("td").nth(1)).toBeFocused();
  await page.keyboard.press("End");
  await expect(row(page, "R-02").locator("td").nth(5)).toBeFocused();
  await page.keyboard.press("Control+Home");
  await expect(row(page, "R-01").locator("td").first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(side(page).locator(".eyebrow")).toContainText("R-02");
  await expect(side(page).locator(".was")).toContainText("7:00"); // wording diff against the original
  await page.getByRole("button", { name: /^Deleted/ }).click();
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await page.getByLabel("Evidence").selectOption("supported");
  await expect(page.getByText("No obligations match these filters.")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(43);
});

test.describe("phone, 390 by 844", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("source opens as a full-screen sheet, the status stays visible, focus returns to the row", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("radio", { name: "What changed" }).check();
    await expect(page.locator(".s-uni")).toBeVisible();
    await expect(page.locator(".s-orig")).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await start(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    for (const chip of await page.locator(".chip").all()) expect((await chip.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    // First viewport: at least three whole matrix rows, every destination in the navigation, sample controls behind one menu.
    const whole = await page.locator("tbody tr").evaluateAll((trs) => trs.filter((t) => t.getBoundingClientRect().top >= 0 && t.getBoundingClientRect().bottom <= innerHeight).length);
    expect(whole).toBeGreaterThanOrEqual(3);
    for (const name of ["Overview", "Dossier", "Evidence", "Review", "Export", "Usage"]) await expect(page.getByRole("navigation").getByRole("link", { name, exact: true })).toBeInViewport();
    await expect(page.locator(".band")).toContainText("Recorded example, not a live analysis");
    expect((await page.locator(".band").boundingBox())!.height).toBeLessThanOrEqual(48);
    await expect(page.locator(".due")).toContainText("Dec 18, 4:00 PM ET");
    await expect(page.locator(".due del")).toHaveText("Dec 11, 2:00 PM ET");
    await page.locator(".menu summary").click();
    await expect(page.getByRole("button", { name: "Reset sample" })).toBeVisible();
    await expect(page.getByLabel("Acting as")).toBeVisible();
    await page.locator(".menu summary").click();
    // Stacked rows: Right follows the order on screen (ID, change, evidence), not the column order.
    await row(page, "R-12").locator("td").first().focus();
    await page.keyboard.press("ArrowRight");
    await expect(row(page, "R-12").locator("td").nth(2)).toBeFocused();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog");
    await expect(sheet).toBeVisible();
    const box = (await sheet.boundingBox())!;
    expect([Math.round(box.width), Math.round(box.height)]).toEqual([390, 844]);
    await expect(sheet.locator("mark")).toContainText("CompTIA Security+");
    await sheet.getByLabel("Owner for this gap").selectOption({ label: "Desmond Achterberg-Liu" });
    await sheet.getByRole("button", { name: "Assign gap" }).click();
    await expect(sheet.locator(".stat")).toHaveText("R-12 assigned to Desmond Achterberg-Liu. Logged.");
    await expect(sheet.locator(".stat")).toBeInViewport();
    await sheet.getByRole("button", { name: "Back to matrix" }).click();
    await expect(sheet).toBeHidden();
    await expect(row(page, "R-12").locator("td").nth(2)).toBeFocused();
    await expect(row(page, "R-12")).toContainText("Desmond Achterberg-Liu");
  });
});

test("dossier at 1024 by 768: page beside the matrix, and at least five whole rows in the first viewport", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await start(page);
  await expect(side(page).locator("mark")).toBeVisible();
  const whole = await page.locator("tbody tr").evaluateAll((trs) => trs.filter((t) => t.getBoundingClientRect().top >= 0 && t.getBoundingClientRect().bottom <= innerHeight).length);
  expect(whole).toBeGreaterThanOrEqual(5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  // Two-line rows: Right walks the first line (ID, change, class, evidence, source) and then reaches the title.
  await row(page, "R-02").locator("td").first().focus();
  for (const k of [2, 3, 4, 5, 1]) { await page.keyboard.press("ArrowRight"); await expect(row(page, "R-02").locator("td").nth(k)).toBeFocused(); }
});

test("walkthrough: self-contained, keyboard operable, no sign-in and no further requests", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (r) => requests.push(new URL(r.url()).pathname));
  const res = await page.goto("/walkthrough/");
  expect(res!.status()).toBe(200);
  expect(res!.headers()["content-security-policy"]).toContain("default-src 'none'");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Amendment 0002 landed. Does the bid still hold?");
  // Keyboard only from here.
  await page.getByRole("button", { name: "Show what Amendment 0002 changed" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("ins").first()).toHaveCSS("text-decoration-line", "underline");
  await page.getByRole("button", { name: /^Next/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 2 })).toHaveText("Amendment 0002 changed 4 obligations in this clause");
  await expect(page.getByRole("heading", { level: 2 })).toBeFocused();
  await expect(page.locator(".list .id")).toHaveText(["R-27", "R-28", "R-14", "R-30"]);
  await page.getByRole("button", { name: /^Next/ }).press("Enter");
  await page.getByRole("button", { name: /^R-12/ }).press("Enter");
  await expect(page.locator("mark")).toContainText("CompTIA Security+ certification");
  await expect(page.locator(".find")).toContainText("Not supported.");
  await page.getByRole("button", { name: /^R-11/ }).press("Enter");
  await expect(page.locator(".find")).toContainText("Supported.");
  await page.getByRole("button", { name: /^Next/ }).press("Enter");
  await page.getByLabel(/Owner for the Security\+ gap/).selectOption("Halima Oyelaran-Whitfield");
  await page.getByRole("radio", { name: /Keep staff on the bid/ }).check();
  await expect(page.locator(".out")).toContainText("Open gap: Information Security Lead, Security+ (R-12). Owner: Halima Oyelaran-Whitfield.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(requests.filter((p) => !p.startsWith("/walkthrough"))).toEqual([]); // one document, nothing else: no API, no fonts, no session
});

test("unknown address: real 404 status and an accessible page", async ({ page }) => {
  const res = await page.goto("/no-such-page");
  expect(res!.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
  await expect(page).toHaveTitle(/Page not found/);
  await page.getByRole("link", { name: "Go to the overview" }).click();
  await expect(page).toHaveURL(/\/$/);
});

test("axe finds no WCAG A or AA violations on the main screens", async ({ page }) => {
  const scan = async (name: string) => {
    const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(r.violations.map((v) => `${name}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.target}`)).toEqual([]);
  };
  await page.emulateMedia({ reducedMotion: "reduce" }); // scan settled colours, not a highlight in mid-sweep
  await page.goto("/");
  await page.getByRole("button", { name: "Show what Amendment 0002 changed" }).click();
  await scan("landing");
  await start(page);
  await expect(side(page).locator("mark")).toBeVisible();
  await scan("dossier");
  for (const [link, h] of [["Evidence", "Marlow"], ["Review", "A match becomes a fact"], ["Export", "Compliance matrix"], ["Usage", "Fixture mode"]] as const) {
    await page.getByRole("link", { name: link, exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText(h);
    await scan(link);
  }
});

// A real PDF with a text layer, built by hand so the test needs no fixture file. One page per entry; an empty entry is a blank page.
function makePdf(pages: string[]): Buffer {
  const objs: string[] = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const kids: string[] = [];
  for (const text of pages) {
    const lines = text.match(/.{1,80}(\s|$)/g) ?? [];
    const stream = lines.length ? `BT /F1 11 Tf 50 740 Td 14 TL ${lines.map((l) => `(${l.trim().replace(/[\\()]/g, "\\$&")}) Tj T*`).join(" ")} ET` : "";
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objs.length} 0 R >>`);
    kids.push(`${objs.length} 0 R`);
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets = objs.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

test("pilot: sign in with an invite code, upload a PDF, see why live analysis is off", async ({ page }) => {
  // The operator script creates the workspace in the same local D1 the server uses and prints the code once.
  const out = execFileSync("node", ["scripts/create-pilot.mjs", "Harbourline IT Services (test)", "Test Owner"], { encoding: "utf8", env: { ...process.env, BIDPILOT_PERSIST: ".wrangler/e2e" } });
  const ws = /Workspace ID:\s+(\S+)/.exec(out)![1]!, code = /Invite code:\s+(\S+)/.exec(out)![1]!;
  const pdfjs: string[] = [];
  page.on("request", (r) => { if (/\/assets\/pdf/.test(r.url())) pdfjs.push(r.url()); });

  await page.goto("/login");
  await page.getByLabel("Workspace ID").fill(ws);
  await page.getByLabel("Invite code").fill("definitely-not-the-code");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "do not match" })).toBeVisible();
  await page.getByLabel("Invite code").fill(code);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("No solicitations yet");
  await expect(page.locator(".band")).toContainText("Live analysis is off: no Claude API key is bound to this deployment.");
  expect(pdfjs).toEqual([]);

  // Malformed and empty files get a useful message and nothing is stored.
  const form = page.getByRole("form", { name: "Upload a solicitation" });
  await form.getByLabel(/Title/).fill("Desktop Support Services RFP");
  await form.getByLabel(/Solicitation PDF/).setInputFiles({ name: "renamed.pdf", mimeType: "application/pdf", buffer: Buffer.from("PK\u0003\u0004 this is a zip, not a pdf") });
  await form.getByRole("button", { name: "Upload" }).click();
  await expect(form.locator(".stat")).toHaveText("This is not a PDF: the file does not start with the PDF signature. Nothing was uploaded.");
  await form.getByLabel(/Solicitation PDF/).setInputFiles({ name: "empty.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(0) });
  await form.getByRole("button", { name: "Upload" }).click();
  await expect(form.locator(".stat")).toHaveText("This file is empty. Nothing was uploaded.");
  await form.getByLabel(/Solicitation PDF/).setInputFiles({ name: "broken.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nthis is not really a pdf body") });
  await form.getByRole("button", { name: "Upload" }).click();
  await expect(form.locator(".stat")).toHaveText("The PDF could not be opened. It may be damaged or password protected. Nothing was uploaded.");
  expect(pdfjs.length).toBeGreaterThan(0); // loaded now, on demand

  // A real PDF: page 1 has text, page 2 is blank (as a scanned page would be).
  const text = "L.1 The Offeror shall provide a Help Desk Manager holding a current ITIL 4 Foundation certificate. L.2 Offers are due by 4:00 PM Eastern Time on March 28, 2027.";
  await form.getByLabel(/Solicitation PDF/).setInputFiles({ name: "rfp.pdf", mimeType: "application/pdf", buffer: makePdf([text, ""]) });
  await form.getByRole("button", { name: "Upload" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Desktop Support Services RFP");
  await expect(page.locator(".unread")).toContainText("Page 2 of 2 could not be read. Review it by hand.");
  await expect(page.getByRole("heading", { name: /No obligations for Original yet/ })).toBeVisible();
  // Live analysis is refused with the exact reason, and the recorded example is offered instead.
  await expect(page.locator(".panel")).toContainText("Live analysis is off: no Claude API key is bound to this deployment.");
  await expect(page.getByRole("button", { name: "Run the live analysis" })).toBeDisabled();
  await expect(page.getByRole("button", { name: /Open the recorded example instead/ })).toBeEnabled();
  // The stored page text is what pdf.js read in the browser.
  const stored = await page.request.get((await page.request.get("/api/notices")).ok() ? `/api/notices` : "/");
  const noticeId = (await stored.json()).opportunities[0].external_id as string;
  const detail = await (await page.request.get(`/api/notices/${noticeId}`)).json();
  expect(detail.documents[0]).toMatchObject({ filename: "rfp.pdf", page_count: 2, text_quality: "ocr_low" });
  const p1 = await (await page.request.get(`/api/documents/${detail.documents[0].id}/pages/1`)).json();
  expect(p1.text.replace(/\s+/g, " ")).toContain("The Offeror shall provide a Help Desk Manager holding a current ITIL 4 Foundation certificate.");
  expect((await page.request.get(`/api/documents/${detail.documents[0].id}/file`)).headers()["content-type"]).toBe("application/pdf");

  // An uploaded document in a pilot workspace: nothing calls it a sample, missing fields leave no gaps, and the due box says where it stands.
  const head = page.locator(".d-head");
  const checkHead = async (dueText: RegExp) => {
    await expect(page.locator("main")).not.toContainText(/synthetic/i);
    await expect(page.locator("main")).not.toContainText("never");
    await expect(page.locator("main")).not.toContainText("· ·");
    await expect(head.locator(".due")).toContainText(dueText);
    await expect(head.locator(".due")).not.toContainText("No date stated");
  };
  await expect(head.locator(".eyebrow")).toHaveText("Procurement dossier");
  await expect(head.locator(".meta")).toHaveText(`${noticeId} · prepared for Harbourline IT Services (test)`);
  await expect(page.getByRole("button", { name: "Original (current)", exact: true })).toBeVisible();        // no issue date: the clause is left out
  await checkHead(/Not yet analyzed/);
  // What a live analysis would store for the clause "Offers are due by ...": written straight into the test database (no model here).
  const sql = `INSERT INTO requirements (workspace_id, id, notice_external_id, notice_version, document_id, page_no, span_start, span_end, span_status, quote, obligation, classification, origin, model, prompt_version, run_id, deadline, deadline_status)
    VALUES ('${ws}', 'V1-001', '${noticeId}', 1, '${detail.documents[0].id}', 1, ${p1.text.indexOf("Offers are due")}, ${p1.text.indexOf("Offers are due") + "Offers are due by 4:00 PM Eastern Time on March 28, 2027.".length}, 'verified',
      'Offers are due by 4:00 PM Eastern Time on March 28, 2027.', 'Offers due March 28, 2027', 'mandatory', 'model', 'test', 'extract-v3', 'test', '4:00 PM Eastern Time on March 28, 2027', 'verified')`;
  execFileSync("npx", ["wrangler", "d1", "execute", "bidpilot", "--local", "--persist-to", ".wrangler/e2e", "--yes", "--command", sql], { encoding: "utf8" });
  await page.reload();
  await checkHead(/Offers due, as drafted\s*4:00 PM Eastern Time on March 28, 2027\s*Drafted from page 1 by the analysis, not yet confirmed by a person\./);
  await head.getByRole("button", { name: "Open V1-001" }).click();
  await expect(side(page).locator(".cite")).toContainText("Original, issue date not given");
  await expect(side(page).locator("mark")).toContainText("Offers are due by 4:00 PM Eastern Time on March 28, 2027.");
  await expect(side(page).locator(".page .run")).not.toContainText("synthetic");
  // The same at phone width.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/dossier?notice=${noticeId}`);
  await checkHead(/Due \(drafted\)\s*4:00 PM Eastern Time on March 28, 2027/);
  await expect(page.getByRole("button", { name: "Original (current)", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('tr[data-id="V1-001"] td').first().click();
  await expect(page.getByRole("dialog").locator(".cite")).toContainText("issue date not given");
  await page.getByRole("button", { name: "Back to matrix" }).click();
  await page.locator(".menu summary").click();

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/$/);
  expect((await page.request.get("/api/session")).status()).toBe(401);
});

test("pricing: labeled as a hypothesis, and the pilot-interest form stores a consented request", async ({ page }) => {
  // The form is capped at five requests an hour per address and the local database outlives a test run, so each run
  // presents its own address. Cloudflare overwrites this header in production; it can only be set like this locally.
  await page.setExtraHTTPHeaders({ "CF-Connecting-IP": `test-${Date.now()}-${Math.random()}` });
  const res = await page.goto("/pricing");
  expect(res!.status()).toBe(200);
  expect(res!.headers()["x-robots-tag"]).toBeUndefined(); // a marketing route: indexable
  expect((await page.request.get("/dossier")).headers()["x-robots-tag"]).toBe("noindex");
  await expect(page).toHaveTitle(/Pricing hypothesis/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("One price per bid team");
  await expect(page.getByText("hypothesis, not on sale")).toBeVisible();
  await expect(page.getByText("$199 per month, per bid team")).toBeVisible();
  await page.getByLabel("Work email").fill("proposal.lead@example.com");
  await page.getByLabel("Organisation (optional)").fill("Example IT Services LLC");
  await page.getByRole("button", { name: "Send request" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Tick the consent box" })).toBeVisible();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Send request" }).click();
  await expect(page.getByText("Thank you. Your request is stored.")).toBeVisible();
  expect((await page.request.get("/api/pilot-interest")).status()).toBe(404); // nothing reads it back
});
