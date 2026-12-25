#!/usr/bin/env node
// Word-level difference of two text files, and verbatim quote checking. No dependencies, no network.
//   node diff.mjs <original.txt> <amended.txt>      prints "  kept", "- removed", "+ added" runs
//   node diff.mjs --verify <source.txt> "<quote>"   exits 0 if the quote is in the source verbatim, 1 if not
import { readFileSync } from "node:fs";

const squash = (s) => s.replace(/\s+/g, " ").trim();   // line wraps are not differences
const args = process.argv.slice(2);
if (args[0] === "--verify") {
  if (args.length !== 3) { console.error('usage: node diff.mjs --verify <source.txt> "<quote>"'); process.exit(2); }
  const found = squash(readFileSync(args[1], "utf8")).includes(squash(args[2]));
  console.log(found ? "verbatim: yes" : "verbatim: NO, this quote is not in the source");
  process.exit(found ? 0 : 1);
}
if (args.length !== 2) { console.error("usage: node diff.mjs <original.txt> <amended.txt>"); process.exit(2); }
const A = squash(readFileSync(args[0], "utf8")).split(" "), B = squash(readFileSync(args[1], "utf8")).split(" ");
const L = Array.from({ length: A.length + 1 }, () => new Uint32Array(B.length + 1));
for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
const runs = [];
const push = (op, w) => { const last = runs[runs.length - 1]; if (last && last[0] === op) last[1] += " " + w; else runs.push([op, w]); };
let i = 0, j = 0;
while (i < A.length && j < B.length) {
  if (A[i] === B[j]) { push(" ", A[i]); i++; j++; }
  else if (L[i + 1][j] >= L[i][j + 1]) push("-", A[i++]);
  else push("+", B[j++]);
}
while (i < A.length) push("-", A[i++]);
while (j < B.length) push("+", B[j++]);
for (const [op, text] of runs) console.log(`${op} ${text}`);
console.error(`${runs.filter((r) => r[0] !== " ").length} changed runs`);
