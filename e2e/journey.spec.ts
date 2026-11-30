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

test("demo journey: amendment diff, source passage, gap assignment, approval, CSV and printable brief", async ({ page }) => {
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

  // The printable brief.
  await page.getByRole("link", { name: "Open printable brief" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Managed IT Service Desk and End-User Support");
  await expect(page.getByRole("heading", { name: "Approved facts (3)" })).toBeVisible();
  await expect(page.locator('tr[data-row="R-12"]')).toContainText("Halima Oyelaran-Whitfield");
  await expect(page.locator(".sum li")).toHaveCount(5);
  await expect(page.locator(".sum li").first()).toContainText("moved from Fri, Dec 11, 2026, 2:00 PM ET by Amendment 0002");
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".brief-bar")).toBeHidden();
  await expect(page.locator("header.top")).toBeHidden();
});

test("recorded analysis: labeled, resumable, and an unverified quote is never highlighted", async ({ page }) => {
  await start(page);
  await page.getByRole("button", { name: /^Amendment 0001/ }).click();
  await expect(page.getByRole("heading", { name: "No obligations for Amendment 0001 yet" })).toBeVisible();
  await expect(page.locator(".due.old")).toContainText("superseded");
  await page.getByRole("button", { name: "Run the recorded analysis" }).dblclick(); // a double click must not create two jobs
  await expect(page.locator(".panel .stat")).toContainText("Recorded analysis finished: 5 obligations drafted, 1 with a passage that could not be verified, 1 page that could not be read.");
  await expect(page.locator("tbody tr")).toHaveCount(5);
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
  await expect(page.locator("tbody tr")).toHaveCount(5);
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
