import { expect, it } from "vitest";
import { appendRecoveredQueueDraft, detachedQueuedDraft, unsavedQueuedDraft } from "./queuedChatDraft";

it("returns only new queued attachments without dropping the ordinary composer draft", () => {
  const file = (name: string) => ({ kind: "text" as const, name, text: name });
  const original = { text: "original", attachments: [file("kept.txt"), file("removed.txt")] };
  const current = { text: "offline edit", attachments: [file("kept.txt"), file("new.txt")] };
  const composer = { text: "different draft", attachments: [file("one.txt"), file("two.txt"), file("three.txt")] };
  const result = appendRecoveredQueueDraft(composer, unsavedQueuedDraft(current, original));
  expect(result.text).toBe("different draft\n\noffline edit");
  expect(result.attachments.map(({ name }) => name)).toEqual(["one.txt", "two.txt", "three.txt", "new.txt"]);
});

it("preserves a sendable queue edit that only removed text or an attachment", () => {
  const kept = { kind: "text" as const, name: "kept.txt", text: "kept" };
  const removed = { kind: "text" as const, name: "removed.txt", text: "removed" };
  const original = { text: "original", attachments: [kept, removed] };

  expect(detachedQueuedDraft(original, original)).toEqual({ text: "", attachments: [] });
  expect(detachedQueuedDraft({ ...original, text: "" }, original)).toEqual({ text: "", attachments: [kept, removed] });
  expect(detachedQueuedDraft({ ...original, attachments: [kept] }, original)).toEqual({ text: "original", attachments: [kept] });
});
