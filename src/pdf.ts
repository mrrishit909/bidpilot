// Loaded only when a pilot picks a file to upload: pdf.js and its worker never ship with the landing or the sample.
import { GlobalWorkerOptions, getDocument } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerUrl;

// Text of every page, in reading order as pdf.js reports it. A scanned page comes back empty; the server flags it.
export async function extractPages(bytes: Uint8Array): Promise<{ page_no: number; text: string }[]> {
  // pdf.js takes ownership of the buffer it is given, so it gets a copy. No fonts are loaded: text only.
  const task = getDocument({ data: bytes.slice(), disableFontFace: true, useSystemFonts: false });
  try {
    const doc = await task.promise;
    const out: { page_no: number; text: string }[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const content = await (await doc.getPage(n)).getTextContent();
      let text = "";
      for (const item of content.items) if ("str" in item) text += item.str + (item.hasEOL ? "\n" : "");
      out.push({ page_no: n, text: text.slice(0, 60_000) });
    }
    return out;
  } finally { await task.destroy(); }
}
