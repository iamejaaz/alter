const cmaps = import.meta.glob<string>("/node_modules/pdfjs-dist/cmaps/*.bcmap", { query: "?url&no-inline", import: "default", eager: true });

class CharacterMaps {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const url = kind === "cMapUrl" && cmaps[`/node_modules/pdfjs-dist/cmaps/${filename}`];
    if (!url) throw new Error(`No ${filename}`);
    return new Uint8Array(await (await fetch(url)).arrayBuffer());
  }
}

export async function extractPdfText(file: File): Promise<{ text: string; excerpt?: string }> {
  const pdfjs = await import("pdfjs-dist");
  const workerUrl = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

  const buf = await file.arrayBuffer();
  const doc = await pdfjs.getDocument({ data: buf, BinaryDataFactory: CharacterMaps }).promise;
  const parts: string[] = [];
  const maxPages = Math.min(doc.numPages, 50);
  for (let i = 1; i <= maxPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    const text = content.items
      .map((it) => ("str" in it ? (it as { str: string }).str : ""))
      .join(" ");
    parts.push(text);
  }
  return { text: parts.join("\n\n"), excerpt: doc.numPages > maxPages ? `First ${maxPages} pages only` : undefined };
}
