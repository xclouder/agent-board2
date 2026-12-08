import type { Message } from "@agentboard2/protocol";

export type ChatUnreadPage = {
  readonly messages: readonly Message[]; readonly epoch?: number; readonly start?: number; readonly total?: number;
};
export type ChatReadCheckpoint = { epoch?: number; end: number; writing: ReadonlyMap<string, string> };
export type UnreadMarker = { id: string; ordinal: number; epoch?: number };

function canMark(message: Message) {
  return message.role !== "user" && !message.turnEnd && message.timeline?.kind !== "input";
}

function revision({ text, timeline, attachments }: Message) {
  return `${text.length}/${timeline?.status ?? ""}/${timeline?.text?.length ?? 0}/${attachments?.length ?? 0}`;
}

export function chatReadCheckpoint(page: ChatUnreadPage, activeTurn?: string): ChatReadCheckpoint {
  const writing = new Map<string, string>();
  const start = page.start ?? 0;
  const end = page.total ?? start + page.messages.length;
  const turnStart = activeTurn ? page.messages.findIndex(({ id }) => id === activeTurn) : -1;
  const firstChanging = turnStart >= 0 ? turnStart + 1 : Math.max(0, end - start);
  for (const message of page.messages.slice(firstChanging)) {
    if (canMark(message)) writing.set(message.id, revision(message));
  }
  return { epoch: page.epoch, end, writing };
}

export function firstUnreadChatRow(checkpoint: ChatReadCheckpoint, page: ChatUnreadPage): UnreadMarker | undefined {
  if (checkpoint.epoch !== page.epoch) return;
  const start = page.start ?? 0;
  const index = page.messages.findIndex((message, index) => {
    if (!canMark(message)) return false;
    const previous = checkpoint.writing.get(message.id);
    return previous === undefined ? start + index >= checkpoint.end : previous !== revision(message);
  });
  if (index >= 0) return { id: page.messages[index].id, ordinal: start + index, epoch: page.epoch };
}

export function reconcileUnreadMarker(marker: UnreadMarker | undefined, page: ChatUnreadPage) {
  if (!marker || marker.epoch !== page.epoch) return;
  return page.messages.some(({ id }) => id === marker.id) ? marker :
    firstUnreadChatRow({ epoch: marker.epoch, end: marker.ordinal, writing: new Map() }, page);
}
