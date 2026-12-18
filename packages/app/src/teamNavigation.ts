import { createContext } from "react";
export interface TeamTarget {
  rosterId?: string; taskTitle?: string; manage?: boolean;
  id?: string; projectId?: string; goal?: string; profile?: string; sourceTaskId?: string; providerId?: string;
}
export const TeamNavigation = createContext<((target: TeamTarget) => void) | undefined>(undefined);
