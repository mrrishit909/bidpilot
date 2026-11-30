// Pricing with the pilot-interest form, pilot sign-in, PDF upload, and the evidence entry form.
import { useRef, useState, type FormEvent } from "react";
import { ApiError, api } from "./api";
import { Link, navigate, useApp } from "./main";

const MAX_PDF = 2 * 1024 * 1024;

/* ---------- pricing ---------- */
export function Pricing() {
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [msg, setMsg] = useState("");
  const send = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (!f.get("consent")) return setMsg("Tick the consent box so we are allowed to store your details.");
    setState("sending"); setMsg("");
    try {
      await api("/api/pilot-interest", "POST", { email: String(f.get("email") ?? ""), organisation: String(f.get("organisation") ?? "") || undefined, note: String(f.get("note") ?? "") || undefined, consent: true });
      setState("sent");
    } catch (err) { setMsg((err as ApiError).status === 400 ? "Check the email address and try again." : (err as ApiError).message); setState("idle"); }
  };
  return (
    <div className="wrap">
      <div className="p-head">
        <p className="eyebrow">Pricing · hypothesis, not on sale</p>
        <h1 tabIndex={-1}>One price per bid team</h1>
        <p>BidPilot is not for sale yet. The numbers below are what we plan to test with pilot teams, not a published offer. Nothing on this page has been validated with paying customers.</p>
      </div>
      <section className="sec price-grid" aria-label="Price hypothesis">
        <div>
          <h2>$199 per month, per bid team</h2>
          <p className="note">Hypothesis. Competing tools do not publish prices, so this is our starting guess.</p>
          <dl className="kv">
            <dt>People</dt><dd>Up to five: a proposal lead, reviewers and readers.</dd>
            <dt>Solicitations</dt><dd>Four in work at a time, each with every amendment issued for it.</dd>
            <dt>Included</dt><dd>Compliance matrix with page citations, amendment change marks, evidence library, review log, CSV and printable bid brief, share links that expire.</dd>
            <dt>Documents</dt><dd>PDF, up to 2 MB each in the current build.</dd>
            <dt>Not included</dt><dd>Bid submission. BidPilot never submits an offer for you.</dd>
          </dl>
        </div>
        <div>
          <h2>When a team would outgrow it</h2>
          <p>A sixth person, or a fifth solicitation in work at once, is the planned trigger for a second bid team at the same price. We do not know yet whether teams hit the people limit or the solicitation limit first. That is one of the things a pilot measures.</p>
          <h2>Pilot offer</h2>
          <p>30 days on one live solicitation of your own, at no charge and with no card. In return we ask for one 45-minute review call, and your permission to time one thing: how long it takes from receiving the document to a reviewed compliance matrix.</p>
        </div>
      </section>
      <section className="sec" aria-labelledby="pi-h">
        <h2 id="pi-h">Ask about a pilot</h2>
        {state === "sent" ? <p className="panel" role="status"><b>Thank you. Your request is stored.</b> A person will reply by email. Nothing has been charged and no account was created.</p> : (
          <form className="form" onSubmit={(e) => void send(e)}>
            <label>Work email<input name="email" type="email" required maxLength={200} autoComplete="email" /></label>
            <label>Organisation (optional)<input name="organisation" maxLength={200} autoComplete="organization" /></label>
            <label>What are you bidding on? (optional)<textarea name="note" maxLength={1000} /></label>
            <label className="check"><input name="consent" type="checkbox" /> <span>I agree that BidPilot stores these details to reply about a pilot. They are kept privately, are not shown anywhere on this site, and are not shared.</span></label>
            <div className="acts"><button className="btn" disabled={state === "sending"}>{state === "sending" ? "Sending" : "Send request"}</button></div>
            <p className="stat bad" role="alert">{msg}</p>
          </form>
        )}
        <p className="note">Already invited? <Link to="/login">Sign in to your pilot workspace</Link>. Just looking? <Link to="/">See the sample</Link>, which needs no account.</p>
      </section>
    </div>
  );
}

/* ---------- pilot sign-in ---------- */
export function Login() {
  const { reload } = useApp();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const send = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setMsg("");
    try {
      await api("/api/login", "POST", { workspace_id: String(f.get("workspace") ?? ""), invite_code: String(f.get("code") ?? "") });
      await reload();
      navigate("/dossier");
    } catch (err) { setMsg((err as ApiError).status === 400 ? "Enter the workspace ID and the invite code you were sent." : (err as ApiError).message); setBusy(false); }
  };
  return (
    <div className="wrap">
      <div className="p-head">
        <p className="eyebrow">Pilot workspace</p>
        <h1 tabIndex={-1}>Sign in with your invite code</h1>
        <p className="note">Pilot workspaces are created by hand for teams trying BidPilot on their own solicitation. The public sample needs no sign-in.</p>
      </div>
      <form className="form sec" onSubmit={(e) => void send(e)}>
        <label>Workspace ID<input name="workspace" required maxLength={64} autoComplete="username" autoCapitalize="none" spellCheck={false} /></label>
        <label>Invite code<input name="code" type="password" required minLength={8} maxLength={128} autoComplete="current-password" /></label>
        <div className="acts"><button className="btn" disabled={busy}>{busy ? "Signing in" : "Sign in"}</button><Link className="btn quiet" to="/pricing">Ask about a pilot</Link></div>
        <p className="stat bad" role="alert">{msg}</p>
      </form>
    </div>
  );
}

/* ---------- upload: one PDF, text read in the browser ---------- */
type Uploaded = { document_id: string; notice_id: string; version: number; reused: boolean };
type Stored = { page_count: number; text_quality: string; unreadable_pages: number[] };

