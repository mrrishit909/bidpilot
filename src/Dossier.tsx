// The procurement dossier: a keyboard grid of obligations beside the source page each one came from.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ApiError, api, dotted, issued, fmtDate, fmtDue, fmtStamp, newKey, useApi, useMedia, versionName, type Job, type NoticeVersion, type Requirement } from "./api";
import { diffWords, runs } from "./diff";
import { Failure, navigate, useApp } from "./main";
import { Upload } from "./Pilot";

type Notices = { opportunities: Op[]; awards: Op[]; refresh: { source: string; last_ok_at: string | null; last_attempt_at: string | null; last_error: string | null }[] };
type Op = { external_id: string; version: number; title: string; agency: string | null; posted_date: string | null; response_due: string | null; response_due_tz: string | null; response_due_has_time: number; version_count: number; document_count: number; amendment_number: string | null };
type Detail = { id: string; versions: NoticeVersion[]; documents: { id: string; notice_version: number; filename: string; page_count: number; text_quality: string }[]; jobs: Job[]; company: { legal_name: string } | null; analysis_mode: string;
  unreadable_pages: { document_id: string; page_no: number; filename: string; page_count: number; notice_version: number }[] };
type Page = { unreadable: number; document_id: string; filename: string; page_count: number; text_quality: string; notice_version: number; amendment_number: string | null; posted_date: string | null; is_current: number; page_no: number; text: string };
type Audit = { events: { id: number; at: string; action: string; subject: string; detail: string | null; actor_name: string }[] };

const CHG: Record<string, string> = { changed: "Changed", new: "New", deleted: "Deleted", unchanged: "Unchanged" };
const EV: Record<string, string> = { supported: "Supported", gap: "Gap", unassigned: "Unassigned", not_assessed: "Not assessed", deleted: "Not needed" };
const CLASS: Record<string, string> = { mandatory: "Mandatory", optional: "Optional", uncertain: "Uncertain" };
const ASSESS: Record<string, string> = { supports: "Supports the requirement", partial: "Partly supports it", does_not_support: "Does not support it", gap: "No evidence on file" };
const FAIL: Record<string, string> = { stale_prices: "The pinned price table is too old and must be rechecked before any paid call.", provider_error: "The provider returned an error. No result was saved.",
  ledger_unavailable: "The spend ledger could not be reached, so nothing was sent.", prompt_too_large: "The document is too long for one analysis call.", no_key: "No API key is configured, so no live analysis ran.", timeout: "The analysis timed out. No result was saved.", refusal: "The model declined the request. No result was saved.",
  truncated: "The model's answer was cut off. No result was saved.", malformed: "The model's answer did not match the expected format. No result was saved.", cap_reached: "The spending cap has been reached.",
  kill_switch: "Paid analysis is switched off.", no_recording: "No recorded example exists for this version.", no_pages: "This version has no stored page text to analyze." };
const title = (r: Requirement) => r.reviewer_edit ?? r.obligation;
const docName = (versions: NoticeVersion[], v: number) => { const n = versions.find((x) => x.version === v); return n ? versionName(n) : `Version ${v}`; };

