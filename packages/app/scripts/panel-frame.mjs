import { Context } from "@deepseek-ai/cordis";

// This script is the only application code loaded in the opaque-origin frame.
// No desktop bridge, RPC client, settings or storage are passed into a panel.
let port, current, preferences, panelId;
let latest = { loading: true };
let ticket = 0;

function report(error) {
  port.postMessage({ type: "client-error", error: String(error?.message || error).slice(0, 500) });
}

async function replace(source) {
  const generation = ++ticket;
  const ctx = new Context();
  const element = document.createElement("div");
  element.style.height = "100vh";
  const root = element.attachShadow({ mode: "open" });
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  try {
    const plugin = (await import(url)).default;
    ctx.provide("panel", {
      root, id: panelId, preferences, session: current?.ctx.get("panel:snapshot")?.(),
      send(message) {
        if (current?.ctx !== ctx) return;
        if (message.type === "preferences") preferences = message.value;
        port.postMessage(message);
      },
    });
    const fiber = await ctx.plugin(plugin);
    const render = ctx.get("panel:render");
    if (fiber.signal.aborted || typeof render !== "function") throw Error("客户端插件未注册 panel:render，请检查依赖");
    if (generation !== ticket) return await ctx.fiber.dispose();
    render(latest);
    const previous = current;
    current = { ctx, render };
    document.body.replaceChildren(element);
    port.postMessage({ type: "client-ready" });
    if (previous) void previous.ctx.fiber.dispose().catch(report);
  } catch (error) {
    if (generation === ticket) report(error);
    await ctx.fiber.dispose();
  } finally {
    URL.revokeObjectURL(url);
  }
}

window.addEventListener("message", event => {
  if (port || event.source !== parent || event.data?.type !== "agentboard" || !event.ports[0]) return;
  port = event.ports[0];
  preferences = event.data.preferences;
  panelId = event.data.panel;
  port.onmessage = ({ data }) => {
    if (data.type === "client") void replace(data.source);
    if (data.type === "state") {
      latest = data;
      try { current?.render(data); } catch (error) { report(error); }
    }
  };
});
window.addEventListener("pagehide", () => {
  ticket++;
  port?.close();
  void current?.ctx.fiber.dispose();
});
