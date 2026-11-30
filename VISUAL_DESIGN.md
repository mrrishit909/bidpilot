# Visual design

Direction: a working procurement dossier. Document sheets on cool paper, a ledger grid, ink and cobalt. Approved in `design/bidpilot/brief.md` (direction A, "Two sheets" and "Matrix beside page"), with the contact-sheet revisions applied: cool paper white instead of cream, the detected changes in place of a feature row, the source page standing beside the matrix from 1024 px.

## Colour tokens (`src/styles.css`)

| Token | Value | Role |
|---|---|---|
| `--ink` | `#14213A` | Text, rules of record, the sample bar |
| `--paper` | `#F4F6FA` | Page ground, cool white |
| `--sheet` | `#FFFFFF` | Document sheets, inputs, cards |
| `--cobalt` | `#1F45C4` | Actions, selection, additions, amendment marks |
| `--wash` | `#E6ECFB` | Highlighted passage, selected row, inserted words |
| `--slate` | `#4A566E` | Secondary text |
| `--oxide` | `#9A3412` | Gaps, deletions, superseded text, errors |
| `--rule` | `#C5CCDA` | Hairlines, never text |

Contrast was measured in the brief for these pairs on the original paper (ink 15.4:1, cobalt 7.4:1, slate 7.1:1, oxide 7.0:1); on the cooler paper used here axe reports no contrast failure on the six main screens. Colour never carries meaning alone: every status tag has a word, deletions are struck through, additions are underlined.

## Type

| Role | Face | Sizes (px/line) |
|---|---|---|
| Document titles, headings, quoted passages, due dates | Spectral 400 and 600 | 30/36 to 44/48 display, 26/32, 22/28, 18/28 and 16/26 passages |
| Everything operational: grid, labels, controls, notes | Source Sans 3 400, 600, 700 | 17/24 body, 15/20 grid, 13/20 labels |
| Scanned or uploaded raw text | Courier New | 14/24 |

The rule: if the words came from a document, they are set in the serif; if they are the tool talking, the sans. Labels are uppercase 13 px with 0.06em tracking. Numbers in the grid are tabular.

## Layout

- 4 px unit, 24 px body baseline, 1360 px maximum width, 16 px margins on phones and 32 px from 768.
- Reading widths: passages 62ch, lede 46ch.
- No sidebar, no cards-in-a-grid dashboard, no imagery. The only pictures are document sheets, which reflow.

Three deliberate compositions for the dossier, not one layout squeezed:

| Width | Composition |
|---|---|
| 390 (and 320) | One-line sample bar with a menu, title, one-line due box, one scrollable row holding versions and filters, three-line stacked rows. The source opens as a full-screen sheet and focus returns to the row |
| 768 | Full header, stacked rows, the source as a 540 px drawer |
| 1024 to 1279 | Matrix beside a standing page. Compact header and two-line rows so at least five rows show at 1024x768 |
| 1280 and up | A six-column grid with a sticky header beside the standing page |

The landing page puts the statement in the left third and the clause as two sheets in the right two thirds from 1024, the amended sheet stepped down 32 px; on a phone it is one sheet with a three-way control.

## Components

Sheets: white, hairline border, a soft shadow under the bottom edge. Buttons: square-cornered, 2 px cobalt border, 44 px tall; pressed toggles turn ink with a check mark; disabled ones are dashed and always sit next to a sentence saying why. Tags: 13 px, bordered, with a word. Focus: 3 px cobalt outline, 2 px offset; grid cells use an inset outline.

## Print

The bid brief prints on Letter and A4 with a running head on every page, column headings repeated when a table breaks, and each row's source under it. Checked as PDFs: `evidence/brief-letter.pdf`, `evidence/brief-a4.pdf`.

## Evidence

Screenshots of the local production build at 1440, 1024, 768 and 390 are in `evidence/`, written by `e2e/evidence.spec.ts`. They are emulated viewports in Chromium, not devices.
