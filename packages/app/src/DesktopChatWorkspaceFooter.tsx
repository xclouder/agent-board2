import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Text, type ViewStyle } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import type { ChatWorkspaceIdentity, Results, Task, WorkspaceLocalBranches } from "@agentboard2/protocol";
import { ComposerIcon } from "./ComposerIcons";
import { ComposerPopover } from "./ComposerPopover";
import { DesktopChatBranches } from "./DesktopChatBranches";
import { palette } from "./ui";
import { copyChatText } from "./chatWorkspaceClipboard";

const workspaceChange = "agentboard2:chat-workspace-change";

export type DesktopChatWorkspaceTarget = { open(path: string): (() => void) | undefined };

export function DesktopChatWorkspaceFooter({ task, machineKey, host, client, workspace, details, branchSwitch, legacyIdentity, account }: {
  task: Task; machineKey: string; host: string; client?: BoardClient; workspace: DesktopChatWorkspaceTarget;
  details: boolean; branchSwitch: boolean; legacyIdentity: boolean; account?: ReactNode;
}) {
  const [identity, setIdentity] = useState<ChatWorkspaceIdentity>();
  const [notice, setNotice] = useState<string>();
  const sequence = useRef(0);
  const checkoutPath = identity?.path ?? task.cwd;
  const checkoutName = identity?.name ?? checkoutPath.split(/[/\\]/u).filter(Boolean).at(-1) ?? checkoutPath;
  const branch = identity?.branch;
  const head = identity?.head;

  useEffect(() => {
    if (!client || !details && !legacyIdentity) return;
    let live = true;
    let pending = false;
    let queued = false;
    const refresh = () => {
      if (!live || document.hidden) return;
      if (pending) { queued = true; return; }
      pending = true;
      const request = ++sequence.current;
      const read: Promise<ChatWorkspaceIdentity> = details ? client.call("chat.workspace.identity", { taskId: task.id })
        : client.call("chat.workspace.gitActions", { taskId: task.id }).then(({ branch, head }) => ({
          kind: "folder", name: task.cwd.split(/[/\\]/u).filter(Boolean).at(-1) ?? task.cwd, path: task.cwd, branch, head,
        }));
      void read.then((next) => { if (live && request === sequence.current) setIdentity(next); }).catch(() => {})
        .finally(() => { pending = false; if (queued) { queued = false; refresh(); } });
    };
    const switched = (event: Event) => {
      if ((event as CustomEvent<string>).detail === machineKey) { sequence.current++; refresh(); }
    };
    refresh();
    const timer = window.setInterval(refresh, 12000);
    window.addEventListener("focus", refresh);
    window.addEventListener(workspaceChange, switched);
    return () => { live = false; window.clearInterval(timer); window.removeEventListener("focus", refresh); window.removeEventListener(workspaceChange, switched); };
  }, [client, task.id, task.cwd, details, legacyIdentity, machineKey]);

  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(undefined), 2400);
    return () => clearTimeout(timeout);
  }, [notice]);

  const observe = useCallback((current: WorkspaceLocalBranches["current"]) => {
    sequence.current++;
    setIdentity((previous) => previous ? { ...previous, ...current, branch: current.branch, head: current.head } : previous);
  }, []);

  async function copy(value: string) {
    try {
      if (await copyChatText(value)) setNotice("已复制");
    } catch { setNotice("无法访问剪贴板"); }
  }

  function landed(result: Results["chat.workspace.switchBranch"]) {
    observe(result);
    setNotice(result.warning ?? `已切换到 ${result.branch}`);
    window.dispatchEvent(new CustomEvent(workspaceChange, { detail: machineKey }));
  }

  return <div data-testid="desktop-chat-workspace-footer" style={footer}>
    <style>{`[data-chat-footer-machine]{display:none!important}[data-chat-footer-chip]:hover{background:${palette.canvas}}` +
      `@container ab2-chat-footer (min-width:20rem){[data-testid="desktop-chat-workspace-footer"]>div:not([data-chat-footer-has-git]) [data-chat-footer-machine]{display:flex!important}}` +
      `@container ab2-chat-footer (min-width:32rem){[data-chat-footer-machine]{display:flex!important}}` +
      `@container ab2-chat-footer (max-width:19.99rem){[data-chat-footer-has-git] [data-chat-footer-checkout]{display:none}}`}</style>
    <div data-chat-footer-has-git={branch || head ? "" : undefined} style={row}>
      <span data-chat-footer-machine title={host} style={{ ...chip, maxWidth: 155 }}><ComposerIcon name="computer" size={12} /><span style={clip}>{host}</span></span>
      <button type="button" data-chat-footer-chip data-chat-footer-checkout title={checkoutPath} aria-label={`复制工作区名称 ${checkoutName}`}
        style={{ ...button, maxWidth: 230 }} onClick={() => void copy(checkoutName)}>
        <ComposerIcon name="folder" size={12} /><span style={clip}>{checkoutName}</span>
        {identity?.kind === "main" || identity?.kind === "worktree" ? <span style={clip}>· {identity.kind === "main" ? "主工作树" : "工作树"}</span> : null}
      </button>
      {branch && client && branchSwitch ? <ComposerPopover label={`切换分支 ${branch}`} width={320} height={330} align="start"
        restoreFocus triggerStyle={branchButton} trigger={<><ComposerIcon name="branch" size={12} />
          <Text numberOfLines={1} style={branchText}>{branch}</Text></>}>
        {(close) => <DesktopChatBranches client={client} taskId={task.id} details={details} active={task.active === true}
          observe={observe} landed={landed} openWorkspace={workspace.open} copy={(name) => void copy(name)} close={close} />}
      </ComposerPopover> : (branch || head) && <button type="button" data-chat-footer-chip title={branch ?? head}
        aria-label={branch ? `复制分支名 ${branch}` : `复制提交 ${head}`} onClick={() => void copy(branch ?? head!)} style={button}>
        <ComposerIcon name={branch ? "branch" : "commit"} size={12} />
        <span style={{ ...clip, fontFamily: "monospace" }}>{branch ?? `提交 ${head?.slice(0, 8)}（未处于分支）`}</span>
      </button>}
      {account && <div style={{ minWidth: 0, display: "flex", marginLeft: "auto" }}>{account}</div>}
    </div>
    {notice && <div role="status" style={toast}>{notice}</div>}
  </div>;
}

const footer: CSSProperties = { containerName: "ab2-chat-footer", containerType: "inline-size", width: "100%", color: palette.secondary,
  position: "relative", minWidth: 0, flexShrink: 0 };
const row: CSSProperties = { minWidth: 0, display: "flex", alignItems: "center", gap: 5, minHeight: 24, padding: "2px 8px 0", boxSizing: "border-box" };
const chip: CSSProperties = { minWidth: 0, height: 22, display: "flex", alignItems: "center", gap: 4, color: palette.secondary, fontSize: 11, whiteSpace: "nowrap" };
const button: CSSProperties = { ...chip, justifyContent: "flex-start", background: "none", border: 0, borderRadius: 4, padding: "0 4px", cursor: "pointer" };
const clip: CSSProperties = { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
const branchButton: ViewStyle = { minHeight: 22, maxHeight: 22, borderRadius: 4, paddingHorizontal: 4 };
const branchText = { color: palette.secondary, fontSize: 11, fontFamily: "monospace", flexShrink: 1 } as const;
const toast: CSSProperties = { position: "absolute", zIndex: 19, bottom: "100%", right: 4, padding: "6px 9px", pointerEvents: "none",
  border: `1px solid ${palette.edge}`, borderRadius: 6, background: palette.paper, color: palette.ink, fontSize: 12 };
