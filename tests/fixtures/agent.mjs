import { createInterface } from "node:readline";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

let roleSkills = [];
const provider = process.argv[2];
const codex = provider === "codex";
const wire = codex ? {} : { jsonrpc: "2.0" };
let sessionId;
let turnId;
let teamToolNames = [];
let turn;
let steeringPrompt;
let permission;
let goal = null;
const agyCatalog = provider === "antigravity" && process.env.FIXTURE_AGY_MODELS === "1";
let agyModel = "gemini-4-carbon";
let agyLevel = "low";
function agyOptions() {
  const levels = agyModel === "gemini-4-neon" ? ["low", "medium", "high", "xhigh"] : ["low", "high"];
  const choices = values => values.map(value => ({ value, name: value }));
  return { configOptions: [
    { id: "model", category: "model", name: "Model", type: "select", currentValue: agyModel,
      options: choices(["gemini-4-carbon", "gemini-4-neon", "native", "native-high"]) },
    { id: "thought_level", name: "Thinking", type: "select", currentValue: agyLevel, options: choices(levels) },
  ] };
}
if (agyCatalog && process.argv.at(-1) === "models") {
  const counterFile = process.env.FIXTURE_AGY_MODELS_COUNTER;
  let count = 1;
  if (counterFile) {
    try { count = Number(readFileSync(counterFile, "utf8")) + 1; } catch { count = 1; }
    writeFileSync(counterFile, String(count));
  }
  if (process.env.FIXTURE_AGY_MODELS_FAIL_ONCE === "1" && count === 1) {
    console.error("transient model probe error");
    process.exit(1);
  }
  if (counterFile) {
    console.log(`gemini-4-neon-v${count}\tGemini 4 Neon v${count}`);
    process.exit(0);
  }
  console.log("gemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-xhigh\tGemini 4 Neon (XHigh)");
  process.exit(0);
}
let cursorModel = "cursor-default";
const cursorModels = [{ value: "cursor-default", name: "Cursor Default" }, { value: "cursor-fast", name: "Cursor Fast" }];
if (process.env.FIXTURE_CURSOR_VARIANTS) {
  cursorModel = "gemini-4-carbon[context=300k,reasoning_effort=medium]";
  for (const value of [cursorModel, "gemini-4-neon[context=300k,reasoning_effort=high]", "multi[a=1]", "multi[a=2]"]) {
    cursorModels.push({ value, name: value.split("[")[0] });
  }
}
function cursorOptions() {
  return provider === "cursor" ? { configOptions: [{
    id: "cursor-model", category: "model", name: "Model", type: "select", currentValue: cursorModel, options: cursorModels,
  }] } : {};
}

if (process.argv.includes("--login")) {
  console.log("https://accounts.google.com/o/oauth2/v2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=fixture");
  const answer = await new Promise((resolve) => createInterface({ input: process.stdin }).once("line", resolve));
  process.exit(answer === "fixture-login-code" ? 0 : 1);
}

