import { memo, useMemo } from "react";
import katex from "katex";
import "katex/dist/katex.css";
import type { DesktopChatMathProps } from "./DesktopChatMath";
import { MARKDOWN_MATH_KATEX_SETTINGS } from "./markdownMathRules";

export const DesktopChatMath = memo(function DesktopChatMath({ expression, source, display, complete = true }: DesktopChatMathProps) {
  const result = useMemo(() => {
    if (!complete || expression.length > 24_000) return undefined;
    try {
      const html = katex.renderToString(expression.trim(), { ...MARKDOWN_MATH_KATEX_SETTINGS, displayMode: display, throwOnError: true });
      if (display) return { html, unbreakable: false };
      const fragment = document.createElement("template");
      fragment.innerHTML = html;
      return { html, unbreakable: fragment.content.querySelectorAll(".katex-html > .base").length === 1 };
    } catch { return undefined; }
  }, [expression, display, complete]);
  if (!result) return <span data-math-source={source} style={{ whiteSpace: "pre-wrap", display: display ? "block" : undefined }}>{source}</span>;
  const { html, unbreakable } = result;
  if (display) return <span data-math-source={source} role="group" aria-label="滚动公式" tabIndex={0}
    style={{ display: "block", maxWidth: "100%", overflowX: "auto", overflowY: "hidden" }}>
    <span style={{ display: "inline-block", minWidth: "100%", width: "max-content" }} dangerouslySetInnerHTML={{ __html: html }} />
  </span>;
  return <span data-math-source={source} style={unbreakable ? { display: "inline-block", maxWidth: "100%", overflowX: "auto",
    overflowY: "hidden", verticalAlign: "middle" } : undefined} dangerouslySetInnerHTML={{ __html: html }} />;
});
