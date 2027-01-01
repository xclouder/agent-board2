import { parentPort, workerData } from "node:worker_threads";
import { Context } from "@deepseek-ai/cordis";

// Each sync gets a fresh module graph, including relative imports. Keep credentials,
// network calls and plugin cleanup inside the time- and memory-limited worker.
async function run() {
  const { url, context, cordis } = workerData;
  const module = await import(url);
  if (!cordis) return module.refresh(context);
  const ctx = new Context();
  try {
    ctx.provide("panel", context);
    const fiber = await ctx.plugin(module.default);
    const refresh = ctx.get("panel:refresh");
    if (fiber.signal.aborted || typeof refresh !== "function") throw Error("Cordis 插件未注册 panel:refresh，请检查依赖");
    return await refresh();
  } finally {
    await ctx.fiber.dispose();
  }
}

void run().then(value => parentPort!.postMessage(value)).catch(error => {
  throw Error(error?.message || "插件执行失败");
});
