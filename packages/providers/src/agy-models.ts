import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { AgentOption } from "@agentboard2/protocol";
import { launchEnvironment, type Launch } from "./rpc.js";
import { listAgyGeminiModelCatalog } from "./agy-text-task.js";

const execute = promisify(execFile);

export async function listAgyModels(launch: Launch, signal: AbortSignal) {
  // agy's models subcommand uses the CLI's current Google login.
  if (launch.authMethod && launch.authMethod !== "oauth-personal" && launch.authMethod !== "gemini-api-key") {
    throw new Error("此 Antigravity 登录方式的模型请在会话的「模型与选项」中查看。");
  }
  try {
    const args = [...launch.args.filter((arg) => arg !== "acp"), "models"];
    const stdout = launch.authMethod === "gemini-api-key" ? await listAgyGeminiModelCatalog(launch, signal) : (await execute(launch.command, args, {
      cwd: launch.cwd, env: launchEnvironment(launch), encoding: "utf8", signal,
      timeout: 15_000, maxBuffer: 256 * 1024, windowsHide: true,
    })).stdout;
    const choices: AgentOption["choices"] = stdout.split(/\r?\n/u).flatMap((line) => {
      const fields = line.split("\t").map((field) => field.trim());
      const [id, label] = fields;
      return fields.length === 2 && id && label ? [{ id, label }] : [];
    });
    return { choices: [...new Map(choices.map((item) => [item.id, item])).values()] };
  } catch {
    throw new Error("无法查询 Antigravity 模型，请检查主机上的 agy 登录和命令配置。");
  }
}
