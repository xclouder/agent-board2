import { liteAdaptor } from "@mathjax/src/js/adaptors/liteAdaptor.js";
import { HTMLDocument } from "@mathjax/src/js/handlers/html/HTMLDocument.js";
import { TeX } from "@mathjax/src/js/input/tex.js";
import "@mathjax/src/js/input/tex/ams/AmsConfiguration.js";
import { SVG } from "@mathjax/src/js/output/svg.js";
import { MathJaxTexFont } from "@mathjax/mathjax-tex-font/js/svg.js";

// Use only local glyph paths and built-in TeX commands. No DOM, external links or extension loader.
const adaptor = liteAdaptor();
const tex = new TeX({
  packages: ["base", "ams"],
  formatError: (_jax: unknown, error: unknown) => { throw error; },
});
const document = new HTMLDocument(adaptor.createDocument(), adaptor, {
  InputJax: tex,
  // A native text attachment needs one SVG even when the formula contains breakable operators.
  OutputJax: new SVG({ fontData: MathJaxTexFont, fontCache: "none", linebreaks: { inline: false } }),
});

export function androidChatMath(expression: string, display: boolean) {
  if (expression.length > 4096 || !expression.trim()) return;
  try {
    tex.reset();
    const container = document.convert(expression.trim(), { display });
    const [svg, extra] = adaptor.tags(container, "svg", undefined, 2);
    if (!svg || extra) return;
    // MathJax draws in 1000 units per em, with the baseline at y = 0.
    const [, top, width, height] = String(adaptor.getAttribute(svg, "viewBox")).split(" ").map(Number);
    // Limit the size of the Android drawing surface and the native SVG tree for untrusted chat text.
    if (!(width > 0 && width <= 160000 && height > 0 && height <= 40000 && Number.isFinite(top))) return;
    const xml = adaptor.serializeXML(svg);
    if (xml.length > 512000) return;
    return { xml, width: width / 1000, height: height / 1000, descent: (height + top) / 1000 };
  } catch {
    return;
  }
}
