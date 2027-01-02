import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

let config;
const send = (data) => console.log(JSON.stringify({ jsonrpc: "2.0", ...data }));
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  if (method === "thread/start") {
    config = params.config.mcp_servers.agentboard2_library;
    send({ id, result: { thread: { id: "fixture" } } });
  } else if (method === "turn/start") {
    send({ id, result: { turn: { id: "turn" } } });
    const context = { threadId: params.threadId, turnId: "turn" };
    const client = new Client({ name: "skill-agent", version: "1" });
    try {
      await client.connect(new StdioClientTransport(config));
      const result = await client.callTool({
        name: "create_local_skill",
        arguments: {
          name: "log-review",
          description: "分析日志",
          instructions: "列出关键行并总结错误。",
        },
      });
      const text = result.content[0].text;
      send({ method: "item/completed", params: { ...context, item: { id: "result", type: "agentMessage", text } } });
      send({ method: "turn/completed", params: { ...context, turn: { id: "turn", status: "completed" } } });
    } finally {
      await client.close();
    }
  } else send({ id, result: {} });
}