function send(payload) { console.log(JSON.stringify({ ...wire, ...payload })); }
function respond(id, result) { send({ id, result }); }
function notify(method, params) { send({ method, params }); }
function dashboard(tool, surfaceId, percent, server = "agentboard2_ui") {
  const args = tool === "close_ui" ? { surfaceId } : { surfaceId, title: "Build monitor", components: [
    { component: "Progress", label: "Build progress", percent },
    { component: "Table", columns: ["Module", "Time"], rows: [["Engine", "12"], ["App", "3"]] },
    JSON.parse(readFileSync(new URL("./flow-chart.json", import.meta.url), "utf8")),
    JSON.parse(readFileSync(new URL("./render-architecture.json", import.meta.url), "utf8")),
    { component: "SequenceDiagram", label: "消息发送流程", participants: ["手机端", "Relay", "主机"], messages: [
      { from: "手机端", to: "Relay", label: "发送消息" },
      { from: "Relay", to: "主机", label: "转发加密请求" },
      { from: "主机", to: "主机", label: "处理任务" },
      { from: "主机", to: "Relay", label: "返回回执", kind: "response" },
      { from: "Relay", to: "手机端", label: "确认送达", kind: "response" },
      { from: "主机", to: "手机端", label: "同步执行状态", kind: "response" },
    ] },
    { component: "BarChart", label: "Frame time", unit: "ms", points: [{ label: "GPU", value: 12 }] },
    { component: "PieChart", label: "Modules", points: [{ label: "Core", value: 3 }, { label: "App", value: 2 }] },
    { component: "DonutChart", label: "Cache", points: [{ label: "Hits", value: 9 }, { label: "Misses", value: 1 }] },
    { component: "LineChart", label: "Delta", unit: "ms", points: [{ label: "Mon", value: -2 }, { label: "Tue", value: 4 }, { label: "Wed", value: 3 }] },
    { component: "Diff", label: "Preview changes", patch: "-old\n+new" },
  ] };
  notify("item/completed", { threadId: sessionId, turnId, item: { type: "mcpToolCall", id: randomUUID(),
    server, tool, status: "completed", arguments: args, result: { content: [] } } });
}
function sessionPath(id) { return join(process.cwd(), `.agentboard-fixture-${id}`); }
function readTurns(id) {
  try { return JSON.parse(readFileSync(sessionPath(id) + ".turns", "utf8")); }
  catch { return []; }
}
function saveTurns(id, state) {
  writeFileSync(sessionPath(id) + ".turns", JSON.stringify(state));
}

function reply(prompt) {
  if (provider === "codebuddy" && prompt.startsWith("Refusal fixture")) {
    respond(turn, { stopReason: "refusal", _meta: { "codebuddy.ai/errorMessage": "Fixture provider refused the request" } });
    return;
  }
  const marker = prompt.match(/\[\[AGENTBOARD2_SUBMIT:[a-f0-9]+\]\]/u)?.[0];
  const summary = `fixture session ${sessionId}: ${prompt.split("\n")[0]}`;
  const restored = readFileSync(sessionPath(sessionId), "utf8") === "resumed";
  const quality = prompt.startsWith("团队目标：Quality") && prompt.includes("交付类型 ");
  const reject = quality && prompt.includes("交付类型 review") && !prompt.includes("上一轮交接");
  const workflow = prompt.startsWith("团队目标：Submit cross") && prompt.includes("交付类型 ");
  const review = workflow && prompt.includes("交付类型 review");
  const again = review && prompt.includes("上一轮交接");
  const canvas = prompt.includes("团队目标：Submit canvas") && prompt.includes("[HANDOFF:");
  const canvasReply = prompt.includes("你的职责：Dev")
    ? prompt.includes("缺少测试")?"已补充测试":"已修改"
    : !prompt.includes("本次 MR：https://example.org/team/merge_requests/10")?"缺少 MR"
    : prompt.includes("已补充测试")?"评审已通过，已验证修改\n[HANDOFF:3]":"缺少测试\n[HANDOFF:2]";
  const result = canvas ? canvasReply + "\n" + marker : workflow ? "[TEAM_RESULT] " + JSON.stringify({
    verdict: "pass", checks: [{ pass: true, evidence: "verified" }], paths: [], commands: ["npm test"],
    version: prompt.startsWith("团队目标：Submit cross remote") ? JSON.parse(readFileSync(".fixture-version","utf8")) : undefined,
    findings: review ? [
      ...(!again || prompt.startsWith("团队目标：Submit cross repeat") ? [{id:"R1",severity:"P1",description:"blocking bug"}] : []),
      {id:"R2",severity:"P2",description:"minor suggestion"},
    ] : [],
    resolved: again && !prompt.startsWith("团队目标：Submit cross repeat") ? ["R1"] : [],
  }) + "\n" + marker : quality ? "[TEAM_RESULT] " + JSON.stringify({
    verdict: reject ? "needs_revision" : "pass", checks: [{ pass: true, evidence: "verified" }],
    paths: [], commands: ["npm test"], findings: reject ? ["missing test"] : [],
  }) + "\n" + marker : prompt.startsWith("团队目标：Mailbox") && prompt.includes("你是成员 1。")
    ? "[TEAM_WAIT]"
    : prompt.startsWith("团队目标：Mailbox") && prompt.includes("你是成员 2。")
    ? `[TEAM_TO:1] test note\n${marker}`
    : prompt.startsWith("来自成员 2 的留言") ? `received\n${marker}`
    : provider === "antigravity" && prompt.startsWith("Verification fixture")
    ? "\n⚠ Verification Required\n"
    : summary + (restored ? " [restored]" : "") + ((/^(Submit|团队目标：Submit)/u.test(prompt) || prompt.includes("\nRole submission")) ? `\n${marker}` : "");
  const middle = Math.floor(result.length / 2);
  const chunks = [result.slice(0, middle), result.slice(middle)];
  if (codex) {
    if (prompt.startsWith("Metered")) {
      const n = prompt.includes("second") ? 2 : 1;
      const last = { totalTokens: 1234, inputTokens: 1100, outputTokens: 134, cachedInputTokens: 600 };
      const total = Object.fromEntries(Object.entries(last).map(([k, v]) => [k, v * n]));
      for (let i = 0; i < 2; i++) notify("thread/tokenUsage/updated", { threadId: sessionId, turnId,
        tokenUsage: { total, last, modelContextWindow: 128000 } });
    }
    if (prompt.startsWith("团队目标：")) {
      notify("thread/tokenUsage/updated", { threadId: sessionId, turnId,
        tokenUsage: { total: { totalTokens: 1200, inputTokens: 1000, outputTokens: 200, cachedInputTokens: 800 } } });
    }
    for (const delta of chunks) notify("item/agentMessage/delta", { threadId: sessionId, turnId, itemId: "message", delta });
    notify("item/completed", { threadId: sessionId, turnId, item: { id: "message", type: "agentMessage", text: result } });
    notify("turn/completed", { threadId: sessionId, turn: { id: turnId, status: "completed" } });
  } else {
    for (const text of chunks) notify("session/update", {
      sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    });
    respond(turn, { stopReason: "end_turn", usage: prompt.startsWith("Metered")
      ? { inputTokens: 200, outputTokens: 40, cachedReadTokens: 100 } : undefined });
  }
}

