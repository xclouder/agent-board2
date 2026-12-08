import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { ApprovalContext, ChatWorker, ChatWorkerResponse, PermissionRequest, TimelineItem } from "@agentboard2/protocol";
import { codexFileChanges } from "./file-edits.js";
import { ProviderRequestResolved, record } from "./rpc.js";

type Publish = (item: TimelineItem) => void;
type WorkerPrompt = { detail: PermissionRequest; requestId?: number | string; resolve(response: ChatWorkerResponse): void; reject(error: Error): void };
type Worker = {
  view: ChatWorker; publish: Publish; turn?: string; items: Map<string, TimelineItem>; stopping?: boolean;
  endedTurns: Set<string>; tailId?: string; tail?: TimelineItem;
  approvalCommands: Map<string, string>;
  prompt?: WorkerPrompt;
};
type Frame = { method: string; params: Record<string, unknown>; size: number };
const maxWorkers = 20;
const maxItems = 35;
const maxBufferedBytes = 192_000;
const childMethods = new Set(["turn/started", "turn/completed", "item/started", "item/completed",
  "item/agentMessage/delta", "item/commandExecution/outputDelta", "item/fileChange/patchUpdated", "item/reasoning/summaryTextDelta"]);

function asId(value: unknown) {
  return typeof value === "string" && value && value.length <= 256 ? value : undefined;
}

function clipped(value: unknown, limit = 6000) {
  return typeof value === "string" && value.trim() ? value.slice(0, limit) : undefined;
}

function workerState(status: unknown): ChatWorker["state"] | undefined {
  if (status === "pendingInit" || status === "pending") return "pending";
  if (status === "running" || status === "inProgress" || status === "in_progress") return "running";
  if (status === "completed") return "completed";
  if (status === "failed" || status === "errored") return "failed";
  if (status === "shutdown" || status === "interrupted" || status === "cancelled" || status === "stopped") return "stopped";
}

/** Only a provider-confirmed spawn places a secondary thread in this conversation. */
export class CodexWorkers {
  private readonly workers = new Map<string, Worker>();
  private frames: Frame[] = [];
  private frameBytes = 0;
  private readonly rootTurns = new Map<string, Publish>();
  private readonly itemCounts = new WeakMap<Publish, number>();
  private readonly pendingNames = new Map<string, string>();
  private readonly revokedRequests = new Map<string | number, unknown>();
  private awaitingOwnership = 0;
  private closed = false;

  constructor(private readonly root: string) {}

  has(id: string) { return this.workers.has(id); }

  prompt(id: string) { return this.workers.get(id)?.prompt?.detail; }

  async awaitOwnership(id: string, turnId: unknown, requestId: string | number) {
    if (!asId(id) || !asId(turnId) || this.awaitingOwnership >= 16) throw new Error("后台 Agent 的请求归属无法验证");
    const deadline = Date.now() + 1500;
    this.awaitingOwnership++;
    try {
      for (;;) {
        this.assertLiveRequest(id, requestId);
        const worker = this.workers.get(id);
        if (worker?.turn === turnId) return;
        if (worker?.endedTurns.has(String(turnId)) || Date.now() >= deadline) {
          throw new Error("后台 Agent 的请求不属于当前运行中的轮次");
        }
        await delay(40);
      }
    } finally { this.awaitingOwnership--; }
  }

  approvalContext(id: string, turnId: unknown, itemId: unknown): ApprovalContext["detail"] {
    const worker = this.workers.get(id);
    const key = `worker-entry:${JSON.stringify([id, turnId, itemId])}`;
    const command = worker?.approvalCommands.get(key);
    if (command) return command;
    const item = worker?.items.get(key);
    if (item?.fileChanges) return item.fileChanges.files.map(({ path, patch }) => [path, patch].filter(Boolean).join("\n")).join("\n\n");
  }

