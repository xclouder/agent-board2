import { JsonRpcProcess, record, type Launch } from "./rpc.js";
import { compactHistory, initializeCodex, type NativeMessage } from "./history.js";
import type { AgentSession, RunHooks } from "./index.js";
import type { AgentControls, AgentOption, ChatAttachment } from "@agentboard2/protocol";

function codexInput(attachment: ChatAttachment) {
  if (attachment.kind === "image") return { type: "image", url: `data:${attachment.mimeType};base64,${attachment.data}` };
  const text = attachment.kind === "reference" ? `@${attachment.path}` : `Attachment: ${attachment.name}\n${attachment.text}`;
  return { type: "text", text, text_elements: [] };
}

function threadHistory(thread: Record<string, unknown>): NativeMessage[] {
  const transcript: NativeMessage[] = [];
  for (const turn of Array.isArray(thread.turns) ? thread.turns.map(record) : []) {
    const nativeTurnId = typeof turn.id === "string" ? turn.id : undefined;
    for (const item of Array.isArray(turn.items) ? turn.items.map(record) : []) {
      if (item.type === "agentMessage" && typeof item.text === "string") transcript.push({ role: "assistant", text: item.text, nativeTurnId });
      if (item.type === "userMessage" && Array.isArray(item.content)) {
        const text = item.content.map(record).filter((part) => part.type === "text" && typeof part.text === "string")
          .map((part) => part.text as string).join("\n");
        transcript.push({ role: "user", text, nativeTurnId });
      }
    }
  }
  return compactHistory(transcript);
}

export async function readCodexHistory(launch: Launch, threadId: string, signal?: AbortSignal): Promise<NativeMessage[]> {
  const rpc = new JsonRpcProcess(launch, false, signal);
  try {
    await initializeCodex(rpc);
    const thread = record(record(await rpc.request("thread/read", { threadId, includeTurns: true })).thread);
    if (thread.id !== threadId) throw new Error("Provider 未返回所选会话");
    return threadHistory(thread);
  } finally { await rpc.close(); }
}

async function codexModelRows(rpc: JsonRpcProcess, timeout = 3500) {
  const result = record(await rpc.request("model/list", { limit: 100 }, timeout));
  return Array.isArray(result.data) ? result.data.map(record) : [];
}

function codexModelChoices(models: Record<string, unknown>[]): AgentOption["choices"] {
  return models.flatMap((row) => typeof row.model === "string"
    ? [{ id: row.model, label: String(row.displayName ?? row.model) }] : []);
}

export async function listCodexModels(launch: Launch, signal: AbortSignal) {
  const rpc = new JsonRpcProcess(launch, false, signal);
  try {
    await initializeCodex(rpc);
    return { choices: codexModelChoices(await codexModelRows(rpc, 8000)) };
  } finally { await rpc.close(); }
}

