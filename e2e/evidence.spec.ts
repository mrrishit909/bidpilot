// Writes real screenshots of the built app into evidence/. Chromium only.
import { expect, test } from "@playwright/test";

test.skip(({ browserName }) => browserName !== "chromium", "screenshots are taken once");

for (const [w, h] of [[1440, 900], [1024, 768], [768, 1024], [390, 844]] as const) {
  test(`screenshots at ${w}x${h}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/");
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `evidence/landing-${w}x${h}.png` });
    if (w >= 1024) await page.getByRole("button", { name: "Show what Amendment 0002 changed" }).click();
    else await page.getByRole("radio", { name: "What changed" }).check();
    await page.screenshot({ path: `evidence/landing-diff-${w}x${h}.png`, fullPage: true });
    await page.goto("/dossier");
    await page.getByRole("button", { name: "Start the sample" }).click();
    await expect(page.getByRole("grid")).toBeVisible();
    if (w >= 1024) await expect(page.locator("aside.side mark")).toBeVisible();
    await page.waitForTimeout(700); // let the highlight sweep finish
    await page.screenshot({ path: `evidence/dossier-${w}x${h}.png` });
    if (w < 1024) {
      await page.locator('tr[data-id="R-12"] td').first().click();
      await expect(page.getByRole("dialog").locator("mark")).toBeVisible();
      await page.waitForTimeout(700); // let the sheet and highlight animations finish
      await page.screenshot({ path: `evidence/dossier-sheet-${w}x${h}.png` });
      await page.getByRole("button", { name: "Back to matrix" }).click();
    }
    if (w === 1440 || w === 390) {
      for (const p of ["evidence", "review", "export", "usage"]) {
        await page.goto(`/${p}`);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        if (p === "export") { await page.getByRole("button", { name: "Create export snapshot" }).click(); await expect(page.locator("[data-export]")).toHaveCount(1); }
        await page.screenshot({ path: `evidence/${p}-${w}x${h}.png` });
      }
      await page.getByRole("link", { name: "Export", exact: true }).click();
      await page.getByRole("link", { name: "Open printable brief" }).click();
      await expect(page.locator(".brief h1")).toBeVisible();
      await page.screenshot({ path: `evidence/brief-${w}x${h}.png`, fullPage: true });
      await page.goto("/no-such-page");
      await page.screenshot({ path: `evidence/404-${w}x${h}.png` });
    }
  });
}

// Operational states, each reached through the real code path, and the brief as Letter and A4 PDFs.
test("states and print", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/dossier");
  // Loading: the obligations request is held back.
  let release = () => {};
  await page.route("**/api/notices/*/versions/*/requirements", async (route) => { await new Promise<void>((r) => { release = r; }); await route.continue(); });
  await page.getByRole("button", { name: "Start the sample" }).click();
  await expect(page.getByText("Loading obligations")).toBeVisible();
  await page.screenshot({ path: "evidence/state-loading-1440x900.png" });
  release();
  await expect(page.getByRole("grid")).toBeVisible();
  await page.unroute("**/api/notices/*/versions/*/requirements");
  // Empty: no export has been made yet.
  await page.goto("/export");
  await expect(page.getByText("No exports yet.")).toBeVisible();
  await page.screenshot({ path: "evidence/state-empty-1440x900.png" });
  // Error with retry: the request fails at the network, then succeeds on Try again.
  await page.route("**/api/evidence", (route) => route.abort());
  await page.goto("/evidence");
  await expect(page.getByRole("heading", { name: "This did not load" })).toBeVisible();
  await page.screenshot({ path: "evidence/state-error-1440x900.png" });
  await page.unroute("**/api/evidence");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Marlow");
  // Pricing and sign-in, then the brief printed on both paper sizes.
  for (const p of ["pricing", "login"]) { await page.goto(`/${p}`); await expect(page.getByRole("heading", { level: 1 })).toBeVisible(); await page.screenshot({ path: `evidence/${p}-1440x900.png`, fullPage: true }); }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/pricing");
  await page.screenshot({ path: "evidence/pricing-390x844.png", fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/export");
  await page.getByRole("button", { name: "Create export snapshot" }).click();
  await page.getByRole("link", { name: "Open printable brief" }).click();
  await expect(page.locator(".brief h1")).toBeVisible();
  for (const format of ["Letter", "A4"] as const) await page.pdf({ path: `evidence/brief-${format.toLowerCase()}.pdf`, format, preferCSSPageSize: false });
});

// Reflow at 320 CSS px and at 200% zoom. Zoom is emulated the way a browser applies it: a 1440x900 window at 200% lays
// out as 720x450 CSS px at twice the pixel density. Neither may need horizontal scrolling.
for (const [name, width, height, scale] of [["reflow-320", 320, 640, 1], ["zoom-200", 720, 450, 2]] as const) {
  test(`${name}: landing and dossier need no horizontal scrolling`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale });
    const page = await ctx.newPage();
    await page.goto("/");
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `evidence/${name}-landing.png` });
    await page.goto("/dossier");
    await page.getByRole("button", { name: "Start the sample" }).click();
    await expect(page.getByRole("grid")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `evidence/${name}-dossier.png` });
    await page.locator('tr[data-id="R-12"] td').first().click();
    await expect(page.getByRole("dialog").locator("mark")).toBeVisible();
    await page.waitForTimeout(700);
    await page.screenshot({ path: `evidence/${name}-dossier-sheet.png` });
    await ctx.close();
  });
}

test("walkthrough screenshots", async ({ page }) => {
  for (const [w, h] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/walkthrough/");
    await page.getByRole("button", { name: "Show what Amendment 0002 changed" }).click();
    await page.screenshot({ path: `evidence/walkthrough-1-${w}x${h}.png` });
    await page.getByRole("button", { name: "3. Can we prove it?" }).click();
    await page.getByRole("button", { name: /^R-12/ }).click();
    await page.screenshot({ path: `evidence/walkthrough-3-${w}x${h}.png`, fullPage: true });
  }
});
