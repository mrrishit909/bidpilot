// Evidence library, review queue, export, usage, the printable brief and the 404.
import { useRef, useState } from "react";
import { ApiError, api, dotted, issued, fmtDate, fmtDue, fmtStamp, newKey, useApi, usd, versionName, type Job, type Loaded, type Requirement, type Snapshot } from "./api";
import { Failure, Link, useApp } from "./main";
import { EvidenceForm } from "./Pilot";

function Shell<T>({ q, loading, children }: { q: Loaded<T>; loading: string; children: (d: T) => React.ReactNode }) {
  if (q.error) return <Failure error={q.error} retry={q.reload} />;
  if (!q.data) return <div className="wrap"><p className="state loading" aria-busy="true">{loading}</p></div>;
  return <div className="wrap">{children(q.data)}</div>;
}
const ASSESS: Record<string, string> = { supports: "supports", partial: "partly supports", does_not_support: "does not support", gap: "gap" };

/* ---------- evidence ---------- */
type Ev = { id: string; kind: string; title: string; holder: string | null; body: string; valid_from_date: string | null; valid_to_date: string | null; used_by: { requirement_id: string; assessment: string }[] };
type EvData = { profile: { legal_name: string; uei: string | null; naics: string | null; set_asides: string | null; summary: string | null } | null; items: Ev[] };
const KIND: Record<string, string> = { clearance: "Clearances", insurance: "Insurance", certification: "Certifications", past_performance: "Past performance", policy: "Policies and plans", record: "Company records", resume: "Resumes" };

