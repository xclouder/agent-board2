import DOMPurify from "dompurify";
import mermaid from "mermaid";

const channel = document.currentScript?.dataset.channel;
const maxTextSize = 50_000;

mermaid.initialize({ startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true,
  maxTextSize, maxEdges: 500, htmlLabels: true,
  secure: ["secure", "securityLevel", "startOnLoad", "maxTextSize", "maxEdges", "suppressErrorRendering",
    "dompurifyConfig", "themeCSS", "fontFamily", "altFontFamily"] });

function safeDiagram(svg) {
  const cleaned = DOMPurify.sanitize(svg, {
    USE_PROFILES: { html: true, svg: true, mathMl: true }, ADD_TAGS: ["foreignobject"], ADD_ATTR: ["dominant-baseline"],
    HTML_INTEGRATION_POINTS: { foreignobject: true },
    FORBID_TAGS: ["script", "iframe", "object", "embed", "base", "link", "meta", "form", "input", "button", "select", "textarea"],
  });
  const markup = new DOMParser().parseFromString(cleaned, "text/html").querySelector("svg");
  const [, , width, height] = (markup?.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/u).map(Number);
  if (!markup || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) throw new Error("图表尺寸无效");
  markup.setAttribute("width", String(width));
  markup.setAttribute("height", String(height));
  markup.style.removeProperty("max-width");
  return { xml: new XMLSerializer().serializeToString(markup), width, height };
}

// Probe the same SVG text metrics Mermaid uses before it starts laying out a diagram.
async function waitForTextLayout() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const text = document.createElementNS(svg.namespaceURI, "text");
  text.textContent = "M";
  svg.append(text);
  document.body.append(svg);
  try {
    for (const delay of [0, 32, 100, 300]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      const box = text.getBBox();
      if (box.width > 0 && box.height > 0) return;
    }
    throw new Error("svg element not in render tree");
  } finally {
    svg.remove();
  }
}

window.addEventListener("message", async (event) => {
  const { type, id, source, channel: senderChannel } = event.data ?? {};
  if (!channel || event.source !== window.parent || senderChannel !== channel || type !== "render" ||
    typeof id !== "number" || typeof source !== "string") return;
  const graphId = `agentBoardDiagram${id}`;
  try {
    if (source.length > maxTextSize) throw new Error("图表源码超过预览大小限制");
    await waitForTextLayout();
    const { svg } = await mermaid.render(graphId, source);
    window.parent.postMessage({ type: "result", channel, id, diagram: safeDiagram(svg) }, "*");
  } catch (error) {
    window.parent.postMessage({ type: "result", channel, id, error: String(error instanceof Error ? error.message : error).slice(0, 300) }, "*");
  } finally {
    document.getElementById(`d${graphId}`)?.remove();
    document.getElementById(graphId)?.remove();
  }
});

window.parent.postMessage({ type: "ready", channel }, "*");
