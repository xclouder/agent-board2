import type { ChatPlan, ChatPlanStep, Message } from "./index.js";

export type ChatPlanPredecessors = Partial<Record<NonNullable<ChatPlan["source"]> | "legacy", ChatPlan>>;
export type ChatPlanChange = { kind: "added" | "removed" | "started" | "completed" | "reset" | "updated"; step: ChatPlanStep };

export function chatPlanStepLabel(step: ChatPlanStep) {
  return step.state === "running" && step.activeText ? step.activeText : step.text;
}

export function acceptedChatPlan(message: Message) {
  const item = message.timeline;
  if (!item?.plan || item.workerId || item.worker || item.exitCode !== undefined && item.exitCode !== 0) return;
  if (/fail|error|reject|denied|declined|abort|cancel|interrupt|stopp/iu.test(item.status ?? "")) return;
  return item.plan;
}

export function precedingChatPlans(messages: readonly Message[], before: number): ChatPlanPredecessors | undefined {
  if (before <= 0) return;
  const previous: ChatPlanPredecessors = {};
  let missing = 4;
  for (let index = before - 1; index >= 0 && missing; index--) {
    const plan = acceptedChatPlan(messages[index]);
    if (!plan) continue;
    const source = plan.source ?? "legacy";
    if (!previous[source]) {
      previous[source] = plan;
      missing--;
    }
  }
  return missing < 4 ? previous : undefined;
}

export function chatPlanChanges(previous: ChatPlan, plan: ChatPlan): ChatPlanChange[] {
  const previousSteps = new Map<string, number[]>();
  for (const [index, step] of previous.steps.entries()) {
    const indices = previousSteps.get(step.text);
    if (indices) indices.push(index);
    else previousSteps.set(step.text, [index]);
  }
  const occurrences = new Map<string, number>();
  const matched = new Set<number>();
  const changes: ChatPlanChange[] = [];
  for (const step of plan.steps) {
    const occurrence = occurrences.get(step.text) ?? 0;
    occurrences.set(step.text, occurrence + 1);
    const index = previousSteps.get(step.text)?.[occurrence];
    if (index === undefined) {
      changes.push({ kind: "added", step });
      continue;
    }
    matched.add(index);
    const old = previous.steps[index];
    if (old.state !== step.state) {
      const kind = step.state === "completed" ? "completed" : step.state === "running" ? "started" : "reset";
      changes.push({ kind, step });
    } else if (old.activeText !== step.activeText) {
      changes.push({ kind: "updated", step });
    }
  }
  for (const [index, step] of previous.steps.entries()) {
    if (!matched.has(index)) changes.push({ kind: "removed", step });
  }
  return changes;
}
