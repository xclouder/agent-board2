import { expect, it } from "vitest";
import type { Message } from "@agentboard2/protocol";
import { chatReadCheckpoint, firstUnreadChatRow } from "./chatUnreadRows";

const user: Message = { id: "user", role: "user", at: "2025-01-01T00:00:00Z", text: "Check the parser" };
const answer: Message = { ...user, id: "answer", role: "assistant", text: "Checking" };

it("marks an in-progress reply that grew in place before a new message", () => {
  const page = { epoch: 1, start: 7, messages: [user, answer] };
  const checkpoint = chatReadCheckpoint(page, user.id);
  expect(firstUnreadChatRow(checkpoint, { ...page, messages: [user, { ...answer, text: "Checking the viewport" },
    { ...answer, id: "second" }] })?.id).toBe("answer");
});

it("marks a live item inserted before an unchanged draft in a paged turn", () => {
  const page = { epoch: 1, start: 40, total: 41, messages: [{ ...answer, id: "prior" }, answer] };
  const checkpoint = chatReadCheckpoint(page, "outside-page");
  expect(firstUnreadChatRow(checkpoint, { ...page,
    messages: [page.messages[0], { ...answer, id: "new-tool" }, answer] })?.id).toBe("new-tool");
  expect(firstUnreadChatRow(checkpoint, page)).toBeUndefined();
});

it("does not mark a prepended page, an own send, or a new history epoch", () => {
  const page = { epoch: 1, start: 1, messages: [user, answer] };
  const checkpoint = chatReadCheckpoint(page);
  const earlier = { ...answer, id: "earlier" };
  const local = { ...user, id: "local" };
  expect(firstUnreadChatRow(checkpoint, { ...page, start: 0, messages: [earlier, user, answer, local] })).toBeUndefined();
  expect(firstUnreadChatRow(checkpoint, { ...page, epoch: 2, messages: [user, answer, { ...answer, id: "replayed" }] })).toBeUndefined();
});
