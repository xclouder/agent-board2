import { JsonRpcProcess, record, type Launch } from "./rpc.js";
import { compactHistory, initializeCodex, type NativeMessage } from "./history.js";
import type { AgentSession, RunHooks } from "./index.js";
import type { AgentControls, AgentOption, ChatAttachment } from "@agentboard2/protocol";

function effortOption(model?: Record<string, unknown>, current?: string): AgentOption | undefined {
  const efforts = Array.isArray(model?.supportedReasoningEfforts) ? model.supportedReasoningEfforts.map(record) : [];
  const choices = efforts.flatMap(({ reasoningEffort }) => typeof reasoningEffort === "string"
    ? [{ id: reasoningEffort, label: reasoningEffort }] : []);
  if (choices.length) return { id: "effort", label: "推理强度", current, choices };
}

function codexInput(attachment: ChatAttachment) {
  if (attachment.kind === "image") return { type: "image", url: `data:${attachment.mimeType};base64,${attachment.data}` };
  const text = attachment.kind === "reference" ? `@${attachment.path}` : `Attachment: ${attachment.name}\n${attachment.text}`;
  return { type: "text", text, text_elements: [] };
}

function threadHistory(thread: Record<string, unknown>): NativeMessage[] {
  const transcript: NativeMessage[] = [];
  for (const turn of Array.isArray(thread.turns) ? thread.turns.map(record) : []) {
    for (const item of Array.isArray(turn.items) ? turn.items.map(record) : []) {
      if (item.type === "agentMessage" && typeof item.text === "string") transcript.push({ role: "assistant", text: item.text });
      if (item.type === "userMessage" && Array.isArray(item.content)) {
        const text = item.content.map(record).filter((part) => part.type === "text" && typeof part.text === "string")
          .map((part) => part.text as string).join("\n");
        transcript.push({ role: "user", text });
      }
    }
  }
  return compactHistory(transcript);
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
      ...(previousId && { threadId: previousId, excludeTurns: !launch.captureHistory }),
      ...(!previousId && launch.preview && { ephemeral: true }),
      cwd: launch.cwd,
      ...approval,
    }));
    const thread = record(response.thread);
    const id = thread.id;
    if (typeof id !== "string" || !id) throw new Error("Codex thread ID was missing");
    const controls: AgentControls = { options: [], image: true, resume: true, commands: [] };
    let selectedModel = typeof response.model === "string" ? response.model : undefined;
    let selectedEffort = typeof response.reasoningEffort === "string" ? response.reasoningEffort : undefined;
    let models: Record<string, unknown>[] = [];
    let loadedSkills = false;
    const skills = new Map<string, string>();
    let activeTurn: string | undefined;
    let interrupted = false;
    function updateOptions() {
      const chosen = models.find((row) => row.model === selectedModel || row.id === selectedModel);
      controls.options = [{
        id: "model", label: "模型", current: selectedModel,
        choices: models.flatMap((row) => typeof row.model === "string"
          ? [{ id: row.model, label: String(row.displayName ?? row.model) }] : []),
      }, effortOption(chosen, selectedEffort)].filter((option): option is AgentOption => Boolean(option?.choices.length));
    }
    async function loadModels() {
      if (!models.length) {
        const result = record(await rpc.request("model/list", { limit: 100 }, 3500));
        models = Array.isArray(result.data) ? result.data.map(record) : [];
        updateOptions();
      }
    }
    async function executionControls() {
      await loadModels();
      return {
        ...structuredClone(controls),
        modelEfforts: models.flatMap((row) => typeof row.model === "string"
          ? [{ model: row.model, effort: effortOption(row) }] : []),
      };
    }
    async function refreshControls() {
        await Promise.all([
          loadModels().catch(() => {}),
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
    return {
      id,
      ...(launch.captureHistory && previousId && { history: threadHistory(thread) }),
      get closed() { return rpc.closed; },
      controls: () => structuredClone(controls),
      refreshControls,
      executionControls,
      async setOption(option, value) {
        if (!controls.options.find((row) => row.id === option)?.choices.some((choice) => choice.id === value)) {
          throw new Error("Agent 不支持该选项");
        }
        if (option === "model") {
          selectedModel = value;
          selectedEffort = undefined;
        } else selectedEffort = value;
        updateOptions();
        return structuredClone(controls);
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
            const kind = item.type === "reasoning" ? "thought" : item.type === "plan" ? "plan" : "tool";
            if (item.type !== "agentMessage" && item.type !== "userMessage" && typeof item.id === "string") {
              const summary = Array.isArray(item.summary) ? item.summary.join("\n") : undefined;
              hooks.timeline?.({
                id: item.id, kind, title: String(item.command ?? item.tool ?? item.type ?? "工具"),
                status: String(item.status ?? (method === "item/completed" ? "completed" : "running")),
                text: String(item.aggregatedOutput ?? item.text ?? summary ?? "").slice(0, 50_000),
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
          if (method === "item/tool/requestUserInput" && Array.isArray(params.questions) && hooks.question) {
            const answers: Record<string, { answers: string[] }> = {};
            for (const question of params.questions.map(record)) {
              const options = Array.isArray(question.options) ? question.options.map(record).flatMap((option) =>
                typeof option.label === "string" ? [{ id: option.label, label: option.label }] : []) : [];
              const answer = await hooks.question(String(question.question ?? question.header ?? "Codex 提问"), options,
                options.length === 0 || question.isOther === true);
              answers[String(question.id)] = { answers: [answer] };
            }
            return { answers };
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
          }));
          const startedId = record(result.turn).id;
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
