import { z } from "zod";
import type { AgentQuestion } from "./index.js";

// Both renderers consume the same A2UI 1.0 fields. Paths are generated locally.
export function formComponents(questions: AgentQuestion[]) {
  return questions.map(({ title, options, checkbox }, index) => {
    const id = "field" + index;
    const value = { "@path": "/" + id };
    if (checkbox) return { id, component: "CheckBox" as const, label: title, value };
    return options.length
      ? { id, component: "ChoicePicker" as const, label: title, value, variant: "mutuallyExclusive",
          options: options.map(option => ({ label: option.label, value: option.id })) }
      : { id, component: "TextField" as const, label: title, value };
  });
}

const label = z.string().trim().min(1).max(128);
const cell = z.string().max(256);
const point = z.object({ label, value: z.number().min(-1e12).max(1e12) }).strict();
const chart = { label, unit: z.string().max(20).optional(), points: z.array(point).min(1).max(24) };
const shares = z.array(point.extend({ value: point.shape.value.nonnegative() })).min(1).max(24);
const participant = z.string().trim().min(1).max(48);
const sequence = z.object({
  component: z.literal("SequenceDiagram"), label,
  participants: z.array(participant).min(1).max(12),
  messages: z.array(z.object({
    from: participant, to: participant, label: z.string().trim().min(1).max(256),
    kind: z.enum(["request", "response"]).optional(),
  }).strict()).min(1).max(80),
}).strict().refine(({ participants, messages }) => {
  const names = new Set(participants);
  return names.size === participants.length && messages.every(m => names.has(m.from) && names.has(m.to));
}, "Use unique participants and reference their names in from and to");
const flowId = z.string().trim().min(1).max(48);
const links = z.array(z.object({ from: flowId, to: flowId, label: label.max(32).optional() }).strict()).max(80);
const stateDiagram = z.object({
  component: z.literal("StateDiagram"), label,
  direction: z.enum(["TB", "LR"]).optional(),
  states: z.array(z.object({
    id: flowId, label: label.max(64), final: z.boolean().optional(),
  }).strict()).min(1).max(40),
  initialState: flowId.optional(),
  currentState: flowId.optional(),
  transitions: links,
}).strict().refine(({ states, initialState, currentState, transitions }) => {
  const byId = new Map(states.map(s => [s.id, s]));
  return byId.size === states.length && (!initialState || byId.has(initialState)) &&
    (!currentState || byId.has(currentState)) &&
    transitions.every(t => byId.has(t.from) && !byId.get(t.from)?.final && byId.has(t.to));
}, "Use unique state IDs, reference existing states and do not transition out of a final state");
const flowChart = z.object({
  component: z.literal("FlowChart"), label,
  direction: z.enum(["TB", "LR"]).optional(),
  nodes: z.array(z.object({
    id: flowId, label: label.max(64), kind: z.enum(["start", "process", "decision", "end"]).optional(),
  }).strict()).min(1).max(40),
  edges: links,
}).strict().refine(({ nodes, edges }) => {
  const ids = new Set(nodes.map(n => n.id));
  return ids.size === nodes.length && edges.every(e => ids.has(e.from) && ids.has(e.to));
}, "Use unique node IDs and reference them in from and to");
const widget = z.discriminatedUnion("component", [
  z.object({ component: z.literal("Text"), text: z.string().max(4096) }).strict(),
  z.object({ component: z.literal("Metric"), label, value: cell, detail: cell.optional() }).strict(),
  z.object({ component: z.literal("Progress"), label, percent: z.number().min(0).max(100) }).strict(),
  z.object({ component: z.literal("BarChart"), ...chart }).strict(),
  z.object({ component: z.literal("PieChart"), ...chart, points: shares }).strict(),
  z.object({ component: z.literal("DonutChart"), ...chart, points: shares }).strict(),
  z.object({ component: z.literal("LineChart"), ...chart }).strict(),
  sequence,
  flowChart,
  stateDiagram,
  z.object({ component: z.literal("Table"), columns: z.array(label).min(1).max(8),
    rows: z.array(z.array(cell).max(8)).max(60) }).strict(),
  z.object({ component: z.literal("Diff"), label, patch: z.string().max(8192) }).strict(),
]);
export const surfaceKey = z.object({ surfaceId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/) }).strict();
export const agentSurface = surfaceKey.extend({
  title: label, components: z.array(widget).min(1).max(16),
}).refine(surface => surface.components.every(c => c.component !== "Table" ||
  c.rows.every(row => row.length === c.columns.length)), "Table rows must match column count")
  .refine(surface => JSON.stringify(surface).length <= 16384, "Surface exceeds 16K characters");

export type AgentSurface = z.infer<typeof agentSurface>;
export type SurfaceUpdate = { tool: "show_ui" | "update_ui"; surface: AgentSurface } |
  { tool: "close_ui"; surface: { surfaceId: string } };

export function surfaceText(surface: AgentSurface) {
  return [surface.title, ...surface.components.map(c => {
    switch (c.component) {
      case "Text": return c.text;
      case "Metric": return [c.label, c.value, c.detail].filter(Boolean).join(" · ");
      case "Progress": return c.label + " " + c.percent + "%";
      case "StateDiagram": {
        const names = new Map(c.states.map(s => [s.id, s.label]));
        return [c.label, ...c.states.map(s => s.label + (s.id === c.initialState ? " [初始]" : "") +
          (s.id === c.currentState ? " [当前]" : "") + (s.final ? " [终态]" : "")),
          ...c.transitions.map(t => names.get(t.from) + (t.label ? " —" + t.label + "→ " : " → ") + names.get(t.to))
        ].join("\n");
      }
      case "FlowChart": {
        const names = new Map(c.nodes.map(n => [n.id, n.label]));
        const used = new Set(c.edges.flatMap(e => [e.from, e.to]));
        return [c.label, ...c.edges.map(e => names.get(e.from) + (e.label ? " —" + e.label + "→ " : " → ") + names.get(e.to)),
          ...c.nodes.filter(n => !used.has(n.id)).map(n => n.label)].join("\n");
      }
      case "SequenceDiagram": return [c.label, ...c.messages.map((m, i) =>
        `${i + 1}. ${m.from} ${m.kind === "response" ? "-->" : "→"} ${m.to} · ${m.label}`)].join("\n");
      case "PieChart":
      case "DonutChart":
      case "LineChart":
      case "BarChart": return [c.label, ...c.points.map(p => p.label + " " + p.value + (c.unit ?? ""))].join("\n");
      case "Table": return [c.columns, ...c.rows].map(row => row.join(" | ")).join("\n");
      case "Diff": return c.label + "\n" + c.patch;
    }
  })].join("\n");
}
