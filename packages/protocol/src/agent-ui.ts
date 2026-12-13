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
const widget = z.discriminatedUnion("component", [
  z.object({ component: z.literal("Text"), text: z.string().max(4096) }).strict(),
  z.object({ component: z.literal("Metric"), label, value: cell, detail: cell.optional() }).strict(),
  z.object({ component: z.literal("Progress"), label, percent: z.number().min(0).max(100) }).strict(),
  z.object({ component: z.literal("BarChart"), label, unit: z.string().max(20).optional(), points: z.array(point).min(1).max(24) }).strict(),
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
      case "BarChart": return [c.label, ...c.points.map(p => p.label + " " + p.value + (c.unit ?? ""))].join("\n");
      case "Table": return [c.columns, ...c.rows].map(row => row.join(" | ")).join("\n");
      case "Diff": return c.label + "\n" + c.patch;
    }
  })].join("\n");
}
