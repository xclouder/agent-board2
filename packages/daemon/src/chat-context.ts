import { chatMessageTurns, chatPlanDocumentText, projectChatTurn, type Message, type QueuedMessage } from "@agentboard2/protocol";

const maxContext = 36_000;
const omitted = "[AgentBoard2: some saved chat messages or tool details omitted from this excerpt]";

function excerpt(text: string, max: number) {
  // Keep Unicode pairs intact at both cuts.
  if (text.length <= max) return text;
  const marker = "\n[AgentBoard2: middle omitted]\n";
  const visible = max - marker.length;
  if (visible < 2) return "";
  const half = Math.floor(visible / 2);
  const start = text.slice(0, half).replace(/[\uD800-\uDBFF]$/u, "");
  const end = text.slice(-(visible - half)).replace(/^[\uDC00-\uDFFF]/u, "");
  return start + marker + end;
}

function messageText(message: Pick<Message, "text" | "attachments">) {
  const parts = [message.text.trim()];
  for (const attachment of message.attachments ?? []) {
    parts.push(attachment.kind === "image" ? `[image] ${attachment.name}` : `[file] ${attachment.name}`);
  }
  return parts.filter(Boolean).join("\n");
}

export function chatContextTranscript(messages: readonly Message[], queued: readonly QueuedMessage[], working: boolean) {
  const entries: { type: "user" | "assistant" | "tool" | "queued" | "input"; text: string }[] = [];
  function add(type: typeof entries[number]["type"], text: string) {
    const label = type === "queued" ? "user queued" : type === "input" ? "user response" : type;
    const plain = text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/gu, "")
      .replace(/\r\n?/gu, "\n").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/gu, "").trim();
    if (plain) entries.push({ type, text: `[${label}] ${plain}` });
  }
  for (const turn of chatMessageTurns(messages)) {
    if (turn.opener) add("user", messageText(turn.opener));
    const { parentEntries } = projectChatTurn(turn, working && turn.latest);
    for (const row of parentEntries) {
      const tool = row.timeline;
      const plan = chatPlanDocumentText(tool);
      if (plan) add("assistant", `[Plan] ${plan}`);
      if (!tool && (row.role === "user" || row.role === "assistant")) add(row.role, messageText(row));
      if (tool?.kind === "input") add("input", [tool.title, tool.text].filter(Boolean).join("\n"));
      if (tool?.kind === "tool" || tool?.kind === "file") {
        add("tool", [tool.title, tool.text, ...(tool.paths ?? tool.fileChanges?.files.map(({ path }) => path) ?? [])]
          .filter(Boolean).join("\n"));
      }
    }
  }
  for (const row of queued) add("queued", messageText(row));

  const latestUser = entries.findLastIndex(({ type }) => type === "user");
  const latestReply = entries.findLastIndex(({ type }) => type === "assistant");
  const backwards = entries.map((_, index) => index).reverse();
  const order = [latestUser, latestReply, ...backwards.filter((index) => entries[index].type !== "queued"),
    ...backwards.filter((index) => entries[index].type === "queued")];
  const retained = new Map<number, string>();
  let budget = maxContext - omitted.length - 2;
  let tools = 8_000;
  let shortened = false;
  for (const index of order) {
    if (index < 0 || retained.has(index)) continue;
    const { text, type } = entries[index];
    const limit = Math.min(budget - 2, type === "tool" ? Math.min(2_000, tools - 2) : 8_000);
    if (limit < 256 && text.length > limit) { shortened = true; continue; }
    if (limit <= 0) continue;
    const kept = excerpt(text, limit);
    retained.set(index, kept);
    budget -= kept.length + 2;
    if (type === "tool") tools -= kept.length + 2;
    shortened ||= kept !== text;
  }
  const result = [...retained.entries()].sort(([left], [right]) => left - right).map(([, text]) => text);
  return result.length ? [...(shortened ? [omitted] : []), ...result].join("\n\n") : "";
}