export function Dossier({ url }: { url: URL }) {
  const { session, say, canEdit } = useApp();
  const notices = useApi<Notices>("/api/notices");
  const noticeId = url.searchParams.get("notice") ?? notices.data?.opportunities.find((o) => o.version_count > 1)?.external_id ?? notices.data?.opportunities[0]?.external_id ?? null;
  const detail = useApi<Detail>(noticeId ? `/api/notices/${noticeId}` : null);
  const current = detail.data?.versions.find((v) => v.is_current) ?? null;
  const vParam = Number(url.searchParams.get("v"));
  const version = detail.data?.versions.find((v) => v.version === vParam) ?? current;
  const reqs = useApi<{ requirements: Requirement[] }>(noticeId && version ? `/api/notices/${noticeId}/versions/${version.version}/requirements` : null);
  const audit = useApi<Audit>("/api/audit");

  const sheetMode = useMedia("(max-width:1023px)"), stacked = useMedia("(max-width:1279px)"), phone = useMedia("(max-width:479px)");
  const rowParam = url.searchParams.get("row");
  const [chg, setChg] = useState(""), [evf, setEvf] = useState("");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [tab, setTab] = useState<[string, number] | null>(null);
  const [stat, setStat] = useState<{ msg: string; bad?: boolean }>({ msg: "" });
  const tbody = useRef<HTMLTableSectionElement>(null), dlg = useRef<HTMLDialogElement>(null), origin = useRef<[string, number] | null>(null);

  const rows = reqs.data?.requirements ?? [];
  const shown = useMemo(() => rows.filter((r) => (!chg || r.change === chg) && (!evf || r.status === evf)), [rows, chg, evf]);
  // The standing page always shows something from 1024px up: the amended staffing requirement by default.
  const cur = rows.find((r) => r.id === rowParam) ?? (sheetMode ? null : rows.find((r) => r.id === "R-12") ?? rows[0] ?? null);
  const names = useMemo(() => new Map(session!.members.map((m) => [m.id, m.display_name])), [session]);
  const name = (id: string | null | undefined) => (id ? names.get(id) ?? id : "nobody");

  const setParam = (k: string, v: string | null, replace = true) => {
    const u = new URL(location.href);
    if (v == null) u.searchParams.delete(k); else u.searchParams.set(k, v);
    if (k === "v" || k === "notice") u.searchParams.delete("row");
    navigate(u.pathname + u.search, replace);
  };
  const tell = (msg: string, bad = false) => { setStat({ msg, bad }); say(msg); };
  const cell = (id: string, k: number) => tbody.current?.querySelector<HTMLTableRowElement>(`tr[data-id="${CSS.escape(id)}"]`)?.cells[k];
  const focusCell = (id: string, k: number) => { setTab([id, k]); cell(id, k)?.focus(); };

  const openRow = (id: string, k: number, quiet = false) => {
    origin.current = [id, k];
    setTab([id, k]);
    setParam("row", id);
    if (sheetMode) setSheetOpen(true);
    const r = rows.find((x) => x.id === id);
    if (!r || quiet) return;
    const msg = `Showing ${id} in ${docName(detail.data!.versions, r.source.notice_version)}, page ${r.source.page_no} of ${r.source.page_count}.`;
    // In the sheet its title bar already says this, so the visible status line is kept for the result of an action.
    if (sheetMode) { setStat({ msg: "" }); say(msg); } else tell(msg);
  };
  // A row named in the URL (from the landing page) is scrolled to and opened once the matrix has loaded.
  const arrived = useRef(false);
  useEffect(() => {
    if (arrived.current || !rows.length) return;
    arrived.current = true;
    if (!rowParam || !rows.some((r) => r.id === rowParam)) return;
    cell(rowParam, 0)?.scrollIntoView({ block: "center" });
    setTab([rowParam, 0]); origin.current = [rowParam, 0];
    if (sheetMode) setSheetOpen(true);
  }, [rows, rowParam, sheetMode]);

  useEffect(() => {
    const d = dlg.current;
    if (!d) return;
    if (sheetMode && sheetOpen && cur && !d.open) d.showModal();
    if ((!sheetMode || !sheetOpen) && d.open) d.close();
  }, [sheetMode, sheetOpen, cur]);
  const onSheetClose = () => {
    setSheetOpen(false); setStat({ msg: "" });
    const o = origin.current;
    if (o) requestAnimationFrame(() => focusCell(o[0], o[1]));   // focus returns to the cell that opened the sheet
  };

  // APG data grid keys. Left and Right follow the order the cells have on screen, which differs when rows are stacked.
  const ORDER = !stacked ? [0, 1, 2, 3, 4, 5] : sheetMode ? [0, 2, 4, 1, 3, 5] : [0, 2, 3, 4, 5, 1];   // 1024 to 1279: ID, change, class, evidence, source, then the title line
  const onKey = (e: KeyboardEvent) => {
    const td = (e.target as HTMLElement).closest("td");
    if (!td || !shown.length) return;
    const id = td.parentElement!.dataset.id!;
    let r = shown.findIndex((x) => x.id === id), k = ORDER.indexOf(td.cellIndex);
    const whole = e.ctrlKey || e.metaKey;
    switch (e.key) {
      case "ArrowDown": r++; break; case "ArrowUp": r--; break; case "ArrowRight": k++; break; case "ArrowLeft": k--; break;
      case "PageDown": r += 8; break; case "PageUp": r -= 8; break;
      case "Home": k = 0; if (whole) r = 0; break; case "End": k = 5; if (whole) r = shown.length - 1; break;
      case "Enter": case " ": e.preventDefault(); openRow(id, td.cellIndex); return;
      default: return;
    }
    e.preventDefault();
    focusCell(shown[Math.max(0, Math.min(shown.length - 1, r))]!.id, ORDER[Math.max(0, Math.min(5, k))]!);
  };
  const tabStop = tab && shown.some((r) => r.id === tab[0]) ? tab : shown[0] ? [shown[0].id, 0] as [string, number] : null;

  /* ---------- mutations ---------- */
  const [busy, setBusy] = useState(false);
  const mutate = async (path: string, method: string, body: object, done: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await api<{ requirement: Requirement }>(path, method, body);
      reqs.set((d) => ({ ...d, requirements: d.requirements.map((r) => (r.id === res.requirement.id ? res.requirement : r)) }));
      tell(done);
      void audit.reload();
    } catch (e) {
      const err = e as ApiError;
      tell(err.message, true);
      if (err.status === 409) void reqs.reload();
    } finally { setBusy(false); }
  };

  /* ---------- analysis job for the version on screen ---------- */
  const job = detail.data?.jobs.find((j) => (JSON.parse(j.input) as { version: number }).version === version?.version) ?? null;
  const active = job?.status === "queued" || job?.status === "running";
  const pendingKey = useRef<string | null>(null);
  const [jobMsg, setJobMsg] = useState("");
  const wasActive = useRef(false);
  useEffect(() => {
    if (active) { wasActive.current = true; const t = setTimeout(() => void detail.reload(), 800); return () => clearTimeout(t); }
    if (wasActive.current && job) {
      wasActive.current = false;
      void reqs.reload(); void audit.reload();
      const res = job.result ? JSON.parse(job.result) as { inserted: number; unverified: number; unreadable?: number; matching: { proposed: number; downgraded: number } | null; matching_error: string | null } : null;
      const m = job.status === "reviewable" && res ? `${job.mode === "recorded" ? "Recorded analysis" : "Live analysis"} finished: ${res.inserted} obligations drafted, ${res.unverified} with a passage that could not be verified${res.unreadable ? `, ${res.unreadable} page that could not be read` : ""}.`
          + (res.matching ? ` ${res.matching.proposed} evidence matches proposed${res.matching.downgraded ? `, ${res.matching.downgraded} claim of support refused because its evidence quote was not found` : ""}.` : ` Evidence matching did not run: ${FAIL[res.matching_error ?? ""] ?? "the provider returned an error."}`)
        : job.status === "cancelled" ? "Analysis cancelled. Nothing was saved." : `Analysis failed. ${FAIL[job.error ?? ""] ?? "The provider returned an error. No result was saved."}`;
      setJobMsg(m); say(m);
    }
  }, [active, job, detail.data]);
  const analyze = async () => {
    // One key per intent: a double click or a retry after a network error reuses the same job.
    pendingKey.current ??= newKey();
    setJobMsg("Analysis queued.");
    try {
      await api(`/api/notices/${noticeId}/versions/${version!.version}/analyze`, "POST", { idempotency_key: pendingKey.current });
      pendingKey.current = null; wasActive.current = true;
      await detail.reload();
    } catch (e) { setJobMsg((e as ApiError).message + " Use the button to try again."); say((e as ApiError).message); }
  };
  const cancel = async () => {
    try { await api(`/api/jobs/${job!.id}/cancel`, "POST"); } catch (e) { setJobMsg((e as ApiError).message); }
    await detail.reload();
  };

  if (notices.error) return <Failure error={notices.error} retry={notices.reload} />;
  if (detail.error) return <Failure error={detail.error} retry={detail.reload} />;
  const pilot = session!.workspace.kind === "pilot", live = session!.live;
  const uploaded = (id: string) => { void notices.reload(); void detail.reload(); void reqs.reload(); setParam("notice", id, false); };
  // The public sample is the recorded example. Opening it from a pilot workspace replaces the pilot session, so the control says so.
  const openSample = async () => { await api("/api/demo/start", "POST", {}); location.assign("/dossier?v=2"); };
  if (!detail.data || !version) {
    if (notices.data && !noticeId) return (
      <div className="wrap"><div className="state">
        <h1 tabIndex={-1}>No solicitations yet</h1>
        {pilot ? <><p>Upload the solicitation you are deciding on. BidPilot stores its page text, and you can then run an analysis.</p>{canEdit ? <Upload noticeId={null} noticeLabel={null} onDone={uploaded} /> : <p className="why">Readers cannot upload.</p>}</>
          : <p>This workspace has no notices. Reset the sample to restore the synthetic case.</p>}
      </div></div>);
    return <div className="wrap"><p className="state loading" aria-busy="true">Loading the dossier</p></div>;
  }
  const d = detail.data, vName = versionName(version), isCur = version.is_current === 1;
  const moved = current && [...d.versions].reverse().find((v) => v.version < current.version && v.response_due !== current.response_due);
  const due = (v: NoticeVersion) => fmtDue(v.response_due, v.response_due_tz, v.response_due_has_time, phone);
  const unread = d.unreadable_pages.filter((u) => u.notice_version === version.version);
  const unowned = rows.filter((r) => r.status === "unassigned" && !r.ignored).length;
  const recorded = rows.some((r) => r.provenance.recorded) || job?.mode === "recorded";

  const viewer = cur && <Viewer key={cur.id} r={cur} versions={d.versions} rowCurrent={isCur} busy={busy} stat={stat} name={name}
    onAssign={(who) => mutate(`/api/requirements/${cur.id}/assignment`, "PUT", { version: cur.match!.version, member_id: who }, `${cur.id} assigned to ${name(who)}. Logged.`)}
    onReview={(decision) => mutate(`/api/requirements/${cur.id}/review`, "POST", { version: cur.match!.version, decision },
      decision === "approved" ? `${cur.id} approved by ${session!.member.display_name}. Logged.` : decision === "rejected" ? `${cur.id} match rejected. It will be exported as an open gap. Logged.` : `${cur.id} decision undone. Logged.`)}
    onIgnore={() => mutate(`/api/requirements/${cur.id}`, "PATCH", { version: cur.version, ignored: !cur.ignored },
      cur.ignored ? `${cur.id} restored. Logged.` : `${cur.id} ignored. It stays in the matrix and can be restored. Logged.`)}
    onEdit={(text) => mutate(`/api/requirements/${cur.id}`, "PATCH", { version: cur.version, reviewer_edit: text }, text ? `Wording of ${cur.id} saved. It will survive reanalysis. Logged.` : `Reviewer wording of ${cur.id} removed. Logged.`)} />;

  return (
    <div className="dossier">
      <div className="matrix wrap">
        <div className="d-head">
          <div>
            <p className="eyebrow ph-hide">{pilot ? "Procurement dossier" : "Procurement dossier · synthetic sample"}</p>
            <h1 tabIndex={-1}>{version.title}</h1>
            <p className="meta ph-hide">{dotted(d.id, version.agency, d.company && `prepared for ${d.company.legal_name}`)}</p>
          </div>
          {!version.response_due
            // The notice itself states no due date (an upload). Show what the analysis drafted, and say that it is a draft.
            ? (version.drafted_due
              ? <p className="due drafted"><span className="lbl">{phone ? "Due (drafted)" : "Offers due, as drafted"}</span><strong>{version.drafted_due.deadline}</strong>
                  <small>Drafted from page {version.drafted_due.page_no} by the analysis, not yet confirmed by a person.{version.drafted_due.other_dates > 0 ? " Another passage gives a different date: read both." : ""}{" "}
                    <button className="linkish" onClick={() => openRow(version.drafted_due!.requirement_id, 0)}>Open {version.drafted_due.requirement_id}</button></small></p>
              : <p className="due drafted"><span className="lbl">{phone ? "Due" : "Offers due"}</span><strong>{version.requirement_count ? "No offer due date found" : "Not yet analyzed"}</strong>
                  <small className="ph-hide">{version.requirement_count ? "The analysis drafted no obligation that states when offers are due. Read the document for the date." : "This document states no due date of its own. An analysis drafts one from its pages."}</small></p>)
            : isCur
            ? <p className="due"><span className="lbl">{phone ? "Due" : "Offers due"}</span><strong>{due(version)}</strong>
                {moved && <small><span className="sr">superseded date: </span><del>{due(moved)}</del><span className="ph-hide"> moved by {vName}</span></small>}</p>
            : <p className="due old"><span className="lbl">{phone ? "Was due" : "Offers were due (superseded)"}</span><strong><del>{due(version)}</del></strong>
                {current && <small>Now {due(current)}<span className="ph-hide">, per {versionName(current)}</span></small>}</p>}
        </div>

        {/* On a phone the version history and the filters share one horizontally scrollable row. */}
        <div className="toolrow">
          <ol className="vers" aria-label="Version history">
            {d.versions.map((v) => (
              <li key={v.version}><button aria-current={v.version === version.version ? "true" : undefined} onClick={() => { setChg(""); setEvf(""); setJobMsg(""); setParam("v", v.is_current ? null : String(v.version), false); }}>
                {versionName(v)}{v.posted_date && <span className="vd">, {fmtDate(v.posted_date)}</span>}{v.is_current ? " (current)" : ""}</button></li>
            ))}
          </ol>
          <div className="filters">
            <div className="chips" role="group" aria-label="Filter by change">
              {["", "changed", "new", "deleted", "unchanged"].map((v) => (
                <button key={v} className="chip" aria-pressed={chg === v} onClick={() => { setChg(v); say(`${rows.filter((r) => (!v || r.change === v) && (!evf || r.status === evf)).length} of ${rows.length} obligations shown.`); }}>
                  {v ? CHG[v] : "All"}{reqs.data && <i>{v ? rows.filter((r) => r.change === v).length : rows.length}</i>}</button>
              ))}
            </div>
            <label>Evidence
              <select value={evf} onChange={(e) => { setEvf(e.target.value); say(`${rows.filter((r) => (!chg || r.change === chg) && (!e.target.value || r.status === e.target.value)).length} of ${rows.length} obligations shown.`); }}>
                <option value="">Any</option><option value="supported">Supported</option><option value="gap">Gap, has an owner</option><option value="unassigned">Unassigned</option><option value="not_assessed">Not assessed</option>
              </select>
            </label>
          </div>
        </div>

        {!isCur && <div className="panel old"><p><b>You are viewing {vName}, a superseded version.</b> {version.amendment_summary ?? "This is the solicitation as first issued."} The current version is {current ? versionName(current) : "not loaded"}.</p></div>}
        {isCur && version.amendment_summary && <p className="note amd-note">{vName}: {version.amendment_summary}</p>}

        {(version.recorded_available || job || pilot) && (
          <div className="panel">
            <p><b>Analysis of {vName}.</b> {!pilot ? "This workspace replays a recorded example through the same passage and evidence checks a live result would get. No model is called."
              : live.available ? "Live analysis calls the Claude API once to list obligations and once to compare them with your evidence. Every quote is then checked against the stored text."
              : live.message}</p>
            <div className="row">
              {active
                ? <><span className="loading" aria-busy="true">Analysis {job!.status}</span><button className="btn quiet" onClick={() => void cancel()} disabled={!canEdit}>Cancel</button></>
                : pilot ? <button className="btn" onClick={() => void analyze()} disabled={!canEdit || !live.available}>{job ? "Run the live analysis again" : "Run the live analysis"}</button>
                : <button className="btn" onClick={() => void analyze()} disabled={!canEdit || !version.recorded_available}>{job ? "Run the recorded analysis again" : "Run the recorded analysis"}</button>}
              {pilot && !live.available && <button className="btn quiet" onClick={() => void openSample()}>Open the recorded example instead (leaves this pilot workspace)</button>}
              {!canEdit && <span className="why">Readers cannot start an analysis.</span>}
              {job && !active && <span className="note">Last run: {job.status}{job.status === "failed" ? `: ${FAIL[job.error ?? ""] ?? job.error}` : ""}{job.mode === "recorded" ? ", recorded example" : ", live"}, {fmtStamp(job.updated_at)}</span>}
            </div>
            <p className="stat" role="status">{jobMsg}</p>
          </div>
        )}

        {unread.map((u) => <UnreadPage key={`${u.document_id}/${u.page_no}`} u={u} />)}
        <p className="count">{!reqs.data ? "\u00a0" : <>{shown.length} of {rows.length} obligations shown · {unowned} with no owner{recorded && !phone ? " · Recorded example, not a live analysis" : ""}</>}</p>

        {reqs.error ? <Failure error={reqs.error} retry={reqs.reload} />
          : reqs.loading && !reqs.data ? <p className="state loading" aria-busy="true">Loading obligations</p>
          : !rows.length ? <div className="state"><h2>No obligations for {vName} yet</h2><p>{version.recorded_available ? "This version has not been analyzed. Run the recorded analysis above to draft its obligations." : "Nothing has been extracted from this version."}</p></div>
          : !shown.length ? <div className="state"><p>No obligations match these filters.</p><button className="btn quiet" onClick={() => { setChg(""); setEvf(""); }}>Clear filters</button></div>
          : (
          <table className="grid" role="grid" aria-label="Compliance matrix. Arrow keys move between cells, Enter shows the source passage." aria-rowcount={shown.length}>
            <thead><tr><th>ID</th><th>Requirement</th><th>{isCur && version.amendment_number ? `Amd ${version.amendment_number}` : "Change"}</th><th>Class</th><th>Evidence</th><th>Source</th></tr></thead>
            <tbody ref={tbody} onKeyDown={onKey}>
              {shown.map((r) => {
                const t = (k: number) => ({ tabIndex: tabStop && tabStop[0] === r.id && tabStop[1] === k ? 0 : -1, onFocus: () => setTab([r.id, k]) });
                return (
                  <tr key={r.id} data-id={r.id} aria-selected={cur?.id === r.id} className={r.ignored ? "ign" : undefined}
                    onClick={(e) => { const k = ((e.target as HTMLElement).closest("td") as HTMLTableCellElement | null)?.cellIndex ?? 0; cell(r.id, k)?.focus(); openRow(r.id, k); }}>
                    <td {...t(0)}>{r.id}</td>
                    <td {...t(1)}>{title(r)}{r.ignored && <> <span className="tag igt">Ignored</span></>}{r.stale && <> <span className="tag igt">Stale</span></>}{r.span_status !== "verified" && <> <span className="tag igt e-gap">Not verified</span></>}{r.conflicts.length > 0 && <> <span className="tag igt e-gap">Conflict</span></>}</td>
                    <td {...t(2)}><span className={`tag c-${r.change}`}>{CHG[r.change]}</span></td>
                    <td {...t(3)}>{CLASS[r.classification]}</td>
                    <td {...t(4)}>{r.approved_fact ? <span className="tag e-approved">Approved</span> : <span className={`tag e-${r.status}`}>{EV[r.status]}</span>}{r.status === "gap" && <span className="own">{name(r.match!.assigned_to)}</span>}</td>
                    <td {...t(5)}>p. {r.source.page_no} <span className="sv">{docName(d.versions, r.source.notice_version).replace("Amendment", "Amd")}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        <details className="log" open>
          <summary>Review log (saved in this sample workspace)</summary>
          {audit.error ? <p className="note">The log did not load. <button className="btn quiet" onClick={() => void audit.reload()}>Try again</button></p> : (
            <ol>
              {audit.data?.events.filter((e) => !e.action.startsWith("demo.")).length ? null : <li className="note">No reviewer decisions yet. Assign a gap, approve a match or ignore a row and it is recorded here.</li>}
              {audit.data?.events.filter((e) => !e.action.startsWith("demo.")).map((e) => <li key={e.id}><time dateTime={e.at}>{fmtStamp(e.at)}</time>{describe(e, name)}</li>)}
            </ol>
          )}
        </details>

        <details className="log">
          <summary>Opportunities, past awards and source freshness</summary>
          {notices.data && <>
            {pilot && canEdit && <><h3>Upload</h3><Upload noticeId={d.id} noticeLabel={`${d.id}, ${version.title}`} onDone={uploaded} /></>}
            <h3>Current opportunities</h3>
            <ol>{notices.data.opportunities.map((o) => (
              <li key={o.external_id}><button className="btn quiet" aria-pressed={o.external_id === d.id} onClick={() => setParam("notice", o.external_id, false)}>{o.external_id}</button> {o.title}. Due {fmtDue(o.response_due, o.response_due_tz, o.response_due_has_time)}. {o.version_count} version{o.version_count === 1 ? "" : "s"}, {o.document_count} document{o.document_count === 1 ? "" : "s"}.</li>
            ))}</ol>
            <h3>Historical awards (context only, not open for offers)</h3>
            <ol>{notices.data.awards.map((o) => <li key={o.external_id}><b>{o.external_id}</b> {o.title}. {o.agency}. Awarded {fmtDate(o.posted_date)}.</li>)}</ol>
            <h3>Sources</h3>
            <ol>{notices.data.refresh.map((r) => (
              <li key={r.source}><b>{r.source}</b> {r.last_error ? <><span className="tag e-gap">Refresh failed</span> {fmtDate(r.last_attempt_at, "never")}: {r.last_error} Showing data from {fmtDate(r.last_ok_at, "never")}.</>
                : r.last_ok_at ? <>Fresh as of {fmtDate(r.last_ok_at, "never")}.</> : <><span className="tag">Not connected</span> No refresh has run. This build ships a committed synthetic snapshot instead.</>}</li>
            ))}</ol>
          </>}
        </details>
      </div>

      <aside className="side" aria-label="Source viewer">{!sheetMode && (viewer || <p className="note">Select an obligation to read its source page.</p>)}</aside>
      <dialog ref={dlg} className="sheet-dlg" aria-label="Source passage" onClose={onSheetClose}>
        <div className="s-bar"><b>{cur ? `${cur.id} · ${docName(d.versions, cur.source.notice_version)}, page ${cur.source.page_no}` : ""}</b><button className="btn quiet" onClick={() => dlg.current?.close()}>Back to matrix</button></div>
        <div className="s-body">{sheetMode && sheetOpen && viewer}</div>
      </dialog>
    </div>
  );
}

function describe(e: Audit["events"][number], name: (id: string | null) => string): string {
  const det = e.detail ? JSON.parse(e.detail) as { to?: string | null; from?: string | null; version?: number } : {};
  const what: Record<string, string> = {
    "requirement.edit": det.to ? `reworded ${e.subject}: "${det.to}"` : `removed the reviewer wording on ${e.subject}`,
    "requirement.ignore": `ignored ${e.subject}`, "requirement.restore": `restored ${e.subject}`,
    "match.assign": det.to ? `assigned the gap on ${e.subject} to ${name(det.to)}` : `removed the owner from ${e.subject}`,
    "match.approve": `approved the evidence match on ${e.subject}`, "match.reject": `rejected the evidence match on ${e.subject}`, "match.reopen": `undid the decision on ${e.subject}`,
    "job.create": `started an analysis of version ${det.version ?? ""}`, "job.cancel": "cancelled an analysis", "export.create": "created an export snapshot",
  };
  return `${e.actor_name} ${what[e.action] ?? e.action}.`;
}

// A page the analysis reported as unreadable. Its stored text is shown on request so a person can review it.
function UnreadPage({ u }: { u: Detail["unreadable_pages"][number] }) {
  const [open, setOpen] = useState(false);
  const page = useApi<Page>(open ? `/api/documents/${u.document_id}/pages/${u.page_no}` : null);
  return (
    <details className="warn unread" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary><b>Page {u.page_no} of {u.page_count} could not be read. Review it by hand.</b> {u.filename}. Nothing was drafted from it.</summary>
      {page.error ? <p role="alert">{page.error.message} <button className="btn quiet" onClick={() => void page.reload()}>Try again</button></p>
        : !page.data ? <p className="loading" aria-busy="true">Loading the page</p>
        : <div className="page scan" role="region" tabIndex={0} aria-label={`Stored text of page ${u.page_no}, as read`}><PageText text={page.data.text} span={null} gone={false} /></div>}
    </details>
  );
}

/* ---------- the source viewer ---------- */

function PageText({ text, span, gone }: { text: string; span: { start: number; end: number } | null; gone: boolean }) {
  const out: ReactNode[] = [];
  let at = 0;
  const paras = text.split("\n\n"), solo = paras.length === 1;   // uploaded text has no blank-line structure: shown as read, line breaks kept
  paras.forEach((para, i) => {
    const start = text.indexOf(para, at), end = start + para.length;
    at = end;
    if (i === 0 && !solo) return void out.push(<h3 key={i}>{para}</h3>);
    const num = solo ? "" : /^\S+/.exec(para)?.[0] ?? "";
    const body = (from: number, to: number) => text.slice(Math.max(from, start + num.length), Math.max(to, start + num.length));
    const hit = span && span.start < end && span.end > start ? span : null;
    out.push(<p key={i} className={solo ? "pre" : undefined}>{num && <b>{num}</b>}{hit
      ? <>{body(start, hit.start)}<mark className={gone ? "gone" : undefined} data-hit>{text.slice(Math.max(hit.start, start), Math.min(hit.end, end))}</mark>{body(hit.end, end)}</>
      : body(start, end)}</p>);
  });
  return <>{out}</>;
}

function Viewer({ r, versions, rowCurrent, busy, stat, name, onAssign, onReview, onIgnore, onEdit }: {
  r: Requirement; versions: NoticeVersion[]; rowCurrent: boolean; busy: boolean; stat: { msg: string; bad?: boolean }; name: (id: string | null | undefined) => string;
  onAssign: (who: string) => void; onReview: (d: "approved" | "rejected" | "proposed") => void; onIgnore: () => void; onEdit: (text: string | null) => void;
}) {
  const { session, canEdit, readOnlyWhy } = useApp();
  const [old, setOld] = useState(false);          // read the superseded original instead
  const [who, setWho] = useState(r.match?.assigned_to ?? "");
  const [draft, setDraft] = useState(r.reviewer_edit ?? "");
  const [local, setLocal] = useState("");
  useEffect(() => setLocal(""), [stat]);          // a fresh status from an action replaces a local hint
  const src = old && r.supersedes ? { document_id: r.supersedes.document_id, page_no: r.supersedes.page_no } : r.source;
  const page = useApi<Page>(`/api/documents/${src.document_id}/pages/${src.page_no}`);
  const box = useRef<HTMLDivElement>(null);
  const p = page.data;
  const superseded = old || r.change === "deleted" || !rowCurrent;
  // The highlight comes only from offsets the server verified against this page. For the superseded page it is recomputed from the old row.
  const span = !p ? null : old ? null : r.span;
  const oldSpan = useMemo(() => { if (!old || !p || !r.supersedes) return null; const i = p.text.indexOf(r.supersedes.quote); return i < 0 ? null : { start: i, end: i + r.supersedes.quote.length }; }, [old, p, r.supersedes]);
  const mark = old ? oldSpan : span;

  const scrollToHit = useCallback(() => {
    const hit = box.current?.querySelector<HTMLElement>("[data-hit]"), b = box.current;
    if (!hit || !b) return;
    if (b.scrollHeight > b.clientHeight + 4) b.scrollTop = hit.offsetTop - b.clientHeight / 3;
    else hit.scrollIntoView({ block: "center" });
  }, []);
  useEffect(scrollToHit, [p, old, scrollToHit]);

  const m = r.match, vName = p ? (versions.find((v) => v.version === p.notice_version) ? versionName(versions.find((v) => v.version === p.notice_version)!) : `Version ${p.notice_version}`) : "";
  const gapLike = r.status === "gap" || r.status === "unassigned";
  const off = busy || !canEdit;

  return (
    <div className="viewer">
      <div>
        <p className="eyebrow">{r.id} · {CHG[r.change]} · {CLASS[r.classification]}{r.ignored ? ` · Ignored by ${name(r.ignored.by)}` : ""}</p>
        <h2>{title(r)}</h2>
        {r.reviewer_edit && <p className="note">Reviewer wording. Drafted as: {r.obligation}</p>}
      </div>
      {page.error ? <div className="warn" role="alert"><b>The source page did not load.</b> {page.error.message} <button className="btn quiet" onClick={() => void page.reload()}>Try again</button></div>
        : !p ? <p className="loading" aria-busy="true">Loading the source page</p> : <>
        <p className="cite"><span className={superseded ? "old" : undefined}>{vName}, {issued(p.posted_date)}{superseded ? " (superseded)" : ""}</span><span>Page {p.page_no} of {p.page_count}</span></p>
        {!old && r.conflicts.map((c) => <p key={c.id} className="warn"><b>Conflict flagged with {c.id}.</b> {c.reason} The two passages cannot both be followed. Read both before relying on either; nothing has been resolved for you.</p>)}
        {!old && r.span_count > 1 && <p className="note">This wording appears {r.span_count} times on the page. The first occurrence is highlighted.</p>}
        {p.unreadable === 1 && <p className="warn"><b>This page could not be read.</b> Review it by hand before relying on anything drafted from it.</p>}
        {!old && r.span_status !== "verified" && <p className="warn"><b>Passage not verified.</b> {r.span_status === "ambiguous" ? "The quoted wording appears more than once on this page" : "The quoted wording could not be matched to the text of this page"}
          {p.text_quality !== "text" ? " (low-confidence scan)" : ""}, so nothing is highlighted and the row is marked uncertain. Quoted as: "{r.quote}" Read the page before relying on this row.</p>}
        <div ref={box} className={"page" + (p.text_quality !== "text" ? " scan" : "")} role="region" tabIndex={0} aria-label={`${vName}, page ${p.page_no} of ${p.page_count}, full page text`}>
          <p className="run"><span>{r.notice_id} · {vName}</span><span>{dotted(p.filename, session!.workspace.kind !== "pilot" && "synthetic")}</span></p>
          <PageText text={p.text} span={mark} gone={superseded} />
          <p className="foot">Page {p.page_no} of {p.page_count}</p>
        </div>
      </>}
      {r.supersedes && r.change !== "deleted" && r.supersedes.document_id !== r.source.document_id && (
        <div className="links"><button className="btn quiet" aria-pressed={old} onClick={() => setOld(!old)}>
          {old ? "Showing the superseded original" : `Read the superseded original, page ${r.supersedes.page_no}`}</button></div>
      )}
      {r.change === "changed" && r.supersedes && (
        <div className="was diff-on"><span className="lbl">Wording changed from the original</span>
          {runs(diffWords(r.supersedes.quote, r.quote)).map(([op, t], i) => <span key={i}>{i > 0 && " "}{op === 0 ? t : op < 0 ? <del>{t}</del> : <ins>{t}</ins>}</span>)}</div>
      )}
      <dl className="facts">
        <dt>Responsible</dt><dd>{r.responsible_party === "Contractor" ? "Contractor, after award" : r.responsible_party === "Offeror" ? "Offeror, in the offer" : r.responsible_party ?? "Not stated"}</dd>
        <dt>Deadline</dt><dd>{r.deadline ?? (r.deadline_drop_reason === "not_a_deadline" ? "No date stated. A phrase was drafted here, but it is not a calendar date or a counted period, so it was not kept as a deadline. Read the passage for when the duty applies."
          : r.deadline_dropped ? "Deadline not found on the page. One was drafted, but its wording is not in the passage or on this page, so it was not kept." : "No date stated")}{r.supersedes && r.supersedes.deadline && r.supersedes.deadline !== r.deadline ? <> <del>{r.supersedes.deadline}</del></> : null}</dd>
        <dt>Evidence</dt><dd>{m ? <><b>{EV[r.status]}{r.status === "gap" ? `, owner ${name(m.assigned_to)}` : ""}.</b> {m.evidence_title ? `${m.evidence_title}${m.evidence_holder ? ` (${m.evidence_holder})` : ""}: ` : ""}{ASSESS[m.assessment]}. {m.rationale}
          {m.evidence_quote && <> Quoted from the item{m.evidence_quote_verified ? "" : " (NOT found in the item)"}: "{m.evidence_quote}"</>}
          {m.decided_by_rule && <> <span className="tag">Set by rule</span></>}
          {m.validity_date_missing && <> <b>Validity date missing: this cannot count as full support.</b></>}
          {m.expired_before_due && <> <b>Expired {m.evidence_valid_to}, before the offer is due.</b></>}</> : r.change === "deleted" ? "Deleted by the amendment. No evidence is needed." : "Not assessed. No evidence match has been drafted for this row."}</dd>
        {m && <><dt>Review</dt><dd>{m.review_status === "approved" ? (r.approved_fact ? `Approved by ${name(m.reviewed_by)}. Exported as an approved fact.` : `Marked approved by ${name(m.reviewed_by)}, but it no longer qualifies: ${r.approval_blocked}`)
          : m.review_status === "rejected" ? `Rejected by ${name(m.reviewed_by)}. Exported as an open gap.` : r.approvable ? "Proposed. Waiting for a reviewer. Exported as an open gap until approved." : "Open gap."}</dd></>}
        <dt>Drafted by</dt><dd>{r.provenance.recorded ? `${session!.recorded_label}. ` : "Live analysis. "}{r.provenance.model} · {r.provenance.prompt_version} · run {r.provenance.run_id}</dd>
      </dl>

      <p className={"stat" + (stat.bad ? " bad" : "")} role="status">{local || stat.msg}</p>
      <div className="acts">
        {m && gapLike && <>
          <label><span className="sr">Owner for this gap</span>
            <select value={who} disabled={off} onChange={(e) => setWho(e.target.value)}>
              <option value="">Choose an owner</option>
              {session!.members.map((x) => <option key={x.id} value={x.id}>{x.display_name}</option>)}
            </select></label>
          <button className="btn" disabled={off} onClick={() => (who ? onAssign(who) : setLocal("Choose an owner first."))}>{r.status === "gap" ? "Reassign" : "Assign gap"}</button>
        </>}
        {m && m.review_status === "proposed" && <button className="btn" disabled={off || !r.approvable} onClick={() => onReview("approved")}>Approve match</button>}
        {m && m.review_status === "proposed" && r.approvable && <button className="btn danger" disabled={off} onClick={() => onReview("rejected")}>Reject match</button>}
        {m && m.review_status !== "proposed" && <button className="btn quiet" disabled={off} onClick={() => onReview("proposed")}>Undo decision</button>}
        {r.change !== "deleted" && <button className="btn quiet" disabled={off} onClick={onIgnore}>{r.ignored ? "Restore requirement" : "Ignore requirement"}</button>}
        {readOnlyWhy ? <p className="why">{readOnlyWhy}</p> : m && m.review_status === "proposed" && !r.approvable ? <p className="why">Approve is off: {r.approval_blocked}</p> : null}
      </div>
      {r.change !== "deleted" && (
        <details className="edit">
          <summary>{r.reviewer_edit ? "Edit reviewer wording" : "Reword this requirement"}</summary>
          <form onSubmit={(e) => { e.preventDefault(); const t = draft.trim(); if (!t) return setLocal("Write the wording first."); onEdit(t); }}>
            <label><span className="sr">Requirement wording for {r.id}</span>
              <textarea value={draft} maxLength={500} disabled={off} onChange={(e) => setDraft(e.target.value)} placeholder={r.obligation} /></label>
            <div className="row">
              <button className="btn" disabled={off}>Save wording</button>
              {r.reviewer_edit && <button type="button" className="btn quiet" disabled={off} onClick={() => { setDraft(""); onEdit(null); }}>Use the drafted wording</button>}
            </div>
            <p className="note">Your wording is kept when the document is analyzed again. The quoted passage is never edited.</p>
          </form>
        </details>
      )}
    </div>
  );
}
