import type { ChatFindPage, ChatFindRow } from "@agentboard2/protocol";

type FindSlot = { start: number; count: number } & ({ row: ChatFindRow } | { hostStart: number });

/** Keep the host's absolute positions even when the loaded page cuts through a reordered turn. */
export function chatFindSlots(page: ChatFindPage | undefined, drawn: ReadonlyMap<string, ChatFindRow>, ids: readonly string[]) {
  const rows = new Map<string, ChatFindRow>();
  const indexed = new Map<string, { start: number; count: number }>();
  let nextHost = page?.before ?? 0;
  for (const row of page?.covered ?? []) {
    const start = row.ordinal ?? nextHost;
    indexed.set(row.id, { start, count: row.count });
    rows.set(row.id, row);
    nextHost = start + row.count;
  }
  for (const [id, row] of drawn) {
    const stored = rows.get(id);
    if (!stored) rows.set(id, row);
    else if (row.count > stored.count) rows.set(id, { ...stored, count: row.count });
  }

  const ordered = ids.filter((id) => rows.has(id));
  const starts = new Map<string, number>();
  let anchor = page?.before ?? 0;
  for (const id of ordered) {
    const hit = indexed.get(id);
    if (hit) anchor = hit.start + hit.count;
  }
  for (let index = ordered.length - 1; index >= 0; index--) {
    const id = ordered[index];
    anchor = indexed.get(id)?.start ?? anchor;
    starts.set(id, anchor);
  }

  const blocks = [...rows.values()].map((row) => {
    const hit = indexed.get(row.id);
    return { row, start: hit?.start ?? starts.get(row.id) ?? (page?.before ?? 0), hostCount: hit?.count ?? 0 };
  });
  // Local-only rows can share a host position. Their transcript order breaks the tie.
  const order = new Map(ordered.map((id, index) => [id, index]));
  blocks.sort((a, b) => a.start - b.start || Number(a.hostCount > 0) - Number(b.hostCount > 0) ||
    (order.get(a.row.id) ?? 0) - (order.get(b.row.id) ?? 0));
  const slots: FindSlot[] = [];
  const locations = new Map<string, number>();
  let total = 0;
  let hostOffset = 0;
  function addGap(end: number) {
    if (end <= hostOffset) return;
    const count = end - hostOffset;
    slots.push({ start: total, count, hostStart: hostOffset });
    total += count;
    hostOffset = end;
  }
  for (const { row, start, hostCount } of blocks) {
    addGap(start);
    slots.push({ start: total, count: row.count, row });
    locations.set(row.id, total);
    total += row.count;
    hostOffset += hostCount;
  }
  addGap(page?.total ?? 0);
  return { slots, total, rows, locations };
}
