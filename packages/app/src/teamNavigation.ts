import { createContext } from "react";
import type { Machine } from "./useFleet";

export function canManageTeams(machine?: Machine) {
  return machine?.key === "local" || machine?.key.startsWith("owner:") || machine?.snapshot?.capabilities?.teamAccess === "manage";
}
export interface TeamTarget {
  machineKey?: string;
  rosterId?: string; taskTitle?: string; manage?: boolean;
  id?: string; projectId?: string; goal?: string; profile?: string; sourceTaskId?: string; providerId?: string;
}
export const TeamNavigation = createContext<((target: TeamTarget) => void) | undefined>(undefined);
