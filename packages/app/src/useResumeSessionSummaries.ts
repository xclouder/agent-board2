import { useEffect, useRef, useState, type RefObject } from "react";
import type { BoardClient } from "@agentboard2/client";
import type { ResumeSessionSummary } from "@agentboard2/protocol";
import type { Machine } from "./useFleet";
import { historyPreviewsAllowed, savedHistoryKey } from "./useResumeHistorySources";

type SummaryTarget = { taskId: string; machineKey: string; updatedAt?: string };
type SummaryPlan = { machineKey: string; tasks: Array<{ taskId: string; revision: string }> };

export function useResumeSessionSummaries(rows: SummaryTarget[], machines: ReadonlyMap<string, Machine>,
  access: RefObject<(machineKey: string) => BoardClient>) {
  const [cached, setCached] = useState<ReadonlyMap<string, ResumeSessionSummary>>(() => new Map());
  const inFlight = useRef(new Set<string>());
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const plans = new Map<string, SummaryPlan>();
  const summaries = new Map<string, ResumeSessionSummary>();
  for (const { taskId, machineKey, updatedAt } of rows) {
    const machine = machines.get(machineKey);
    if (!historyPreviewsAllowed(machine) || !machine?.snapshot?.capabilities?.chatResumeSummaries) continue;
    const revision = JSON.stringify([machineKey, machine.connectionEpoch, taskId, updatedAt]);
    const known = cached.get(revision);
    if (known) {
      summaries.set(savedHistoryKey(machineKey, taskId), known);
      continue;
    }
    const plan = plans.get(machineKey) ?? { machineKey, tasks: [] };
    if (plan.tasks.length < 32) plan.tasks.push({ taskId, revision });
    plans.set(machineKey, plan);
  }
  const planKey = JSON.stringify([...plans.values()]);
  useEffect(() => {
    if (planKey === "[]") return;
    const pending: SummaryPlan[] = JSON.parse(planKey);
    const active = inFlight.current;
    async function load({ machineKey, tasks }: SummaryPlan) {
      const requested = tasks.filter(({ revision }) => !active.has(revision));
      if (!requested.length) return;
      for (const { revision } of requested) active.add(revision);
      try {
        const rows = await access.current(machineKey).call("chat.resume.summaries", { taskIds: requested.map(({ taskId }) => taskId) });
        if (!mounted.current || !rows.length) return;
        const revisions = new Map(requested.map(({ taskId, revision }) => [taskId, revision]));
        setCached((current) => {
          const next = new Map(current);
          for (const row of rows) {
            const revision = revisions.get(row.taskId);
            if (revision) next.set(revision, row);
          }
          while (next.size > 512) next.delete(next.keys().next().value!);
          return next;
        });
      } catch { /* A disconnected host leaves the row's metadata available. */ }
      finally { for (const { revision } of requested) active.delete(revision); }
    }
    const timer = setTimeout(() => { for (const plan of pending) void load(plan); }, 100);
    return () => clearTimeout(timer);
  }, [planKey, access]);
  return summaries;
}
