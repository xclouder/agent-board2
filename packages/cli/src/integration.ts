import { readFileSync } from "node:fs";
import { Command, CommanderError } from "commander";
import { requests, type Method, type Params } from "@agentboard2/protocol";

const errors = {
  DAEMON_UNAVAILABLE: "无法连接本机 AgentBoard2，请先启动应用。",
  INVALID_INPUT: "参数或 JSON 格式错误，请检查命令帮助。",
  PROJECT_NOT_FOUND: "项目不存在，请刷新项目列表。",
  UNKNOWN_CATEGORY: "执行配置不存在，请刷新配置列表。",
  CONFIG_UNAVAILABLE: "执行配置不可用，请在 AgentBoard2 中检查配置。",
  NO_EXECUTOR: "没有可用的执行器，请在 AgentBoard2 中完成设置。",
  TASK_NOT_FOUND: "找不到此集成任务。",
  REQUEST_FAILED: "请求失败，请在 AgentBoard2 中检查主机和任务状态。",
};

// Never copy raw RPC errors, validation details or command line arguments to a caller.
export function integrationError(error: unknown) {
  if (error instanceof CommanderError && error.exitCode === 0) return;
  const message = error instanceof Error ? error.message : "";
  const code = error instanceof CommanderError ? "INVALID_INPUT" :
    Object.hasOwn(errors, message) ? message as keyof typeof errors : "REQUEST_FAILED";
  console.error(JSON.stringify({ error: { code, message: errors[code] } }));
  process.exitCode = 1;
}

function createInput({ stdin, project, ...fields }: { stdin?: boolean; project?: string }) {
  let input: unknown = { projectId: project, ...fields };
  if (stdin) {
    if (project !== undefined || Object.keys(fields).length) throw Error("INVALID_INPUT");
    try { input = JSON.parse(readFileSync(0, "utf8").replace(/^\uFEFF/, "")); }
    catch { throw Error("INVALID_INPUT"); }
  }
  const result = requests["integration.create"].safeParse(input);
  if (!result.success) throw Error("INVALID_INPUT");
  return result.data;
}

export function registerIntegration(program: Command,
  call: <M extends Extract<Method, `integration.${string}`>>(method: M, params: Params<M>) => Promise<void>) {
  const integration = program.command("integration").description("Local application integration (JSON)")
    .configureOutput({ writeErr: () => {} }).exitOverride().allowExcessArguments(false);
  integration.command("projects").action(() => call("integration.projects", {}));
  integration.command("execute-configs").action(() => call("integration.configs", {}));
  const task = integration.command("task");
  task.command("create")
    .description("Submit a task with --project and --description, or --stdin")
    .option("--project <id>").option("--category <category>").option("--title <title>")
    .option("--description <text>").option("--todo", "Create without starting")
    .option("--stdin", "Read UTF-8 JSON {projectId, description, category?, title?, todo?}")
    .action(options => call("integration.create", createInput(options)));
  task.command("status <taskId>").action(taskId => call("integration.status", { taskId }));
  return integration;
}
