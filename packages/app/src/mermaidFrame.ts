export type Diagram = { xml: string; width: number; height: number };
type Renderer = { frame: HTMLIFrameElement; channel: string; ready: Promise<unknown> };
const layoutError = "svg element not in render tree";
let renderer: Renderer | undefined;
let requestId = 0;

export function diagramChannel() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function receive(frame: HTMLIFrameElement, channel: string, type: "ready" | "result", id?: number) {
  return new Promise<{ diagram?: Diagram; error?: string }>((resolve, reject) => {
    const finish = () => { clearTimeout(timer); window.removeEventListener("message", onMessage); };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow || event.data?.channel !== channel || event.data?.type !== type || event.data.id !== id) return;
      finish();
      resolve(event.data);
    };
    const timer = setTimeout(() => { finish(); reject(new Error("图表渲染超时")); }, type === "ready" ? 15_000 : 8000);
    window.addEventListener("message", onMessage);
  });
}

function createRenderer(): Renderer {
  const frame = document.createElement("iframe");
  const channel = diagramChannel();
  const bundle = new URL("/mermaid/renderer.js", window.location.href).href;
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("aria-hidden", "true");
  frame.title = "图表渲染器";
  frame.tabIndex = -1;
  // Keep the sandbox in the viewport for SVG layout without intercepting chat input.
  frame.inert = true;
  frame.style.cssText = "position:fixed;left:0;top:0;width:1280px;height:900px;opacity:0;pointer-events:none;border:0";
  const ready = receive(frame, channel, "ready");
  frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-${channel}'; base-uri 'none'; form-action 'none'">
<script nonce="${channel}" data-channel="${channel}" src="${bundle}" defer></script>`;
  document.body.append(frame);
  return { frame, channel, ready };
}

async function renderOnce(source: string): Promise<Diagram> {
  const target = (renderer ??= createRenderer());
  let response: { diagram?: Diagram; error?: string };
  try {
    await target.ready;
    const id = ++requestId;
    const result = receive(target.frame, target.channel, "result", id);
    target.frame.contentWindow!.postMessage({ type: "render", channel: target.channel, id, source }, "*");
    response = await result;
    if (response.error === layoutError) throw new Error(response.error);
  } catch (error) {
    target.frame.remove();
    if (renderer === target) renderer = undefined;
    throw error;
  }
  if (!response.diagram) throw new Error(response.error ?? "图表渲染失败");
  return response.diagram;
}

/** Retry a failed SVG measurement once with a fresh sandbox. */
export async function renderInMermaidFrame(source: string): Promise<Diagram> {
  try {
    return await renderOnce(source);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== layoutError) throw error;
    return renderOnce(source);
  }
}
