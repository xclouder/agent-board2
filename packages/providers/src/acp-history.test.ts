import { expect, test } from "vitest";
import { acceptedChatPlan } from "@agentboard2/protocol";
import { AcpHistory } from "./acp-history.js";
import { AcpTurnUpdates } from "./acp-items.js";

const text = (value: string) => ({ type: "text", text: value });
const user = (value: string, messageId?: string) => ({ sessionUpdate: "user_message_chunk", messageId, content: text(value) });
const reply = (value: string, messageId?: string) => ({ sessionUpdate: "agent_message_chunk", messageId, content: text(value) });
const command = { sessionUpdate: "tool_call", toolCallId: "command", kind: "execute", status: "in_progress",
  title: "Run a check", rawInput: { command: "git diff --stat" } };
const completed = { sessionUpdate: "tool_call_update", toolCallId: "command", status: "completed",
  rawOutput: { stdout: "2 files changed", stderr: "", exitCode: 0 } };

test("ACP preserves streaming reply parts and sparse command updates", () => {
  const turn = new AcpTurnUpdates();
  turn.observe(reply("Checking "));
  turn.observe(reply("the changes."));
  turn.observe(command);
  expect(turn.observe(completed)).toMatchObject({
    timeline: { toolType: "command", title: "git diff --stat", status: "completed", exitCode: 0, text: "2 files changed\n" },
  });
  turn.observe(reply("Review "));
  turn.observe(reply("complete."));
  expect(turn.parts()).toEqual(["Checking the changes.", "Review complete."]);
});

test("ACP retains the original shell text through sparse updates only for command-only inputs", () => {
  const turn = new AcpTurnUpdates();
  const shell = "Write-Output 'first line'  \nWrite-Output 'second line'";
  turn.observe({ ...command, rawInput: { command: shell } });
  expect(turn.observe({ ...completed, title: "Finished shell" })).toMatchObject({
    timeline: { title: shell, plainCommand: true, status: "completed" },
  });
  expect(turn.observe({ ...completed, rawInput: { cmd: shell, cwd: "workspace" } })).toMatchObject({
    timeline: { title: shell, plainCommand: undefined },
  });
});

test("ACP replay keeps distinct turns, image chunks, timelines, plans, and original times", () => {
  const replay = new AcpHistory();
  const start = 1_786_050_160_000;
  const frames = [
    user("Update the ", "user-1"), user("greeting.", "user-1"),
    { sessionUpdate: "user_message_chunk", messageId: "user-1", content: { type: "image", data: "dGVzdA==", mimeType: "image/png" } },
    reply("Checking the current file."),
    { sessionUpdate: "plan", entries: [{ content: "Update greeting", status: "completed" }] },
    command, completed,
    { sessionUpdate: "tool_call", toolCallId: "edit", kind: "edit", content: [{ type: "diff", path: "greeting.ts", oldText: "before", newText: "after" }] },
    { sessionUpdate: "tool_call_update", toolCallId: "edit", status: "completed" },
    reply("Updated the greeting."),
    user("Check the flag.", "user-2"), reply("The flag is set."),
  ];
  frames.forEach((frame, index) => replay.observe({ _meta: { agentTimestampMs: start + index * 1000 } }, frame));
  const rows = replay.messages();
  expect(rows.map(({ text, timeline }) => timeline?.id ?? text)).toEqual([
    "Update the greeting.", "Checking the current file.", "plan:update:1", "tool:command", "tool:edit", "Updated the greeting.",
    "Check the flag.", "The flag is set.",
  ]);
  expect(rows[0].attachments?.[0]).toMatchObject({ kind: "image", data: "dGVzdA==" });
  expect(rows[3].timeline).toMatchObject({ toolType: "command", exitCode: 0 });
  expect(rows[4].timeline?.fileChanges?.files[0].patch).toContain("+after");
  expect(rows[5].at).toBe(new Date(start + 9000).toISOString());
  expect(rows[5].historyTurnGroup).toBe(rows[0].historyTurnGroup);
  expect(rows[6].historyTurnGroup).not.toBe(rows[5].historyTurnGroup);
  expect(rows[0].nativeTurnId).toBeUndefined();
});

test("ACP keeps images and text grouped within a tagged prompt", () => {
  const replay = new AcpHistory();
  const feed = (frame: Record<string, unknown>) => replay.observe({ _meta: { promptId: "turn-1" } }, frame);
  feed(user("main", "u1"));
  feed({ ...user("hidden"), _meta: { hideFromScrollback: true, interjection: true } });
  feed(reply("first"));
  feed({ ...user("next", "u2"), _meta: { interjection: true } });
  feed(reply("second"));
  expect(replay.messages().map(({ text }) => text)).toEqual(["main", "first", "next", "second"]);
  expect(new Set(replay.messages().map(({ historyTurnGroup }) => historyTurnGroup)).size).toBe(1);
});

