import "katex/dist/katex.min.css";
import { memo } from "react";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { useStore } from "../store";

/** 모델 출력 다듬기: \(...\), \[...\] 수식 구분자를 $ 로 바꾸고, [p.3] 표기를 페이지 링크로 만든다. */
export function prepare(text: string): string {
  const parts = text.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/); // 코드 안은 건드리지 않는다
  return parts.map((part, i) => {
    if (i % 2 === 1) return part;
    return part
      .replace(/\\\[([\s\S]+?)\\\]/g, (_m, body) => `\n$$\n${body.trim()}\n$$\n`)
      .replace(/\\\(([\s\S]+?)\\\)/g, (_m, body) => `$${body.trim()}$`)
      .replace(/\[p\.\s?(\d+)(?:\s?[-–]\s?(\d+))?\](?!\()/g, (_m, a, b) => `[p.${a}${b ? `–${b}` : ""}](#page-${a})`);
  }).join("");
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const jumpTo = useStore((s) => s.jumpTo);
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeKatex, { throwOnError: false, strict: false }]]}
        components={{
          a({ href, children }) {
            const page = href?.match(/^#page-(\d+)$/);
            if (page) return <a className="page-ref" href={href} onClick={(e) => { e.preventDefault(); jumpTo(Number(page[1]) - 1); }}>{children}</a>;
            return <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>;
          },
        }}
      >{prepare(text)}</ReactMarkdown>
    </div>
  );
});
