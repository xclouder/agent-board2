import type { ConversationPage, Results } from "@agentboard2/protocol";
import type { HistoryStep } from "./chatPages";

export function historyProgress(page: ConversationPage, text: boolean) {
  const message = page.messages[0];
  if (text && message) {
    const parts = message.replyParts?.length;
    const loaded = parts ? parts + " 段回复" : message.text.length + " 个字符";
    return "已补入 " + loaded + (message.textStart ? "，前面还有 " + message.textStart + " 个字符" : "");
  }
  return "已加载 " + page.messages.length + " 条记录，前面还有 " + page.start + " 条";
}

export function olderHistorySummary(steps: readonly HistoryStep[], visibleChanged: boolean) {
  const last = steps.at(-1);
  if (!last) return "";
  const textOnly = steps.every(step => !!step.cursor.beforeText);
  if (visibleChanged) {
    if (steps.length === 1) return historyProgress(last.page, !!last.cursor.beforeText);
    const total = steps.reduce((sum, step) => sum + (step.cursor.beforeText ? 0 : step.page.messages.length), 0);
    if (!total && textOnly) return historyProgress(last.page, true);
    return "已加载 " + total + " 条记录" + (last.page.start ? "，前面还有 " + last.page.start + " 条" : "");
  }
  if (textOnly) {
    const first = last.page.messages[0];
    const parts = steps.reduce((sum, step) => sum + (step.page.messages[0]?.replyParts?.length ?? 0), 0);
    const chars = steps.reduce((sum, step) => sum + (step.page.messages[0]?.text.length ?? 0), 0);
    const loaded = parts ? parts + " 段回复" : chars + " 个字符";
    const rest = first?.textStart ? "，前面还有 " + first.textStart + " 个字符"
      : last.page.start ? "，前面还有 " + last.page.start + " 条" : "";
    return "已加载 " + loaded + "（展开回合详情可查看）" + rest;
  }
  const total = steps.reduce((sum, step) => sum + (step.cursor.beforeText ? 0 : step.page.messages.length), 0);
  const rest = last.page.start ? "，前面还有 " + last.page.start + " 条" : "";
  return "已加载 " + total + " 条折叠过程记录（展开回合详情可查看）" + rest;
}

export function previousQuestion(outline: Results["chat.outline"], start: number, epoch?: number) {
  if (outline.epoch !== epoch) throw new Error("历史记录已变化，请重新打开会话");
  return outline.rows.findLast(row => row.index < start);
}

export function historyError(error: unknown) {
  const reason = error instanceof Error ? error.message : String(error ?? "");
  if (/timed? ?out|超时/i.test(reason)) return "加载超时，请检查网络后重试";
  if (/disconnect|closed|offline|连接断开/i.test(reason)) return "连接已断开，请重新连接后重试";
  return reason ? "加载失败：" + reason : "无法加载更早的消息";
}

export async function withHistoryTimeout<T>(load: () => Promise<T>, ms = 15000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("加载超时")), ms);
  });
  try { return await Promise.race([load(), timeout]); }
  finally { clearTimeout(timer); }
}
