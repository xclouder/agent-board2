export type ReplyStream = {
  text: string;
  shown: number;
  arrivals: { start: number; end: number; at: number }[];
};

export function displayedReply(text: string): ReplyStream {
  return { text, shown: text.length, arrivals: [] };
}

export function receiveReply(previous: ReplyStream, text: string, at: number): ReplyStream {
  if (text === previous.text) return previous;
  if (!text.startsWith(previous.text)) return displayedReply(text);
  return { ...previous, text, arrivals: [...previous.arrivals, { start: previous.text.length, end: text.length, at }] };
}

const visibleBoundary = /[\s\u2e80-\ud7ff\uf900-\uffef]/u;

export function advanceReply(reply: ReplyStream, at: number, duration: number): ReplyStream {
  if (!reply.arrivals.length) return reply;
  const arrivals = reply.arrivals.filter((arrival) => at - arrival.at < duration);
  const due = arrivals[0]?.start ?? reply.text.length;
  let position = due;
  for (const arrival of arrivals) {
    position += (arrival.end - arrival.start) * Math.max(0, at - arrival.at) / duration;
  }
  let boundary = Math.floor(position);
  while (boundary < reply.text.length && !visibleBoundary.test(reply.text[boundary])) boundary++;
  // An unfinished trailing word can be shown when its own arrival reaches its deadline.
  if (boundary === reply.text.length && arrivals.length) {
    boundary = Math.floor(position);
    while (boundary > due && !visibleBoundary.test(reply.text[boundary - 1])) boundary--;
  }
  let shown = Math.max(due, reply.shown, boundary);
  const codeUnit = reply.text.charCodeAt(shown - 1);
  if (shown < reply.text.length && codeUnit >= 0xd800 && codeUnit <= 0xdbff) shown--;
  return { ...reply, shown, arrivals };
}
