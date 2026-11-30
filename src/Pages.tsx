// Evidence library, review queue, export, usage, the printable brief and the 404.
import { useRef, useState } from "react";
import { ApiError, api, fmtDate, fmtDue, fmtStamp, newKey, useApi, usd, versionName, type Job, type Loaded, type Requirement, type Snapshot } from "./api";
import { Failure, Link, useApp } from "./main";

function Shell<T>({ q, loading, children }: { q: Loaded<T>; loading: string; children: (d: T) => React.ReactNode }) {
  if (q.error) return <Failure error={q.error} retry={q.reload} />;
  if (!q.data) return <div className="wrap"><p className="state loading" aria-busy="true">{loading}</p></div>;
  return <div className="wrap">{children(q.data)}</div>;
}
const ASSESS: Record<string, string> = { supports: "supports", partial: "partly supports", does_not_support: "does not support", gap: "gap" };

/* ---------- evidence ---------- */
type Ev = { id: string; kind: string; title: string; holder: string | null; body: string; valid_from_date: string | null; valid_to_date: string | null; used_by: { requirement_id: string; assessment: string }[] };
type EvData = { profile: { legal_name: string; uei: string | null; naics: string | null; set_asides: string | null; summary: string | null } | null; items: Ev[] };
const KIND: Record<string, string> = { certification: "Certifications", past_performance: "Past performance", policy: "Policies and plans", record: "Company records", resume: "Resumes" };

export function Evidence() {
  const q = useApi<EvData>("/api/evidence");
  const [kind, setKind] = useState("");
  const today = new Date().toISOString().slice(0, 10);
  return <Shell q={q} loading="Loading the evidence library">{(d) => {
    const kinds = [...new Set(d.items.map((i) => i.kind))];
    const shown = d.items.filter((i) => !kind || i.kind === kind);
    return <>
      <div className="p-head">
        <p className="eyebrow">Evidence library · synthetic sample</p>
        <h1 tabIndex={-1}>{d.profile?.legal_name ?? "Company file"}</h1>
        {d.profile && <p className="note">{d.profile.summary} NAICS {d.profile.naics ?? "not stated"}. {d.profile.set_asides ?? ""}. UEI {d.profile.uei ?? "not on file"}.</p>}
        <p className="note">The library is read-only in this sample. Uploads and edits are not built yet.</p>
      </div>
      <div className="filters">
        <div className="chips" role="group" aria-label="Filter by kind">
          {["", ...kinds].map((k) => <button key={k} className="chip" aria-pressed={kind === k} onClick={() => setKind(k)}>{k ? KIND[k] ?? k : "All"}<i>{k ? d.items.filter((i) => i.kind === k).length : d.items.length}</i></button>)}
        </div>
      </div>
      {!shown.length ? <div className="state"><p>No evidence items of this kind.</p><button className="btn quiet" onClick={() => setKind("")}>Show all</button></div> : (
        <ul className="rows sec">
          {shown.map((i) => {
            const expired = !!i.valid_to_date && i.valid_to_date < today;
            return (
              <li key={i.id}>
                <h3>{i.title}{i.holder ? `, ${i.holder}` : ""} {expired && <span className="tag e-unassigned">Expired {i.valid_to_date}</span>}</h3>
                <p>{i.body}</p>
                <p className="note">{KIND[i.kind] ?? i.kind}{i.valid_from_date ? ` · valid from ${i.valid_from_date}` : ""}{i.valid_to_date ? ` to ${i.valid_to_date}` : i.valid_from_date ? ", no end date on file" : " · no validity dates on file"}</p>
                <p className="note uses">{i.used_by.length ? <>Cited by {i.used_by.map((u, n) => <span key={u.requirement_id}>{n > 0 && ", "}<Link to={`/dossier?row=${u.requirement_id}`}>{u.requirement_id}</Link> ({ASSESS[u.assessment]})</span>)}</> : "Not cited by any current requirement."}</p>
              </li>
            );
          })}
        </ul>
      )}
    </>;
  }}</Shell>;
}

