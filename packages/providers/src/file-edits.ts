import type { ChatFileEdit, TimelineItem } from "@agentboard2/protocol";
import { formatPatch, structuredPatch } from "diff";
import { record } from "./rpc.js";

type FileChanges = NonNullable<TimelineItem["fileChanges"]>;
const itemPatchLimit = 48_000;
const filePatchLimit = 16_000;
const fileLimit = 100;

function fileChanges(filesToLimit: Iterable<ChatFileEdit>, alreadyPartial = false): FileChanges | undefined {
  let remaining = itemPatchLimit;
  const files: ChatFileEdit[] = [];
  let partial = alreadyPartial;
  for (const entry of filesToLimit) {
    if (files.length === fileLimit) {
      partial = true;
      break;
    }
    const limit = Math.min(remaining, filePatchLimit);
    const head = entry.patch && entry.patch.length > limit ? entry.patch.slice(0, limit) : undefined;
    const file = head !== undefined ? { ...entry, patch: head.slice(0, head.lastIndexOf("\n") + 1) || undefined, partial: true } : entry;
    remaining -= file.patch?.length ?? 0;
    files.push(file);
  }
  return files.length ? { files, ...(partial && { partial }) } : undefined;
}

function replacement(oldText: string, newText: string) {
  if (oldText === newText) return "";
  const lines = (text: string) => text ? text.replace(/\r\n/gu, "\n").replace(/\n$/u, "").split("\n") : [];
  const before = lines(oldText);
  const after = lines(newText);
  const patchSide = (rows: string[], text: string, prefix: string) => {
    if (!rows.length) return "";
    return rows.map((line) => prefix + line + "\n").join("") + (text.endsWith("\n") ? "" : "\\ No newline at end of file\n");
  };
  return `@@ -${before.length ? 1 : 0},${before.length} +${after.length ? 1 : 0},${after.length} @@\n` +
    patchSide(before, oldText, "-") + patchSide(after, newText, "+");
}

function acpPatch(path: string, oldText: string, newText: string): Pick<ChatFileEdit, "patch" | "partial"> {
  if (oldText === newText) return {};
  let before = oldText;
  let after = newText;
  let skipped = 0;
  if (oldText.length + newText.length > 256 * 1024) {
    const left = oldText.split(/(?<=\n)/u);
    const right = newText.split(/(?<=\n)/u);
    const shortest = Math.min(left.length, right.length);
    let prefix = 0;
    while (prefix < shortest && left[prefix] === right[prefix]) prefix++;
    let suffix = 0;
    while (prefix + suffix < shortest && left[left.length - suffix - 1] === right[right.length - suffix - 1]) suffix++;
    skipped = Math.max(0, prefix - 4);
    const omitted = Math.max(0, suffix - 4);
    before = left.slice(skipped, left.length - omitted).join("");
    after = right.slice(skipped, right.length - omitted).join("");
    if (before.length + after.length > 256 * 1024) return { partial: true };
  }
  const patch = structuredPatch(path, path, before, after, undefined, undefined, {
    context: 4, maxEditLength: 1024, timeout: 80,
  });
  if (!patch) return { partial: true };
  for (const hunk of patch.hunks) {
    hunk.oldStart += skipped;
    hunk.newStart += skipped;
  }
  return { patch: formatPatch(patch) };
}

export function codexFileChanges(changes: unknown) {
  if (!Array.isArray(changes)) return undefined;
  if (!changes.length) return { files: [] };
  function* edits(rows: unknown[]): Generator<ChatFileEdit> {
    for (const row of rows) {
      const { path, kind, diff } = record(row);
      if (typeof path !== "string" || !path || path.length > 4096) continue;
      const details = record(kind);
      const operation = details.type ?? kind;
      const text = typeof diff === "string" ? diff : "";
      if (operation === "add" || operation === "delete") {
        yield operation === "add" ? { path, kind: "added", patch: replacement("", text) || undefined }
          : { path, kind: "deleted", patch: replacement(text, "") || undefined };
        continue;
      }
      const move = /(?:^|\r?\n)Moved to: ([^\r\n]+?)[ \t]*(?:\r?\n)?$/u.exec(text);
      const destination = details.move_path ?? details.movePath ?? move?.[1];
      const patch = move ? text.slice(0, move.index) : text;
      yield typeof destination === "string" && destination && destination.length <= 4096 && destination !== path
        ? { path: destination, previousPath: path, kind: "renamed", patch: patch || undefined }
        : { path, kind: "modified", patch: patch || undefined };
    }
  }
  return fileChanges(edits(changes));
}

export function acpFileChanges(content: unknown, previous?: FileChanges) {
  if (!Array.isArray(content)) return previous;
  const files = new Map(previous?.files.map((file) => [file.path, file]));
  let partial = previous?.partial;
  let seenDiff = false;
  for (const block of content) {
    const { type, path, oldText, newText } = record(block);
    if (type !== "diff" || typeof path !== "string" || !path || path.length > 4096 || typeof newText !== "string" ||
        (typeof oldText !== "string" && oldText != null)) continue;
    seenDiff = true;
    if (oldText === newText) {
      files.delete(path);
      continue;
    }
    if (files.size >= fileLimit && !files.has(path)) {
      partial = true;
      continue;
    }
    files.set(path, { path, kind: oldText == null ? "added" : "modified", ...acpPatch(path, oldText ?? "", newText) });
  }
  return fileChanges(files.values(), partial) ?? (seenDiff ? { files: [] } : undefined);
}