export function Evidence() {
  const q = useApi<EvData>("/api/evidence");
  const [kind, setKind] = useState("");
  const { session, canEdit } = useApp(), pilot = session?.workspace.kind === "pilot";
  const today = new Date().toISOString().slice(0, 10);
  return <Shell q={q} loading="Loading the evidence library">{(d) => {
    const kinds = [...new Set(d.items.map((i) => i.kind))];
    const shown = d.items.filter((i) => !kind || i.kind === kind);
    return <>
      <div className="p-head">
        <p className="eyebrow">Evidence library{pilot ? "" : " · synthetic sample"}</p>
        <h1 tabIndex={-1}>{d.profile?.legal_name ?? "Company file"}</h1>
        {d.profile && <p className="note">{d.profile.summary} NAICS {d.profile.naics ?? "not stated"}. {d.profile.set_asides ?? ""}. UEI {d.profile.uei ?? "not on file"}.</p>}
        {pilot ? (canEdit ? <EvidenceForm onDone={() => void q.reload()} /> : null) : <p className="note">The library is read-only in the sample.</p>}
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
type ExportList = { notice: { external_id: string; version: number; title: string } | null; exports: { id: string; notice_id: string; notice_version: number; created_at: string; created_by: string | null; summary: Summary;
  share_state: "none" | "active" | "expired" | "revoked"; share_expires_at: string | null }[] };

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
  // The link is shown once, right after it is made: only its hash is stored.
  const [link, setLink] = useState<{ id: string; url: string } | null>(null);
  const share = async (id: string, revoke: boolean) => {
    setBusy(true);
    try {
      if (revoke) { await api(`/api/exports/${id}/share`, "DELETE"); setLink(null); setStat({ msg: "Link revoked. It no longer opens the brief." }); say("Link revoked."); }
      else { const r = await api<{ path: string }>(`/api/exports/${id}/share`, "POST", { expires_in_days: 7 }); setLink({ id, url: location.origin + r.path }); setStat({ msg: "Share link created. Copy it now: it is not shown again." }); say("Share link created."); }
      await q.reload();
    } catch (e) { const m = (e as ApiError).message; setStat({ msg: m, bad: true }); say(m); }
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
              {e.share_state === "active"
                ? <button className="btn danger" disabled={!canEdit || busy} onClick={() => void share(e.id, true)}>Revoke share link</button>
                : <button className="btn quiet" disabled={!canEdit || busy} onClick={() => void share(e.id, false)}>Create share link (7 days)</button>}
            </div>
            <p className="note">{e.share_state === "active" ? `A read-only link to this brief is active until ${fmtStamp(e.share_expires_at!)}.` : e.share_state === "revoked" ? "Its share link was revoked." : e.share_state === "expired" ? "Its share link has expired." : "Not shared."}</p>
            {link?.id === e.id && <label className="sharelink">Link to copy<input readOnly value={link.url} onFocus={(ev) => ev.currentTarget.select()} /></label>}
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
  return <Shell q={q} loading="Loading the brief">{({ snapshot }) => <BriefView s={snapshot} bar={<>
    <a className="btn quiet" href={`/api/exports/${id}/csv`} download>Download CSV</a><Link className="btn quiet" to="/export">Back to exports</Link></>} />}</Shell>;
}

// Opened by a share link: no session, read-only, and gone when the link expires or is revoked.
export function Shared({ token }: { token: string }) {
  const q = useApi<{ expires_at: string; snapshot: NonNullable<Snapshot> }>(`/api/shared/${token}`);
  if (q.error && (q.error.status === 404 || q.error.status === 410)) return (
    <div className="wrap"><div className="state">
      <p className="eyebrow">Shared bid brief</p>
      <h1 tabIndex={-1}>{q.error.status === 410 ? "This link no longer works" : "This link does not open anything"}</h1>
      <p>{q.error.message}</p>
      <div className="links"><Link className="btn quiet" to="/">About BidPilot</Link></div>
    </div></div>);
  return <Shell q={q} loading="Loading the shared brief">{(d) => <BriefView s={d.snapshot} bar={<span className="note">Shared read-only copy. This link stops working on {fmtStamp(d.expires_at)}.</span>} />}</Shell>;
}

function BriefView({ s, bar }: { s: NonNullable<Snapshot>; bar: React.ReactNode }) {
  const n = s.notice, of = (st: string) => s.rows.filter((r) => r.status === st);
  const prior = [...s.superseded].reverse().find((v) => v.response_due !== n.response_due);
  // Each row carries its own source line, so every printed page lists the sources of what is on it.
  const src = (r: (typeof s.rows)[number]) => <small>Source: {r.id} · {r.source_document}, page {r.page_no} of {r.page_count}{r.passage_verified ? "" : " · passage not verified"}</small>;
  // At most five lines: what a proposal lead needs before reading further.
  const sum = [
    !n.response_due && s.drafted_due ? `Offers due, as drafted from page ${s.drafted_due.page_no} and not yet confirmed by a person: ${s.drafted_due.deadline}.`
      : !n.response_due ? "Offer due date: not stated in the notice and not found by the analysis."
      : `Offers due ${fmtDue(n.response_due, n.response_due_tz, n.response_due_has_time)}${prior ? `, moved from ${fmtDue(prior.response_due, prior.response_due_tz, prior.response_due_has_time)} by ${versionName(n)}` : ""}.`,
    `${s.summary.approved_facts} of ${s.summary.total} obligations have reviewer-approved evidence.`,
    `${s.summary.open_gaps} open gaps, ${s.summary.gaps_without_owner} with no owner.`,
    `${s.summary.changed_or_new} obligations were changed or added by amendment, ${s.summary.deleted} deleted.`,
    `${s.summary.not_assessed} not assessed, ${s.summary.unverified_passages} with a passage that could not be verified.`,
  ];
  const section = (title: string, head: string[], rows: React.ReactNode[], none: string) => (
    <section>
      <h2>{title}</h2>
      {!rows.length ? <p>{none}</p> : <table className="rowsT"><thead><tr>{head.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead><tbody>{rows}</tbody></table>}
    </section>
  );
  return <>
    <div className="brief-bar"><button className="btn" onClick={() => print()}>Print or save as PDF</button>{bar}</div>
    <article className="brief">
      {/* The outer table exists for print: its header row repeats at the top of every printed page. */}
      <table className="pframe" role="presentation">
        <thead><tr><td><div className="phead"><span>Bid brief · {n.id} · {versionName(n)}</span><span>Snapshot {fmtStamp(s.created_at)}{s.label.startsWith("Synthetic") ? " · synthetic sample" : ""}</span></div></td></tr></thead>
        <tbody><tr><td>
          <p className="eyebrow">Bid brief · {s.label}</p>
          <h1 tabIndex={-1}>{n.title}</h1>
          <p className="note">{dotted(n.id, n.agency, `${versionName(n)}, ${issued(n.posted_date)}`, s.prepared_for && `prepared for ${s.prepared_for}`)}</p>
          <p className="note">Snapshot taken {fmtStamp(s.created_at)} by {s.created_by}. Later decisions do not change this document. This brief supports a decision to bid; it does not submit anything.</p>
          <ul className="sum" aria-label="Summary">{sum.map((t) => <li key={t}>{t}</li>)}</ul>
          {section(`Approved facts (${of("approved_fact").length})`, ["Requirement", "Evidence", "Approved by"],
            of("approved_fact").map((r) => <tr key={r.id}><td>{r.requirement}{src(r)}</td><td>{r.approved_evidence}</td><td>{r.reviewed_by}<small>{r.reviewed_at ? fmtStamp(r.reviewed_at) : ""}</small></td></tr>), "No match has been approved by a reviewer yet.")}
          {section(`Open gaps (${of("open_gap").length})`, ["Requirement", "Why it is open", "Owner"],
            of("open_gap").map((r) => <tr key={r.id} data-row={r.id}><td>{r.requirement}{src(r)}</td><td>{r.open_gap}</td><td>{r.owner ?? "Unassigned"}</td></tr>), "No open gaps.")}
          {section(`Changed by amendment (${s.rows.filter((r) => r.change !== "unchanged").length})`, ["Requirement", "Change", "Deadline as written"],
            s.rows.filter((r) => r.change !== "unchanged").map((r) => <tr key={r.id}><td>{r.requirement}{src(r)}</td><td>{r.change}</td><td>{r.deadline ?? "none stated"}</td></tr>), "Nothing was changed by an amendment.")}
          {section(`Not assessed or set aside (${of("not_assessed").length + of("ignored").length})`, ["Requirement", "State"],
            [...of("not_assessed"), ...of("ignored")].map((r) => <tr key={r.id}><td>{r.requirement}{src(r)}</td><td>{r.status === "ignored" ? "Ignored by a reviewer" : "Not assessed"}</td></tr>), "None.")}
        </td></tr></tbody>
      </table>
    </article>
  </>;
}

/* ---------- usage ---------- */
type UsageData = { analysis_mode: string; live_available: boolean; jobs: Job[]; calls: { runs: number; settled_nano: number; input_tokens: number; output_tokens: number } };

export function Usage() {
  const q = useApi<UsageData>("/api/usage");
  return <Shell q={q} loading="Loading usage">{(d) => <>
    <div className="p-head">
      <p className="eyebrow">Usage</p>
      <h1 tabIndex={-1}>{d.live_available ? "Live analysis is on" : "Fixture mode: no model calls, no spend"}</h1>
      <p className="note">{d.live_available
        ? "Analyses in this workspace call the Claude API through the metered route."
        : "Live analysis is not available in this sample workspace. It replays a recorded example and never calls the Claude API, whether or not a key is configured on the server."}</p>
    </div>
    <section className="sec" aria-labelledby="us-w">
      <h2 id="us-w">This workspace</h2>
      <ul className="tiles">
        <li><span>Live analysis</span><b className="num">{d.live_available ? "Available" : "Not available"}</b></li>
        <li><span>Analysis runs</span><b className="num">{d.jobs.length}</b></li>
        <li><span>Paid model calls</span><b className="num">{d.calls.runs}</b></li>
        <li><span>Cost of those calls</span><b className="num">{usd(d.calls.settled_nano)}</b></li>
      </ul>
      {!d.jobs.length ? <p className="state">No analysis has been run in this workspace. Open Amendment 0001 in the dossier to run the recorded one.</p> : (
        <ul className="rows">{d.jobs.map((j) => <li key={j.id}><h3>{j.kind} · {j.status}{j.error ? ` (${j.error})` : ""}</h3><p className="note">{j.mode === "recorded" ? "Recorded example, not a live analysis" : "Live"} · started {fmtStamp(j.created_at)} · job {j.id.slice(0, 8)}</p></li>)}</ul>
      )}
      <p className="note">Product-wide budget figures are kept with the operator and are not shown in any workspace.</p>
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