/* ---------- review queue ---------- */
type ReviewData = { notice: { external_id: string; version: number; title: string } | null; awaiting: Requirement[]; gaps: Requirement[]; decided: Requirement[] };

export function Review() {
  const { session, say, canEdit, readOnlyWhy } = useApp();
  const q = useApi<ReviewData>("/api/review");
  const [stat, setStat] = useState<{ msg: string; bad?: boolean }>({ msg: "" });
  const [busy, setBusy] = useState("");
  const name = (id: string | null) => session!.members.find((m) => m.id === id)?.display_name ?? id ?? "nobody";
  const decide = async (r: Requirement, decision: "approved" | "rejected" | "proposed") => {
    setBusy(r.id);
    try {
      await api(`/api/requirements/${r.id}/review`, "POST", { version: r.match!.version, decision });
      const msg = decision === "approved" ? `${r.id} approved. Logged.` : decision === "rejected" ? `${r.id} match rejected. Logged.` : `${r.id} decision undone. Logged.`;
      setStat({ msg }); say(msg);
    } catch (e) { const m = (e as ApiError).message; setStat({ msg: m, bad: true }); say(m); }
    await q.reload();
    setBusy("");
  };
  const row = (r: Requirement, acts: React.ReactNode) => (
    <li key={r.id}>
      <h3><Link to={`/dossier?row=${r.id}`}>{r.id}</Link>{r.reviewer_edit ?? r.obligation}</h3>
      <p>{r.match!.evidence_title ? <><b>{r.match!.evidence_title}{r.match!.evidence_holder ? ` (${r.match!.evidence_holder})` : ""}</b>: </> : null}{r.match!.rationale}</p>
      <p className="note">Source: page {r.source.page_no} of {r.source.page_count}, {r.source.filename}</p>
      {acts}
    </li>
  );
  return <Shell q={q} loading="Loading the review queue">{(d) => <>
    <div className="p-head">
      <p className="eyebrow">Review queue · {d.notice?.external_id ?? "no notice"}</p>
      <h1 tabIndex={-1}>A match becomes a fact only when a person approves it</h1>
      <p className="note">Drafted matches are proposals. Approve one after reading its source and evidence. Anything not approved is exported as an open gap. {session!.recorded_label}.</p>
      <p className={"stat" + (stat.bad ? " bad" : "")} role="status">{stat.msg}</p>
      {readOnlyWhy && <p className="why">{readOnlyWhy}</p>}
    </div>
    <section className="sec" aria-labelledby="rv-a">
      <h2 id="rv-a">Waiting for a decision<i>{d.awaiting.length}</i></h2>
      {!d.awaiting.length ? <p className="state">Nothing is waiting. Every proposed match has a decision.</p> : (
        <ul className="rows">{d.awaiting.map((r) => row(r, <div className="acts">
          <button className="btn" disabled={!canEdit || busy === r.id} onClick={() => void decide(r, "approved")} aria-label={`Approve ${r.id}`}>Approve</button>
          <button className="btn danger" disabled={!canEdit || busy === r.id} onClick={() => void decide(r, "rejected")} aria-label={`Reject ${r.id}`}>Reject</button>
        </div>))}</ul>
      )}
    </section>
    <section className="sec" aria-labelledby="rv-d">
      <h2 id="rv-d">Decided<i>{d.decided.length}</i></h2>
      {!d.decided.length ? <p className="note">No decisions yet.</p> : (
        <ul className="rows">{d.decided.map((r) => row(r, <div className="acts">
          <span className={"tag " + (r.match!.review_status === "approved" ? "e-approved" : "e-gap")}>{r.match!.review_status === "approved" ? "Approved" : "Rejected"} by {name(r.match!.reviewed_by)}</span>
          <button className="btn quiet" disabled={!canEdit || busy === r.id} onClick={() => void decide(r, "proposed")} aria-label={`Undo decision on ${r.id}`}>Undo</button>
        </div>))}</ul>
      )}
    </section>
    <section className="sec" aria-labelledby="rv-g">
      <h2 id="rv-g">Gaps that cannot be approved<i>{d.gaps.length}</i></h2>
      <p className="note">These stay open until the company file changes. Assign each one from its row in the dossier.</p>
      <ul className="rows">{d.gaps.map((r) => row(r, <p className="note"><span className={`tag e-${r.status}`}>{r.status === "gap" ? `Owner: ${name(r.match!.assigned_to)}` : "Unassigned"}</span> {r.approval_blocked}</p>))}</ul>
    </section>
  </>}</Shell>;
}

