import { expect, test, vi } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { ClientRuntime, feature } from "../packages/app/src/client/runtime";
import { Slots, resolveEntries, type Entry } from "../packages/app/src/client/slots";
import { layoutKey, move, parseLayout, preset } from "../packages/app/src/client/layout";

const component = () => null;
const input = { quick: false };
const entries: Entry<"root">[] = [
  { id: "normal", component, order: 4, priority: 3, key: "a" },
  { id: "second", component, order: 2, priority: 5, key: "b" },
  { id: "disabled", component, hidden: true, priority: 9, key: "b" },
];

test("five slot policies honor selectors, priority, visibility, overrides and ordering", () => {
  const config = preset();
  expect(resolveEntries("root", "single", entries, config, input)[0].id).toBe("second");
  expect(resolveEntries("root", "keyed", entries, config, input, "a")[0].id).toBe("normal");
  expect(resolveEntries("root", "keyed", entries, config, input, "missing")).toEqual([]);
  expect(resolveEntries("root", "chain", entries.map(e => ({ ...e, select: () => e.id === "normal" })), config, input)[0].id).toBe("normal");
  config.order.root = ["normal", "second"];
  expect(resolveEntries("root", "chain", entries.map(e => ({ ...e, select: () => true })), config, input)[0].id).toBe("normal");
  delete config.order.root;
  config.picks.root = "normal";
  expect(resolveEntries("root", "single", entries, config, input)[0].id).toBe("normal");
  config.hidden = ["root/normal"]; config.shown = ["root/disabled"];
  expect(resolveEntries("root", "list", entries, config, input).map(e => e.id)).toEqual(["disabled", "second"]);
  config.order.root = move(["disabled", "second"], "second", "disabled");
  expect(resolveEntries("root", "hoc", entries, config, input).map(e => e.id)).toEqual(["second", "disabled"]);
});

test("a runtime extension cleans up just its rows without changing the active graph", async () => {
  const runtime = new ClientRuntime();
  await runtime.replace([feature("shell", {}, {
    declares: { "sidebar.header": ["single", "Header"] },
    setup(ctx) { ctx.slots.register("sidebar.header", { id: "title", component }); },
  })]);
  const graph = runtime.snapshot()!;
  const notify = vi.fn();
  const remove = graph.slots.subscribe(notify);
  const addon = await graph.ctx.plugin(feature("addon", {}, {
    setup(ctx) { ctx.slots.register("sidebar.header", { id: "custom", component }); },
  }));
  expect(graph.slots.entries("sidebar.header")).toHaveLength(2);
  expect(graph.slots.snapshot().find(s => s.name === "sidebar.header")?.entries).toHaveLength(2);
  await addon.dispose();
  expect(graph.slots.entries("sidebar.header").map(e => e.id)).toEqual(["title"]);
  expect(notify).toHaveBeenCalledTimes(2);
  remove();
  await expect(runtime.replace([feature("broken", {}, {
    setup(ctx) { ctx.slots.register("sidebar.header", { id: "test", component }); },
  })])).rejects.toThrow("未声明");
  expect(runtime.snapshot()).toBe(graph);
  await runtime.dispose();
});

test("a child slot can be removed and restored with its owner", async () => {
  const ctx = new Context();
  new Slots(ctx);
  ctx.slots.inject("sidebar.header", child => {
    child.slots.register("sidebar.header", { id: "child", component });
  });
  const mount = () => ctx.plugin({ name: "header", inject: ["slots"], apply(ctx) {
    ctx.slots.declare("sidebar.header", "single", "Header");
  } });
  const owner = await mount();
  await vi.waitFor(() => expect(ctx.slots.entries("sidebar.header")).toHaveLength(1));
  await owner.dispose();
  expect(ctx.slots.entries("sidebar.header")).toHaveLength(0);
  await mount();
  await vi.waitFor(() => expect(ctx.slots.entries("sidebar.header")).toHaveLength(1));
  await ctx.fiber.dispose();
});

test("layout data is portable, scoped, bounded and cannot import code", () => {
  const current = preset("issues");
  const imported = parseLayout(JSON.stringify({ ...current, plugin: "/tmp/malicious.js" }));
  expect(imported).toEqual(current);
  expect(layoutKey("one", "local/project")).not.toEqual(layoutKey("two", "local/project"));
  expect(layoutKey("one", "local/project")).not.toEqual(layoutKey("one"));
  for (const bad of [{ sidebar: "top" }, { railWidth: -1 }, { positions: { a: "overlay" } },
    { order: { constructor: ["ok"] } }, { accent: "url(file://x)" }, { version: 2 }]) {
    expect(() => parseLayout(JSON.stringify({ ...current, ...bad }))).toThrow();
  }
});