function create() {
  sessionId = randomUUID();
  writeFileSync(sessionPath(sessionId), "created");
}

function resume(id) {
  sessionId = id;
  readFileSync(sessionPath(id));
  writeFileSync(sessionPath(id), "resumed");
}

function nativeRows() {
  if (process.env.FIXTURE_NO_NATIVE_HISTORY === "1") return [];
  try { return JSON.parse(readFileSync(join(process.cwd(), ".agentboard-native-history.json"), "utf8")); }
  catch { return []; }
}

function nativePage(cursor) {
  const rows = nativeRows();
  if (process.env.FIXTURE_HISTORY_PAGINATION !== "1") return { rows };
  const start = Number(cursor ?? 0);
  const end = start + 50;
  return { rows: rows.slice(start, end), nextCursor: end < rows.length ? String(end) : undefined };
}

function nativeTurns(id) {
  const row = nativeRows().find((candidate) => candidate.id === id);
  if (Array.isArray(row?.turns)) return row.turns;
  return row ? [{ items: [
    { type: "userMessage", content: [{ type: "text", text: row.prompt }] },
    { type: "agentMessage", text: row.reply },
  ] }] : [];
}

if (provider === "cursor" && process.argv.includes("--print")) {
  const args = process.argv.slice(3);
  const id = args.find((arg) => arg.startsWith("--resume=")).slice("--resume=".length);
  process.stdin.setEncoding("utf8");
  let prompt = "";
  for await (const input of process.stdin) prompt += input;
  writeFileSync(join(process.cwd(), ".agentboard-cursor-legacy-input"), JSON.stringify({ id, prompt, args }));
  resume(id);
  const session_id = prompt === "Fixture mismatched identity" ? randomUUID() : id;
  const first = "Continued in original Cursor CLI session";
  const last = ": " + prompt;
  const emit = (event) => console.log(JSON.stringify({ session_id, ...event }));
  emit({ type: "system", subtype: "init", cwd: process.cwd() });
  emit({ type: "assistant", timestamp_ms: Date.now(), message: { content: [{ type: "text", text: first }] } });
  emit({ type: "assistant", timestamp_ms: Date.now(), model_call_id: "call-buffered", message: { content: [{ type: "text", text: first }] } });
  emit({ type: "tool_call", subtype: "completed", call_id: "read-fixture", model_call_id: "call-buffered",
    tool_call: { readToolCall: { args: { path: "example.md" }, result: {} } } });
  const pause = prompt === "Fixture wait until cancelled" ? 60_000 : Number(process.env.FIXTURE_CURSOR_STREAM_PAUSE_MS) || 600;
  await new Promise((resolve) => setTimeout(resolve, pause));
  emit({ type: "assistant", timestamp_ms: Date.now(), message: { content: [{ type: "text", text: last }] } });
  emit({ type: "assistant", message: { content: [{ type: "text", text: first + last }] } });
  emit({ type: "result", subtype: "success", result: first + last });
  await new Promise((resolve) => process.stdout.write("", resolve));
  process.exit(0);
}
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params, result } = JSON.parse(line);
  switch (method) {
    case "initialize":
      respond(id, codex ? {} : {
        ...(provider === "pi" && { agentInfo: { name: "pi-acp", version: "0.0.35" } }),
        protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, ...(process.env.FIXTURE_MODEL_CATALOG === "1" && { delete: {} }) } },
        authMethods: ["oauth-personal", "oauth-business", "gemini-api-key", "agent-platform"].map((method) => ({ id: method })),
      });
      break;
    case "authenticate":
      writeFileSync(join(process.cwd(), ".agentboard-acp-auth.json"), JSON.stringify({
        method: params.methodId, testKey: process.env.GEMINI_API_KEY === "fixture-api-key",
        inheritedSelector: Boolean(process.env.AGY_ADC_AUTH),
        project: process.env.GOOGLE_CLOUD_PROJECT, location: process.env.GOOGLE_CLOUD_LOCATION,
      }));
      respond(id, {});
      break;
    case "thread/list": {
      const { rows, nextCursor } = nativePage(params.cursor);
      respond(id, { data: rows, nextCursor });
      break;
    }
    case "session/list": {
      const { rows, nextCursor } = nativePage(params.cursor);
      respond(id, { nextCursor, sessions: rows.map((row) => ({
        sessionId: row.id, title: row.name, cwd: row.cwd, updatedAt: new Date(row.updatedAt * 1000).toISOString(),
      })) });
      break;
    }
    case "thread/goal/get":
      respond(id, { goal });
      break;
    case "thread/goal/set":
      goal = { objective: params.objective ?? goal?.objective, status: params.status };
      respond(id, { goal });
      break;
    case "thread/goal/clear":
      goal = null;
      respond(id, {});
      break;
    case "thread/read": {
      const listed = nativeRows().find(({ id }) => id === params.threadId);
      respond(id, { thread: { id: params.threadId, cwd: listed?.cwd ?? process.cwd(),
        path: listed?.path, updatedAt: listed?.updatedAt, turns: nativeTurns(params.threadId) } });
      break;
    }
    case "thread/fork": {
      const idForFork = randomUUID();
      writeFileSync(sessionPath(idForFork), "created");
      const source = readTurns(params.threadId);
      const cut = params.lastTurnId ? source.indexOf(params.lastTurnId) + 1 : source.length;
      saveTurns(idForFork, source.slice(0, cut));
      respond(id, { thread: { id: idForFork, historyMode: "paginated" } });
      break;
    }
    case "thread/turns/list": {
      const history = params.itemsView === "full" ? nativeTurns(params.threadId) : [];
      const turns = history.length
        ? history.map((turn, index) => ({ ...turn, id: turn.id ?? `native-turn-${index}` }))
        : readTurns(params.threadId).map((id) => ({ id }));
      if (params.sortDirection !== "asc") turns.reverse();
      const start = Number(params.cursor ?? 0);
      const end = start + (params.limit ?? turns.length);
      respond(id, { data: turns.slice(start, end), ...(end < turns.length && { nextCursor: String(end) }) });
      break;
    }
    case "thread/revert": {
      const source = readTurns(params.threadId);
      saveTurns(params.threadId, source.slice(0, source.indexOf(params.beforeTurnId)));
      respond(id, { thread: { id: params.threadId } });
      break;
    }
    case "turn/steer":
      respond(id, { turnId: params.expectedTurnId });
      break;
    case "account/rateLimits/read":
      respond(id, { rateLimits: { planType: "pro", primary: { windowDurationMins: 300, usedPercent: 17 },
        secondary: { windowDurationMins: 10080, usedPercent: 85, resetsAt: 2000000000 } } });
      break;
    case "model/list": {
      const catalog = { data: [{ model: "fixture-model", displayName: "Fixture model", isDefault: true,
        supportedReasoningEfforts: [{ reasoningEffort: "high" }] },
      { model: "fixture-alternate", displayName: "Fixture alternate", serviceTiers: [{ id: "priority" }], supportedReasoningEfforts: [{ reasoningEffort: "low" }] }] };
      if (process.env.FIXTURE_TASK_EFFORTS === "1") {
        catalog.data[0].supportedReasoningEfforts = ["low", "medium", "high"].map(reasoningEffort => ({ reasoningEffort }));
        catalog.data[0].defaultReasoningEffort = "medium";
      }
      if (process.env.FIXTURE_PERSISTENT === "1") catalog.data[1].supportedReasoningEfforts.push({ reasoningEffort: "persistent" });
      if (process.env.FIXTURE_LAZY_CODEX_ROLLOUT === "1") {
        writeFileSync(join(process.cwd(), ".agentboard-fixture-model-query"), sessionId ?? "");
        setTimeout(() => respond(id, catalog), 750);
      } else respond(id, catalog);
      break;
    }
    case "skills/extraRoots/set":
      roleSkills = params.extraRoots.map(root => {
        const path = join(root,"SKILL.md");
        return {path,name:readFileSync(path,"utf8").match(/^name: (.+)$/m)[1],enabled:true};
      });
      respond(id,{});
      break;
    case "skills/list":
      respond(id, { data: [{ cwd: process.cwd(), skills: [...roleSkills, { name: "fixture-skill", path: join(process.cwd(), "SKILL.md") }] }] });
      break;
    case "turn/interrupt":
      respond(id, {});
      notify("turn/completed", { threadId: sessionId, turn: { id: turnId, status: "interrupted" } });
      break;
    case "thread/start":
      teamToolNames = params.dynamicTools?.map(t => t.name) ?? [];
      if (process.env.FIXTURE_RECORD_PERMISSIONS === "1") {
        writeFileSync(join(process.cwd(), ".agentboard-fixture-permissions.json"), JSON.stringify({
          policy: params.approvalPolicy, sandbox: params.sandbox, reviewer: params.approvalsReviewer,
        }));
      }
      create(); respond(id, { thread: { id: sessionId, historyMode: "paginated" } });
      break;
    case "thread/resume":
      if (process.env.FIXTURE_LAZY_CODEX_ROLLOUT === "1" && !readTurns(params.threadId).length) {
        send({ id, error: { code: -32600, message: `no rollout found for thread id ${params.threadId}` } });
        break;
      }
      if (params.excludeTurns !== true) {
        send({ id, error: { code: -32602, message: "Codex resume must request metadata only" } });
        break;
      }
      resume(params.threadId);
      respond(id, { thread: { id: sessionId, turns: [], historyMode: "paginated" } });
      break;
    case "session/set_config_option":
      if (process.env.FIXTURE_SPEED) {
        writeFileSync(".speed-option", JSON.stringify([params.configId, params.value]));
        respond(id, {});
        break;
      }
      if (agyCatalog) {
        if (params.configId === "model") { agyModel = params.value; agyLevel = "low"; }
        if (params.configId === "thought_level") agyLevel = params.value;
        respond(id, agyOptions());
        break;
      }
      cursorModel = params.value;
      respond(id, cursorOptions());
      break;
    case "cursor/list_available_models":
      respond(id, { models: process.env.FIXTURE_MODEL_CATALOG === "1"
        ? [{ value: "fixture-model", name: "Fixture Cursor model" }] : cursorModels });
      break;
    case "session/new":
      create();
      respond(id, {
        sessionId, ...(agyCatalog ? agyOptions() : cursorOptions()),
        ...(process.env.FIXTURE_MODEL_CATALOG === "1" && { configOptions: [
          { id: "engine", name: "Engine", category: "model", type: "select", currentValue: "fixture-model",
            options: [{ value: "fixture-model", name: "Fixture ACP model" }, { value: "another", name: "Other" }] },
          ...(process.env.FIXTURE_SPEED === "boolean"
            ? [{ id: "fast_mode", type: "boolean", currentValue: false }]
            : process.env.FIXTURE_SPEED === "select"
              ? [{ id: "speed", type: "select", currentValue: "normal", options: [{ value: "normal" }, { value: "fast" }] }]
              : []),
        ] }),
      });
      break;
    case "session/delete":
      if (params.sessionId !== sessionId) process.exit(2);
      respond(id, {});
      break;
    case "session/load":
      if (provider === "cursor" && process.env.FIXTURE_MISSING_CURSOR_SESSION === "1") {
        send({ id, error: { code: -32602, message: "Invalid params", data: { message: `Session "${params.sessionId}" not found` } } });
        break;
      }
      resume(params.sessionId);
      for (const event of process.env.FIXTURE_NO_NATIVE_REPLAY === "1" ? []
        : nativeTurns(sessionId).flatMap((turn) => turn.items).slice(process.env.FIXTURE_NATIVE_REPLAY_TAIL === "1" ? -1 : 0)) {
        const user = event.type === "userMessage";
        notify("session/update", { sessionId, update: {
          sessionUpdate: user ? "user_message_chunk" : "agent_message_chunk",
          content: { type: "text", text: user ? event.content[0].text : event.text },
        } });
      }
      respond(id, agyCatalog ? agyOptions() : provider === "pi" ? {
        configOptions: [{ id: "thought_level", category: "thought_level", type: "select", name: "Thinking",
          currentValue: "low", options: [{ value: "low", name: "Low" }] }],
        modes: { currentModeId: "low", availableModes: [{ id: "low", name: "Low" }] },
      } : {});
      break;
    case "turn/start":
    case "session/prompt": {
      if (codex && params.threadId !== sessionId || !codex && params.sessionId !== sessionId) process.exit(2);
      turn = id;
      turnId = randomUUID();
      if (codex) {
        saveTurns(sessionId, [...readTurns(sessionId), turnId]);
        if (process.env.FIXTURE_TASK_OPTIONS) writeFileSync(".task-options", JSON.stringify(params));
        if (process.env.FIXTURE_LAZY_CODEX_ROLLOUT === "1") {
          writeFileSync(join(process.cwd(), ".agentboard-fixture-turn-model"), params.model ?? "");
        }
      }
      const prompt = (params.input ?? params.prompt)[0].text;
      if (agyCatalog && (prompt === "Start streaming" || steeringPrompt !== undefined)) {
        if (prompt === "Reject steer") {
          send({ id, error: { code: -32602, message: "Steering rejected" } });
          break;
        }
        if (steeringPrompt !== undefined) respond(steeringPrompt, { stopReason: "end_turn" });
        steeringPrompt = id;
        notify("session/update", { sessionId, update: {
          sessionUpdate: "agent_message_chunk", content: { type: "text", text: prompt + "!" },
        } });
        if (prompt === "Finish") {
          steeringPrompt = undefined;
          respond(id, { stopReason: "end_turn" });
        }
        break;
      }
      if (agyCatalog) writeFileSync(".agy-options", JSON.stringify({ model: agyModel, thought_level: agyLevel }));
      if (provider === "cursor") writeFileSync(join(process.cwd(), ".agentboard-cursor-prompt"), JSON.stringify({ prompt, model: cursorModel }));
      if (codex) respond(id, { turn: { id: turnId } });
      if (prompt.startsWith("Wait forever")) break;
      if ((prompt.startsWith("你是项目团队的规划负责人") || prompt.startsWith("你是系统内置流程设计师")) && teamToolNames.includes("agent_teams_create")) {
        if (prompt.startsWith("你是系统内置流程设计师"))
          writeFileSync(".designer-turn",JSON.stringify({model:params.model,effort:params.effort,prompt,teamToolNames}));
        send({ id: "planner", method: "item/tool/call", params: { threadId: sessionId, turnId, callId: "plan-1",
          tool: "agent_teams_create", arguments: { members: [
            { title: "项目检查", instruction: "检查实现", needs: [], write: false, providerId: "codex" },
          ] } } });
        break;
      }
      if (prompt.startsWith("团队目标：Submit summon") && prompt.includes("你是成员 1。") &&
          teamToolNames.includes("agent_teams_discover")) {
        send({ id:"directory",method:"item/tool/call",params:{threadId:sessionId,turnId,callId:"find",
          tool:"agent_teams_discover",arguments:{query:"Trace"}} });
        break;
      }
      if (prompt.startsWith("团队目标：Submit staged") && prompt.includes("你是成员 1。")) {
        writeFileSync(".member-tools", JSON.stringify(teamToolNames));
      }
      if (prompt.startsWith("团队目标：Hold writer") && prompt.includes("你是成员 1。")) break;
      if (process.env.FIXTURE_HOLD_HANDOFF === "1" && prompt.startsWith("请接手此会话")) break;
      if (codex && (prompt.startsWith("Ask UI form") || prompt === "Configure my build" &&
          params.additionalContext?.agentboard2_reply_mode?.value.includes("Prefer an interactive reply"))) {
        dashboard("show_ui", "build", 25);
        dashboard("show_ui", "bad", 101);
        dashboard("show_ui", "wrong", 10, "other");
        dashboard("show_ui", "transient", 0);
        dashboard("close_ui", "transient");
        send({ id: "form", method: "mcpServer/elicitation/request", params: {
          serverName: "agentboard2_ui", mode: "form", message: "Build",
          requestedSchema: { type: "object", required: ["platform", "branch", "cache"], properties: {
            cache: { type: "string", title: "Use cache", description: "agentboard2:checkbox", enum: ["是", "否"] },
            branch: { type: "string", title: "Branch" },
            platform: { type: "string", title: "Platform", enum: ["PC", "Android"] },
          } },
        } });
        break;
      }
      if (codex && prompt.startsWith("Ask several questions")) {
        send({ id: "questions", method: "item/tool/requestUserInput", params: { questions: [
          { id: "choice", question: "Choose one", options: [{ label: "One", description: "First option" }, { label: "Two" }] },
          { id: "text", question: "Explain the choice", options: [] },
        ] } });
        break;
      }
      if (prompt.startsWith("Permission")) {
        permission = prompt;
        if (codex) send({ id: "permission", method: "item/commandExecution/requestApproval", params: { command: "fixture command",
          ...(prompt.startsWith("Permission scoped options") && { availableDecisions: ["acceptForSession", "decline"], reason: "Fixture approval reason" }),
        } });
        else send({ id: "permission", method: "session/request_permission", params: {
          sessionId, toolCall: { title: "fixture command" }, options: [{ optionId: "accept", name: "Allow" }],
        } });
      } else {
        setTimeout(() => reply(prompt), 80);
      }
      break;
    }
    default:
      if (id === "directory" && result?.success && JSON.stringify(result).includes("Trace"))
        send({id:"note",method:"item/tool/call",params:{threadId:sessionId,turnId,callId:"share",
          tool:"agent_teams_context",arguments:{publish:"卡顿发生在场景加载"}}});
      if (id === "note" && result?.success) send({id:"help",method:"item/tool/call",
        params:{threadId:sessionId,turnId,callId:"help",tool:"agent_teams_request_help",
          arguments:{expert:1,purpose:"ask",text:"检查主线程",context:"frame 32"}}});
      if (id === "help") reply(result?.success ? "[TEAM_WAIT]" : "help failed");
      if (id === "planner") reply(result?.success ? "Draft ready" : "Draft failed");
      if (id === "form" && result?.action === "decline") reply("Text only");
      if (id === "form" && result?.action === "accept") {
        dashboard("update_ui", "build", 100);
        reply(JSON.stringify(result.content));
      }
      if (id === "questions" && result?.answers) {
        reply(`${result.answers.choice.answers[0]} / ${result.answers.text.answers[0]}`);
      }
      if (id === "permission" && (result?.decision === "accept" || result?.outcome?.optionId === "accept")) reply(permission);
      if (id === "permission" && result?.decision === "acceptForSession") reply("Allowed for this session");
      if (id === "permission" && result?.decision === "cancel") {
        notify("turn/completed", { threadId: sessionId, turn: { id: turnId, status: "interrupted" } });
      }
  }
});
