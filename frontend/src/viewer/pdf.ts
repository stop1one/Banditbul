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

/** 페이지 위의 링크 주석 하나. rect는 PDF pt, 원점 왼쪽 위. url이 있으면 외부 링크, dest가 있으면 문서 안 이동. */
export interface PageLink { id: string; rect: [number, number, number, number]; url?: string; dest?: string | unknown[] }

/** 페이지의 링크 주석(하이퍼링크, 인용·그림·수식 참조)을 읽는다. 다른 종류의 주석과 동작(action)은 다루지 않는다. */
export async function readLinks(page: PdfPage): Promise<PageLink[]> {
  const viewport = page.getViewport({ scale: 1 });
  const links: PageLink[] = [];
  for (const a of await page.getAnnotations()) {
    if (a.subtype !== "Link" || !Array.isArray(a.rect)) continue;
    // url은 pdf.js가 허용된 스킴(http, https, mailto 등)만 남긴 값이다. unsafeUrl은 쓰지 않는다.
    const url = typeof a.url === "string" ? a.url : undefined;
    const dest = typeof a.dest === "string" || Array.isArray(a.dest) ? a.dest : undefined;
    if (!url && !dest) continue;
    const [x1, y1] = viewport.convertToViewportPoint(a.rect[0], a.rect[1]);
    const [x2, y2] = viewport.convertToViewportPoint(a.rect[2], a.rect[3]);
    links.push({ id: String(a.id), rect: [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)], url, dest });
  }
  return links;
}

/** 링크의 목적지를 페이지와 그 안의 위치(PDF pt, 원점 왼쪽 위)로 바꾼다. 찾지 못하면 null. */
export async function resolveDest(doc: PdfDoc, dest: string | unknown[]): Promise<{ page_idx: number; x: number; y: number } | null> {
  try {
    const explicit = typeof dest === "string" ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(explicit) || explicit[0] == null) return null;
    const page_idx = Number.isInteger(explicit[0]) ? (explicit[0] as number) : await doc.getPageIndex(explicit[0]);
    if (page_idx < 0 || page_idx >= doc.numPages) return null;
    // 목적지 형식마다 위쪽 좌표의 자리가 다르다: XYZ는 [left, top, zoom], FitH/FitBH는 [top], FitR은 [left, bottom, right, top].
    const kind = explicit[1]?.name;
    const left = kind === "XYZ" || kind === "FitR" ? explicit[2] : null;
    const top = kind === "XYZ" ? explicit[3] : kind === "FitH" || kind === "FitBH" ? explicit[2] : kind === "FitR" ? explicit[5] : null;
    if (typeof top !== "number") return { page_idx, x: 0, y: 0 };
    const viewport = (await doc.getPage(page_idx + 1)).getViewport({ scale: 1 });
    const [x, y] = viewport.convertToViewportPoint(typeof left === "number" ? left : 0, top);
    return { page_idx, x: Math.max(0, x), y: Math.max(0, y) };
  } catch {
    return null; // 깨진 목적지
  }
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
