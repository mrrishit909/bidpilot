// Word-level diff (LCS) and the list of changes derived from it. Nothing on the landing page is hand-written about what changed.
export type Op = [-1 | 0 | 1, string];

export function diffWords(a: string, b: string): Op[] {
  const A = a.split(/\s+/).filter(Boolean), B = b.split(/\s+/).filter(Boolean), n = A.length, m = B.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i]![j] = A[i] === B[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  const out: Op[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { out.push([0, A[i]!]); i++; j++; }
    else if (L[i + 1]![j]! >= L[i]![j + 1]!) out.push([-1, A[i++]!]);
    else out.push([1, B[j++]!]);
  }
  while (i < n) out.push([-1, A[i++]!]);
  while (j < m) out.push([1, B[j++]!]);
  return out;
}

// Adjacent words with the same operation, joined. side -1: original only, 1: amended only, 0: both.
export function runs(d: Op[], side: -1 | 0 | 1 = 0): Op[] {
  const out: Op[] = [];
  for (const [op, w] of d) {
    if ((op < 0 && side > 0) || (op > 0 && side < 0)) continue;
    const last = out[out.length - 1];
    if (last && last[0] === op) last[1] += " " + w; else out.push([op, w]);
  }
  return out;
}

export type Span = { id: string; title: string; start: number; end: number };
export type Change = { id: string; title: string; parts: { was: string; now: string }[] };

// Groups the diff's changed runs by the obligation whose span (in the amended text) they fall in.
export function detectChanges(original: string, amended: string, spans: Span[]): Change[] {
  const d = diffWords(original, amended);
  const at = [...amended.matchAll(/\S+/g)].map((m) => m.index);          // character offset of each amended word
  const owner = (j: number) => spans.find((s) => at[Math.min(j, at.length - 1)]! >= s.start && at[Math.min(j, at.length - 1)]! < s.end);
  const out: Change[] = [];
  let j = 0;                                                             // index of the next amended word
  for (let k = 0; k < d.length; k++) {
    if (d[k]![0] === 0) { j++; continue; }
    const del: string[] = [], ins: string[] = [], first = j;
    for (; k < d.length && d[k]![0] !== 0; k++) { if (d[k]![0] < 0) del.push(d[k]![1]); else { ins.push(d[k]![1]); j++; } }
    const span = owner(first);
    // One unchanged word on each side, so "11," reads as "December 11, 2026."
    const prev = d[k - del.length - ins.length - 1], next = d[k];
    const ctx = (words: string[]) => (words.length && del.length ? [prev?.[1], ...words, next?.[1]].filter(Boolean).join(" ") : words.join(" "));
    if (span) {
      let c = out.find((x) => x.id === span.id);
      if (!c) out.push(c = { id: span.id, title: span.title, parts: [] });
      c.parts.push({ was: ctx(del), now: ctx(ins) });
    }
    if (k < d.length) j++;                                               // the equal word that ended this run
  }
  return out;
}
