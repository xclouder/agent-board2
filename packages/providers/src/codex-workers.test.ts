import { expect, it } from "vitest";
import type { TimelineItem } from "@agentboard2/protocol";
import { CodexWorkers } from "./codex-workers";
import { ProviderRequestResolved } from "./rpc";

it("replays only confirmed child frames, continues publishing after the root response, and interrupts the child's turn", async () => {
  const workers = new CodexWorkers("root");
  const timeline = new Map<string, TimelineItem>();
  const publish = (item: TimelineItem) => { timeline.set(item.id, item); };
  workers.bindTurn("root-turn", publish);
  workers.observe("item/agentMessage/delta", { threadId: "unrelated", turnId: "else", itemId: "one", delta: "must remain private" });
  workers.observe("turn/started", { threadId: "child", turn: { id: "child-turn" } });
  workers.observe("item/agentMessage/delta", { threadId: "child", turnId: "child-turn", itemId: "one", delta: "Starting. " });
  workers.observe("item/completed", { threadId: "root", turnId: "root-turn", item: {
    type: "collabAgentToolCall", tool: "spawnAgent", receiverThreadIds: ["child"], prompt: "Review the notes",
  } });
  workers.observe("item/agentMessage/delta", { threadId: "child", turnId: "child-turn", itemId: "one", delta: "Report ready." });
  expect([...timeline.values()].filter(({ workerId }) => workerId).map(({ text }) => text)).toEqual(["Starting. Report ready."]);
  workers.observe("item/completed", { threadId: "root", turnId: "root-turn", item: {
    type: "collabAgentToolCall", tool: "wait", receiverThreadIds: ["child"], agentsStates: { child: { status: "completed" } },
  } });
  expect(timeline.get("worker:child")?.worker).toMatchObject({ state: "running", canStop: true });
  const interrupts: string[][] = [];
  const interrupt = async (...ids: string[]) => { interrupts.push(ids); };
  await expect(workers.stop("unrelated", interrupt)).rejects.toThrow();
  await workers.stop("child", interrupt);
  await expect(workers.stop("child", interrupt)).rejects.toThrow();
  expect(interrupts).toEqual([["child", "child-turn"]]);
  workers.observe("turn/completed", { threadId: "child", turn: { id: "child-turn", status: "interrupted" } });
  expect(timeline.get("worker:child")?.worker).toMatchObject({ id: "child", state: "stopped", canStop: false });
});

it("keeps pending replies scoped to the child and rejects stale approvals when its turn ends", async () => {
  const tracker = new CodexWorkers("root");
  const timeline = new Map<string, TimelineItem>();
  tracker.bindTurn("root-turn", (item) => { timeline.set(item.id, item); });
  tracker.observe("item/completed", { threadId: "root", turnId: "root-turn", item: {
    type: "collabAgentToolCall", tool: "spawnAgent", receiverThreadIds: ["a", "b"],
  } });
  for (const threadId of ["a", "b"]) tracker.observe("turn/started", { threadId, turn: { id: `${threadId}-turn` } });
  const option = { id: "decline", label: "Deny" };
  const approval = { kind: "permission" as const, title: "Review file changes?", options: [option] };
  expect(() => tracker.request("elsewhere", "a-turn", approval)).toThrow();
  expect(() => tracker.request("a", "b-turn", approval)).toThrow();
  const denied = tracker.request("a", "a-turn", approval);
  const questions = [{ id: "location", title: "Where?", options: [{ id: "local", label: "Local" }] }];
  const answer = tracker.request("b", "b-turn", { kind: "question", title: "Where?", options: questions[0].options, questions });
  const approvalId = tracker.prompt("a")!.id;
  const questionId = tracker.prompt("b")!.id;
  expect(() => tracker.respond("b", approvalId, { kind: "option", optionId: "decline" })).toThrow();
  expect(() => tracker.respond("b", questionId, { kind: "answers", answers: {} })).toThrow();
  tracker.respond("a", approvalId, { kind: "option", optionId: "decline" });
  await expect(denied).resolves.toEqual({ kind: "option", optionId: "decline" });
  expect(() => tracker.respond("a", approvalId, { kind: "option", optionId: "decline" })).toThrow();
  const stopped = expect(answer).rejects.toThrow("轮次已结束");
  tracker.observe("turn/completed", { threadId: "b", turn: { id: "b-turn", status: "interrupted" } });
  await stopped;
  expect(tracker.prompt("b")).toBeUndefined();
  expect([...timeline.values()].filter(({ kind }) => kind === "input")).toEqual([
    expect.objectContaining({ workerId: "a", text: "Deny", approvalDecision: { optionId: "decline", kind: undefined } }),
  ]);
});

it("matches early ownership and server withdrawal by request, thread, and turn", async () => {
  const workers = new CodexWorkers("parent");
  workers.bindTurn("turn", () => {});
  const ownership = workers.awaitOwnership("child", "child-turn", "ask");
  workers.observe("turn/started", { threadId: "child", turn: { id: "child-turn" } });
  workers.observe("item/completed", { threadId: "parent", turnId: "turn", item: {
    type: "collabAgentToolCall", tool: "spawnAgent", receiverThreadIds: ["child"],
  } });
  await ownership;
  const decision = workers.request("child", "child-turn", { kind: "permission", title: "Review?", options: [] }, "ask");
  const rejected = expect(decision).rejects.toBeInstanceOf(ProviderRequestResolved);
  workers.observe("serverRequest/resolved", { threadId: "other", requestId: "ask" });
  expect(workers.prompt("child")).toBeDefined();
  workers.observe("serverRequest/resolved", { threadId: "child", requestId: "ask" });
  await rejected;
  expect(workers.prompt("child")).toBeUndefined();
});