  request(id: string, turnId: unknown, details: Omit<PermissionRequest, "id">, requestId?: number | string): Promise<ChatWorkerResponse> {
    this.assertLiveRequest(id, requestId);
    const worker = this.workers.get(id);
    if (!worker?.turn || worker.turn !== turnId || worker.view.state !== "running" || worker.stopping || worker.prompt) {
      throw new Error("后台 Agent 的请求不属于当前运行中的轮次");
    }
    const decision = Promise.withResolvers<ChatWorkerResponse>();
    worker.prompt = { detail: { ...details, id: randomUUID() }, requestId, resolve: decision.resolve, reject: decision.reject };
    this.emit(worker);
    return decision.promise;
  }

  respond(id: string, promptId: string, response: ChatWorkerResponse) {
    const worker = this.workers.get(id);
    const prompt = worker?.prompt;
    if (!worker?.turn || worker.stopping || !prompt || prompt.detail.id !== promptId) throw new Error("后台 Agent 请求已失效");
    const { detail } = prompt;
    const recordReply = (title: string, text: string, status: "permission" | "question",
      decision?: TimelineItem["approvalDecision"]) => {
      worker.publish({ id: `worker-answer:${randomUUID()}`, kind: "input", title, text, status, workerId: id,
        approval: detail.context, approvalDecision: decision });
    };
    if (detail.kind === "question" && response.kind === "answers" && detail.questions?.length) {
      const submitted = response.answers;
      const answers = detail.questions.map((question) => {
        const value = Object.hasOwn(submitted, question.id) ? submitted[question.id] : undefined;
        const choice = question.options.find(({ id }) => id === value);
        if (!value?.trim() || !(choice || question.allowText)) throw new Error("请完成所有问题");
        return { question, value, label: choice?.label ?? value };
      });
      for (const { question, label } of answers) recordReply(question.title, label, "question");
      response = { kind: "answers", answers: Object.fromEntries(answers.map(({ question, value }) => [question.id, value])) };
    } else if (detail.kind === "permission" && response.kind === "option") {
      const optionId = response.optionId;
      const option = detail.options.find(({ id }) => id === optionId);
      if (!option) throw new Error("后台 Agent 审批选项无效");
      recordReply(detail.title, option.label, "permission", { optionId: option.id, kind: option.approvalKind });
    } else throw new Error("后台 Agent 请求类型不匹配");
    delete worker.prompt;
    prompt.resolve(response);
    this.emit(worker);
  }

  close(error: Error) {
    this.closed = true;
    for (const worker of this.workers.values()) this.rejectPrompt(worker, error);
  }

  runningForRoot(turnId: string) {
    const owner = this.rootTurns.get(turnId);
    return owner ? [...this.workers.values()].filter((worker) => worker.publish === owner && worker.turn && !worker.stopping)
      .map(({ view }) => view.id) : [];
  }

  bindTurn(id: string, publish?: Publish) {
    if (!publish) return;
    if (this.rootTurns.size >= 16) this.rootTurns.delete(this.rootTurns.keys().next().value!);
    this.rootTurns.set(id, publish);
  }

  async stop(id: string, interrupt: (threadId: string, turnId: string) => Promise<unknown>) {
    const worker = this.workers.get(id);
    if (!worker?.turn || worker.view.state !== "running" || worker.stopping) throw new Error("这个后台 Agent 当前无法停止");
    const turnId = worker.turn;
    const prompt = worker.prompt?.detail;
    const stopOption = prompt?.kind === "permission" ? prompt.options.find(({ interruptsTurn }) => interruptsTurn) : undefined;
    if (prompt && stopOption) this.respond(id, prompt.id, { kind: "option", optionId: stopOption.id });
    worker.stopping = true;
    this.emit(worker);
    try {
      if (!stopOption) await interrupt(id, turnId);
      if (worker.turn === turnId && worker.prompt) {
        this.rejectPrompt(worker, new Error("后台 Agent 已停止"));
        this.emit(worker);
      }
    }
    catch (error) {
      if (worker.turn === turnId) {
        worker.stopping = false;
        this.emit(worker);
      }
      throw error;
    }
    setTimeout(() => {
      if (worker.stopping && worker.turn === turnId) {
        worker.stopping = false;
        this.emit(worker);
      }
    }, 5000).unref();
  }

