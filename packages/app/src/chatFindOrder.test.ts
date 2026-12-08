import { expect, it } from "vitest";
import { chatFindSlots } from "./chatFindOrder";

it("keeps an unloaded command between two parts that share a stored message index", () => {
  const first = { id: "reply:part:0", sourceId: "reply", index: 5, count: 1, ordinal: 0 };
  const last = { ...first, id: "reply:part:1", ordinal: 2 };
  const { slots, locations, total } = chatFindSlots(
    { before: 0, total: 3, covered: [first, last] }, new Map(), [first.id, last.id],
  );
  expect(slots).toEqual([
    { start: 0, row: first, count: 1 },
    { start: 1, hostStart: 1, count: 1 },
    { start: 2, row: last, count: 1 },
  ]);
  expect(locations.get(last.id)).toBe(2);
  expect(total).toBe(3);
});

it("inserts viewport-only live matches without shifting the ordinal sent to the host", () => {
  const stored = { id: "reply", index: 5, count: 1, ordinal: 1 };
  const live = { id: "live", index: 4, count: 2 };
  const { slots, locations, total } = chatFindSlots(
    { before: 1, total: 4, covered: [stored] },
    new Map([[live.id, live]]), [live.id, stored.id],
  );
  expect(slots).toEqual([
    { start: 0, hostStart: 0, count: 1 },
    { start: 1, row: live, count: 2 },
    { start: 3, row: stored, count: 1 },
    { start: 4, hostStart: 2, count: 2 },
  ]);
  expect(locations.get(stored.id)).toBe(3);
  expect(total).toBe(6);
});
