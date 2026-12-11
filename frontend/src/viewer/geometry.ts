import type { Quad } from "../api";

export interface ClientRect4 { left: number; top: number; right: number; bottom: number }

/**
 * 선택 영역의 화면 사각형들을 줄 단위 사각형으로 합친다(입력과 출력 모두 PDF pt).
 * 같은 줄이라도 간격이 넓으면(2단 구성의 단 사이 여백) 합치지 않는다.
 */
export function mergeLineRects(rects: Quad[]): Quad[] {
  let lines = rects.filter((r) => r[2] - r[0] > 0.5 && r[3] - r[1] > 1);
  // 합치다 보면 서로 닿게 되는 조각이 생기므로 더 줄지 않을 때까지 반복한다.
  for (;;) {
    const merged = mergeOnce(lines);
    if (merged.length === lines.length) return merged.map((r) => r.map((v) => Math.round(v * 100) / 100) as Quad);
    lines = merged;
  }
}

function mergeOnce(rects: Quad[]): Quad[] {
  const out: Quad[] = [];
  for (const r of [...rects].sort((a, b) => a[1] - b[1] || a[0] - b[0])) {
    const height = r[3] - r[1];
    const hit = out.find((l) => {
      const tallest = Math.max(height, l[3] - l[1]);
      const overlap = Math.min(l[3], r[3]) - Math.max(l[1], r[1]);
      const gap = Math.max(l[0], r[0]) - Math.min(l[2], r[2]);
      return overlap > 0.5 * Math.min(height, l[3] - l[1]) && gap < 1.2 * tallest;
    });
    if (hit) {
      hit[0] = Math.min(hit[0], r[0]); hit[1] = Math.min(hit[1], r[1]);
      hit[2] = Math.max(hit[2], r[2]); hit[3] = Math.max(hit[3], r[3]);
    } else out.push([...r] as Quad);
  }
  return out;
}

export function clientToPdf(rect: ClientRect4, page: DOMRect, scale: number): Quad {
  return [(rect.left - page.left) / scale, (rect.top - page.top) / scale, (rect.right - page.left) / scale, (rect.bottom - page.top) / scale];
}

export function hitTest(quads: Quad[], x: number, y: number, pad = 1.5): boolean {
  return quads.some((q) => x >= q[0] - pad && x <= q[2] + pad && y >= q[1] - pad && y <= q[3] + pad);
}
