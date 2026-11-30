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
// The returned offsets point into the ORIGINAL page text so the viewer can highlight it.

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
  return { ok: true, start: page.map[at]!, end: page.map[at + q.length - 1]! + 1, count, quote };
}

export function verifySpan(pageText: string, quote: string): SpanCheck {
  const direct = find(pageText, quote);
  if (direct.ok || !/&(amp|lt|gt|quot);/.test(quote)) return direct;
  const plain = find(pageText, unescapePrompt(quote));     // the model copied the escaped form it was shown
  return plain.ok ? plain : direct;
}
