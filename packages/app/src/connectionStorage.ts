import type { Connection, RelayGroupSession, RelayPairing, RelaySettings, RelayStatus } from "@agentboard2/protocol";
import type { UpdateState } from "./updates";

export interface WorkspaceDownload {
  (request: { action: "start"; name: string; size: number; openAfter: boolean; report?: boolean }): Promise<string | null>;
  (request: { action: "finish"; id: string }): Promise<string>;
  (request: { action: "append"; id: string; offset: number; data: string } |
    { action: "cancel" | "open"; id: string }): Promise<void>;
}

export interface DesktopBridge {
  video?: import("./workspaceVideo").VideoBridge;
  loginStart?(enabled?:boolean):Promise<boolean|null>;
  account?(action:"protect"|"read",value:string):Promise<string|null>;
  localConnection(): Promise<Connection>;
  relaySettings(settings?: RelaySettings): Promise<RelayStatus>;
  takePairingLink(): Promise<string | undefined>;
  onPairingLink(listener: () => void): () => void;
  pickFolder(): Promise<string | null>;
  writeClipboardText?(text: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  openPortPreview?(request: { connection: RelayPairing["connection"]; taskId: string; url: string }):
    Promise<{ url: string; remotePort: number; localPort: number; created: boolean }>;
  revokePortPreviews?(serverId: string): Promise<void>;
  chatBrowserPartition?: string;
  prepareChatBrowser?(url: string): Promise<string>;
  onChatBrowserEvent?(listener: (event: { pageId: number } & (
    { type: "popup"; url: string } | { type: "address" | "close" } |
    { type: "shortcut"; shortcut: KeyboardEventInit & { type: "keydown" | "keyup" } }
  )) => void): () => void;
  workspaceNativeFile?(request: { hostId: string; taskId: string; path: string; action: "open" | "reveal" | "prefer-editor" }): Promise<boolean>;
  workspaceDownload?: WorkspaceDownload;
  update(action: "status" | "check" | "install"): Promise<UpdateState | undefined>;
  hideQuickAsk?(): void;
  openQuickAsk?(): Promise<void>;
  askShortcut?(value?: string): Promise<{ shortcut: string; registered: boolean }>;
  onNewTask(listener: () => void): () => void;
  onUpdate(listener: (state: UpdateState) => void): () => void;
}

declare global {
  interface Window {
    agentboard2?: DesktopBridge;
  }
}

const key = "agentboard2:relay-connections";
const groupsKey = "agentboard2:relay-groups";

export const desktopBridge = typeof window === "undefined" ? undefined : window.agentboard2;

export async function readStoredPairs(): Promise<string | null> {
  return localStorage.getItem(key);
}

export async function writeStoredPairs(pairs: RelayPairing[]): Promise<void> {
  localStorage.setItem(key, JSON.stringify(pairs));
}

export async function readStoredGroups(): Promise<string | null> {
  return localStorage.getItem(groupsKey);
}

export async function writeStoredGroups(groups: RelayGroupSession[]): Promise<void> {
  localStorage.setItem(groupsKey, JSON.stringify(groups));
}

const accountKey="agentboard2.account";
export async function accountStorage(value?:string|null){
  if(value===null){localStorage.removeItem(accountKey);return null}
  if(value===undefined){
    const saved=localStorage.getItem(accountKey);
    return saved?await desktopBridge?.account?.("read",saved):null;
  }
  const encrypted=await desktopBridge?.account?.("protect",value);
  if(encrypted)localStorage.setItem(accountKey,encrypted);
  return encrypted;
}