  observe(method: string, params: Record<string, unknown>) {
    if (method === "serverRequest/resolved") {
      const { threadId, requestId } = params;
      if (typeof requestId !== "number" && typeof requestId !== "string") return;
      if (this.revokedRequests.size >= 128) this.revokedRequests.delete(this.revokedRequests.keys().next().value!);
      this.revokedRequests.set(requestId, threadId ?? null);
      const candidates = [...this.workers.values()].filter((worker) =>
        (threadId === undefined || threadId === worker.view.id) && worker.prompt?.requestId === requestId);
      if (candidates.length === 1) {
        this.rejectPrompt(candidates[0], new ProviderRequestResolved("后台 Agent 已撤回请求"));
        this.emit(candidates[0]);
      }
      return;
    }
    if (method === "thread/started") {
      const thread = record(params.thread);
      const spawn = record(record(record(thread.source).subAgent).thread_spawn);
      const id = asId(thread.id);
      const parent = asId(spawn.parent_thread_id);
      if (id && parent) {
        const name = clipped(thread.agentNickname, 80);
        const owner = parent === this.root ? this.rootTurns.get(asId(spawn.parent_turn_id) ?? "") : this.workers.get(parent)?.publish;
        if (owner) this.announce(id, parent, owner, name);
        else if (name) {
          if (this.pendingNames.size >= 64) this.pendingNames.delete(this.pendingNames.keys().next().value!);
          this.pendingNames.set(id, name);
        }
      }
      return;
    }
    if (!childMethods.has(method)) return;
    const threadId = asId(params.threadId);
    if (!threadId) return;
    const parent = this.workers.get(threadId);
    const isRoot = threadId === this.root;
    if (!isRoot && !parent) {
      this.buffer(method, params);
      return;
    }
    const item = record(params.item);
    if (method === "item/started" || method === "item/completed") {
      const owner = parent?.publish ?? this.rootTurns.get(asId(params.turnId) ?? "");
      if (owner) this.observeSpawn(threadId, item, owner);
    }
    if (parent) this.observeChild(parent, method, params, item);
  }

  private observeSpawn(parentId: string, item: Record<string, unknown>, owner: Publish) {
    if (item.type === "subAgentActivity") {
      const id = asId(item.agentThreadId);
      if (!id) return;
      const label = clipped(item.agentPath, 600)?.split("/").filter(Boolean).at(-1)?.slice(0, 80);
      const worker = item.kind === "started" ? this.announce(id, parentId, owner, label, item) : this.workers.get(id);
      if (worker) this.applySnapshot(worker, item.status ?? item.kind, item.message);
      return;
    }
    if (item.type !== "collabAgentToolCall") return;
    const snapshots = record(item.agentsStates);
    for (const target of (Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : Object.keys(snapshots)).slice(0, maxWorkers)) {
      const id = asId(target);
      if (!id || id === parentId) continue;
      const snapshot = Object.hasOwn(snapshots, id) ? record(snapshots[id]) : {};
      if (snapshot.status === "notFound") continue;
      const title = clipped(item.prompt, 170)?.replace(/\s+/gu, " ").slice(0, 80);
      const worker = item.tool === "spawnAgent" ? this.announce(id, parentId, owner, title, item) : this.workers.get(id);
      if (worker) this.applySnapshot(worker, item.tool === "closeAgent" && item.status === "completed" ? "shutdown" : snapshot.status, snapshot.message);
    }
  }

