import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { WebSocket } from "ws";
import { BoardClient } from "@agentboard2/client";
import { startDaemon } from "@agentboard2/daemon";

test("panel registration, isolated refresh, deduplicated start and source sync survive restart", async () => {
  const home = mkdtempSync(join(tmpdir(), "agentboard-panel-"));
  const path = join(home, "plugin");
  mkdirSync(path);
  const manifest = join(path, "agentboard-plugin.json");
  const info = { manifestVersion: 1, id: "example", name: "Example", version: "1.0", tasks: true, main: "index.mjs",
    contributes: { panels: [{ id: "issues", title: "Issues", entry: "panel.html" }],
      settings: [...["projectId", "providerId", "state", "modelEffort", "modelSpeed"].map(key => ({ key, type: "string", title: key })),
        { key: "modelId", title: "Model", type: "string", picker: "model" }] } };
  writeFileSync(join(path, "panel.html"), "<main>Issues</main>");
  writeFileSync(join(path, "index.mjs"), `
    export function refresh({ settings, linkedKeys }) {
      return { data: linkedKeys, items: [{ key: "123", label: "Example 123", status: settings.state,
        url: "https://example.org/123", title: "Issue " + settings.state, description: "Investigate " + settings.state }] };
    }`);
  let daemon = await startDaemon({ home, port: 0 });
  const connect = () => new BoardClient(daemon.connection.direct, {}, url => new WebSocket(url));
  let client = connect();
  try {
    await client.connect();
    const id = info.id;
    writeFileSync(manifest, JSON.stringify({ ...info, main: "../connection.json" }));
    await expect(client.call("plugin.install", { path })).rejects.toThrow();
    writeFileSync(manifest, JSON.stringify(info));
    expect((await client.call("plugin.install", { path }))[0].enabled).toBe(false);
    await expect(client.call("plugin.refresh", { id })).rejects.toThrow("未启用");
    const project = await client.call("project.add", { path });
    const values = { projectId: project.id, providerId: "codex", modelId: "fixture-alternate",
      modelEffort: "low", modelSpeed: "priority", state: "open" };
    await client.call("provider.set", { providerId: "codex", config: {
      enabled: true, command: process.execPath, args: [resolve("tests/fixtures/agent.mjs"), "codex"],
      env: { FIXTURE_TASK_OPTIONS: "1" },
    } });
    await client.call("plugin.configure", { id, enabled: true, values });
    expect(await client.call("plugin.panel", { id, panel: "issues" })).toContain("Issues");
    await client.call("plugin.refresh", { id });
    await expect(client.call("plugin.start", { id, key: "other" })).rejects.toThrow();
    const run = () => client.call("plugin.start", { id, key: "123" });
    const [task, duplicate] = await Promise.all([run(), run()]);
    expect(task.id).toEqual(duplicate.id);
    expect(task.stage).not.toBe("todo");
    expect(task.source?.key).toBe("123");
    expect(task.providerId).toBe("codex");
    expect(task.selectedOptions).toEqual({ model: "fixture-alternate", effort: "low", speed: "priority" });
    await expect.poll(() => JSON.parse(readFileSync(join(path, ".task-options"), "utf8")), { timeout: 10000 })
      .toMatchObject({ model: "fixture-alternate", effort: "low", serviceTier: "priority" });
    await client.call("plugin.configure", { id, values: { ...values, state: "fixed", modelEffort: "", modelSpeed: "default" } });
    expect((await client.call("plugin.refresh", { id })).data).toEqual(["123"]);
    expect((await client.call("board.get", {})).tasks).toMatchObject([
      { title: "Issue fixed", description: "Investigate fixed", source: { status: "fixed" } },
    ]);
    client.close();
    await daemon.close();
    daemon = await startDaemon({ home, port: 0 });
    client = connect();
    await client.connect();
    expect((await client.call("plugin.list", {}))[0].enabled).toBe(true);
    expect(await run()).toMatchObject({ id: task.id, selectedOptions: { effort: "low", speed: "priority" } });
    await client.call("task.update", { taskId: task.id, title: "Custom", description: "Notes" });
    await client.call("plugin.configure", { id, values });
    await client.call("plugin.refresh", { id });
    expect((await client.call("board.get", {})).tasks).toMatchObject([
      { title: "Custom", description: "Notes", source: { status: "open" } },
    ]);
    await client.call("plugin.configure", { id, enabled: false });
    await expect(run()).rejects.toThrow("未启用");
    expect(await client.call("plugin.remove", { id })).toEqual([]);
    expect((await client.call("board.get", {})).tasks.length).toBe(1);
  } finally {
    client.close();
    await daemon.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 30000);

test("panel preview survives restart, bypasses failed refresh and stays out of task creation", async () => {
  const home = mkdtempSync(join(tmpdir(), "agentboard-preview-"));
  const path = join(home, "preview");
  mkdirSync(path);
  const id = "preview";
  writeFileSync(join(path, "agentboard-plugin.json"), JSON.stringify({
    manifestVersion: 1, id, name: "Preview", version: "1", main: "index.mjs", tasks: true, cachePreview: true,
    contributes: { panels: [{ id: "list", title: "List", entry: "panel.html" }],
      settings: [{ key: "owner", title: "Owner", type: "string" }] },
  }));
  writeFileSync(join(path, "panel.html"), "<main></main>");
  const entry = join(path, "index.mjs");
  writeFileSync(entry, `export function refresh() {
    return {items:[{key:"a", label:"A", status:"open", title:"Title", description:"private details", url:"https://example.org/a"}]};
  }`);
  let daemon = await startDaemon({ home, port: 0 });
  const connect = () => new BoardClient(daemon.connection.direct, {}, url => new WebSocket(url));
  let client = connect();
  const preview = () => client.call("plugin.refresh", { id, preferCached: true });
  try {
    await client.connect();
    await client.call("plugin.install", { path });
    await client.call("plugin.configure", { id, enabled: true, values: { owner: "first" } });
    const fresh = await preview();
    expect(fresh.stale).toBeUndefined();
    expect(fresh.items[0].description).toBe("private details");
    expect(readFileSync(join(home, "panel-plugins.json.preview.preview"), "utf8")).not.toContain("private details");
    writeFileSync(entry, 'export function refresh() { throw Error("offline"); }');
    expect(await preview()).toEqual(fresh);
    await expect(client.call("plugin.refresh", { id, force: true, preferCached: true })).rejects.toThrow("offline");
    client.close();
    await daemon.close();
    daemon = await startDaemon({ home, port: 0 });
    client = connect();
    await client.connect();
    expect(await preview()).toMatchObject({ stale: true, syncedAt: fresh.syncedAt, items: [{ key: "a", title: "Title" }] });
    await expect(client.call("plugin.start", { id, key: "a" })).rejects.toThrow("请刷新");
    await expect(client.call("plugin.refresh", { id })).rejects.toThrow("offline");
    expect((await preview()).stale).toBe(true);
    await client.call("plugin.configure", { id, values: { owner: "second" } });
    await expect(preview()).rejects.toThrow("offline");
  } finally {
    client.close();
    await daemon.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 30000);
