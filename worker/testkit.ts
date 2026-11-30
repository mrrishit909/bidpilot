// Test harness shared by the API tests: the real Hono app with node:sqlite standing in for D1.
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import app from "./index";

export const NOTICE = "NRTA-SYN-26-0042";
export const SECRET = "test-secret";

export function world(extraEnv: Record<string, string> = {}) {
  const raw = new DatabaseSync(":memory:");
  for (const f of readdirSync(new URL("../migrations", import.meta.url)).sort()) raw.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
  const DB = { prepare: (sql: string) => ({ bind: (...p: never[]) => ({
    run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...p).changes) } }),
    first: async () => raw.prepare(sql).get(...p) ?? null,
    all: async () => ({ results: raw.prepare(sql).all(...p) }),
  }) }) } as unknown as D1Database;
  const env = { DB, SESSION_SECRET: SECRET, ASSETS: { fetch: async () => new Response("<html>shell</html>") }, ...extraEnv };
  const call = async (method: string, path: string, cookie?: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, { method, body: body === undefined ? undefined : typeof body === "string" || body instanceof Uint8Array ? body as BodyInit : JSON.stringify(body),
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers } }, env);
    const text = await res.text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, res, text, json: (res.headers.get("content-type") ?? "").includes("json") ? JSON.parse(text) : null as any };
  };
  const start = async (role = "owner") => {
    const r = await call("POST", "/api/demo/start", undefined, { role });
    return { cookie: r.res.headers.get("set-cookie")!.split(";")[0]!, ws: r.json.workspace_id as string, setCookie: r.res.headers.get("set-cookie")!, counts: r.json.counts };
  };
  const reqs = async (cookie: string, v = 3) => (await call("GET", `/api/notices/${NOTICE}/versions/${v}/requirements`, cookie)).json.requirements as any[];
  const one = async (cookie: string, id: string, v = 3) => (await reqs(cookie, v)).find((r) => r.id === id);
  const events = (ws: string) => (raw.prepare("SELECT action FROM audit_events WHERE workspace_id = ? ORDER BY id").all(ws) as { action: string }[]).map((e) => e.action);
  return { raw, env, call, start, reqs, one, events };
}
