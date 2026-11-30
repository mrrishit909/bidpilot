import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type Db, PaidCallRefused, markUnknown, pricesStale, release, reserve, settle } from "./meter";
import { verifySpan } from "./spans";

function testDb(capUsd: number): Db & { raw: DatabaseSync } {
  const raw = new DatabaseSync(":memory:");
  raw.exec(readFileSync(new URL("../migrations/0001_ledger.sql", import.meta.url), "utf8"));
  raw.prepare("UPDATE budget SET cap_nano = ?").run(capUsd * 1e9);
  return {
    raw,
    run: async (sql, ...p) => Number(raw.prepare(sql).run(...(p as never[])).changes),
    first: async (sql, ...p) => (raw.prepare(sql).get(...(p as never[])) as never) ?? null,
  };
}
const meta = { purpose: "test", model: "claude-haiku-5-5", promptVersion: "t1" };
const budget = (db: ReturnType<typeof testDb>) => db.raw.prepare("SELECT * FROM budget").get() as { settled_nano: number; reserved_nano: number };

describe("ledger", () => {
  it("near the cap, concurrent reservations admit only what fits", async () => {
    const db = testDb(1); // 1 USD cap, each call reserves 0.30 USD: three fit, seven must be refused
    const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => reserve(db, `run-${i}`, 0.3e9, meta)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    for (const r of results) if (r.status === "rejected") expect((r.reason as PaidCallRefused).reason).toBe("cap_reached");
    expect(budget(db).reserved_nano).toBe(0.9e9);
  });

  it("a repeated run ID never reserves twice", async () => {
    const db = testDb(1);
    await reserve(db, "same", 1e8, meta);
    await expect(reserve(db, "same", 1e8, meta)).rejects.toMatchObject({ reason: "duplicate_run" });
    expect(budget(db).reserved_nano).toBe(1e8);
  });

  it("settle moves the reservation to actual cost; release frees it; unknown holds it", async () => {
    const db = testDb(1);
    await reserve(db, "a", 4e8, meta);
    await settle(db, "a", 4e8, 1e8, { input: 10, output: 20, stop: "end_turn", requestId: "req_x" });
    await reserve(db, "b", 4e8, meta);
    await release(db, "b", 4e8);
    await reserve(db, "c", 4e8, meta);
    await markUnknown(db, "c");
    expect(budget(db)).toMatchObject({ settled_nano: 1e8, reserved_nano: 4e8 });
    await expect(reserve(db, "d", 6e8, meta)).rejects.toMatchObject({ reason: "cap_reached" }); // unknown still counts
  });

  it("kill switch and stale prices refuse paid work", async () => {
    const db = testDb(1);
    db.raw.exec("UPDATE budget SET kill = 1");
    await expect(reserve(db, "k", 1, meta)).rejects.toMatchObject({ reason: "kill_switch" });
    expect(pricesStale(new Date("2026-12-01"))).toBe(false);
    expect(pricesStale(new Date("2027-03-01"))).toBe(true);
  });
});

describe("span verification", () => {
  // Built from code points: left and right curly quotes, a soft hyphen and a long dash, as a PDF would give them.
  const cp = (n: number) => String.fromCodePoint(n);
  const page = "L.4.2  Key Personnel.\nThe Offeror shall pro-\nvide a Help Desk Manager holding a current " + cp(0x201c) + "CompTIA Security+" + cp(0x201d)
    + " certifi" + cp(0xad) + "cation " + cp(0x2014) + " no substitutions.\nOffers are due 14 March 2027.";

  it("finds a quote across line wraps, curly quotes and dashes, with offsets into the original", () => {
    const r = verifySpan(page, 'shall provide a Help Desk Manager holding a current "CompTIA Security+" certification - no substitutions');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(page.slice(r.start, r.start + 9)).toBe("shall pro");
      expect(page.slice(r.end - 13, r.end)).toBe("substitutions");
    }
  });

  it("rejects text that is not on the page, even if plausible", () => {
    expect(verifySpan(page, "holding a current CISSP certification")).toEqual({ ok: false, reason: "not_found" });
  });

  it("rejects quotes that are too short, and accepts a repeated quote at its first occurrence", () => {
    expect(verifySpan(page, "the")).toEqual({ ok: false, reason: "empty" });
    // A repeated sentence is on the page either way: verified, first occurrence returned, occurrences counted.
    expect(verifySpan("shall comply. Vendor shall comply.", "shall comply")).toEqual({ ok: true, start: 0, end: 12, count: 2, quote: "shall comply" });
    expect(verifySpan("Vendor shall comply.", "shall comply")).toMatchObject({ ok: true, start: 7, count: 1 });
  });
});

describe("spine fixes", () => {
  it("a real compound split across lines still matches", () => {
    const r = verifySpan("The system must be well-\nknown to the help desk staff.", "must be well-known to the help desk");
    expect(r.ok).toBe(true);
  });
});
