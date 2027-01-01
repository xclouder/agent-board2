import { expect, test } from "vitest";
import { ClientRuntime, feature } from "../packages/app/src/client/runtime";

test("client plugin slots, commands and effects switch together and clean up on unload", async () => {
  const runtime = new ClientRuntime();
  const seen: number[] = [];
  const disposed: number[] = [];
  const unsubscribe = runtime.subscribe(() => seen.push(runtime.snapshot()!.revision));
  function plugins(version: number) {
    return [
      feature("counter", { version }, {
        setup(ctx) { ctx.effect(() => () => { disposed.push(version); }); },
      }),
      feature("reports", {}, {
        requires: ["counter"],
        settings: [{ id: "reports", label: "Reports", icon: "board", order: 10, View: () => null }],
        pages: [{ id: "reports", label: "Reports", icon: "board", View: () => null }],
        commands: [{ slot: "footer", id: "open", label: "Open", icon: "board", run: a => a.page("reports") }],
      }),
    ];
  }
  await runtime.replace(plugins(1));
  const previous = runtime.snapshot()!;
  expect(previous.names).toEqual(["counter", "reports"]);
  expect(previous.ui.pages.has("reports")).toBe(true);
  expect(previous.ui.settings.has("reports")).toBe(true);
  expect(previous.ctx.get("ui:counter").version).toBe(1);
  await expect(runtime.replace([plugins(2)[1]])).rejects.toThrow(/依赖/);
  await expect(runtime.replace([...plugins(2), feature("extra", {}, {
    pages: [{ id: "reports", label: "Another", icon: "board", View: () => null }],
  })])).rejects.toThrow(/重复/);
  expect(runtime.snapshot()).toBe(previous);
  expect(previous.ui.commands.size).toBe(1);
  expect(disposed).toEqual([2]);
  await runtime.replace(plugins(3));
  expect(previous.ui.commands.size + previous.ui.pages.size + previous.ui.settings.size).toBe(0);
  expect(runtime.snapshot()!.ctx.get("ui:counter").version).toBe(3);
  expect(seen).toEqual([1, 2]);
  unsubscribe();
  await runtime.dispose();
  expect(disposed).toEqual([2, 1, 3]);
});

test("a slow client update cannot overwrite a newer update or resurrect a closed window", async () => {
  const runtime = new ClientRuntime();
  const slow = Promise.withResolvers<void>();
  const old = runtime.replace([feature("old", {}, { setup: () => slow.promise })]);
  await runtime.replace([feature("current", {})]);
  slow.resolve();
  await old;
  expect(runtime.snapshot()?.names).toEqual(["current"]);
  const pending = runtime.replace([feature("another", {})]);
  await runtime.dispose();
  await pending;
  expect(runtime.snapshot()).toBeUndefined();
});
