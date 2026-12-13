import { expect, test } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { agentForm, agentSurface, formComponents, surfaceText } from "@agentboard2/protocol";
import { resolve } from "node:path";

test("the MCP server exposes four tools and round-trips multi-select values", async () => {
  const client = new Client({ name: "board-test", version: "1" }, { capabilities: { elicitation: { form: {} } } });
  client.setRequestHandler(ElicitRequestSchema, async request => {
    if (request.params.mode !== "form") throw new Error("unexpected mode");
    const { properties, required } = request.params.requestedSchema;
    expect(required).toEqual(["ui_0_0", "ui_0_1", "ui_1"]);
    expect(properties.ui_0_1.description).toBe("agentboard2:checkbox");
    return { action: "accept", content: { ui_0_0: "否", ui_0_1: "是", ui_1: "main" } };
  });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [resolve("packages/cli/dist/ui-mcp.js")] }));
    expect((await client.listTools()).tools.map(tool => tool.name).sort())
      .toEqual(["close_ui", "request_ui_input", "show_ui", "update_ui"]);
    const result = await client.callTool({ name: "request_ui_input", arguments: {
      title: "Build", fields: [{ id: "files", label: "Select", multiple: true, options: ["a", "b"] },
        { id: "branch", label: "Branch" }],
    } });
    expect(result.content).toEqual([{ type: "text", text: JSON.stringify({ files: ["b"], branch: "main" }) }]);
    const invalid = await client.callTool({ name: "show_ui", arguments: {
      surfaceId: "dash", title: "Bad", components: [{ component: "Progress", label: "X", percent: 150 }],
    } });
    expect(invalid.isError).toBe(true);
  } finally { await client.close(); }
});

test("only bounded, declarative widgets and valid form fields are allowed", () => {
  const card = { surfaceId: "stats", title: "Results" };
  for (const component of [{ component: "Script", code: "x" }, { component: "Text", text: "ok", onClick: "x" },
    { component: "Table", columns: ["a", "b"], rows: [["a"]] }, { component: "Text", text: "x".repeat(4097) }]) {
    expect(agentSurface.safeParse({ ...card, components: [component] }).success).toBe(false);
  }
  const surface = agentSurface.parse({ ...card, components: [{ component: "Metric", label: "GPU", value: "12 ms" },
    { component: "BarChart", label: "Delta", unit: "ms", points: [{ label: "CPU", value: -2 }] }] });
  expect(surfaceText(surface)).toContain("CPU -2ms");
  for (const field of [{ id: "constructor" }, { id: "x", multiple: true }, { id: "x", options: ["a", "a"] }]) {
    expect(agentForm.safeParse({ title: "Title", fields: [{ ...field, label: "L" }] }).success).toBe(false);
  }
  expect(formComponents([{ id: "x", title: "Code", options: [] }])[0].value).toEqual({ "@path": "/field0" });
});