  private announce(id: string, parent: string, owner: Publish, name?: string, data?: Record<string, unknown>) {
    if (id === this.root || id === parent) return;
    const existing = this.workers.get(id);
    if (existing) {
      existing.view = { ...existing.view, name: existing.view.name === "子 Agent" ? name ?? existing.view.name : existing.view.name,
        instruction: existing.view.instruction ?? clipped(data?.prompt, 2400),
        model: existing.view.model ?? clipped(data?.model, 100), effort: existing.view.effort ?? clipped(data?.reasoningEffort, 80) };
      this.emit(existing);
      return existing;
    }
    if (this.workers.size >= maxWorkers) {
      const settled = [...this.workers.values()].find(({ view }) => view.state !== "pending" && view.state !== "running");
      if (!settled) return;
      this.workers.delete(settled.view.id);
    }
    const worker: Worker = {
      publish: owner,
      items: new Map(),
      approvalCommands: new Map(),
      endedTurns: new Set(),
      view: { id, name: this.pendingNames.get(id) ?? name ?? "子 Agent", parentId: parent === this.root ? undefined : parent, state: "pending",
        instruction: clipped(data?.prompt, 2400), model: clipped(data?.model, 100), effort: clipped(data?.reasoningEffort, 80) },
    };
    this.pendingNames.delete(id);
    this.workers.set(id, worker);
    this.emit(worker);
    const buffered = this.frames.filter(({ params }) => params.threadId === id);
    this.frames = this.frames.filter(({ params }) => params.threadId !== id);
    for (const frame of buffered) {
      this.frameBytes -= frame.size;
      this.observe(frame.method, frame.params);
    }
    return worker;
  }

  private buffer(method: string, params: Record<string, unknown>) {
    const size = Buffer.byteLength(JSON.stringify(params));
    if (size > maxBufferedBytes) return;
    while (this.frames.length && (this.frames.length >= 48 || size + this.frameBytes > maxBufferedBytes)) {
      this.frameBytes -= this.frames.shift()!.size;
    }
    this.frames.push({ method, params, size });
    this.frameBytes += size;
  }

  private applySnapshot(worker: Worker, status: unknown, note: unknown, fromChildTurn = false) {
    const next = workerState(status);
    const final = next === "completed" || next === "failed" || next === "stopped";
    if (final && worker.turn && !fromChildTurn) return;
    if (final || worker.view.state === "pending") {
      worker.view = { ...worker.view, state: next ?? worker.view.state, note: clipped(note, 2000) ?? worker.view.note };
      if (final) {
        if (worker.turn) this.rememberEndedTurn(worker, worker.turn);
        this.rejectPrompt(worker, new Error("后台 Agent 轮次已结束"));
        worker.turn = undefined;
        worker.stopping = false;
      }
      this.emit(worker);
    }
  }