test("ACP binds indexed prompts to native turn IDs announced on later replay events", () => {
  const replay = new AcpHistory();
  replay.observe({}, { ...user("Read a note."), _meta: { promptIndex: 0 } });
  replay.observe({ _meta: { promptId: "prompt:loaded:3" } }, reply("Here is the note."));
  replay.observe({}, { sessionUpdate: "turn_completed", prompt_id: "prompt:loaded:3" });
  replay.observe({}, { ...user("Read the next note."), _meta: { promptIndex: 1 } });
  replay.observe({ _meta: { promptId: "prompt:loaded:4" } }, reply("Here is the next note."));
  expect(replay.messages().map(({ historyTurnGroup }) => historyTurnGroup)).toEqual([
    "acp-history:1", "acp-history:1", "acp-history:2", "acp-history:2",
  ]);
});

test("ACP retains a replayed cancellation without attaching it to the next user turn", () => {
  const replay = new AcpHistory();
  replay.observe({ _meta: { agentTimestampMs: 1000 } }, user("Run", "u1"));
  replay.observe({ _meta: { agentTimestampMs: 2000 } }, reply("Partial"));
  replay.observe({ _meta: { agentTimestampMs: 4000 } }, { sessionUpdate: "turn_completed", stop_reason: "cancelled" });
  replay.observe({}, user("Retry", "u2"));
  expect(replay.messages()[1]).toMatchObject({ text: "Partial", turnEnd: {
    state: "interrupted", startedAt: new Date(1000).toISOString(), endedAt: new Date(4000).toISOString(),
  } });
  expect(replay.messages()[2].turnEnd).toBeUndefined();
});

test("ACP recognizes the command and patch fields emitted by built-in providers", () => {
  const turn = new AcpTurnUpdates();
  turn.observe({ ...command, rawInput: { CommandLine: "git status" } });
  expect(turn.observe({ ...completed, rawOutput: { combined_output: "working tree clean", exit_code: 0 } })).toMatchObject({
    timeline: { title: "git status", text: "working tree clean", exitCode: 0 },
  });
  turn.observe({ ...command, toolCallId: "bash", _meta: { "codebuddy.ai/toolName": "Bash" } });
  expect(turn.observe({ ...completed, toolCallId: "bash", rawOutput: { text: "Stdout: none\nStderr: test failed" },
    _meta: { "codebuddy.ai/rawResponse": { exitCode: 1 } } })).toMatchObject({
    timeline: { status: "failed", exitCode: 1 },
  });
  expect(turn.observe({ sessionUpdate: "tool_call", toolCallId: "add", kind: "edit", status: "completed",
    content: [{ type: "diff", path: "new.ts", oldText: "-- /dev/null", newText: "++ b/new.ts\nexport {};\n" }] })).toMatchObject({
    timeline: { fileChanges: { files: [{ kind: "added", path: "new.ts", patch: expect.stringContaining("+export {};") }] } },
  });
});

test("retains tool classification and targets when ACP completes a call with a sparse update", () => {
  const turn = new AcpTurnUpdates();
  turn.observe({ sessionUpdate: "tool_call", toolCallId: "search", kind: "search", status: "in_progress",
    title: "Search", rawInput: { query: "matcher" }, locations: [{ path: "src" }] });
  expect(turn.observe({ sessionUpdate: "tool_call_update", toolCallId: "search", kind: "search", status: "completed" }))
    .toMatchObject({ timeline: { status: "completed", toolActivity: { kind: "search", query: "matcher", path: "src" } } });
});

test("ACP replay preserves plan revisions, explicit clears and accepted TodoWrite calls", () => {
  const history = new AcpHistory();
  const feed = (frame: Record<string, unknown>) => history.observe({ _meta: { promptId: "same-turn" } }, frame);
  feed(user("Review the parser."));
  for (const status of ["in_progress", "completed", "completed"]) {
    feed({ sessionUpdate: "plan", entries: [{ content: "Read the parser", status }] });
  }
  feed({ sessionUpdate: "plan", entries: [{ invalid: true }] });
  feed({ sessionUpdate: "plan", entries: [] });
  feed({ sessionUpdate: "tool_call", toolCallId: "todo", title: "TodoWrite",
    rawInput: { todos: [{ content: "Compare diagnostics", activeForm: "Comparing diagnostics", status: "in_progress" }] } });
  feed({ sessionUpdate: "tool_call_update", toolCallId: "todo", status: "completed", rawOutput: { isError: true } });
  feed({ sessionUpdate: "tool_call", toolCallId: "proposed-clear", title: "TodoWrite", rawInput: { todos: [] } });
  feed({ sessionUpdate: "tool_call_update", toolCallId: "proposed-clear", status: "denied" });
  const plans = history.messages().flatMap(({ timeline }) => timeline?.plan ? [timeline] : []);
  expect(plans.map(({ id, plan }) => [id, plan?.steps.map(({ state }) => state)])).toEqual([
    ["plan:update:1", ["running"]], ["plan:update:2", ["completed"]], ["plan:update:3", ["completed"]],
    ["plan:update:4", []], ["tool:todo", ["running"]], ["tool:proposed-clear", []],
  ]);
  expect(plans[4].plan?.steps[0].activeText).toBe("Comparing diagnostics");
  const failure = { id: "failed", role: "system" as const, at: new Date(0).toISOString(), text: "", timeline: plans[4] };
  expect(acceptedChatPlan(failure)).toBeUndefined();
  const clear = plans[5];
  expect(acceptedChatPlan({ ...failure, timeline: clear })).toBeUndefined();
  expect(acceptedChatPlan({ ...failure, timeline: { ...clear, status: "completed" } })?.steps).toEqual([]);
});
