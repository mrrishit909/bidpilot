// Landing: clause L.3 in two versions, a control that marks every changed word, and the changes the diff found.
import { Fragment, useMemo, useState, type MouseEvent } from "react";
import { clause_sample as sample } from "../fixtures/synthetic-case.json";
import { fmtDate } from "./api";
import { detectChanges, diffWords, runs, type Op } from "./diff";
import { Link, navigate, useApp } from "./main";

type Mode = "orig" | "amd" | "diff";

function Words({ ops }: { ops: Op[] }) {
  return <>{ops.map(([op, t], i) => (
    <span key={i}>{i > 0 && " "}{op === 0 ? t : op < 0 ? <del>{t}</del> : <ins>{t}</ins>}</span>
  ))}</>;
}

export function Landing() {
  const { session, start, say } = useApp();
  const [mode, setMode] = useState<Mode>("orig");
  const [opening, setOpening] = useState(false);
  const d = useMemo(() => diffWords(sample.original.text, sample.amended.text), []);
  const changes = useMemo(() => detectChanges(sample.original.text, sample.amended.text, sample.spans), []);
  const on = mode === "diff";
  const n = changes.length;

  const pick = (m: Mode) => {
    setMode(m);
    say(m === "diff" ? `Changes shown. ${sample.amended.label} changed ${n} obligations in clause ${sample.clause}: ${changes.map((c) => c.title).join("; ")}.`
      : m === "amd" ? `Showing ${sample.amended.label}.` : "Showing the original clause.");
  };
  // Opening the dossier is the explicit act that creates a sample workspace.
  const open = (to: string) => async (e: MouseEvent) => {
    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (opening) return;
    setOpening(true);
    if (session || (await start())) navigate(to);
    setOpening(false);
  };
  const cap = (v: typeof sample.original) => `Issued ${fmtDate(v.issued)} · page ${sample.page_no} of ${v.page_count}`;

  return (
    <div className="wrap">
      <section className="hero" aria-labelledby="l-h">
        <div className="h-head">
          <p className="eyebrow">Clause {sample.clause} · {sample.notice} · synthetic sample</p>
          <h1 id="l-h" tabIndex={-1}>{sample.amended.label} rewrote this clause. See every word that moved.</h1>
        </div>
        <div className="h-ctl">
          <button className="btn tog" aria-pressed={on} aria-controls="clause" onClick={() => pick(on ? "orig" : "diff")}>Show what {sample.amended.label} changed</button>
          <fieldset className="seg">
            <legend className="sr">Which version of clause {sample.clause} to show</legend>
            {([["orig", "Original"], ["amd", sample.amended.label], ["diff", "What changed"]] as const).map(([v, label]) => (
              <label key={v}><input type="radio" name="mode" value={v} checked={mode === v} onChange={() => pick(v)} /><span>{label}</span></label>
            ))}
          </fieldset>
        </div>
        <div className={"h-sheets clause" + (on ? " diff-on" : "")} id="clause" data-mode={mode}>
          <div className="pair">
            <figure className="sheet s-orig"><figcaption><b>{sample.original.label}</b>{cap(sample.original)}</figcaption><p><Words ops={runs(d, -1)} /></p></figure>
            <figure className="sheet s-amd"><figcaption><b>{sample.amended.label}</b>{cap(sample.amended)}</figcaption><p><Words ops={runs(d, 1)} /></p></figure>
            <figure className="sheet s-uni diff-on"><figcaption><b>Original, marked up with {sample.amended.label}</b>Struck words were removed · underlined words were added</figcaption><p><Words ops={runs(d, 0)} /></p></figure>
          </div>
        </div>
        <p className="h-lede">BidPilot reads each version of a solicitation, lists every obligation with the page it came from, and marks what an amendment changed, added or deleted. You decide whether the bid still holds.</p>
        <p className="h-next"><a className="btn quiet" href="/dossier" onClick={open("/dossier")} aria-disabled={opening}>{opening ? "Opening the sample dossier" : "Open the sample dossier"}</a></p>
      </section>

      <section className="changes" aria-labelledby="c-h">
        <h2 id="c-h">{sample.amended.label} changed {n} obligations in clause {sample.clause}</h2>
        <p className="note">This list is computed from the word-level difference between the two versions above. Each change opens its row in the compliance matrix.</p>
        <ol>
          {changes.map((c) => (
            <li key={c.id}>
              <span className="id">{c.id}</span>
              <h3>{c.title}</h3>
              <dl>
                {c.parts.map((p, i) => p.was
                  ? <Fragment key={i}><dt>Was</dt><dd className="old">{p.was}</dd><dt>Now</dt><dd className="now">{p.now || "removed"}</dd></Fragment>
                  : <Fragment key={i}><dt>Added</dt><dd className="now">{p.now}</dd></Fragment>)}
              </dl>
              <a href={`/dossier?row=${c.id}`} onClick={open(`/dossier?row=${c.id}`)}>Open {c.id} in the matrix</a>
            </li>
          ))}
        </ol>
      </section>

      <section className="price" aria-label="Price">
        <div>
          <p><strong>Planned price: $199 per month per bid team, up to five people.</strong></p>
          <p className="note">Not on sale yet, and the price is a hypothesis. The agency, the solicitation, the vendor and every person named here are fictional. Sample results are a recorded example, not a live analysis. <Link to="/pricing">See what the price would include and the pilot offer</Link>, or take the <a href="/walkthrough/">two-minute walkthrough</a>.</p>
        </div>
        <a className="btn" href="/dossier" onClick={open("/dossier")}>Open the sample dossier</a>
      </section>
    </div>
  );
}
