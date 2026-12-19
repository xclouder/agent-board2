import { createContext } from "react";
import type { Task } from "@agentboard2/protocol";
import type { Machine } from "./useFleet";

export function canManageTeams(machine?: Pick<Machine, "key">) {
  return machine?.key === "local" || Boolean(machine?.key.startsWith("owner:"));
}

export function visibleBoardTasks(machine: Pick<Machine, "key" | "snapshot">): Task[] {
  const all = machine.snapshot?.tasks ?? [];
  const main = canManageTeams(machine) ? machine.snapshot?.teamTasks : undefined;
  return main ? [...main, ...all.filter(t => !t.teamNode && !main.some(m => m.teamId === t.teamId))] : all;
}

export interface TeamTarget {
  todo?: { id: string; updatedAt: string };
  machineKey?: string;
  rosterId?: string; taskTitle?: string; manage?: boolean;
  id?: string; projectId?: string; goal?: string; profile?: string; sourceTaskId?: string; providerId?: string;
}
export const TeamNavigation = createContext<((target: TeamTarget) => void) | undefined>(undefined);
