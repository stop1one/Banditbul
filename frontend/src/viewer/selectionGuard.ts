// 드래그하다가 커서가 글자 사이 빈 곳(줄 끝, 단 사이 여백)으로 나가면 브라우저가 선택을
// 텍스트 레이어의 끝까지 늘려 버린다. pdf.js 뷰어와 같은 방법으로 막는다: 선택하는 동안
// 레이어 전체를 덮는 빈 상자(.endOfContent)를 지금 선택이 끝나는 글자 바로 뒤로 옮겨 두면,
// 빈 곳 위의 커서는 그 상자에 닿으므로 선택이 거기서 멈춘다.

function endDivOf(layer: HTMLElement): HTMLElement {
  let end = layer.querySelector<HTMLElement>(".endOfContent");
  if (!end) {
    end = document.createElement("div");
    end.className = "endOfContent";
    layer.append(end);
  }
  return end;
}

export function installSelectionGuard(root: HTMLElement): () => void {
  let prev: Range | null = null;
  let pointerDown = false;

  const reset = () => {
    for (const layer of root.querySelectorAll<HTMLElement>(".textLayer.selecting")) {
      layer.append(endDivOf(layer));
      layer.classList.remove("selecting");
    }
    prev = null;
  };

  const onSelectionChange = () => {
    const selection = document.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) { if (!pointerDown) reset(); return; }
    const range = selection.getRangeAt(0);
    // 선택의 앞쪽 끝을 움직이는 중인지(뒤에서 앞으로 드래그) 판단한다.
    const movingStart = !!prev && (range.compareBoundaryPoints(Range.END_TO_END, prev) === 0 || range.compareBoundaryPoints(Range.START_TO_END, prev) === 0);
    let anchor: Node | null = movingStart ? range.startContainer : range.endContainer;
    if (anchor.nodeType === Node.TEXT_NODE) anchor = anchor.parentNode;
    if (!movingStart && range.endOffset === 0) {
      // 다음 글자의 맨 앞에서 끝난 선택은 사실상 앞 글자에서 끝난 것이다.
      do {
        while (anchor && !anchor.previousSibling) anchor = anchor.parentNode;
        anchor = anchor?.previousSibling ?? null;
      } while (anchor && !anchor.childNodes.length);
    }
    const parent = anchor?.parentElement;
    const layer = parent?.closest<HTMLElement>(".textLayer");
    if (anchor && parent && layer && root.contains(layer) && !(anchor as HTMLElement).classList?.contains("endOfContent")) {
      layer.classList.add("selecting");
      parent.insertBefore(endDivOf(layer), movingStart ? anchor : anchor.nextSibling);
    }
    prev = range.cloneRange();
  };

  const onDown = () => { pointerDown = true; };
  const onUp = () => { pointerDown = false; reset(); };
  root.addEventListener("pointerdown", onDown);
  document.addEventListener("pointerup", onUp);
  window.addEventListener("blur", onUp);
  document.addEventListener("selectionchange", onSelectionChange);
  return () => {
    root.removeEventListener("pointerdown", onDown);
    document.removeEventListener("pointerup", onUp);
    window.removeEventListener("blur", onUp);
    document.removeEventListener("selectionchange", onSelectionChange);
  };
}
