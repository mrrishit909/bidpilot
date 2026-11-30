// App shell: tiny history router, session, live region. No router or state library.
import { StrictMode, createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { ApiError, api, useApi, useMedia, type SessionInfo } from "./api";
import { Landing } from "./Landing";
import { Dossier } from "./Dossier";
import { Brief, Evidence, ExportPage, NotFound, Review, Shared, Usage } from "./Pages";
import { Login, Pricing } from "./Pilot";

/* ---------- routing ---------- */
const listen = (f: () => void) => { addEventListener("popstate", f); return () => removeEventListener("popstate", f); };
export const useUrl = () => new URL(useSyncExternalStore(listen, () => location.pathname + location.search), location.origin);
export function navigate(to: string, replace = false) {
  if (to === location.pathname + location.search) return;
  history[replace ? "replaceState" : "pushState"](null, "", to);
  dispatchEvent(new PopStateEvent("popstate"));
}
export function Link({ to, children, ...rest }: { to: string; children: ReactNode; className?: string; "aria-current"?: "page" }) {
  const go = (e: MouseEvent) => { if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; e.preventDefault(); navigate(to); };
  return <a href={to} onClick={go} {...rest}>{children}</a>;
}

/* ---------- session and announcements ---------- */
type Ctx = { session: SessionInfo | null; loading: boolean; error: ApiError | null; reload: () => Promise<void>; start: () => Promise<boolean>; say: (msg: string) => void; canEdit: boolean; readOnlyWhy: string | null };
const AppCtx = createContext<Ctx>(null as never);
export const useApp = () => useContext(AppCtx);

const NAV = [["/", "Overview"], ["/dossier", "Dossier"], ["/evidence", "Evidence"], ["/review", "Review"], ["/export", "Export"], ["/usage", "Usage"]] as const;
const TITLES: Record<string, string> = { "/": "BidPilot: what did the amendment change?", "/dossier": "Dossier NRTA-SYN-26-0042 · BidPilot", "/evidence": "Evidence library · BidPilot",
  "/review": "Review queue · BidPilot", "/export": "Export and share · BidPilot", "/usage": "Usage · BidPilot",
  "/pricing": "Pricing hypothesis and pilot offer · BidPilot", "/login": "Pilot sign-in · BidPilot" };
const PUBLIC = new Set(["/", "/pricing", "/login"]);

function App() {
  const url = useUrl(), path = url.pathname;
  const s = useApi<SessionInfo>("/api/session");
  const [live, setLive] = useState("");
  const [busy, setBusy] = useState(false);
  const [topMsg, setTopMsg] = useState("");
  const phone = useMedia("(max-width:479px)");
  const say = useCallback((msg: string) => { setLive(""); requestAnimationFrame(() => setLive(msg)); }, []);
  const session = s.error?.status === 401 ? null : s.data;
  const start = useCallback(async () => {
    try { await api("/api/demo/start", "POST", {}); await s.reload(); return true; }
    catch (e) { say((e as ApiError).message); return false; }
  }, [s.reload, say]);
  const canEdit = !!session && session.member.role !== "reader";
  const ctx: Ctx = { session, loading: s.loading, error: s.error?.status === 401 ? null : s.error, reload: s.reload, start, say, canEdit,
    readOnlyWhy: session && !canEdit ? `${session.member.display_name} has the reader role, which can read but not change this workspace.` : null };

  const isBrief = path.startsWith("/brief/"), isShared = path.startsWith("/shared/");
  const known = path in TITLES || isBrief || isShared;
  const pilot = session?.workspace.kind === "pilot";
  const first = useRef(true);
  useEffect(() => {
    document.title = TITLES[path] ?? (isBrief ? "Bid brief · BidPilot" : isShared ? "Shared bid brief · BidPilot" : "Page not found · BidPilot");
    document.body.classList.toggle("ws", path === "/dossier");
    if (first.current) { first.current = false; return; }
    scrollTo(0, 0);
    document.querySelector<HTMLElement>("main h1")?.focus();
  }, [path, isBrief]);

  const act = async (what: "reset" | "actor", member?: string) => {
    setBusy(true);
    try {
      if (what === "reset") { await api("/api/demo/reset", "POST"); setTopMsg("Sample restored to its starting state."); }
      else { await api("/api/demo/actor", "POST", { member_id: member }); setTopMsg(""); }
      // Every screen reloads its own data from the restored workspace.
      location.reload();
    } catch (e) { setTopMsg((e as ApiError).message); say((e as ApiError).message); setBusy(false); }
  };

  const signOut = async () => { setBusy(true); try { await api("/api/logout", "POST"); } finally { location.assign("/"); } };
  const controls = session && (pilot ? <>
    <button className="btn" disabled={busy} onClick={() => void signOut()}>Sign out</button>
  </> : <>
    <label><span className="lbl-t">Acting as</span>
      <select value={session.member.id} disabled={busy} onChange={(e) => void act("actor", e.target.value)}>
        {session.members.map((m) => <option key={m.id} value={m.id}>{m.display_name} ({m.role})</option>)}
      </select>
    </label>
    <button className="btn" disabled={busy} onClick={() => void act("reset")}>Reset sample</button>
    {topMsg && <span role="alert">{topMsg}</span>}
  </>);

  return (
    <AppCtx.Provider value={ctx}>
      <a className="skip" href="#main">Skip to content</a>
      <header className="top">
        <div className="wrap">
          <Link className="mark-name" to="/">BidPilot</Link>
          <nav aria-label="Main">
            {NAV.map(([to, label]) => <Link key={to} to={to} aria-current={path === to ? "page" : undefined}>{label}</Link>)}
            <Link className="wide" to="/pricing" aria-current={path === "/pricing" ? "page" : undefined}>Pricing</Link>
          </nav>
        </div>
      </header>
      {session && !PUBLIC.has(path) && !isShared && known && (
        <div className="band">
          <div className="wrap">
            {pilot
              ? <span><b className="ph-hide">Pilot workspace: {session.workspace.name}. </b>{session.live.available ? "Live analysis is available." : session.live.message}</span>
              : <span><b className="ph-hide">Sample workspace, synthetic data. </b>{session.recorded_label}.</span>}
            {phone ? (
              // Phone: one line. The actor switch and reset sit behind a menu so the matrix starts higher.
              <details className="menu">
                <summary>{pilot ? "Account" : "Sample"}</summary>
                <div className="who">{controls}</div>
              </details>
            ) : <span className="who">{controls}</span>}
          </div>
        </div>
      )}
      <main id="main">
        {path === "/" ? <Landing />
          : path === "/dossier" ? <Gate><Dossier url={url} /></Gate>
          : path === "/evidence" ? <Gate><Evidence /></Gate>
          : path === "/review" ? <Gate><Review /></Gate>
          : path === "/export" ? <Gate><ExportPage /></Gate>
          : path === "/usage" ? <Gate><Usage /></Gate>
          : isBrief ? <Gate><Brief id={path.slice(7)} /></Gate>
          : isShared ? <Shared token={path.slice(8)} />
          : path === "/pricing" ? <Pricing />
          : path === "/login" ? <Login />
          : <NotFound />}
      </main>
      <p className="sr" role="status" aria-live="polite">{live}</p>
    </AppCtx.Provider>
  );
}

// Workspace screens need a session. Without one the visitor gets a single explicit start control: nothing is created on page load.
function Gate({ children }: { children: ReactNode }) {
  const { session, loading, error, reload, start } = useApp();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  if (session) return <>{children}</>;
  if (loading) return <div className="wrap"><p className="state loading" aria-busy="true">Loading the workspace</p></div>;
  if (error) return <Failure error={error} retry={reload} />;
  return (
    <div className="wrap"><div className="state">
      <p className="eyebrow">Sample workspace</p>
      <h1 tabIndex={-1}>Open the sample dossier</h1>
      <p>You get your own disposable copy of a fictional solicitation, its two amendments and a fictional vendor's evidence file. No sign-up. It is removed after 24 hours and you can reset it at any time.</p>
      <button className="btn" disabled={busy} onClick={async () => { setBusy(true); setMsg(""); if (!(await start())) { setMsg("The sample could not be started. Try again."); setBusy(false); } }}>
        {busy ? "Starting the sample" : "Start the sample"}
      </button>
      <p className="stat bad" role="alert">{msg}</p>
      <p className="note">Invited to a pilot? <Link to="/login">Sign in to your workspace</Link>.</p>
    </div></div>
  );
}

export function Failure({ error, retry }: { error: ApiError; retry: () => unknown }) {
  return (
    <div className="wrap"><div className="state err" role="alert">
      <h2>This did not load</h2>
      <p>{error.message}</p>
      <button className="btn" onClick={() => void retry()}>Try again</button>
    </div></div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