  private observeChild(worker: Worker, method: string, params: Record<string, unknown>, item: Record<string, unknown>) {
    const turn = record(params.turn);
    const turnId = asId(params.turnId ?? turn.id);
    if (method === "turn/started") {
      if (!turnId || turnId === worker.turn || worker.endedTurns.has(turnId)) return;
      if (worker.turn) this.rememberEndedTurn(worker, worker.turn);
      this.rejectPrompt(worker, new Error("后台 Agent 已开始新的轮次"));
      worker.turn = turnId;
      worker.stopping = false;
      worker.view = { ...worker.view, state: "running", note: undefined };
      this.emit(worker);
      return;
    }
    if (method === "turn/completed") {
      if (!turnId || worker.endedTurns.has(turnId) || worker.turn && turnId !== worker.turn) return;
      this.rememberEndedTurn(worker, turnId);
      this.applySnapshot(worker, turn.status ?? "completed", record(turn.error).message, true);
      return;
    }
    const nativeItemId = asId(params.itemId ?? item.id);
    if (!nativeItemId) return;
    const detailKey = `worker-entry:${JSON.stringify([worker.view.id, turnId ?? "", nativeItemId])}`;
    if (item.type === "commandExecution" && typeof item.command === "string") {
      if (worker.approvalCommands.size >= 8 && !worker.approvalCommands.has(detailKey)) {
        worker.approvalCommands.delete(worker.approvalCommands.keys().next().value!);
      }
      worker.approvalCommands.set(detailKey, item.command.length <= 16_000 ? item.command : item.command.slice(0, 15_980) + "\n… 内容已截断");
    }
    const budget = this.itemCounts.get(worker.publish) ?? 0;
    const overBudget = !worker.items.has(detailKey) && (worker.items.size >= maxItems || budget >= 120);
    if (overBudget && !worker.view.partial) {
      worker.view = { ...worker.view, partial: true };
      this.emit(worker);
    }
    if (overBudget && item.type !== "agentMessage" && method !== "item/agentMessage/delta") return;
    const key = overBudget ? `worker-tail:${worker.view.id}` : detailKey;
    const previous = overBudget ? worker.tailId === detailKey ? worker.tail : undefined : worker.items.get(detailKey);
    if (!overBudget && !previous) this.itemCounts.set(worker.publish, budget + 1);
    const delta = typeof params.delta === "string" ? params.delta : undefined;
    const responseRole = item.type === "userMessage" ? "user"
      : item.type === "agentMessage" || method === "item/agentMessage/delta" ? "assistant" : previous?.workerRole;
    const chunks = Array.isArray(item.content) ? item.content.map(record).flatMap((part) =>
      typeof part.text === "string" ? [part.text] : []).join("\n") : undefined;
    const output = item.text ?? item.aggregatedOutput ?? chunks ?? record(item.error).message;
    const text = delta ? ((previous?.text ?? "") + delta).slice(-8000) : clipped(output, 8000) ?? previous?.text;
    const fileChanges = item.type === "fileChange" ? codexFileChanges(item.changes)
      : method === "item/fileChange/patchUpdated" ? codexFileChanges(params.changes) : undefined;
    const row: TimelineItem = {
      id: key, kind: fileChanges || method === "item/fileChange/patchUpdated" || previous?.kind === "file" ? "file"
        : item.type === "reasoning" || method === "item/reasoning/summaryTextDelta" ? "thought" : "tool",
      title: clipped(item.command ?? item.tool, 350) ?? previous?.title ?? (responseRole ? "消息" : "工具调用"),
      text, status: clipped(item.status, 60) ?? (method === "item/completed" ? "completed" : previous?.status ?? "running"),
      toolType: item.type === "commandExecution" || method === "item/commandExecution/outputDelta" ? "command" : previous?.toolType,
      fileChanges: fileChanges ?? previous?.fileChanges, workerRole: responseRole, workerId: worker.view.id,
    };
    if (overBudget) {
      worker.tailId = detailKey;
      worker.tail = row;
    } else worker.items.set(key, row);
    worker.publish(row);
  }

  private rememberEndedTurn(worker: Worker, turnId: string) {
    if (worker.endedTurns.size >= 16) worker.endedTurns.delete(worker.endedTurns.values().next().value!);
    worker.endedTurns.add(turnId);
  }

  private rejectPrompt(worker: Worker, error: Error) {
    const prompt = worker.prompt;
    delete worker.prompt;
    prompt?.reject(error);
  }

  private assertLiveRequest(id: string, requestId?: number | string) {
    if (this.closed) throw new Error("后台 Agent 会话已关闭");
    if (requestId === undefined) return;
    const revoked = this.revokedRequests.get(requestId);
    if (revoked === id || revoked === null) throw new ProviderRequestResolved("后台 Agent 已撤回请求");
  }

  private emit(worker: Worker) {
    const view = { ...worker.view, canStop: !!worker.turn && worker.view.state === "running" && !worker.stopping, waiting: !!worker.prompt };
    worker.publish({ id: `worker:${view.id}`, kind: "worker", title: view.name, status: view.state, text: view.note ?? view.instruction, worker: view });
  }
}
