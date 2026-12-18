export type PaneDirection = "right" | "down";
export type PaneEdge = PaneDirection | "left" | "up";
export type ChatGroup = { kind: "group"; id: string; ids: string[]; recent?: string[]; selected?: string; cwd?: string };
export type ChatSplit = { kind: "split"; id: string; direction: PaneDirection; ratio: number; first: ChatNode; second: ChatNode };
type ChatNode = ChatGroup | ChatSplit;
export const chatTabColors = [
  { name: "无", value: undefined }, { name: "蓝色", value: "#3b82f6" }, { name: "紫色", value: "#a855f7" },
  { name: "粉色", value: "#ec4899" }, { name: "红色", value: "#ef4444" }, { name: "橙色", value: "#f97316" },
  { name: "黄色", value: "#eab308" }, { name: "绿色", value: "#22c55e" }, { name: "青色", value: "#14b8a6" },
  { name: "灰色", value: "#9ca3af" },
] as const;
export type ChatTabColor = Exclude<typeof chatTabColors[number]["value"], undefined>;
export type ChatTabAppearance = { pinned?: boolean; color?: ChatTabColor };
export type ChatPaneLayout = { root: ChatNode; active: string; appearance?: Record<string, ChatTabAppearance> };

const rootId = "root";
export const minimumSplitRatio = 0.15;
export const maximumSplitRatio = 1 - minimumSplitRatio;

export function emptyChatLayout(): ChatPaneLayout {
  return { root: { kind: "group", id: rootId, ids: [] }, active: rootId };
}

export function findChatGroup(node: ChatNode, match: (group: ChatGroup) => boolean): ChatGroup | undefined {
  if (node.kind === "group") return match(node) ? node : undefined;
  return findChatGroup(node.first, match) ?? findChatGroup(node.second, match);
}

export function getChatGroup(layout: ChatPaneLayout, id = layout.active) {
  return findChatGroup(layout.root, (group) => group.id === id);
}

export function chatTabAppearance(layout: ChatPaneLayout, id: string): ChatTabAppearance | undefined {
  return layout.appearance && Object.hasOwn(layout.appearance, id) ? layout.appearance[id] : undefined;
}

function pinnedFirst(ids: string[], appearance: ChatPaneLayout["appearance"]) {
  if (!appearance) return ids;
  const pinned: string[] = [], rest: string[] = [];
  for (const id of ids) (Object.hasOwn(appearance, id) && appearance[id].pinned ? pinned : rest).push(id);
  return pinned.length ? [...pinned, ...rest] : ids;
}

export function updateChatTabAppearance(layout: ChatPaneLayout, id: string, patch: ChatTabAppearance): ChatPaneLayout {
  const current = chatTabAppearance(layout, id);
  const next = { ...current, ...patch };
  if (Boolean(current?.pinned) === Boolean(next.pinned) && current?.color === next.color) return layout;
  const appearance = { ...layout.appearance, [id]: next };
  if (!next.pinned && !next.color) delete appearance[id];
  const owner = findChatGroup(layout.root, (group) => group.ids.includes(id));
  const root = owner && Boolean(current?.pinned) !== Boolean(next.pinned)
    ? mapNode(layout.root, owner.id, (node) => node.kind === "group" ? { ...node, ids: pinnedFirst(node.ids, appearance) } : node)
    : layout.root;
  return { ...layout, root, appearance };
}

