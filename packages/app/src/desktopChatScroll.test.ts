import { expect, it } from "vitest";
import { readerReachedChatTail } from "./desktopChatScroll";

const reading = { scrollTop: 500, scrollHeight: 1_100, clientHeight: 480 };

it("resumes following only after moving to within four pixels of the tail", () => {
  expect(readerReachedChatTail(reading, { ...reading, scrollTop: 615 })).toBe(false);
  expect(readerReachedChatTail(reading, { ...reading, scrollTop: 616 })).toBe(true);
  expect(readerReachedChatTail(reading, { ...reading, scrollTop: 620 })).toBe(true);
});

it("keeps the reader detached if content collapses or the composer resizes", () => {
  expect(readerReachedChatTail(reading, { scrollTop: 575, scrollHeight: 1_055, clientHeight: 480 })).toBe(false);
  expect(readerReachedChatTail(reading, { scrollTop: 625, scrollHeight: 1_100, clientHeight: 475 })).toBe(false);
});
