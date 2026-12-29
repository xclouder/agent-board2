import { liteAdaptor } from "@mathjax/src/js/adaptors/liteAdaptor.js";
import type { LiteElement } from "@mathjax/src/js/adaptors/lite/Element.js";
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

// MathJax stretches braces and tall delimiters with clipped, 1:1 nested SVGs.
// Android's SvgView clips those at (0, 0), ignoring x/y. Position each piece
// explicitly and clip it in its own viewBox coordinates.
function flattenStretchPieces(svg: LiteElement, pieces: LiteElement[]) {
  const defs = adaptor.node("defs");
  for (const [index, piece] of pieces.entries()) {
    const { x, y, width, height, viewBox } = piece.attributes;
    const [left, top, w, h] = String(viewBox).split(" ").map(Number);
    if (w !== Number(width) || h !== Number(height) || ![left, top, Number(x), Number(y)].every(Number.isFinite)) return false;
    const id = `stretch-${index}`;
    const rect = adaptor.node("rect", { x: left, y: top, width, height });
    adaptor.append(defs, adaptor.node("clipPath", { id }, [rect]));
    const group = adaptor.node("g", {
      transform: `translate(${Number(x) - left},${Number(y) - top})`,
      "clip-path": `url(#${id})`,
    }, adaptor.childNodes(piece));
    adaptor.replace(group, piece);
  }
  adaptor.insert(defs, adaptor.firstChild(svg));
  return true;
}

export function androidChatMath(expression: string, display: boolean) {
  if (expression.length > 4096 || !expression.trim()) return;
  try {
    tex.reset();
    const container = document.convert(expression.trim(), { display });
    const [svg, ...pieces] = adaptor.tags(container, "svg");
    if (!svg || svg.parent !== container || container.children.length !== 1) return;
    // MathJax draws in 1000 units per em, with the baseline at y = 0.
    const [, top, width, height] = String(adaptor.getAttribute(svg, "viewBox")).split(" ").map(Number);
    // Limit the size of the Android drawing surface and the native SVG tree for untrusted chat text.
    if (!(width > 0 && width <= 160000 && height > 0 && height <= 40000 && Number.isFinite(top))) return;
    if (pieces.length && !flattenStretchPieces(svg, pieces)) return;
    const xml = adaptor.serializeXML(svg);
    if (xml.length > 512000) return;
    return { xml, width: width / 1000, height: height / 1000, descent: (height + top) / 1000 };
  } catch {
    return;
  }
}