export async function codexSession(launch: Launch, previousId?: string, signal?: AbortSignal): Promise<AgentSession> {
  const rpc = new JsonRpcProcess(launch, false, signal);
  try {
    await initializeCodex(rpc);
    const approval = launch.approval === "own" ? {} : {
      approvalPolicy: launch.approval === "full-access" ? "never" : "on-request",
      ...(launch.approval === "automatic" && { approvalsReviewer: "auto_review" }),
      ...(launch.approval === "manual" && { approvalsReviewer: "user" }),
      sandbox: launch.approval === "full-access" ? "danger-full-access"
        : launch.approval === "manual" ? "read-only" : "workspace-write",
    };
    const response = record(await rpc.request(previousId ? "thread/resume" : "thread/start", {
      ...(previousId && { threadId: previousId }),
      cwd: launch.cwd,
      ...approval,
    }));
    const thread = record(response.thread);
    const id = thread.id;
    if (typeof id !== "string" || !id) throw new Error("Codex thread ID was missing");
    const controls: AgentControls = {
      options: [], image: true, resume: true, steer: true, fork: true, rewind: thread.historyMode === "paginated", commands: [],
    };
    let selectedMode = "default";
    let planAvailable = false;
    let checkedGoal = false;
    let checkedUsageAt = 0;
    let selectedModel = typeof response.model === "string" ? response.model : undefined;
    let selectedEffort = typeof response.reasoningEffort === "string" ? response.reasoningEffort : undefined;
    let models: Record<string, unknown>[] = [];
    let loadedSkills = false;
    const skills = new Map<string, string>();
    let activeTurn: string | undefined;
    let interrupted = false;
    function updateOptions() {
      const chosen = models.find((row) => row.model === selectedModel || row.id === selectedModel);
      const efforts = Array.isArray(chosen?.supportedReasoningEfforts) ? chosen.supportedReasoningEfforts.map(record) : [];
      controls.options = [{
        id: "model", label: "模型", current: selectedModel,
        choices: models.flatMap((row) => typeof row.model === "string"
          ? [{ id: row.model, label: String(row.displayName ?? row.model) }] : []),
      }, {
        id: "effort", label: "推理强度", current: selectedEffort,
        choices: efforts.flatMap((row) => typeof row.reasoningEffort === "string"
          ? [{ id: row.reasoningEffort, label: row.reasoningEffort }] : []),
      }].filter((option) => option.choices.length);
      if (planAvailable && selectedModel) controls.options.push({
        id: "interactionMode", label: "交互模式", current: selectedMode,
        choices: [{ id: "default", label: "默认" }, { id: "plan", label: "计划" }],
      });
    }
    function setGoal(result: unknown) {
      const goal = record(record(result).goal);
      controls.goal = typeof goal.objective === "string"
        ? { objective: goal.objective, status: String(goal.status ?? "active") } : null;
    }
    function setUsage(result: unknown) {
      const limits = record(record(result).rateLimits);
      const windows = [{ label: "主要限额", data: record(limits.primary) }, { label: "次要限额", data: record(limits.secondary) }];
      controls.usage = windows.flatMap(({ label, data }) => typeof data.usedPercent === "number"
        ? [{ label, usedPercent: data.usedPercent, resetsAt: typeof data.resetsAt === "number" ? data.resetsAt : undefined }] : []);
    }
    async function refreshControls() {
        await Promise.all([
          !checkedGoal && rpc.request("thread/goal/get", { threadId: id }, 2500)
            .then(setGoal).catch(() => {}).finally(() => { checkedGoal = true; }),
          Date.now() - checkedUsageAt > 30_000 && rpc.request("account/rateLimits/read", {}, 2500)
            .then(setUsage).catch(() => {}).finally(() => { checkedUsageAt = Date.now(); }),
          !models.length && rpc.request("model/list", { limit: 100 }, 3500).then((answer) => {
            const result = record(answer);
            models = Array.isArray(result.data) ? result.data.map(record) : [];
            if (!selectedModel) selectedModel = models.find((row) => row.isDefault === true)?.model as string | undefined ?? selectedModel;
            planAvailable = Boolean(selectedModel);
            updateOptions();
          }).catch(() => {}),
          !loadedSkills && rpc.request("skills/list", { cwds: [launch.cwd] }, 3500).then((answer) => {
            const result = record(answer);
            const folder = Array.isArray(result.data) ? record(result.data[0]) : {};
            controls.commands = (Array.isArray(folder.skills) ? folder.skills.map(record) : []).flatMap((skill) => {
              if (typeof skill.name !== "string" || typeof skill.path !== "string" || skill.enabled === false) return [];
              skills.set(skill.name, skill.path);
              const description = skill.shortDescription ?? skill.description;
              return [{ name: skill.name, kind: "skill" as const, description: typeof description === "string" ? description : undefined }];
            });
            loadedSkills = true;
          }).catch(() => {}),
        ]);
      return structuredClone(controls);
    }
    async function nativeTail(threadId: string, connection = rpc): Promise<string | null> {
      const answer = record(await connection.request("thread/turns/list", { threadId, sortDirection: "desc", limit: 1 }));
      if (!Array.isArray(answer.data)) throw new Error("Provider 未返回原生会话历史");
      const tail = record(answer.data[0]).id;
      if (typeof tail === "string") return tail;
      if (!answer.data.length) return null;
      throw new Error("Provider 未返回原生轮次标识");
    }
    return {
      id,
      async goal(action, objective) {
        const params = { threadId: id, origin: "user" };
        if (action === "clear") {
          await rpc.request("thread/goal/clear", params);
          controls.goal = null;
        } else setGoal(await rpc.request("thread/goal/set", {
          ...params, ...(objective && { objective }), status: action === "pause" ? "paused" : "active",
        }));
        return structuredClone(controls);
      },
      ...(launch.captureHistory && previousId && { history: threadHistory(thread) }),
      get closed() { return rpc.closed; },
      nativeTail: () => nativeTail(id),
      controls: () => structuredClone(controls),
      refreshControls,
      async setOption(option, value) {
        if (!controls.options.find((row) => row.id === option)?.choices.some((choice) => choice.id === value)) {
          throw new Error("Agent 不支持该选项");
        }
        if (option === "model") {
          selectedModel = value;
          selectedEffort = undefined;
        } else if (option === "interactionMode") selectedMode = value;
        else selectedEffort = value;
        updateOptions();
        return structuredClone(controls);
      },
      async steer(text, attachments, messageId) {
        const expectedTurnId = activeTurn;
        if (!expectedTurnId || interrupted) throw new Error("当前轮次已结束");
        const reply = record(await rpc.request("turn/steer", {
          threadId: id, expectedTurnId, clientUserMessageId: messageId,
          input: [{ type: "text", text, text_elements: [] }, ...attachments.map(codexInput)],
        }));
        if (reply.turnId !== expectedTurnId) throw new Error("Provider 未确认插话目标");
        return expectedTurnId;
      },
      async fork(lastTurnId) {
        // Fork creates a writer lease in the process that requested it.
        const copier = new JsonRpcProcess(launch, false, signal);
        try {
          await initializeCodex(copier);
          const forked = record(record(await copier.request("thread/fork", {
            threadId: id, cwd: launch.cwd, excludeTurns: true, threadSource: "user",
            ...(lastTurnId && { lastTurnId }), ...(selectedModel && { model: selectedModel }),
            ...(selectedEffort && { reasoningEffort: selectedEffort }),
          })).thread);
          if (typeof forked.id !== "string" || !forked.id || forked.id === id) throw new Error("Provider 未创建新会话");
          if (lastTurnId && await nativeTail(forked.id, copier) !== lastTurnId) throw new Error("Provider 未复制到选中的轮次");
          return forked.id;
        } finally { await copier.close(); }
      },
      async rewind(beforeTurnId) {
        if (activeTurn || !controls.rewind) throw new Error("此会话当前无法回退");
        const reverted = record(record(await rpc.request("thread/revert", { threadId: id, beforeTurnId })).thread);
        if (reverted.id !== id) throw new Error("Provider 未确认回退");
      },
      async cancel() {
        interrupted = true;
        if (activeTurn) await rpc.request("turn/interrupt", { threadId: id, turnId: activeTurn });
      },
      async run(prompt: string, hooks: RunHooks, attachments = []): Promise<string> {
        const completion = Promise.withResolvers<string>();
        void completion.promise.catch(() => undefined);
        const messages = new Map<string, string>();
        let turnId: string | undefined;
        interrupted = false;
        const early: Array<{ method: string; params: Record<string, unknown> }> = [];
        const onNotify = (method: string, params: Record<string, unknown>) => {
          if (params.threadId !== id) return;
          const turn = record(params.turn);
          if (method === "thread/goal/updated" || method === "thread/goal/cleared") {
            setGoal(params);
            hooks.controls?.(controls);
            return;
          }
          if ((params.turnId ?? turn.id) !== turnId) return;
          if (method === "item/agentMessage/delta" && typeof params.delta === "string") {
            const key = String(params.itemId);
            messages.set(key, (messages.get(key) ?? "") + params.delta);
            hooks.text([...messages.values()].join("\n\n"));
          }
          if (method === "item/completed") {
            const item = record(params.item);
            if (item.type === "agentMessage" && typeof item.text === "string") {
              messages.set(String(item.id), item.text);
              hooks.text([...messages.values()].join("\n\n"));
            }
          }
          if (method === "item/started" || method === "item/completed") {
            const item = record(params.item);
            const kind = item.type === "reasoning" ? "thought" : item.type === "plan" ? "plan"
              : item.type === "collabAgentToolCall" ? "worker" : item.type === "fileChange" ? "file" : "tool";
            if (item.type !== "agentMessage" && item.type !== "userMessage" && typeof item.id === "string") {
              const summary = Array.isArray(item.summary) ? item.summary.join("\n") : undefined;
              hooks.timeline?.({
                id: item.id, kind, title: String(item.command ?? item.tool ?? item.type ?? "工具"),
                status: String(item.status ?? (method === "item/completed" ? "completed" : "running")),
                text: String(item.aggregatedOutput ?? item.text ?? summary ?? item.prompt ?? "").slice(0, 50_000),
                ...(Array.isArray(item.changes) && { paths: item.changes.map(record).flatMap(({ path }) =>
                  typeof path === "string" ? [path] : []).slice(0, 100) }),
              });
            }
          }
          if (method === "turn/plan/updated" && Array.isArray(params.plan)) {
            hooks.timeline?.({ id: "plan", kind: "plan", title: "计划", text: params.plan.map(record)
              .map((entry) => `${entry.status === "completed" ? "✓" : "○"} ${String(entry.step ?? "")}`).join("\n") });
          }
          if (method === "thread/tokenUsage/updated") {
            const tokens = record(params.tokenUsage);
            const used = record(tokens.total).totalTokens;
            if (typeof used === "number" && typeof tokens.modelContextWindow === "number") {
              controls.context = { used, total: tokens.modelContextWindow };
              hooks.controls?.(controls);
            }
          }
          if (method === "turn/completed") {
            if (turn.status === "completed" || turn.status === "interrupted") completion.resolve([...messages.values()].join("\n\n"));
            else completion.reject(new Error(String(record(turn.error).message ?? `Codex turn ${turn.status}`)));
          }
        };
        rpc.onNotify = (method, params) => {
          if (method === "account/rateLimits/updated") {
            setUsage(params);
            hooks.controls?.(controls);
            return;
          }
          if (params.threadId !== id) return;
          if (turnId === undefined) early.push({ method, params });
          else onNotify(method, params);
        };
        rpc.onRequest = async (method, params) => {
          if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
            const decision = await hooks.permission(
              String(params.command ?? params.reason ?? "Codex permission"),
              [{ id: "accept", label: "允许一次" }, { id: "decline", label: "拒绝" }],
            );
            return { decision };
          }
          if (method === "item/tool/requestUserInput" && Array.isArray(params.questions) && (hooks.questions || hooks.question)) {
            const mapped = params.questions.map(record).map((question) => {
              const options = Array.isArray(question.options) ? question.options.map(record).flatMap((option) =>
                typeof option.label === "string" ? [{ id: option.label, label: option.label,
                  description: typeof option.description === "string" ? option.description : undefined }] : []) : [];
              return { id: String(question.id), title: String(question.question ?? question.header ?? "Codex 提问"),
                options, allowText: options.length === 0 || question.isOther === true };
            });
            let chosen: Record<string, string>;
            if (hooks.questions) chosen = await hooks.questions(mapped);
            else {
              chosen = {};
              for (const question of mapped) chosen[question.id] = await hooks.question!(question.title, question.options, question.allowText);
            }
            return { answers: Object.fromEntries(mapped.map(({ id }) => [id, { answers: [chosen[id]] }])) };
          }
          throw new Error(`Unsupported Codex request: ${method}`);
        };
        rpc.onClose = completion.reject;
        const timer = setTimeout(() => completion.reject(new Error("Codex turn timed out")), 60 * 60_000);
        try {
          const skill = /^\/([\w-]+)(?=\s|$)/u.exec(prompt)?.[1];
          if (skill && !loadedSkills) await refreshControls();
          const skillPath = skill ? skills.get(skill) : undefined;
          const result = record(await rpc.request("turn/start", {
            threadId: id,
            input: [
              { type: "text", text: skillPath ? "$" + prompt.slice(1) : prompt, text_elements: [] },
              ...(skillPath ? [{ type: "skill", name: skill, path: skillPath }] : []),
              ...attachments.map(codexInput),
            ],
            ...(selectedModel ? { model: selectedModel } : {}),
            ...(selectedEffort ? { effort: selectedEffort } : {}),
            ...(planAvailable && selectedModel && { collaborationMode: {
              mode: selectedMode, settings: { model: selectedModel, reasoning_effort: selectedEffort ?? null, developer_instructions: null },
            } }),
          }));
          const startedId = record(result.turn).id;
          if (typeof startedId === "string") hooks.started?.(startedId);
          if (typeof startedId !== "string") throw new Error("Codex turn ID was missing");
          turnId = activeTurn = startedId;
          if (interrupted) void rpc.request("turn/interrupt", { threadId: id, turnId }).catch(completion.reject);
          for (const event of early) onNotify(event.method, event.params);
          return await completion.promise;
        } finally {
          clearTimeout(timer);
          rpc.onNotify = undefined;
          rpc.onRequest = undefined;
          rpc.onClose = undefined;
          activeTurn = undefined;
        }
      },
      close: () => rpc.close(),
    };
  } catch (error) {
    await rpc.close();
    throw error;
  }
}
