import { useEffect, useRef, useState } from "react";
import { ComposerIcon } from "./ComposerIcons";
import { DesktopSingleChatImage } from "./DesktopChatImageGallery";
import type { DesktopChatMermaidProps } from "./DesktopChatMermaid";
import { diagramChannel, renderInMermaidFrame, type Diagram } from "./mermaidFrame";
import { palette } from "./ui";

type DiagramResult = { source: string; diagram: Diagram } | { source: string; error: string };
let renderQueue: Promise<void> = Promise.resolve();

export function DesktopChatMermaid({ source, streaming, fallback }: DesktopChatMermaidProps) {
  const [rendered, setRendered] = useState<DiagramResult>();
  useEffect(() => {
    if (streaming || !source.trim()) return;
    let cancelled = false;
    const render = async () => {
      if (cancelled) return;
      try {
        const diagram = await renderInMermaidFrame(source);
        if (!cancelled) setRendered({ source, diagram });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        if (!cancelled) setRendered({ source, error: detail.slice(0, 300) });
      }
    };
    const next = renderQueue.then(render, render);
    renderQueue = next;
    void next.then(() => { if (renderQueue === next) renderQueue = Promise.resolve(); });
    return () => { cancelled = true; };
  }, [source, streaming]);

  if (streaming || !rendered || rendered.source !== source) return fallback;
  if ("error" in rendered) return <div>
    <div role="status" style={{ color: "#9a332e", padding: "4px 8px", fontSize: 13 }}>图表无法渲染。{rendered.error}</div>
    {fallback}
  </div>;
  return <MermaidPreview diagram={rendered.diagram} />;
}

/** The preview frame keeps diagram CSS and links separate from the chat while captions remain selectable. */
function MermaidPreview({ diagram }: { diagram: Diagram }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [channel] = useState(diagramChannel);
  const title = "Mermaid 图表";
  const previewWidth = Math.min(diagram.width, diagram.width * 520 / diagram.height);
  const srcDoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-${channel}'; base-uri 'none'; form-action 'none'">
<style>html,body{margin:0;overflow:hidden;cursor:zoom-in}svg{width:100%;height:auto;display:block}</style>${diagram.xml}
<script nonce="${channel}">const expand=()=>parent.postMessage('${channel}','*');addEventListener('click',e=>{e.preventDefault();if(getSelection()?.isCollapsed!==false)expand()});addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();expand()}});</script>`;
  useEffect(() => {
    const expand = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.data !== channel) return;
      button.current?.focus({ preventScroll: true });
      setExpanded(true);
    };
    window.addEventListener("message", expand);
    return () => window.removeEventListener("message", expand);
  }, [channel]);
  return <div style={{ position: "relative", display: "flex", justifyContent: "center", padding: "8px 0" }}>
    <iframe ref={frame} aria-label={title} title={title} sandbox="allow-scripts" srcDoc={srcDoc}
      onClick={() => {
        // Chromium can target the frame element itself while composing a sandboxed frame.
        button.current?.focus({ preventScroll: true });
        setExpanded(true);
      }}
      style={{ border: 0, maxWidth: "100%", width: previewWidth, aspectRatio: `${diagram.width} / ${diagram.height}` }} />
    <button ref={button} type="button" aria-label="展开图表" title="展开图表" onClick={() => setExpanded(true)}
      style={{ position: "absolute", top: 4, right: 3, display: "grid", placeItems: "center", width: 28, height: 28,
        border: `1px solid ${palette.edge}`, borderRadius: 6, background: palette.paper, cursor: "pointer" }}>
      <ComposerIcon name="fitImage" size={15} />
    </button>
    {expanded && <DesktopSingleChatImage entry={{ id: `diagram/${channel}`, name: title,
      source: { uri: `data:image/svg+xml,${encodeURIComponent(diagram.xml)}` } }} close={() => setExpanded(false)} />}
  </div>;
}
