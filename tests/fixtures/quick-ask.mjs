import { createInterface } from "node:readline";

let thread;
const send = data => console.log(JSON.stringify({ jsonrpc: "2.0", ...data }));
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const reply = result => send({ id, result });
  if (method === "config/read") reply({ config: {}, origins: {} });
  else if (method === "account/read") reply({ requiresOpenaiAuth: false });
  else if (method === "modelProvider/list") reply({ defaultProviderId: "test", data: [{ id: "test", baseUrl: "https://example.invalid" }] });
  else if (method === "thread/start") {
    thread = params;
    reply({ thread: { id: "thread", ephemeral: params.ephemeral }, activePermissionProfile: { id: params.permissions },
      sandbox: { type: "readOnly" }, approvalPolicy: params.approvalPolicy, modelProvider: params.modelProvider,
      runtimeWorkspaceRoots: params.runtimeWorkspaceRoots, instructionSources: [] });
  } else if (method === "turn/start") {
    reply({ turn: { id: "turn" } });
    const context = { threadId: params.threadId, turnId: "turn" };
    if (params.input[0].text.includes("Submit team demo") &&
        (thread.model!=="fixture-alternate" || params.effort!=="low" || !params.input[0].text.includes("设计师测试：请规划验收")))
      throw Error("Designer settings missing");
    const text = params.input[0].text.includes("Submit team demo") ? JSON.stringify([
      { title: "分析", instruction: "检查实现", write: false, needs: [] },
      { title: "验证", instruction: "核对分析", write: false, needs: [0] },
    ]) : thread.baseInstructions.includes("Answer") ? (thread.model ?? "default") + "/" + params.input[0].text : "dictation";
    send({ method: "item/completed", params: { ...context, item: { type: "agentMessage", text: JSON.stringify({ text }) } } });
    send({ method: "turn/completed", params: { ...context, turn: { id: "turn", status: "completed" } } });
  } else reply({});
}
