import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { agentForm, agentSurface, expandForm, surfaceKey } from "@agentboard2/protocol";

const server = new McpServer({ name: "agentboard2_ui", version: "1.0.0" });
server.registerTool("request_ui_input", {
  description: "Ask for parameters or decisions in one AgentBoard2 form. Provide 1-12 fields with unique ASCII ids, labels and optional string options. Set multiple=true for checkboxes, including file selection from known paths. Never request secrets or permissions.",
  inputSchema: agentForm,
}, async ({ title, fields }, { signal }) => {
  const expanded = expandForm(fields);
  const result = await server.server.elicitInput({
    mode: "form", message: title,
    requestedSchema: {
      type: "object",
      properties: Object.fromEntries(expanded.map(({ id, label, options, checkbox }) => [id, {
        type: "string" as const, title: label, ...(options && { enum: options }), ...(checkbox && { description: "agentboard2:checkbox" }),
      }])),
      required: expanded.map(field => field.id),
    },
  }, { signal, timeout: 30 * 60_000 });
  if (result.action !== "accept") return { isError: true, content: [{ type: "text", text: result.action }] };
  const answers = Object.fromEntries(fields.map(({ id, multiple }) => {
    const group = expanded.filter(field => field.original === id);
    return [id, multiple ? group.filter(field => result.content?.[field.id] === "是").map(field => field.option)
      : result.content?.[group[0].id]];
  }));
  return { content: [{ type: "text", text: JSON.stringify(answers) }] };
});

// Codex publishes the validated arguments on item/completed, scoped to the owning turn.
for (const tool of ["show_ui", "update_ui"] as const) {
  server.registerTool(tool, {
    description: (tool === "show_ui" ? "Display" : "Replace") +
      " a dashboard in this turn. Use PieChart or DonutChart for nonnegative shares, LineChart for ordered trends, " +
      "and BarChart for comparisons. Charts take label, optional unit and 1–24 points with label and numeric value. " +
      "Use SequenceDiagram for interactions over time: label, participants (unique names in column order), " +
      "messages (ordered objects with from, to, label, optional kind request or response). Use participant names as endpoints. " +
      "Use FlowChart for workflows, decisions, loops, architecture diagrams and data flow. Provide label, optional direction TB (default) or LR, " +
      "1–40 nodes (unique id, label up to 64 characters, optional kind start/process/decision/end) and 0–80 edges " +
      "(from and to node IDs, optional label up to 32 characters). For architecture, use one node per component " +
      "and directed edges for dependencies or data paths. Reuse IDs at forks and joins. " +
      "Use StateDiagram for state machines. Provide label, optional direction TB or LR, states (1–40 unique id, label, " +
      "optional final boolean), optional initialState and currentState IDs, and transitions (0–80 with from and to state IDs " +
      "and optional event label up to 32 characters). Final states have no outgoing transitions. " +
      "Reuse surfaceId for live updates. Always provide the full snapshot. Use request_ui_input for decisions.",
    inputSchema: agentSurface,
  }, ({ surfaceId }) => ({ content: [{ type: "text", text: tool + " " + surfaceId }] }));
}
server.registerTool("close_ui", {
  description: "Close a dashboard from the current turn by surfaceId.", inputSchema: surfaceKey,
}, ({ surfaceId }) => ({ content: [{ type: "text", text: "close_ui " + surfaceId }] }));

server.connect(new StdioServerTransport()).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
