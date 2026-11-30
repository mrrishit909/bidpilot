# Lighthouse: landing page

**Lab, emulated.** One run on a developer laptop against the local production build. Not a real-user measurement, not a real phone, not the deployed site (nothing is deployed yet).

- Date: 2026-11-29
- Route: `/` (the public entry route; it needs no session and makes no API call)
- Build: `npm run preview` (Vite production build served by the Worker under `wrangler dev`, local D1) on `http://localhost:8787`
- Tool: Lighthouse 13.6.0, headless Chrome for Testing 159 (the Chromium that Playwright installs)
- Profile: Lighthouse mobile defaults. Simulated throttling: 150 ms RTT, 1.6 Mbps down, 4x CPU slowdown. Emulated phone screen.

Command:

```
CHROME_PATH="<Playwright Chromium binary>" npx --yes lighthouse http://localhost:8787/ \
  --form-factor=mobile --screenEmulation.mobile --only-categories=performance,accessibility \
  --chrome-flags="--headless=new" --output=json --output-path=lh.json --quiet
```

| Measure | Result | Target | Met |
|---|---:|---:|---|
| Performance score | 100 | 90 or more | yes |
| Accessibility score | 100 | 95 or more | yes |
| Largest Contentful Paint | 0.8 s | 2.5 s or less | yes |
| Cumulative Layout Shift | 0.041 | 0.1 or less | yes |
| First Contentful Paint | 0.8 s | | |
| Total Blocking Time | 10 ms | | |

All four targets were met on the first run, so nothing was changed and there is no before and after to report.

**Second run, same command, on the final build of round 4 (2026-11-29, after the 1024 layout, reflow and pipeline changes):** performance 100, accessibility 100, LCP 0.8 s, CLS 0.041, FCP 0.8 s, TBT 10 ms. Unchanged.

What Lighthouse still flagged (none fails a target):

- About 54 KiB of JavaScript unused on this route: the workspace screens ship in the same bundle as the landing page. Splitting them by route would remove it.
- The stylesheet is render-blocking (estimated 150 ms).
- The back/forward cache was not used for the page.

Not measured: the dossier route under Lighthouse (it needs a session), any deployed URL, any real device. The layout shift that exists comes from the web fonts swapping in.

## Reflow and zoom

Checked in Chromium by the Playwright spec `e2e/evidence.spec.ts`, which fails if the page is wider than the viewport:

| Check | How | Landing | Dossier | Screenshots |
|---|---|---|---|---|
| 320 CSS px reflow | 320x640 viewport | no horizontal scrolling | no horizontal scrolling | `reflow-320-landing.png`, `reflow-320-dossier.png`, `reflow-320-dossier-sheet.png` |
| 200% zoom | Emulated: a 1440x900 window at 200% lays out as 720x450 CSS px at twice the pixel density | no horizontal scrolling | no horizontal scrolling | `zoom-200-landing.png`, `zoom-200-dossier.png`, `zoom-200-dossier-sheet.png` |

Two defects were found and fixed while doing this: at 320 px the sample menu's hidden controls and the hidden date text inside the version row widened the page by 60 px, and the navigation scrolled sideways instead of wrapping. Browser zoom was emulated, not driven through the browser's own zoom control, and WebKit was not checked for these two cases.
