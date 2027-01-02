import type { Connection } from "@agentboard2/protocol";
import type { UpdateState } from "./updates";

export interface WorkspaceDownload {
  (request: { action: "start"; name: string; size: number; openAfter: boolean; report?: boolean }): Promise<string | null>;
  (request: { action: "finish"; id: string }): Promise<string>;
  (request: { action: "append"; id: string; offset: number; data: string } |
    { action: "cancel" | "open"; id: string }): Promise<void>;
}

export type ReplyExportFormat = "pdf" | "png" | "html";
export interface DesktopBridge {
  video?: import("./workspaceVideo").VideoBridge;
  loginStart?(enabled?:boolean):Promise<boolean|null>;
  account?(action:"protect"|"read",value:string):Promise<string|null>;
  localConnection(workspace?:import("@agentboard2/protocol").Params<"workspace.open">): Promise<Connection>;
  openSkills?(): Promise<void>;
  pickFolder(): Promise<string | null>;
  writeClipboardText?(text: string): Promise<void>;
  exportReply?(request: { format: ReplyExportFormat; question: string; answer: string }): Promise<{ path: string; copied: boolean }>;
  openExternal(url: string): Promise<void>;
  openPortPreview?(request: { connection: Extract<Connection,{kind:"relayGroup"}>; taskId: string; url: string }):
    Promise<{ url: string; remotePort: number; localPort: number; created: boolean }>;
  revokePortPreviews?(serverId: string): Promise<void>;
  chatBrowserPartition?: string;
  prepareChatBrowser?(url: string): Promise<string>;
  onChatBrowserEvent?(listener: (event: { pageId: number } & (
    { type: "popup"; url: string } | { type: "address" | "close" } |
    { type: "shortcut"; shortcut: KeyboardEventInit & { type: "keydown" | "keyup" } }
  )) => void): () => void;
  workspaceNativeFile?(request: { hostId: string; taskId: string; path: string; action: "open" | "reveal" | "copy" | "prefer-editor" }): Promise<boolean>;
  workspaceDownload?: WorkspaceDownload;
  update(action: "status" | "check" | "install"): Promise<UpdateState | undefined>;
  hideQuickAsk?(): void;
  openQuickAsk?(): Promise<void>;
  askShortcut?(value?: string): Promise<{ shortcut: string; registered: boolean }>;
  boardShortcut?(value?: string): Promise<{ shortcut: string; registered: boolean }>;
  boardMiddleClick?(enabled?: boolean): Promise<{ enabled: boolean; active: boolean; supported: boolean }>;
  onOpenBoard?(listener: () => void): () => void;
  onNavigateBack?(listener: () => void): () => void;
  onNewTask(listener: () => void): () => void;
  onUpdate(listener: (state: UpdateState) => void): () => void;
}

declare global {
  interface Window {
    agentboard2?: DesktopBridge;
  }
}

export const desktopBridge = typeof window === "undefined" ? undefined : window.agentboard2;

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
