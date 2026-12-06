import type { Connection, RelayPairing, RelaySettings, RelayStatus } from "@agentboard2/protocol";
import type { UpdateState } from "./updates";

export interface DesktopBridge {
  localConnection(): Promise<Connection>;
  relaySettings(settings?: RelaySettings): Promise<RelayStatus>;
  takePairingLink(): Promise<string | undefined>;
  onPairingLink(listener: () => void): () => void;
  pickFolder(): Promise<string | null>;
  openExternal(url: string): Promise<void>;
  update(action: "status" | "check" | "download" | "install"): Promise<UpdateState | undefined>;
  onNewTask(listener: () => void): () => void;
  onUpdate(listener: (state: UpdateState) => void): () => void;
}

declare global {
  interface Window {
    agentboard2?: DesktopBridge;
  }
}

const key = "agentboard2:relay-connections";

export const desktopBridge = typeof window === "undefined" ? undefined : window.agentboard2;

export async function readStoredPairs(): Promise<string | null> {
  return localStorage.getItem(key);
}

export async function writeStoredPairs(pairs: RelayPairing[]): Promise<void> {
  localStorage.setItem(key, JSON.stringify(pairs));
}
