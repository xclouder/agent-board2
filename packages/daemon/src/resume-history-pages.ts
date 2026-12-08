import type { Params, Results } from "@agentboard2/protocol";
import type { Board } from "./board.js";

type Page = Awaited<ReturnType<Board["prepareResumeHistory"]>>;
type Scan = { controller: AbortController; timer: ReturnType<typeof setTimeout>; page?: Page; next?: number };

export function resumeHistoryPages(board: Board, local: boolean, peer: AbortSignal) {
  const active = new Map<string, Scan>();
  function close(id: string) {
    const scan = active.get(id);
    if (!scan) return;
    active.delete(id);
    clearTimeout(scan.timer);
    scan.controller.abort();
  }
  function received(id: string, scan: Scan, page: Results["chat.resume.history"]) {
    scan.controller.signal.throwIfAborted();
    scan.next = page.offset;
    if (!scan.next) close(id);
    else {
      clearTimeout(scan.timer);
      scan.timer = setTimeout(() => close(id), 30_000).unref();
    }
    return page;
  }
  peer.addEventListener("abort", () => {
    for (const id of active.keys()) close(id);
  }, { once: true });

  return async (input: Params<"chat.resume.history">): Promise<Results["chat.resume.history"]> => {
    const id = input.scanId;
    if (input.action === "cancel") {
      close(id);
      return { rows: [] };
    }
    peer.throwIfAborted();
    if (input.action === "start") {
      if (active.has(id) || active.size >= 16) throw new Error("正在读取会话历史，请稍后再试");
      const controller = new AbortController();
      const scan: Scan = { controller, timer: setTimeout(() => close(id), 125_000).unref() };
      active.set(id, scan);
      try {
        scan.page = await board.prepareResumeHistory(input, local, controller.signal);
        return received(id, scan, await scan.page(0));
      } catch (error) {
        if (active.get(id) === scan) close(id);
        throw error;
      }
    }
    const scan = active.get(id);
    if (!scan?.page || input.offset !== scan.next) throw new Error("历史记录已更新，请重新扫描");
    scan.next = undefined;
    try {
      return received(id, scan, await scan.page(input.offset));
    } catch (error) {
      if (active.get(id) === scan) close(id);
      throw error;
    }
  };
}
