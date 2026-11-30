import { expect, it } from "vitest";
import { clause_sample as sample, pages } from "../fixtures/synthetic-case.json";
import { detectChanges, diffWords } from "./diff";

it("the diff rebuilds both inputs exactly", () => {
  const a = "Offers are due by 2:00 PM on December 11, 2026.", b = "Offers are due by 4:00 PM on December 18, 2026. Late offers are rejected.";
  const d = diffWords(a, b);
  expect(d.filter((x) => x[0] <= 0).map((x) => x[1]).join(" ")).toBe(a);
  expect(d.filter((x) => x[0] >= 0).map((x) => x[1]).join(" ")).toBe(b);
});

it("the landing clause is cut from the stored page text of each version", () => {
  const page = (doc: string) => pages.find((p) => p.document_id === doc && p.page_no === sample.page_no)!.text;
  expect(page("doc-orig")).toContain(sample.original.text);
  expect(page("doc-a2")).toContain(sample.amended.text);
});

it("the four changes in clause L.3 are derived from the diff and tied to their matrix rows", () => {
  const changes = detectChanges(sample.original.text, sample.amended.text, sample.spans);
  expect(changes.map((c) => c.id)).toEqual(["R-27", "R-28", "R-14", "R-30"]);
  expect(changes[0]!.parts).toEqual([{ was: "by 2:00 PM", now: "by 4:00 PM" }, { was: "December 11, 2026.", now: "December 18, 2026." }]);
  expect(changes[1]!.parts).toEqual([{ was: "than November 27, 2026.", now: "than December 4, 2026." }]);
  expect(changes[3]!.parts).toEqual([{ was: "", now: "Each offer shall include a copy of every certification required by C.5." }]);
  // An unchanged clause yields nothing.
  expect(detectChanges(sample.amended.text, sample.amended.text, sample.spans)).toEqual([]);
});
