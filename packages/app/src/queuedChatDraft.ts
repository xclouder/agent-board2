import type { QueuedMessage } from "@agentboard2/protocol";
import type { Draft } from "./chatDrafts";

export type QueueBody = Pick<QueuedMessage, "text" | "attachments">;

export function queuedDraftKey({ text, attachments }: QueueBody): string {
  return JSON.stringify([text, attachments ?? []]);
}

export function savedQueuedDraftKey(draft: QueueBody): string {
  return queuedDraftKey({ ...draft, text: draft.text.trim() || "请查看附件" });
}

export function unsavedQueuedDraft(draft: QueueBody, base: QueueBody): Draft {
  const kept = (base.attachments ?? []).map((attachment) => JSON.stringify(attachment));
  const added = (draft.attachments ?? []).filter((attachment) => {
    const index = kept.indexOf(JSON.stringify(attachment));
    if (index < 0) return true;
    kept.splice(index, 1);
    return false;
  });
  return { text: draft.text === base.text ? "" : draft.text, attachments: added };
}

export function detachedQueuedDraft(draft: QueueBody, base: QueueBody): Draft {
  const additions = unsavedQueuedDraft(draft, base);
  if (additions.text || additions.attachments.length || queuedDraftKey(draft) === queuedDraftKey(base)) return additions;
  // A deletion can leave a sendable message without any new words or files.
  return { text: draft.text, attachments: draft.attachments ?? [] };
}

export function appendRecoveredQueueDraft(current: Draft, recovered: Draft): Draft {
  return {
    text: recovered.text ? [current.text.trimEnd(), recovered.text].filter(Boolean).join("\n\n") : current.text,
    attachments: [...current.attachments, ...recovered.attachments],
  };
}
