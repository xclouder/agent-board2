import { randomUUID } from "node:crypto";
import type { Params, WorkspaceReviewNote } from "@agentboard2/protocol";
import type { State, Store } from "./store.js";
import { inspectionPath } from "./workspace-inspection.js";

export function reviewNotes(state: State, key: string): WorkspaceReviewNote[] {
  return state.workspaceReviewNotes?.[key] ?? [];
}

export function assertReviewVersions(notes: WorkspaceReviewNote[], versions: Params<"chat.workspace.review.send">["notes"]) {
  const byId = new Map(notes.map((note) => [note.id, note]));
  const selection: WorkspaceReviewNote[] = [];
  const requested = new Set<string>();
  for (const { id, revision } of versions) {
    const note = byId.get(id);
    if (requested.has(id) || note?.revision !== revision) throw new Error("批注已变化，请刷新后再操作");
    requested.add(id);
    selection.push(note);
  }
  return selection;
}

export function saveReviewNote(store: Store, key: string, cwd: string, input: Params<"chat.workspace.review.save">) {
  const { noteId, revision, draft } = input;
  if (inspectionPath(cwd, draft.path) === cwd || (draft.previousPath && inspectionPath(cwd, draft.previousPath) === cwd)) {
    throw new Error("请选择工作区内的文件");
  }
  return store.update((state) => {
    const notes = ((state.workspaceReviewNotes ??= {})[key] ??= []);
    const index = notes.findIndex((note) => note.id === noteId);
    const existing = notes[index];
    if (existing) {
      const sameAnchor = existing.path === draft.path && existing.previousPath === draft.previousPath &&
        existing.scope === draft.scope && existing.diff === draft.diff &&
        existing.range?.start === draft.range?.start && existing.range?.end === draft.range?.end;
      if (!sameAnchor || (revision !== existing.revision && existing.body !== draft.body)) {
        throw new Error("批注已变化，请刷新后再编辑");
      }
      if (existing.body === draft.body) return existing;
    } else {
      if (revision || state.workspaceReviewDeleted?.[key]?.some(({ id }) => id === noteId)) throw new Error("批注已删除");
      if (notes.length >= 200) throw new Error("此工作区的批注已达上限");
    }
    const updated = { ...draft, id: noteId, revision: randomUUID(), updatedAt: new Date().toISOString() };
    if (existing) notes[index] = updated;
    else notes.push(updated);
    return updated;
  });
}

export function removeReviewNotes(store: Store, key: string, versions: Params<"chat.workspace.review.remove">["notes"]) {
  store.update((state) => {
    const notes = reviewNotes(state, key);
    const deleted = state.workspaceReviewDeleted?.[key] ?? [];
    const alreadyDeleted = new Map(deleted.map(({ id, revision }) => [id, revision]));
    const remaining = versions.filter(({ id, revision }) => alreadyDeleted.get(id) !== revision);
    const removed = assertReviewVersions(notes, remaining);
    const ids = new Set(removed.map((note) => note.id));
    (state.workspaceReviewNotes ??= {})[key] = notes.filter(({ id }) => !ids.has(id));
    (state.workspaceReviewDeleted ??= {})[key] = [...deleted, ...removed.map(({ id, revision }) => ({ id, revision }))].slice(-1000);
  });
  return true as const;
}
