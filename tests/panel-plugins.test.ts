import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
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
      settings: ["projectId", "providerId", "state"].map(key => ({ key, type: "string", title: key })) } };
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
    const values = { projectId: project.id, providerId: "codex", state: "open" };
    await client.call("provider.set", { providerId: "codex", config: {
      enabled: true, command: process.execPath, args: [resolve("tests/fixtures/agent.mjs"), "codex"],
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
    await client.call("plugin.configure", { id, values: { ...values, state: "fixed" } });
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
    expect((await run()).id).toBe(task.id);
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
