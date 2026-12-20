import { expect, test } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { agentForm, agentSurface, formComponents, surfaceText } from "@agentboard2/protocol";
import { resolve } from "node:path";
import { flowSelection, layoutFlowChart, type Flow } from "../packages/app/src/flowChartLayout.js";
import flowChart from "./fixtures/flow-chart.json";
import architecture from "./fixtures/render-architecture.json";

test("tracing a rendering path follows both directions without crossing into the parallel branch", () => {
  const { edges } = architecture;
  const direct = flowSelection(edges, "buffer", false);
  expect(direct.nodes).toEqual(new Set(["api", "buffer", "native"]));
  const traced = flowSelection(edges, "buffer", true);
  expect(traced.nodes).toEqual(new Set(["game", "framework", "api", "buffer", "native", "rhi", "gpu"]));
  expect(edges.filter((_, i) => !traced.links.has(i)).map(e => e.from)).toEqual(["framework", "webgl", "blink"]);
  expect(flowSelection(edges, "rhi", true).links.size).toBe(edges.length);
  expect(flowSelection(edges, undefined, true).links.size).toBe(0);
});

test("tracing loops handles cycles, self-loops and parallel connections", () => {
  const edges = [...flowChart.edges, { from: "fix", to: "fix" }, { from: "check", to: "fix" }];
  expect(flowSelection(edges, "fix", true).links.size).toBe(edges.length);
});

const lifecycle = {
  component: "StateDiagram" as const, label: "任务", initialState: "idle", currentState: "run",
  states: [{ id: "idle", label: "等待" }, { id: "run", label: "运行" }, { id: "done", label: "完成", final: true }],
  transitions: [{ from: "idle", to: "run", label: "启动" }, { from: "run", to: "run", label: "重试" },
    { from: "run", to: "done", label: "成功" }],
};

test("state diagrams validate transitions and preserve state markers in text and layout", () => {
  const card = (changes = {}) => ({ surfaceId: "state", title: "进度", components: [{ ...lifecycle, ...changes }] });
  expect(surfaceText(agentSurface.parse(card()))).toBe(
    "进度\n任务\n等待 [初始]\n运行 [当前]\n完成 [终态]\n等待 —启动→ 运行\n运行 —重试→ 运行\n运行 —成功→ 完成");
  for (const changes of [{ states: [] }, { states: [...lifecycle.states, lifecycle.states[0]] },
    { initialState: "bad" }, { currentState: "bad" }, { transitions: [{ from: "done", to: "idle" }] },
    { transitions: [{ from: "idle", to: "bad" }] }, { transitions: Array(81).fill(lifecycle.transitions[0]) }]) {
    expect(agentSurface.safeParse(card(changes)).success).toBe(false);
  }
  for (const direction of ["TB", "LR"] as const) {
    const layout = layoutFlowChart({ ...lifecycle, direction });
    expect(layout.nodes.map(n => n.status)).toEqual(["● 初始", "当前", "◉ 终态"]);
    expect(layout.edges[1].path).not.toMatch(/NaN|Infinity/);
    const updated = layoutFlowChart({ ...lifecycle, direction, currentState: "done" });
    expect(updated.nodes.map(n => n.running)).toEqual([false, false, true]);
  }
});

test("flowcharts validate endpoints, limits and safe text fallback, including isolated nodes", () => {
  const card = { surfaceId: "flow", title: "流程" };
  const parse = (changes: object) => agentSurface.safeParse({ ...card, components: [{ ...flowChart, ...changes }] });
  const nodes = [...flowChart.nodes, { id: "later", label: "归档" }];
  expect(surfaceText(agentSurface.parse({ ...card, components: [{ ...flowChart, nodes }] }))).toBe(
    "流程\n构建与发布\n提交代码 → 测试通过？\n测试通过？ —是→ 发布新版本\n测试通过？ —否→ 修复问题\n修复问题 —重试→ 测试通过？\n归档");
  for (const invalid of [
    { nodes: [] }, { nodes: [...nodes, { id: " start ", label: "重复" }] }, { direction: "bad" },
    { nodes: Array.from({ length: 41 }, (_, i) => ({ id: String(i), label: "x" })), edges: [] },
    { edges: [{ from: "missing", to: "check" }] }, { edges: Array(81).fill(flowChart.edges[0]) },
    { nodes: [{ id: "s", kind: "script", label: "X" }], edges: [] }, { edges: [{ from: "check", to: "start", url: "x" }] },
  ]) expect(parse(invalid).success).toBe(false);
});

test.each(["TB", "LR"] as const)("flowchart layout handles %s cycles, parallel edges and self-loops", direction => {
  const flow: Flow = { ...flowChart as Flow, direction };
  flow.nodes = [...flow.nodes, { id: "__proto__", label: "长文本测试".repeat(10) }];
  flow.edges = [...flow.edges, { from: "fix", to: "fix", label: "再检查" }, { from: "check", to: "fix", label: "取消" }];
  const { nodes, edges, width, height } = layoutFlowChart(flow);
  expect(nodes[1][direction === "TB" ? "y" : "x"]).toBeGreaterThan(nodes[0][direction === "TB" ? "y" : "x"]);
  expect(nodes[4].lines.length).toBeGreaterThan(1);
  expect(edges).toHaveLength(flow.edges.length);
  expect(edges[2].path).not.toBe(edges[5].path);
  for (const edge of edges) {
    expect(edge.path).toMatch(/^M [\d.-]+ [\d.-]+(?: C [\d.-]+ [\d.-]+ [\d.-]+ [\d.-]+ [\d.-]+ [\d.-]+)+$/);
    expect(edge.path).not.toMatch(/NaN|Infinity/);
    expect(edge.tip.x).toBeGreaterThan(0);
    expect(edge.tip.x).toBeLessThan(width);
    expect(edge.tip.y).toBeGreaterThan(0);
    expect(edge.tip.y).toBeLessThan(height);
    if (edge.label) expect(Number.isFinite(edge.x) && Number.isFinite(edge.y)).toBe(true);
  }
});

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
    const { tools } = await client.listTools();
    expect(tools.map(tool => tool.name).sort())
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
      expect(tools.find(t => t.name === name)?.description).toContain("architecture diagrams");
      const flow = await client.callTool({ name, arguments: { surfaceId: "seq", title: "流程", components: [sequence] } });
      expect(flow.content).toEqual([{ type: "text", text: name + " seq" }]);
      const states = await client.callTool({ name, arguments: { surfaceId: "states", title: "状态",
        components: [{ ...lifecycle, currentState: name === "show_ui" ? "run" : "done" }] } });
      expect(states.content).toEqual([{ type: "text", text: name + " states" }]);
      const graph = await client.callTool({ name, arguments: { surfaceId: "flow", title: "流程", components: [flowChart, architecture] } });
      expect(graph.content).toEqual([{ type: "text", text: name + " flow" }]);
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
