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

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params, result } = JSON.parse(line);
  switch (method) {
    case "initialize":
      respond(id, codex ? {} : { protocolVersion: 1, agentCapabilities: { loadSession: true } });
      break;
    case "model/list":
      respond(id, { data: [{ model: "fixture-model", displayName: "Fixture model",
        supportedReasoningEfforts: [{ reasoningEffort: "high" }] }] });
      break;
    case "skills/list":
      respond(id, { data: [{ cwd: process.cwd(), skills: [{ name: "fixture-skill", path: join(process.cwd(), "SKILL.md") }] }] });
      break;
    case "turn/interrupt":
      respond(id, {});
      notify("turn/completed", { threadId: sessionId, turn: { id: turnId, status: "interrupted" } });
      break;
    case "thread/start": create(); respond(id, { thread: { id: sessionId } }); break;
    case "thread/resume": resume(params.threadId); respond(id, { thread: { id: sessionId } }); break;
    case "session/new": create(); respond(id, { sessionId }); break;
    case "session/load": resume(params.sessionId); respond(id, {}); break;
    case "turn/start":
    case "session/prompt": {
      if (codex && params.threadId !== sessionId || !codex && params.sessionId !== sessionId) process.exit(2);
      turn = id;
      turnId = randomUUID();
      const prompt = (params.input ?? params.prompt)[0].text;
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
