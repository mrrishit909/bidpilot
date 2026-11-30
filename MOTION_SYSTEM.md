# Motion system

This is a reading and review tool. Motion is used only where something on screen changes state and the change would otherwise be easy to miss. There is no intro animation, no scroll-driven effect, no parallax and no decorative motion, by decision: the buyer is checking a document against a deadline.

## Where motion explains a state change

| Where | What moves | Duration | What it tells the reader |
|---|---|---|---|
| Landing and viewer: amendment marks (`del`, `ins`) | Colour and background fade in when the diff control is switched on | 250 ms | These exact words changed; the text itself did not move or reflow |
| Source page: highlighted passage (`mark`) | Background sweeps from cobalt to the pale wash | 500 ms, ease-out | Where the eye should land on a full page after selecting a row |
| Source sheet on phone and tablet (`dialog`) | Rises 24 px (phone) or slides in 24 px from the right (tablet) while fading in | 220 ms, ease-out | A layer opened over the matrix; the matrix is still underneath |
| Loading text | Three dots step in | 1.2 s loop | Work is in progress; paired with `aria-busy` |

Every status change is also written to an `aria-live` region and, where an action was taken, shown in a visible status line next to the control. On the phone sheet that line is sticky at the bottom so the result of an action cannot scroll out of view.

## Reduced motion

Under `prefers-reduced-motion: reduce` every animation and transition is removed (`animation: none; transition: none` on all elements) and the loading dots are static. Nothing is conveyed by motion alone, so the full journey is unchanged: the marks appear at once, the highlight is simply there, the sheet opens without sliding. The walkthrough page follows the same rule. The axe scan in the e2e suite runs with reduced motion emulated.

## Scroll behaviour

Selecting a row scrolls the source page so the highlighted passage sits a third of the way down its box; arriving from a landing-page link scrolls the matrix to the row. These jumps are instant, not animated.

## Not built

Transitions between routes, animated data changes in the grid (a row's tag simply changes and is announced), and frame-rate measurement. With only four short CSS effects there was nothing to profile; no frame pacing was measured.
