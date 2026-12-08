import { chatPlanStepLabel, type ChatPlan, type ChatPlanStep, type TimelineItem } from "@agentboard2/protocol";
import { record } from "./rpc.js";

export function providerPlan(entries: unknown[], explanation?: unknown, source?: ChatPlan["source"]): ChatPlan | undefined {
  const steps = entries.slice(0, 80).flatMap((value): ChatPlanStep[] => {
    const { step, content, status, activeForm } = record(value);
    const text = step ?? content;
    if (typeof text !== "string" || !text.trim()) return [];
    return [{ text: text.trim().slice(0, 700), state: status === "completed" ? "completed"
      : status === "inProgress" || status === "in_progress" ? "running" : "pending",
    ...(typeof activeForm === "string" && activeForm.trim() && { activeText: activeForm.trim().slice(0, 700) }) }];
  });
  if (entries.length && !steps.length) return;
  return { steps, source, explanation: typeof explanation === "string" ? explanation.trim().slice(0, 4000) || undefined : undefined };
}

export function toolPlan(name: unknown, raw: unknown): ChatPlan | undefined {
  if (typeof name !== "string") return;
  const source = name.trim().toLowerCase();
  if (source !== "update_plan" && source !== "todowrite") return;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch { return; }
  }
  const input = record(raw);
  const entries = source === "todowrite" ? input.todos : input.plan;
  if (Array.isArray(entries)) return providerPlan(entries, input.explanation, source);
}

export function planSearchText(plan: ChatPlan) {
  return plan.steps.map(chatPlanStepLabel).join("\n");
}

export class PlanUpdates {
  private next = 0;

  observe(entries: unknown[], explanation: unknown, source: NonNullable<ChatPlan["source"]>): TimelineItem | undefined {
    const plan = providerPlan(entries, explanation, source);
    if (!plan) return;
    return { id: `plan:update:${++this.next}`, kind: "plan", title: "计划", text: planSearchText(plan), plan };
  }
}
