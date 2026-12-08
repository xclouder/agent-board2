import MarkdownIt from "markdown-it";
import { acceptedChatPlan, chatFileEditSearchFields, chatFindPattern, chatMessageTurns, chatPartId, chatPlanDocumentText, chatPlanStepLabel, chatToolLineFields, isChatCompactionBoundary, isChatPlanDocument, isCompletedChatFileEdit, projectChatTurn,
  type ChatFindPage, type ChatFindRow, type Message, type Params } from "@agentboard2/protocol";

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true });
const validateMarkdownLink = markdown.validateLink;
markdown.validateLink = (link) => /^file:\/\//iu.test(link) || validateMarkdownLink(link);
const cachedText = new WeakMap<Message, Map<string, string[]>>();

function renderedMarkdown(text: string) {
  return markdown.parse(text, {}).flatMap((token) => {
    if (token.type === "fence" || token.type === "code_block") return [token.content];
    if (token.type !== "inline") return [];
    return [(token.children ?? []).map((child) => {
      if (child.type === "softbreak" || child.type === "hardbreak") return "\n";
      return child.content;
    }).join("")];
  });
}

function searchableText(message: Message, source: Message, id: string, fileEdits: boolean) {
  const { timeline, role, text } = message;
  if (timeline?.workerId || (!timeline && role === "system" && text === "本轮已停止")) return [];
  const cacheKey = fileEdits ? `edits:${id}` : id;
  if (isChatPlanDocument(timeline) && !chatPlanDocumentText(timeline)) return [];
  if (timeline?.kind === "compaction" && !isChatCompactionBoundary(timeline)) return [];
  const cached = cachedText.get(source)?.get(cacheKey);
  if (cached) return cached;
  const plan = acceptedChatPlan(message);
  const completedEdit = timeline && isCompletedChatFileEdit(timeline);
  const edits = fileEdits && completedEdit ? timeline?.fileChanges : undefined;
  const tool = (timeline?.kind === "tool" || fileEdits && timeline?.kind === "file" && !completedEdit &&
    !timeline.paths?.length) && !timeline.worker ? chatToolLineFields(timeline, fileEdits) : undefined;
  const fields = timeline ? [
    ...(edits?.files.flatMap(chatFileEditSearchFields) ?? []),
    (completedEdit ? undefined : tool?.target) ?? timeline.worker?.name ?? timeline.title,
    tool?.command,
    ...(plan ? [...plan.steps.map(chatPlanStepLabel), plan.explanation]
      : tool || timeline.toolType === "command" || timeline.kind === "input" ? [timeline.text] : renderedMarkdown(timeline.text ?? "")),
    ...(!timeline.fileChanges ? timeline.paths ?? [] : []),
  ].filter((field): field is string => Boolean(field)) : message.replyParts?.length
    ? message.replyParts.flatMap(({ offset }, index, parts) => renderedMarkdown(text.slice(offset, parts[index + 1]?.offset)))
    : renderedMarkdown(text);
  if (!source.pending) {
    const parts = cachedText.get(source) ?? new Map<string, string[]>();
    parts.set(cacheKey, fields);
    cachedText.set(source, parts);
  }
  return fields;
}

function* orderedMessages(messages: Iterable<Message>, working: boolean) {
  for (const turn of chatMessageTurns(messages)) {
    const { opener, members, start, latest } = turn;
    if (opener) yield { message: opener, source: opener, id: opener.id, index: start, sourceId: undefined };
    const offset = start + Number(!!opener);
    const sources = new Map(members.map((message, index) => [message.id, { source: message, index: offset + index }]));
    const { details, visible } = projectChatTurn(turn, working && latest);
    for (const entry of [...details, ...visible]) {
      const id = chatPartId(entry);
      const sourceId = entry.sourceMessageId ?? entry.id;
      const location = sources.get(sourceId);
      if (location) yield { message: entry, id, ...location, sourceId: id === sourceId ? undefined : sourceId };
    }
  }
}

function* storedMessages(messages: Iterable<Message>) {
  let index = 0;
  for (const message of messages) yield { message, source: message, index: index++, id: message.id, sourceId: undefined };
}

export function findChatOccurrences(messages: Iterable<Message>,
  { query, from, to, ordinal, ordered, fileEdits = false, proseOnly = false }: Params<"chat.find.occurrences">, working = false): ChatFindPage {
  const pattern = chatFindPattern(query);
  const result: ChatFindPage = { total: 0, before: 0, covered: [] };
  let windowStart: number | undefined;
  let nearestStart: number | undefined;
  for (const { message, source, index, id, sourceId } of ordered ? orderedMessages(messages, working) : storedMessages(messages)) {
    if (ordered && index >= from) {
      nearestStart ??= result.total;
      if (index < to) windowStart ??= result.total;
    }
    // The desktop combines indexed history with live text and expanded details from its viewport.
    if (proseOnly && (source.pending || message.timeline || (message.role !== "user" && message.role !== "assistant"))) continue;
    let count = 0;
    for (const field of searchableText(message, source, id, fileEdits)) {
      while (pattern.exec(field)) count++;
    }
    if (count) {
      const location = { id, index, ...(sourceId && { sourceId }) };
      if (!ordered && index < from) result.before += count;
      if (index >= from && index < to) {
        const row: ChatFindRow = { ...location, count, ...(ordered && { ordinal: result.total }) };
        result.covered.push(row);
      }
      if (ordinal !== undefined && ordinal >= result.total && ordinal < result.total + count) {
        result.hit = { ...location, occurrence: ordinal - result.total };
      }
      result.total += count;
    }
  }
  if (ordered) result.before = windowStart ?? nearestStart ?? result.total;
  return result;
}
