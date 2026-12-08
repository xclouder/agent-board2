import type { ChatFileEdit, Message } from "@agentboard2/protocol";
import { parseWorkspaceDiff } from "./workspaceDiff";

export type ChatDiffPatch = { key: string; order: number; edit: ChatFileEdit; diff: ReturnType<typeof parseWorkspaceDiff> };
export type ChatDiffFile = {
  path: string;
  added: number;
  removed: number;
  deleted: boolean;
  patches: ChatDiffPatch[];
};
export type ChatTurnDiff = { files: ChatDiffFile[]; added: number; removed: number; partial: boolean };

const parsed = new Map<string, ReturnType<typeof parseWorkspaceDiff>>();

export function chatFileDisplayPath(path: string, cwd: string) {
  const normalized = path.replace(/\\/gu, "/");
  const base = cwd.replace(/\\/gu, "/").replace(/\/+$/u, "") + "/";
  const windows = /^[a-z]:|^\/\//iu.test(base);
  if (base !== "/" && (windows ? normalized.toLowerCase().startsWith(base.toLowerCase()) : normalized.startsWith(base))) {
    return normalized.slice(base.length);
  }
  return normalized.replace(/^\.\//u, "");
}

export function chatDiffPatch(messageId: string, index: number, order: number, edit: ChatFileEdit): ChatDiffPatch {
  const source = edit.patch ?? "";
  let diff = parsed.get(source);
  if (!diff) {
    diff = parseWorkspaceDiff(source);
    if (parsed.size >= 64) parsed.delete(parsed.keys().next().value!);
    parsed.set(source, diff);
  }
  return { key: `${messageId}/${index}`, order, edit, diff };
}

export function buildChatTurnDiff(entries: readonly Message[], cwd: string, partial: boolean): ChatTurnDiff | undefined {
  const files = new Map<string, ChatDiffFile>();
  const windows = /^[a-z]:|^(?:\\\\|\/\/)/iu.test(cwd);
  const pathKey = (path: string) => {
    const relative = chatFileDisplayPath(path, cwd);
    return windows ? relative.toLowerCase() : relative;
  };
  let added = 0;
  let removed = 0;
  let patchIndex = 0;
  let limitedWorker = false;
  for (const row of entries) {
    const item = row.timeline;
    limitedWorker ||= item?.worker?.partial === true;
    if (!item?.fileChanges || !/^(?:completed|success|succeeded)$/iu.test(item.status ?? "")) continue;
    partial ||= item.fileChanges.partial === true;
    for (const [index, edit] of item.fileChanges.files.entries()) {
      const path = pathKey(edit.path);
      const previousPath = edit.previousPath ? pathKey(edit.previousPath) : path;
      const previous = files.get(previousPath);
      const current = files.get(path);
      if (path !== previousPath) files.delete(previousPath);
      const file: ChatDiffFile = current ?? previous ?? { path: edit.path, added: 0, removed: 0, deleted: false, patches: [] };
      if (previous && current && previous !== current) {
        file.added += previous.added;
        file.removed += previous.removed;
        file.patches.push(...previous.patches);
        file.patches.sort((left, right) => left.order - right.order);
      }
      const patch = chatDiffPatch(row.id, index, patchIndex++, edit);
      const { diff } = patch;
      partial ||= edit.partial === true || diff.truncated || diff.incomplete;
      file.path = edit.path;
      file.deleted = edit.kind === "deleted";
      file.added += diff.added;
      file.removed += diff.removed;
      file.patches.push(patch);
      added += diff.added;
      removed += diff.removed;
      files.set(path, file);
    }
  }
  return files.size || limitedWorker || partial && entries.some(({ timeline }) => timeline?.fileChanges?.partial)
    ? { files: [...files.values()], added, removed, partial: partial || limitedWorker } : undefined;
}