export function Upload({ noticeId, noticeLabel, onDone }: { noticeId: string | null; noticeLabel: string | null; onDone: (noticeId: string) => void }) {
  const { say } = useApp();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean }>({ text: "" });
  const form = useRef<HTMLFormElement>(null);
  const tell = (text: string, bad = false) => { setMsg({ text, bad }); say(text); };

  const send = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget), file = f.get("file");
    const amend = !!f.get("amend") && !!noticeId, title = String(f.get("title") ?? "").trim();
    if (!(file instanceof File) || !file.name) return tell("Choose a PDF file first.", true);
    if (!amend && !title) return tell("Give the solicitation a title.", true);
    // The same checks run again on the server; these only save a wasted upload.
    if (file.size === 0) return tell("This file is empty. Nothing was uploaded.", true);
    if (file.size > MAX_PDF) return tell(`This file is ${(file.size / 1048576).toFixed(1)} MB. The limit is 2 MB. Nothing was uploaded.`, true);
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (String.fromCharCode(...bytes.subarray(0, 5)) !== "%PDF-") return tell("This is not a PDF: the file does not start with the PDF signature. Nothing was uploaded.", true);
      tell("Reading the text of each page in your browser.");
      let pages: { page_no: number; text: string }[];
      try { pages = await (await import("./pdf")).extractPages(bytes); }
      catch { return tell("The PDF could not be opened. It may be damaged or password protected. Nothing was uploaded.", true); }
      if (!pages.length) return tell("The PDF has no pages. Nothing was uploaded.", true);
      if (pages.length > 500) return tell(`The PDF has ${pages.length} pages. The limit is 500. Nothing was uploaded.`, true);
      tell(`Uploading ${pages.length} page${pages.length === 1 ? "" : "s"}.`);
      const q = new URLSearchParams({ filename: file.name.slice(-120) });
      if (amend) q.set("notice_id", noticeId!); else q.set("title", title);
      const res = await fetch(`/api/documents?${q}`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/pdf" }, body: bytes });
      const up = await res.json().catch(() => null) as (Uploaded & { error?: { message: string } }) | null;
      if (!res.ok || !up) return tell(up?.error?.message ?? `The upload failed (${res.status}).`, true);
      if (up.reused) { tell("This exact file is already in the workspace. Opening it."); return onDone(up.notice_id); }
      const stored = await api<Stored>(`/api/documents/${up.document_id}/pages`, "PUT", { pages });
      form.current?.reset();
      tell(stored.text_quality === "unreadable" ? "Uploaded, but no text could be read from it: it looks like a scan. It is held for manual review and will not be analysed."
        : stored.text_quality === "ocr_low" ? `Uploaded. ${stored.unreadable_pages.length} of ${stored.page_count} pages have no readable text and are held for manual review.`
        : `Uploaded. ${stored.page_count} page${stored.page_count === 1 ? "" : "s"} of text stored.`, stored.text_quality === "unreadable");
      onDone(up.notice_id);
    } catch (err) { tell((err as ApiError).message ?? "The upload failed.", true); }
    finally { setBusy(false); }
  };
  return (
    <form ref={form} className="form upload" onSubmit={(e) => void send(e)} aria-label="Upload a solicitation">
      <label>Solicitation PDF (2 MB at most)<input name="file" type="file" accept="application/pdf,.pdf" disabled={busy} /></label>
      {noticeId && <label className="check"><input name="amend" type="checkbox" disabled={busy} /> <span>This is an amendment to {noticeLabel ?? noticeId}: add it as the next version</span></label>}
      <label>Title, for a new solicitation<input name="title" maxLength={200} disabled={busy} /></label>
      <div className="acts"><button className="btn" disabled={busy}>{busy ? "Working" : "Upload"}</button></div>
      <p className={"stat" + (msg.bad ? " bad" : "")} role="status">{msg.text}</p>
      <p className="note">The text is read in your browser. The file and its page text are stored in this workspace only. Scanned pages are not sent for analysis.</p>
    </form>
  );
}

/* ---------- evidence entry for a pilot ---------- */
export function EvidenceForm({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean }>({ text: "" });
  const send = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const el = e.currentTarget, f = new FormData(el), v = (k: string) => String(f.get(k) ?? "").trim();
    setBusy(true);
    try {
      await api("/api/evidence", "POST", { kind: v("kind"), title: v("title"), holder: v("holder") || null, body: v("body"), valid_from_date: v("from") || null, valid_to_date: v("to") || null });
      el.reset(); setMsg({ text: "Evidence item added." }); onDone();
    } catch (err) { setMsg({ text: (err as ApiError).status === 400 ? "Give the item a title and a description." : (err as ApiError).message, bad: true }); }
    setBusy(false);
  };
  return (
    <details className="edit">
      <summary>Add an evidence item</summary>
      <form className="form" onSubmit={(e) => void send(e)}>
        <label>Kind<select name="kind"><option value="certification">Certification</option><option value="clearance">Clearance</option><option value="insurance">Insurance</option><option value="past_performance">Past performance</option><option value="policy">Policy or plan</option><option value="record">Company record</option><option value="resume">Resume</option></select></label>
        <label>Title<input name="title" required maxLength={200} /></label>
        <label>Holder (optional)<input name="holder" maxLength={200} /></label>
        <label>What it says, in its own words<textarea name="body" required maxLength={4000} /></label>
        <label>Valid from (optional)<input name="from" type="date" /></label>
        <label>Valid to (optional)<input name="to" type="date" /></label>
        <div className="acts"><button className="btn" disabled={busy}>Add item</button></div>
        <p className={"stat" + (msg.bad ? " bad" : "")} role="status">{msg.text}</p>
      </form>
    </details>
  );
}