function mapNode(node: ChatNode, id: string, update: (node: ChatNode) => ChatNode): ChatNode {
  if (id === node.id) return update(node);
  if (node.kind === "group") return node;
  const first = mapNode(node.first, id, update);
  const second = mapNode(node.second, id, update);
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

function withoutChat(node: ChatNode, id: string): ChatNode {
  if (node.kind === "split") {
    const first = withoutChat(node.first, id);
    const second = withoutChat(node.second, id);
    return first === node.first && second === node.second ? node : { ...node, first, second };
  }
  const index = node.ids.indexOf(id);
  if (index < 0) return node;
  const ids = node.ids.filter((tab) => tab !== id);
  const recent = node.recent?.filter((tab) => tab !== id);
  return { ...node, ids, recent, selected: node.selected === id ? recent?.[0] ?? ids[index] ?? ids.at(-1) : node.selected };
}

export function focusChatGroup(layout: ChatPaneLayout, id: string) {
  return layout.active === id || !getChatGroup(layout, id) ? layout : { ...layout, active: id };
}

export function splitChatGroup(layout: ChatPaneLayout, source: string, id: string, edge: PaneEdge, cwd?: string): ChatPaneLayout {
  if (!getChatGroup(layout, source)) return layout;
  const group: ChatGroup = { kind: "group", id, ids: [], cwd };
  const direction = edge === "left" || edge === "right" ? "right" : "down";
  const insertBefore = edge === "left" || edge === "up";
  const root = mapNode(layout.root, source, (existing) => ({
    kind: "split", id: `split-${id}`, direction, ratio: 0.5,
    first: insertBefore ? group : existing, second: insertBefore ? existing : group,
  }));
  return { ...layout, root, active: id };
}

export function splitDropKeepsPosition(node: ChatNode, source: string, target: string, edge: PaneEdge): boolean {
  if (source === target) return true;
  if (node.kind === "group") return false;
  const across = edge === "left" || edge === "right";
  const before = edge === "left" || edge === "up";
  const first = before ? source : target;
  const second = before ? target : source;
  if (node.direction === (across ? "right" : "down") && node.first.id === first && node.second.id === second) return true;
  return splitDropKeepsPosition(node.first, source, target, edge) || splitDropKeepsPosition(node.second, source, target, edge);
}

export function closeChatGroup(layout: ChatPaneLayout, id: string): ChatPaneLayout {
  let neighbor: string | undefined;
  function remove(node: ChatNode): ChatNode {
    if (node.kind === "group") return node;
    if (node.first.id === id || node.second.id === id) {
      const sibling = node.first.id === id ? node.second : node.first;
      neighbor = findChatGroup(sibling, () => true)?.id;
      return sibling;
    }
    const first = remove(node.first);
    const second = remove(node.second);
    return first === node.first && second === node.second ? node : { ...node, first, second };
  }
  if (!getChatGroup(layout, id)) return layout;
  const root = remove(layout.root);
  return root === layout.root ? layout : { ...layout, root, active: layout.active === id ? neighbor ?? root.id : layout.active };
}

export function closeChatTab(layout: ChatPaneLayout, id: string) {
  const root = withoutChat(layout.root, id);
  return root === layout.root ? layout : { ...layout, root };
}

export function openChatTab(layout: ChatPaneLayout, id: string, target?: string, before?: string | null, activate = true): ChatPaneLayout {
  const owner = findChatGroup(layout.root, (group) => group.ids.includes(id));
  const group = (target ? getChatGroup(layout, target) : owner) ?? getChatGroup(layout);
  if (!group || (group.selected === id && layout.active === group.id && before === undefined)) return layout;
  const root = owner?.id !== group.id ? withoutChat(layout.root, id) : layout.root;
  const next = mapNode(root, group.id, (node) => {
    if (node.kind !== "group") return node;
    const ids = before !== undefined && before !== id ? node.ids.filter((tab) => tab !== id) : node.ids.slice();
    const index = before ? ids.indexOf(before) : -1;
    if (!ids.includes(id)) ids.splice(index < 0 ? ids.length : index, 0, id);
    return { ...node, ids: pinnedFirst(ids, layout.appearance),
      recent: activate ? [id, ...(node.recent ?? []).filter((tab) => tab !== id)] : node.recent,
      selected: activate ? id : node.selected ?? id };
  });
  return { ...layout, root: next, active: activate ? group.id : layout.active };
}

export function findSiblingChatGroup(node: ChatNode, id: string): ChatGroup | undefined {
  if (node.kind === "group") return undefined;
  if (node.first.id === id) return findChatGroup(node.second, () => true);
  if (node.second.id === id) return findChatGroup(node.first, () => true);
  return findSiblingChatGroup(node.first, id) ?? findSiblingChatGroup(node.second, id);
}

export function placeSideChatTab(layout: ChatPaneLayout, sourceGroup: string, sourceTab: string, id: string,
  newGroup: string, cwd?: string): ChatPaneLayout {
  const group = findChatGroup(layout.root, (group) => group.ids.includes(sourceTab)) ??
    getChatGroup(layout, sourceGroup) ?? getChatGroup(layout);
  // The daemon can announce the new chat before its draft has finished saving.
  const owner = findChatGroup(layout.root, (group) => group.ids.includes(id));
  if (!group || owner && (owner !== group || owner.selected === id)) return layout;
  if (group.id !== sourceGroup || group.id !== layout.active || group.selected !== sourceTab) {
    if (owner) return layout;
    const root = mapNode(layout.root, group.id, () => ({ ...group, ids: [...group.ids, id], selected: group.selected ?? id }));
    return { ...layout, root };
  }
  const sibling = findSiblingChatGroup(layout.root, sourceGroup);
  return sibling ? openChatTab(layout, id, sibling.id)
    : openChatTab(splitChatGroup(layout, sourceGroup, newGroup, "right", cwd), id, newGroup);
}

export function replaceChatTab(layout: ChatPaneLayout, previous: string, id: string, groupId: string) {
  if (previous === id) return openChatTab(layout, id, groupId);
  if (!getChatGroup(layout, groupId)?.ids.includes(previous)) return openChatTab(layout, id, groupId);
  return closeChatTab(openChatTab(layout, id, groupId, previous), previous);
}

export function resizeChatSplit(layout: ChatPaneLayout, id: string, ratio: number): ChatPaneLayout {
  const clamped = Math.max(minimumSplitRatio, Math.min(maximumSplitRatio, ratio));
  const root = mapNode(layout.root, id, (node) => node.kind === "split" && node.ratio !== clamped ? { ...node, ratio: clamped } : node);
  return root === layout.root ? layout : { ...layout, root };
}

export type PaneBounds = { left: number; top: number; width: number; height: number };

export function measureChatLayout(root: ChatNode) {
  const groups: { group: ChatGroup; bounds: PaneBounds }[] = [];
  const splits: { split: ChatSplit; bounds: PaneBounds }[] = [];
  function measure(node: ChatNode, bounds: PaneBounds) {
    if (node.kind === "group") { groups.push({ group: node, bounds }); return; }
    splits.push({ split: node, bounds });
    if (node.direction === "right") {
      const width = bounds.width * node.ratio;
      measure(node.first, { ...bounds, width });
      measure(node.second, { ...bounds, left: bounds.left + width, width: bounds.width - width });
    } else {
      const height = bounds.height * node.ratio;
      measure(node.first, { ...bounds, height });
      measure(node.second, { ...bounds, top: bounds.top + height, height: bounds.height - height });
    }
  }
  measure(root, { left: 0, top: 0, width: 100, height: 100 });
  return { groups, splits };
}

export function restoreChatLayout(saved: unknown, legacy?: { ids: string[]; selected?: string }): ChatPaneLayout {
  const appearance = saved && typeof saved === "object" ? (saved as Partial<ChatPaneLayout>).appearance : undefined;
  const preferences: [string, ChatTabAppearance][] = [];
  if (appearance && typeof appearance === "object" && !Array.isArray(appearance)) {
    for (const [id, value] of Object.entries(appearance)) {
      if (!value || typeof value !== "object") continue;
      const pinned = value.pinned === true;
      const color = chatTabColors.find(({ value: color }) => color === value.color)?.value;
      if (pinned || color) preferences.push([id, { pinned: pinned || undefined, color }]);
    }
  }
  const tabStyles = preferences.length ? Object.fromEntries(preferences) : undefined;
  const groups = new Set<string>();
  const nodes = new Set<string>();
  const tabs = new Set<string>();
  function read(node: unknown, depth: number): ChatNode | undefined {
    if (!node || typeof node !== "object" || depth > 64) return;
    const { id, kind, ids, selected, recent, cwd, direction, ratio, first, second } = node as
      Partial<Omit<ChatGroup, "kind"> & Omit<ChatSplit, "kind"> & { kind: string }>;
    if (typeof id !== "string" || !id || nodes.has(id)) return;
    nodes.add(id);
    if (kind === "group" && Array.isArray(ids)) {
      const unique = ids.filter((tab): tab is string => {
        if (typeof tab !== "string" || tabs.has(tab)) return false;
        tabs.add(tab);
        return true;
      });
      groups.add(id);
      const visited = Array.isArray(recent) ? [...new Set(recent.filter((tab) => unique.includes(tab)))] : undefined;
      return { kind, id, ids: pinnedFirst(unique, tabStyles), recent: visited, selected: unique.includes(selected ?? "") ? selected : unique.at(-1),
        cwd: typeof cwd === "string" ? cwd : undefined };
    }
    if (kind !== "split" || (direction !== "right" && direction !== "down")) return;
    const one = read(first, depth + 1);
    const two = read(second, depth + 1);
    if (!one || !two) return;
    const size = typeof ratio === "number" && Number.isFinite(ratio) ? ratio : 0.5;
    return { kind: "split", id, direction, ratio: Math.max(minimumSplitRatio, Math.min(maximumSplitRatio, size)), first: one, second: two };
  }
  if (saved && typeof saved === "object") {
    const { root, active } = saved as Partial<ChatPaneLayout>;
    const restored = read(root, 0);
    const first = restored && findChatGroup(restored, () => true);
    if (restored && first) {
      return { root: restored, active: typeof active === "string" && groups.has(active) ? active : first.id,
        appearance: tabStyles };
    }
  }
  const ids = Array.from(new Set(legacy?.ids));
  return { root: { kind: "group", id: rootId, ids, selected: ids.includes(legacy?.selected ?? "") ? legacy?.selected : ids.at(-1) }, active: rootId };
}