/* ---------- export ---------- */
type Summary = NonNullable<Snapshot>["summary"];
type ExportList = { notice: { external_id: string; version: number; title: string } | null; exports: { id: string; notice_id: string; notice_version: number; created_at: string; created_by: string | null; summary: Summary }[] };

export function ExportPage() {
  const { say, canEdit, readOnlyWhy } = useApp();
  const q = useApi<ExportList>("/api/exports");
  const [stat, setStat] = useState<{ msg: string; bad?: boolean }>({ msg: "" });
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const create = async (n: NonNullable<ExportList["notice"]>) => {
    setBusy(true);
    key.current ??= newKey();   // a retry after a failed request reuses the key, so it cannot create two snapshots
    try {
      await api("/api/exports", "POST", { idempotency_key: key.current, notice_id: n.external_id, version: n.version });
      key.current = null;
      await q.reload();
      setStat({ msg: "Export snapshot created. It will not change when later decisions are made." }); say("Export snapshot created.");
    } catch (e) { const m = (e as ApiError).message; setStat({ msg: m + " Try again.", bad: true }); say(m); }
    setBusy(false);
  };
  return <Shell q={q} loading="Loading exports">{(d) => <>
    <div className="p-head">
      <p className="eyebrow">Export · {d.notice?.external_id ?? "no notice"}</p>
      <h1 tabIndex={-1}>Compliance matrix and bid brief</h1>
      <p className="note">An export is a snapshot of the matrix at one moment. Only matches a reviewer approved are written as facts. Proposed, rejected and unsupported items are listed as open gaps. BidPilot never submits an offer.</p>
    </div>
    <section className="sec">
      <div className="acts">
        <button className="btn" disabled={!canEdit || busy || !d.notice} onClick={() => d.notice && void create(d.notice)}>{busy ? "Creating the snapshot" : "Create export snapshot"}</button>
        {readOnlyWhy ? <p className="why">{readOnlyWhy}</p> : !d.notice ? <p className="why">There is no analyzed notice to export.</p> : null}
      </div>
      <p className={"stat" + (stat.bad ? " bad" : "")} role="status">{stat.msg}</p>
    </section>
    <section className="sec" aria-labelledby="ex-h">
      <h2 id="ex-h">Snapshots<i>{d.exports.length}</i></h2>
      {!d.exports.length ? <p className="state">No exports yet. Create a snapshot to download the CSV and open the printable brief.</p> : (
        <ul className="rows">{d.exports.map((e) => (
          <li key={e.id} data-export={e.id}>
            <h3>{e.notice_id}, version {e.notice_version} · {fmtStamp(e.created_at)} · {e.created_by}</h3>
            <p>{e.summary.approved_facts} approved fact{e.summary.approved_facts === 1 ? "" : "s"}, {e.summary.open_gaps} open gap{e.summary.open_gaps === 1 ? "" : "s"} ({e.summary.gaps_without_owner} without an owner), {e.summary.not_assessed} not assessed, {e.summary.total} obligations in all.</p>
            <div className="links">
              <a className="btn" href={`/api/exports/${e.id}/csv`} download>Download CSV</a>
              <Link className="btn quiet" to={`/brief/${e.id}`}>Open printable brief</Link>
            </div>
          </li>
        ))}</ul>
      )}
    </section>
  </>}</Shell>;
}

