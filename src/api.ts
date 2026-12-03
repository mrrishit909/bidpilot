// Fetch wrapper, a small data hook, and formatting shared by the screens. Types come from the Worker so the two cannot drift.
import { useCallback, useEffect, useRef, useState } from "react";
export type { Requirement, Snapshot, Job } from "../worker/domain";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method, credentials: "same-origin", headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw new ApiError(0, "offline", "The server could not be reached. Check your connection and try again."); }
  const data = await res.json().catch(() => null) as { error?: { code?: string; message?: string } } | null;
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? "error", data?.error?.message ?? `Request failed (${res.status}).`);
  return data as T;
}

export type Loaded<T> = { data: T | null; error: ApiError | null; loading: boolean; reload: () => Promise<void>; set: (f: (d: T) => T) => void };

// path null means "do not load". A reload keeps the previous data on screen while it runs.
export function useApi<T>(path: string | null): Loaded<T> {
  const [st, setSt] = useState<{ path: string | null; data: T | null; error: ApiError | null; loading: boolean }>({ path, data: null, error: null, loading: !!path });
  const want = useRef(path);
  want.current = path;
  const reload = useCallback(async () => {
    if (!path) return;
    try {
      const data = await api<T>(path);
      if (want.current === path) setSt({ path, data, error: null, loading: false });
    } catch (e) {
      if (want.current === path) setSt((s) => ({ ...s, path, error: e as ApiError, loading: false }));
    }
  }, [path]);
  useEffect(() => {
    setSt((s) => (s.path === path ? s : { path, data: null, error: null, loading: !!path }));
    void reload();
  }, [path, reload]);
  const set = useCallback((f: (d: T) => T) => setSt((s) => (s.data ? { ...s, data: f(s.data) } : s)), []);
  const fresh = st.path === path;
  return { data: fresh ? st.data : null, error: fresh ? st.error : null, loading: fresh ? st.loading : !!path, reload, set };
}

export function useMedia(q: string): boolean {
  const [m, setM] = useState(() => matchMedia(q).matches);
  useEffect(() => { const l = matchMedia(q); const f = () => setM(l.matches); l.addEventListener("change", f); return () => l.removeEventListener("change", f); }, [q]);
  return m;
}

export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join(""));

export type Member = { id: string; display_name: string; role: "owner" | "reviewer" | "reader" };
export type SessionInfo = { workspace: { id: string; kind: string; name: string; expires_at: string | null }; member: Member; members: Member[]; analysis_mode: "recorded" | "live"; recorded_label: string; live: { available: boolean; reason: string | null; message: string | null } };
export type NoticeVersion = { version: number; title: string; agency: string | null; solicitation_number: string | null; amendment_number: string | null; amendment_summary: string | null;
  posted_date: string | null; response_due: string | null; response_due_tz: string | null; response_due_has_time: number; is_current: number; requirement_count: number; recorded_available: boolean; fetched_at: string; source: string;
  drafted_due: { requirement_id: string; deadline: string; page_no: number; filename: string; other_dates: number } | null };

const TZ: Record<string, string> = { "America/New_York": "ET", "America/Chicago": "CT", "America/Denver": "MT", "America/Los_Angeles": "PT" };
const utc = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...o });

// Due dates are wall time as published. They are formatted as written, never converted to the reader's zone.
// short: no weekday or year, for the one-line due box on a phone.
export function fmtDue(due: string | null, tz: string | null, hasTime: number | boolean, short = false): string {
  if (!due) return "No date stated";
  const d = new Date(due.length <= 10 ? due + "T00:00Z" : due + "Z");
  const day = utc(short ? { month: "short", day: "numeric" } : { weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(d);
  return hasTime ? `${day}, ${utc({ hour: "numeric", minute: "2-digit" }).format(d)} ${tz ? TZ[tz] ?? tz : "(zone not stated)"}` : day;
}
// missing: what to say when there is no date. "never" is right for a refresh that has not run, wrong for a document with no issue date.
export const fmtDate = (iso: string | null, missing = "date not given") => (iso ? utc({ month: "short", day: "numeric", year: "numeric" }).format(new Date(iso.length <= 10 ? iso + "T00:00Z" : iso)) : missing);
export const issued = (iso: string | null) => (iso ? `issued ${fmtDate(iso)}` : "issue date not given");
// Parts of an identifier line, joined with a separator. An empty part leaves no gap.
export const dotted = (...parts: (string | null | undefined | false)[]) => parts.filter((p): p is string => !!p && !!p.trim()).join(" · ");
export const fmtStamp = (iso: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
export const versionName = (v: { amendment_number: string | null }) => (v.amendment_number ? `Amendment ${v.amendment_number}` : "Original");
export const usd = (nano: number) => `$${(nano / 1e9).toFixed(2)}`;
