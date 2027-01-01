import { chatOutlineEntries, chatPlanDocumentText, isChatPlanDocument, type Results } from "@agentboard2/protocol";
import { chatContextTranscript } from "../chat-context.js";
import { findChatOccurrences } from "../chat-find.js";
import { rpcPlugin } from "./plugin.js";

export default rpcPlugin("history", ["board"], ({ board }) => {
  const outlines = new WeakMap<object, Results["chat.outline"]>();
  return {
    "chat.outline": ({ taskId }) => {
      const entry = board.chatHistory(taskId).entry;
      const epoch = entry.epoch ?? 0;
      const total = entry.messages.length;
      const cached = outlines.get(entry);
      if (cached?.epoch === epoch && cached.total === total) return cached;
      const projected = chatOutlineEntries(entry.messages);
      let omitted = projected.length;
      let bytes = 0;
      while (omitted > 0) {
        bytes += Buffer.byteLength(JSON.stringify(projected[omitted - 1])) + 1;
        if (bytes > 1_500_000) break;
        omitted--;
      }
      const result = { epoch, total, rows: projected.slice(omitted), omitted };
      outlines.set(entry, result);
      return result;
    },

    "chat.find": ({ taskId, query, before, includePromptReplies }) => {
      const { messages } = board.chatHistory(taskId).entry;
      const matches: Array<{ id: string; index: number; excerpt: string }> = [];
      const needle = query.toLowerCase();
      let index = Math.min(before ?? messages.length, messages.length) - 1;
      for (; index >= 0 && matches.length < 25; index--) {
        const row = messages[index];
        if (row.timeline?.kind === "input" && !includePromptReplies) continue;
        if (isChatPlanDocument(row.timeline) && !chatPlanDocumentText(row.timeline)) continue;
        if (row.role === "system" && !row.timeline && row.text === "本轮已停止") continue;
        const text = row.timeline ? [row.timeline.title, row.timeline.text,
          ...(row.timeline.fileChanges?.files.flatMap(({ path, previousPath, patch }) => [path, previousPath, patch]) ?? []),
        ].filter(Boolean).join(" · ") : row.text;
        const match = text.toLowerCase().indexOf(needle);
        if (match >= 0) matches.push({ id: row.id, index, excerpt: text.slice(Math.max(0, match - 45), match + query.length + 90) });
      }
      return { matches, ...(index >= 0 && { next: index + 1 }) };
    },

    "chat.find.occurrences": (input) => {
      const { entry, run } = board.chatHistory(input.taskId);
      function* messages() {
        yield* entry.messages;
        if (run) {
          yield* run.timeline.values();
          if (run.draft) yield run.draft;
        }
      }
      return findChatOccurrences(messages(), input, Boolean(run));
    },

    "chat.context.copy": ({ taskId, epoch }) => {
      const { entry, run } = board.chatHistory(taskId);
      if (epoch !== undefined && epoch !== (entry.epoch ?? 0)) throw new Error("会话历史已变化，请重试");
      const { messages, queued } = board.conversation(taskId);
      return { text: chatContextTranscript(messages, queued ?? [], Boolean(run)) };
    },
  };
});
