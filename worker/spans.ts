// Verifies that a quote returned by the model really appears on the stored page.
// Normalization (documented, applied to both sides, case kept):
//   1. Unicode NFKC per character (ligatures, full-width forms, non-breaking space).
//   2. Curly quotes become straight quotes; every dash variant becomes "-".
//   3. Soft hyphens are dropped; a hyphen followed by a line break is dropped (PDF line-wrap). If the quote is
//      not found that way, the page is read once more with such hyphens kept (a real compound split across lines).
//   4. Any run of whitespace becomes one space; leading and trailing space is trimmed.
//   5. A quote that occurs more than once on the page is verified: the text is on the stated page either way.
//      The FIRST occurrence is the one returned (and highlighted) and the number of occurrences is reported.
//   6. Text sent to the model is escaped (& < > " become entities, see escapePrompt) so no input can open or close
//      a prompt tag. A model may copy the entities back, so a quote that is not found as given is tried once more
//      with the entities turned back into characters. Stored text is never escaped.
//   7. A span never starts or ends inside a word. If the quote stops mid-word (a model cut it at a line-wrap hyphen, or
//      dropped the first letters), the span is extended to the word boundary in the stored text and the returned quote
//      is the page's own wording of the extended span. The extension is unambiguous: it only completes the word the
//      stored text already has at that position. Marking such a quote unverified instead would throw away an
//      obligation whose text is on the page.
// The returned offsets point into the ORIGINAL page text so the viewer can highlight it.
//
// clauseAround gives the whole sentence or sentences of the stored page that contain a span. Change detection compares
// those, not the quotes, so a longer or shorter quote of the same clause gets the same mark.

// Keyed by code point so this file contains no exotic punctuation itself.
const FOLD = new Map<number, string>([
  [0x2018, "'"], [0x2019, "'"], [0x201a, "'"], [0x201b, "'"],
  [0x201c, '"'], [0x201d, '"'], [0x201e, '"'],
  [0x2010, "-"], [0x2011, "-"], [0x2012, "-"], [0x2013, "-"], [0x2014, "-"], [0x2015, "-"], [0x2212, "-"],
]);
const SOFT_HYPHEN = 0xad;
const fold = (ch: string) => FOLD.get(ch.codePointAt(0)!) ?? ch;

export function normalize(src: string, keepLineEndHyphen = false): { text: string; map: number[] } {
  let text = "";
  const map: number[] = [];
  let pendingSpace = -1;
  for (let i = 0; i < src.length; i++) {
    const raw = src[i]!;
    if (raw.charCodeAt(0) === SOFT_HYPHEN) continue;
    if (raw === "-" && /^\r?\n/.test(src.slice(i + 1, i + 3))) { // hyphen at line end: join the word
      if (keepLineEndHyphen) { if (pendingSpace >= 0) { text += " "; map.push(pendingSpace); pendingSpace = -1; } text += "-"; map.push(i); }
      i += src[i + 1] === "\r" ? 2 : 1;
      while (i + 1 < src.length && /[ \t]/.test(src[i + 1]!)) i++;
      continue;
    }
    for (const ch of fold(raw).normalize("NFKC")) {
      const c = fold(ch);
      if (/\s/.test(c)) { if (text.length && pendingSpace < 0) pendingSpace = i; continue; }
      if (pendingSpace >= 0) { text += " "; map.push(pendingSpace); pendingSpace = -1; }
      text += c; map.push(i);
    }
  }
  return { text, map };
}

// Untrusted text placed inside a prompt tag or attribute. After this no input can contain a tag delimiter or end an attribute.
export const escapePrompt = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const unescapePrompt = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

export type SpanCheck =
  | { ok: true; start: number; end: number; count: number; quote: string }   // offsets in the original page text, end exclusive; quote as it matched
  | { ok: false; reason: "empty" | "not_found" };

function find(pageText: string, quote: string): SpanCheck {
  const q = normalize(quote).text;
  if (q.length < 8) return { ok: false, reason: "empty" }; // too short to be evidence
  let page = normalize(pageText);
  let at = page.text.indexOf(q);
  if (at < 0) { page = normalize(pageText, true); at = page.text.indexOf(q); } // "well-\nknown" read as "well-known"
  if (at < 0) return { ok: false, reason: "not_found" };
  let count = 1;
  for (let next = page.text.indexOf(q, at + 1); next >= 0; next = page.text.indexOf(q, next + 1)) count++;
  // Rule 7: grow to whole words, in the normalized text that matched. In the reading that keeps line-end hyphens,
  // "certi-" followed by "fication" is one word, so a hyphen between two word characters is crossed as well.
  const t = page.text, word = (i: number) => i >= 0 && i < t.length && WORD.test(t[i]!);
  let from = at, to = at + q.length;                                  // to is exclusive
  while (word(from) && word(from - 1)) from--;
  if (t[to - 1] === "-" && word(to - 2) && word(to)) to++;            // the quote stopped on the wrap hyphen itself
  while (word(to - 1) && word(to)) to++;
  const start = page.map[from]!, end = page.map[to - 1]! + 1;
  const moved = from !== at || to !== at + q.length;
  return { ok: true, start, end, count, quote: moved ? normalize(pageText.slice(start, end)).text : quote };
}
const WORD = /[\p{L}\p{N}]/u;

// The sentence or sentences of the page that contain [start, end), as normalized text. A sentence ends at . ! ? or ;
// followed by white space and something that is not a lower-case letter, or at a blank line. If the span opens with
// a quotation mark (an amendment quoting the replacement text), the clause starts there, not at the lead-in before it.
// ponytail: punctuation rules, not a parser. "No. 5" splits early; the cost is a shorter clause, never a wrong page.
export function clauseAround(pageText: string, start: number, end: number): string {
  const isEnd = (i: number) => (/[.!?;]/.test(pageText[i]!) && /^["')\u201d\u2019]*\s+[^\p{Ll}\s]/u.test(pageText.slice(i + 1, i + 8))) || /^\n[ \t]*\n/.test(pageText.slice(i, i + 40));
  let from = start, to = end;
  const opensWithQuote = /["\u201c]/.test(pageText[start] ?? "") || /["\u201c]\s*$/.test(pageText.slice(Math.max(0, start - 3), start));
  if (!opensWithQuote) { while (from > 0 && !isEnd(from - 1) && start - from < 600) from--; while (from < start && /[\s"')\u201d\u2019]/.test(pageText[from]!)) from++; }
  // Forward: if the span already ends a sentence (closing quotation marks aside) it ends the clause; otherwise run on to the next sentence end.
  let k = end - 1;
  while (k > start && /["')\u201d\u2019\s]/.test(pageText[k]!)) k--;
  if (!/[.!?;]/.test(pageText[k] ?? "")) {
    let i = end - 1;
    while (i < pageText.length && !isEnd(i) && i - end < 600) i++;
    to = Math.max(end, Math.min(pageText.length, /[.!?;]/.test(pageText[i] ?? "") ? i + 1 : i));
  }
  return normalize(pageText.slice(from, to)).text;
}

export function verifySpan(pageText: string, quote: string): SpanCheck {
  const direct = find(pageText, quote);
  if (direct.ok || !/&(amp|lt|gt|quot);/.test(quote)) return direct;
  const plain = find(pageText, unescapePrompt(quote));     // the model copied the escaped form it was shown
  return plain.ok ? plain : direct;
}
