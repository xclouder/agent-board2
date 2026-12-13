import { createInterface } from "node:readline";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const provider = process.argv[2];
const codex = provider === "codex";
const wire = codex ? {} : { jsonrpc: "2.0" };
let sessionId;
let turnId;
let turn;
let permission;

if (process.argv.includes("--login")) {
  console.log("https://accounts.google.com/o/oauth2/v2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=fixture");
  const answer = await new Promise((resolve) => createInterface({ input: process.stdin }).once("line", resolve));
  process.exit(answer === "fixture-login-code" ? 0 : 1);
}

function send(payload) { console.log(JSON.stringify({ ...wire, ...payload })); }
function respond(id, result) { send({ id, result }); }
function notify(method, params) { send({ method, params }); }
function sessionPath(id) { return join(process.cwd(), `.agentboard-fixture-${id}`); }

function reply(prompt) {
  if (provider === "codebuddy" && prompt.startsWith("Refusal fixture")) {
    respond(turn, { stopReason: "refusal", _meta: { "codebuddy.ai/errorMessage": "Fixture provider refused the request" } });
    return;
  }
  const marker = prompt.match(/\[\[AGENTBOARD2_SUBMIT:[a-f0-9]+\]\]/u)?.[0];
  const summary = `fixture session ${sessionId}: ${prompt.split("\n")[0]}`;
  const restored = readFileSync(sessionPath(sessionId), "utf8") === "resumed";
  const result = provider === "antigravity" && prompt.startsWith("Verification fixture")
    ? "\n⚠ Verification Required\n"
    : summary + (restored ? " [restored]" : "") + (prompt.startsWith("Submit") ? `\n${marker}` : "");
  const middle = Math.floor(result.length / 2);
  const chunks = [result.slice(0, middle), result.slice(middle)];
  if (codex) {
    for (const delta of chunks) notify("item/agentMessage/delta", { threadId: sessionId, turnId, itemId: "message", delta });
    notify("item/completed", { threadId: sessionId, turnId, item: { id: "message", type: "agentMessage", text: result } });
    notify("turn/completed", { threadId: sessionId, turn: { id: turnId, status: "completed" } });
  } else {
    for (const text of chunks) notify("session/update", {
      sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    });
    respond(turn, { stopReason: "end_turn" });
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
  try { return JSON.parse(readFileSync(join(process.cwd(), ".agentboard-native-history.json"), "utf8")); }
  catch { return []; }
}

function nativeTurns(id) {
  const row = nativeRows().find((candidate) => candidate.id === id);
  return row ? [{ items: [
    { type: "userMessage", content: [{ type: "text", text: row.prompt }] },
    { type: "agentMessage", text: row.reply },
  ] }] : [];
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params, result } = JSON.parse(line);
  switch (method) {
    case "initialize":
      respond(id, codex ? {} : {
        protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
        ...(provider === "pi" && { agentInfo: { name: "pi-acp", version: "0.0.35" } }),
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
    case "thread/list":
      respond(id, { data: nativeRows() });
      break;
    case "session/list":
      respond(id, { sessions: nativeRows().map((row) => ({
        sessionId: row.id, title: row.name, cwd: row.cwd, updatedAt: new Date(row.updatedAt * 1000).toISOString(),
      })) });
      break;
    case "model/list":
      respond(id, { data: [
        { model: "fixture-model", displayName: "Fixture model", supportedReasoningEfforts: [{ reasoningEffort: "high" }] },
        { model: "fixture-fast", displayName: "Fixture fast", supportedReasoningEfforts: [{ reasoningEffort: "low" }] },
      ] });
      break;
    case "skills/list":
      respond(id, { data: [{ cwd: process.cwd(), skills: [{ name: "fixture-skill", path: join(process.cwd(), "SKILL.md") }] }] });
      break;
    case "turn/interrupt":
      respond(id, {});
      notify("turn/completed", { threadId: sessionId, turn: { id: turnId, status: "interrupted" } });
      break;
    case "thread/start":
      if (params.ephemeral) sessionId = randomUUID();
      else create();
      respond(id, { thread: { id: sessionId } });
      break;
    case "thread/resume":
      resume(params.threadId);
      writeFileSync(join(process.cwd(), ".agentboard-fixture-codex-resume.json"), JSON.stringify(params));
      respond(id, { thread: { id: sessionId, turns: params.excludeTurns ? [] : nativeTurns(sessionId) } });
      break;
    case "session/new": create(); respond(id, { sessionId }); break;
    case "session/load":
      resume(params.sessionId);
      for (const event of nativeTurns(sessionId).flatMap((turn) => turn.items)) {
        const user = event.type === "userMessage";
        notify("session/update", { sessionId, update: {
          sessionUpdate: user ? "user_message_chunk" : "agent_message_chunk",
          content: { type: "text", text: user ? event.content[0].text : event.text },
        } });
      }
      respond(id, provider === "pi" ? {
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
      const prompt = (params.input ?? params.prompt)[0].text;
      if (codex && prompt.startsWith("Submit a configured task")) {
        writeFileSync(join(process.cwd(), ".agentboard-task-options.json"),
          JSON.stringify({ model: params.model, effort: params.effort }));
      }
      if (codex) respond(id, { turn: { id: turnId } });
      if (prompt.startsWith("Wait forever")) break;
      if (prompt.startsWith("Permission")) {
        permission = prompt;
        if (codex) send({ id: "permission", method: "item/commandExecution/requestApproval", params: { command: "fixture command" } });
        else send({ id: "permission", method: "session/request_permission", params: {
          sessionId, toolCall: { title: "fixture command" }, options: [{ optionId: "accept", name: "Allow" }],
        } });
      } else {
        setTimeout(() => reply(prompt), 80);
      }
      break;
    }
    default:
      if (id === "permission" && (result?.decision === "accept" || result?.outcome?.optionId === "accept")) reply(permission);
  }
});
