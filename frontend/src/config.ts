// 프로젝트 이름은 가칭이다. 프런트에서는 여기 한 곳에서만 정의한다(백엔드는 config.py).
export const APP_NAME = "반딧불";

// 종류마다 실제로 많이 쓰는 색: 형광펜은 밝은 형광색, 밑줄과 취소선은 펜 색.
export const PALETTES = {
  highlight: [
    { name: "노랑", color: "#FFE23D" },
    { name: "연두", color: "#8CE265" },
    { name: "하늘", color: "#6CCBF7" },
    { name: "분홍", color: "#FF9BC8" },
    { name: "주황", color: "#FFAE52" },
    { name: "보라", color: "#BFA0F5" },
  ],
  underline: [
    { name: "빨강", color: "#E5383B" },
    { name: "파랑", color: "#1F6FEB" },
    { name: "검정", color: "#1F2328" },
    { name: "초록", color: "#2DA44E" },
    { name: "주황", color: "#E8730C" },
    { name: "보라", color: "#8250DF" },
  ],
  strikethrough: [
    { name: "빨강", color: "#E5383B" },
    { name: "검정", color: "#1F2328" },
    { name: "회색", color: "#8C959F" },
    { name: "파랑", color: "#1F6FEB" },
  ],
} as const;
export const NOTE_COLOR = "#FFD43B";
export const MAX_CUSTOM_COLORS = 5;

export const ANNOTATION_TYPES = [
  { type: "highlight", label: "형광펜", glyph: "ab" },
  { type: "underline", label: "밑줄", glyph: "ab" },
  { type: "strikethrough", label: "취소선", glyph: "ab" },
] as const;

export const PROVIDER_LABELS: Record<string, string> = { claude: "Claude", codex: "Codex" };
