import { expect, test } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { agentForm, agentSurface, formComponents, surfaceText } from "@agentboard2/protocol";
import { resolve } from "node:path";

const sequence = {
  component: "SequenceDiagram", label: "登录", participants: ["客户端", "主机"],
  messages: [
    { from: "客户端", to: "主机", label: "请求" },
    { from: "主机", to: "主机", label: "校验" },
    { from: "主机", to: "客户端", label: "确认", kind: "response" },
  ],
};

test("sequence diagrams preserve order, self calls and replies and validate participant references", () => {
  const card = { surfaceId: "flow", title: "流程" };
  const parse = (item: unknown) => agentSurface.safeParse({ ...card, components: [item] });
  expect(surfaceText(agentSurface.parse({ ...card, components: [sequence] }))).toBe(
    "流程\n登录\n1. 客户端 → 主机 · 请求\n2. 主机 → 主机 · 校验\n3. 主机 --> 客户端 · 确认");
  for (const invalid of [
    { participants: ["主机"] }, { participants: ["客户端", "主机", " 主机 "] },
    { messages: [] }, { messages: Array(81).fill(sequence.messages[0]) },
    { messages: [{ ...sequence.messages[0], kind: "script" }] },
    { messages: [{ ...sequence.messages[0], label: " " }] },
  ]) expect(parse({ ...sequence, ...invalid }).success).toBe(false);
});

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
    for (const name of ["show_ui", "update_ui"]) {
      const flow = await client.callTool({ name, arguments: { surfaceId: "seq", title: "流程", components: [sequence] } });
      expect(flow.content).toEqual([{ type: "text", text: name + " seq" }]);
      const chart = await client.callTool({ name, arguments: {
        surfaceId: "charts", title: "Stats", components: ["PieChart", "DonutChart", "LineChart"].map(component => ({
          component, label: "Modules", points: [{ label: "Core", value: 3 }, { label: "App", value: 2 }],
        })),
      } });
      expect(chart.content).toEqual([{ type: "text", text: name + " charts" }]);
    }
  } finally { await client.close(); }
});

test.each(["PieChart", "DonutChart", "LineChart"])("%s validates points and preserves text fallback", component => {
  const card = (values: number[]) => ({ surfaceId: "charts", title: "Stats", components: [
    { component, label: "Time", unit: "ms", points: values.map((value, i) => ({ label: "P" + i, value })) },
  ] });
  expect(surfaceText(agentSurface.parse(card([0, 2.5])))).toBe("Stats\nTime\nP0 0ms\nP1 2.5ms");
  expect(agentSurface.safeParse(card([-1])).success).toBe(component === "LineChart");
  expect(agentSurface.safeParse(card([0])).success).toBe(true);
  for (const values of [[], [NaN], [Infinity], [1e13], Array(25).fill(2)]) {
    expect(agentSurface.safeParse(card(values)).success).toBe(false);
  }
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