/* ---------- printable brief ---------- */
export function Brief({ id }: { id: string }) {
  const q = useApi<{ id: string; created_at: string; snapshot: NonNullable<Snapshot> }>(`/api/exports/${id}`);
  if (q.error?.status === 404) return <NotFound what="That export is not in this workspace." />;
  return <Shell q={q} loading="Loading the brief">{({ snapshot: s }) => {
    const n = s.notice, of = (st: string) => s.rows.filter((r) => r.status === st);
    const prior = [...s.superseded].reverse().find((v) => v.response_due !== n.response_due);
    const src = (r: (typeof s.rows)[number]) => <small>{r.id} · {r.source_document}, page {r.page_no} of {r.page_count}{r.passage_verified ? "" : " · passage not verified"}</small>;
    // At most five lines: what a proposal lead needs before reading further.
    const sum = [
      `Offers due ${fmtDue(n.response_due, n.response_due_tz, n.response_due_has_time)}${prior ? `, moved from ${fmtDue(prior.response_due, prior.response_due_tz, prior.response_due_has_time)} by ${versionName(n)}` : ""}.`,
      `${s.summary.approved_facts} of ${s.summary.total} obligations have reviewer-approved evidence.`,
      `${s.summary.open_gaps} open gaps, ${s.summary.gaps_without_owner} with no owner.`,
      `${s.summary.changed_or_new} obligations were changed or added by amendment, ${s.summary.deleted} deleted.`,
      `${s.summary.not_assessed} not assessed, ${s.summary.unverified_passages} with a passage that could not be verified.`,
    ];
    return <>
      <div className="brief-bar"><button className="btn" onClick={() => print()}>Print or save as PDF</button><a className="btn quiet" href={`/api/exports/${id}/csv`} download>Download CSV</a><Link className="btn quiet" to="/export">Back to exports</Link></div>
      <article className="brief">
        <p className="eyebrow">Bid brief · {s.label}</p>
        <h1 tabIndex={-1}>{n.title}</h1>
        <p className="note">{n.id} · {n.agency} · {versionName(n)}, issued {fmtDate(n.posted_date)}{s.prepared_for ? ` · prepared for ${s.prepared_for}` : ""}</p>
        <p className="note">Snapshot taken {fmtStamp(s.created_at)} by {s.created_by}. Later decisions do not change this document. This brief supports a decision to bid; it does not submit anything.</p>
        <ul className="sum" aria-label="Summary">{sum.map((t) => <li key={t}>{t}</li>)}</ul>

        <h2>Approved facts ({of("approved_fact").length})</h2>
        {!of("approved_fact").length ? <p>No match has been approved by a reviewer yet.</p> : (
          <table><thead><tr><th>Requirement</th><th>Evidence</th><th>Approved by</th></tr></thead><tbody>
            {of("approved_fact").map((r) => <tr key={r.id}><td>{r.requirement}{src(r)}</td><td>{r.approved_evidence}</td><td>{r.reviewed_by}<small>{r.reviewed_at ? fmtStamp(r.reviewed_at) : ""}</small></td></tr>)}
          </tbody></table>
        )}

        <h2>Open gaps ({of("open_gap").length})</h2>
        {!of("open_gap").length ? <p>No open gaps.</p> : (
          <table><thead><tr><th>Requirement</th><th>Why it is open</th><th>Owner</th></tr></thead><tbody>
            {of("open_gap").map((r) => <tr key={r.id} data-row={r.id}><td>{r.requirement}{src(r)}</td><td>{r.open_gap}</td><td>{r.owner ?? "Unassigned"}</td></tr>)}
          </tbody></table>
        )}

        <h2>Changed by amendment ({s.rows.filter((r) => r.change !== "unchanged").length})</h2>
        <table><thead><tr><th>Requirement</th><th>Change</th><th>Deadline as written</th></tr></thead><tbody>
          {s.rows.filter((r) => r.change !== "unchanged").map((r) => <tr key={r.id}><td>{r.requirement}{src(r)}</td><td>{r.change}</td><td>{r.deadline ?? "none stated"}</td></tr>)}
        </tbody></table>

        <h2>Not assessed or set aside ({of("not_assessed").length + of("ignored").length})</h2>
        {!(of("not_assessed").length + of("ignored").length) ? <p>None.</p> : (
          <table><thead><tr><th>Requirement</th><th>State</th></tr></thead><tbody>
            {[...of("not_assessed"), ...of("ignored")].map((r) => <tr key={r.id}><td>{r.requirement}{src(r)}</td><td>{r.status === "ignored" ? "Ignored by a reviewer" : "Not assessed"}</td></tr>)}
          </tbody></table>
        )}
      </article>
    </>;
  }}</Shell>;
}

