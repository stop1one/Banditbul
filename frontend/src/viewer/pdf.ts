import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

// 워커를 번들에 포함해 오프라인에서도 동작하게 한다.
pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export { pdfjs };
export type PdfDoc = pdfjs.PDFDocumentProxy;
export type PdfPage = pdfjs.PDFPageProxy;

export interface PageSize { width: number; height: number }

export async function pageSizes(doc: PdfDoc): Promise<PageSize[]> {
  const sizes: PageSize[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const viewport = (await doc.getPage(i)).getViewport({ scale: 1 });
    sizes.push({ width: viewport.width, height: viewport.height });
  }
  return sizes;
}

export interface OutlineEntry { title: string; level: number; page_idx: number }

/** PDF에 들어 있는 목차. 없으면 빈 배열(그때는 MinerU 섹션 목록을 쓴다). */
export async function readOutline(doc: PdfDoc): Promise<OutlineEntry[]> {
  const out: OutlineEntry[] = [];
  const walk = async (items: Awaited<ReturnType<PdfDoc["getOutline"]>>, level: number): Promise<void> => {
    for (const item of items ?? []) {
      try {
        const dest = typeof item.dest === "string" ? await doc.getDestination(item.dest) : item.dest;
        if (dest?.[0]) out.push({ title: item.title, level, page_idx: await doc.getPageIndex(dest[0]) });
      } catch { /* 깨진 목차 항목은 건너뛴다 */ }
      await walk(item.items, level + 1);
    }
  };
  await walk(await doc.getOutline(), 1);
  return out;
}

const textCache = new WeakMap<PdfDoc, Map<number, string>>();

export async function pageText(doc: PdfDoc, pageIdx: number): Promise<string> {
  let cache = textCache.get(doc);
  if (!cache) textCache.set(doc, (cache = new Map()));
  let text = cache.get(pageIdx);
  if (text === undefined) {
    const content = await (await doc.getPage(pageIdx + 1)).getTextContent();
    text = content.items.map((it) => ("str" in it ? it.str + (it.hasEOL ? " " : "") : "")).join("");
    cache.set(pageIdx, text);
  }
  return text;
}