/* ---------- usage ---------- */
type UsageData = { analysis_mode: string; key_configured: boolean; jobs: Job[]; calls: { runs: number; settled_nano: number; input_tokens: number; output_tokens: number };
  budget: { cap_nano: number; settled_nano: number; reserved_nano: number; kill: number } | null; budget_visible: boolean };

export function Usage() {
  const q = useApi<UsageData>("/api/usage");
  return <Shell q={q} loading="Loading usage">{(d) => <>
    <div className="p-head">
      <p className="eyebrow">Usage</p>
      <h1 tabIndex={-1}>{d.analysis_mode === "recorded" ? "Fixture mode: no model calls, no spend" : "Live analysis is on"}</h1>
      <p className="note">{d.analysis_mode === "recorded"
        ? "This sample workspace replays a recorded example. It never calls the Claude API, whether or not a key is configured on the server."
        : "Analyses in this workspace call the Claude API through the metered route and are charged to the product ledger."}</p>
    </div>
    <section className="sec" aria-labelledby="us-w">
      <h2 id="us-w">This workspace</h2>
      <ul className="tiles">
        <li><span>Analysis runs</span><b className="num">{d.jobs.length}</b></li>
        <li><span>Paid model calls</span><b className="num">{d.calls.runs}</b></li>
        <li><span>Tokens in / out</span><b className="num">{d.calls.input_tokens} / {d.calls.output_tokens}</b></li>
        <li><span>Settled cost</span><b className="num">{usd(d.calls.settled_nano)}</b></li>
      </ul>
      {!d.jobs.length ? <p className="state">No analysis has been run in this workspace. Open Amendment 0001 in the dossier to run the recorded one.</p> : (
        <ul className="rows">{d.jobs.map((j) => <li key={j.id}><h3>{j.kind} · {j.status}{j.error ? ` (${j.error})` : ""}</h3><p className="note">{j.mode === "recorded" ? "Recorded example, not a live analysis" : "Live"} · started {fmtStamp(j.created_at)} · job {j.id.slice(0, 8)}</p></li>)}</ul>
      )}
    </section>
    <section className="sec" aria-labelledby="us-b">
      <h2 id="us-b">Product budget</h2>
      {d.budget ? <>
        <dl className="kv">
          <dt>Hard cap</dt><dd>{usd(d.budget.cap_nano)}</dd>
          <dt>Settled</dt><dd>{usd(d.budget.settled_nano)}</dd>
          <dt>Reserved for calls in flight or unreconciled</dt><dd>{usd(d.budget.reserved_nano)}</dd>
          <dt>Remaining</dt><dd>{usd(d.budget.cap_nano - d.budget.settled_nano - d.budget.reserved_nano)}</dd>
          <dt>Paid work</dt><dd>{d.budget.kill ? "Switched off" : d.key_configured ? "Allowed for pilot workspaces" : "Off: no API key is configured"}</dd>
        </dl>
        <p className="note">One ledger covers every workspace of this product. Each paid call reserves its worst case before it is sent and is refused if that would pass the cap.</p>
      </> : <p className="state">Budget figures are shown to the workspace owner only. Switch to the owner in the bar above to see them.</p>}
    </section>
  </>}</Shell>;
}

export function NotFound({ what = "There is no page at this address." }: { what?: string }) {
  return (
    <div className="wrap"><div className="state">
      <p className="eyebrow">Error 404</p>
      <h1 tabIndex={-1}>Page not found</h1>
      <p>{what}</p>
      <div className="links"><Link className="btn" to="/">Go to the overview</Link><Link className="btn quiet" to="/dossier">Open the dossier</Link></div>
    </div></div>
  );
}
