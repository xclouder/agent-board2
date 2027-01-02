#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { Command, Option } from "commander";
import { BoardClient } from "@agentboard2/client";
import { defaultHome, readConnection } from "@agentboard2/daemon/connection";
import {
  requests, providerConfig, type Method, type Params, type Results,
} from "@agentboard2/protocol";
import { WebSocket } from "ws";
import { registerIntegration, integrationError } from "./integration.js";

const program = new Command()
  .name("agentboard2")
  .description("Manage AgentBoard2 machines, projects and tasks")
  .version("0.0.40")
  .option("--home <folder>", "Local daemon data directory", defaultHome());

function write(value: unknown): void { console.log(JSON.stringify(value, null, 2)); }

function home(): string { return program.opts<{ home: string }>().home; }

async function call<M extends Method>(method: M, params: Params<M>): Promise<void> {
  write(await request(method, params));
}

async function request<M extends Method>(method: M, params: Params<M>, localOnly = false): Promise<Results[M]> {
  let client: BoardClient | undefined;
  try {
    try {
      const connection = readConnection(home()).direct;
      client = new BoardClient(connection, {}, (url) => new WebSocket(url) as unknown as globalThis.WebSocket);
      await client.connect();
    } catch (error) {
      if (method.startsWith("integration.")) throw Error("DAEMON_UNAVAILABLE");
      throw error;
    }
    return await client.call(method, params);
  } finally { client?.close(); }
}

const integration = registerIntegration(program, call);

const host = program.command("host").description("Manage this host's account binding");
host.command("status").action(async()=>write(await request("account.host",{op:"status"},true)));
host.command("backup").action(async()=>write(await request("account.host",{op:"backup"},true)));
host.command("restore <backup> <new-directory>").description("Verify and restore to a new directory only")
  .action(async (backup,target)=>write({restored:(await import("@agentboard2/daemon")).restoreHost(backup,target)}));
host.command("unlink").requiredOption("--confirm").action(async()=>write(await request("account.host",{op:"unlink"},true)));
host.command("register").requiredOption("--server <origin>").requiredOption("--email <address>")
  .requiredOption("--name <name>").option("--sync","Receive trusted account configurations")
  .action(async options=>{
    const input=requests["account.host"].parse({op:"begin",server:options.server.replace(/\/+$/,""),email:options.email,name:options.name,sync:!!options.sync});
    const pending=await request("account.host",input,true);
    console.log("在已登录的 AgentBoard2 客户端打开「账号与主机 → 绑定无界面主机」，核对指纹后确认。");
    console.log("授权码（10 分钟有效）",pending.code,"主机指纹",pending.fingerprint,"备份",pending.backup);
    while(Date.now()<(pending.expires??0)){
      await new Promise(resolve=>setTimeout(resolve,3000));
      const status=await request("account.host",{op:"finish"},true);
      if(status.bound){write(status);return}
    }
    throw Error("授权已过期，请执行 host unlink --confirm 后重新注册");
  });

const daemon = program.command("daemon").description("Run a daemon");
daemon.command("start")
  .description("Run the daemon in the foreground")
  .option("--port <n>", "Local loopback WebSocket port", (port) => {
    if (!/^\d+$/u.test(port) || Number(port) > 65535) throw new Error("Invalid TCP port");
    return Number(port);
  })
  .option("--name <name>", "Display name of the machine")
  .action(async (options) => (await import("@agentboard2/daemon")).runDaemon({ ...options, home: home() }));
daemon.command("status").description("Show daemon and board status").action(() => call("board.get", {}));
daemon.command("plugins").description("Show the active Cordis plugins and last reload error")
  .action(() => call("plugin.runtime", {}));
daemon.command("reload").description("Reload local plugins without restarting the daemon")
  .action(() => call("plugin.reload", {}));
daemon.command("call <name> [json]").description("Call a local Cordis command with JSON input")
  .action((name, json) => call("plugin.call", { name, input: json === undefined ? {} : JSON.parse(json) }));
program.command("board").description("Show the board snapshot").action(() => call("board.get", {}));
const project = program.command("project").description("Manage projects on the selected machine");
project.command("add <path>").option("--name <name>").action((path, options) => call("project.add", { path, name: options.name }));
const provider = program.command("provider").description("Manage agent providers");
provider.command("detect [id]").description("Detect CLI and chat protocol on the daemon host")
  .action((providerId) => call("provider.detect", { providerId }));
provider.command("default [id]").description("Set or clear the default provider")
  .action((providerId) => call("provider.default", { providerId }));
provider.command("accounts <id>").description("Show account status for a provider")
  .action((providerId) => call("provider.accounts", { providerId }));
provider.command("set <id> <config-file>").action((providerId, file) => {
  const config = providerConfig.parse(JSON.parse(readFileSync(file, "utf8")));
  return call("provider.set", { providerId, config });
});

const chat = program.command("chat").description("Manage project conversations");
chat.command("create <projectId> <providerId>").option("--title <title>").option("--cwd <folder>")
  .action((projectId, providerId, options) => call("chat.create", { projectId, providerId, ...options }));
chat.command("get <chatId>").action((taskId) => call("task.get", { taskId }));
chat.command("message <chatId> <text>").action((taskId, text) => call("task.message", { taskId, text }));
chat.command("stop <chatId>").action((taskId) => call("task.cancel", { taskId }));

const team = program.command("team").description("Manage local agent teams");
team.command("list").action(() => call("team.list", {}));
team.command("plan <projectId> <goal>").description("Open a Codex planning session for human approval")
  .action((projectId, goal) => call("team.plan", { projectId, goal }));
team.command("start <plan-file>").description("Approve a JSON plan and start scheduling")
  .action(file => call("team.start", requests["team.start"].parse(JSON.parse(readFileSync(file, "utf8")))));
team.command("control <id> <action>").option("--task <number>", "One-based task number").option("--text <text>")
  .option("--member <file>", "New assignment or contract JSON").option("--revision <number>")
  .action((id, action, options) => call("team.control", requests["team.control"].parse({ id, action, text: options.text,
    revision: options.revision === undefined ? undefined : Number(options.revision),
    index: options.task === undefined ? undefined : Number(options.task) - 1,
    member: options.member ? JSON.parse(readFileSync(options.member, "utf8")) : undefined })));

const task = program.command("task").description("Manage the task lifecycle");
task.command("add <projectId> <title>")
  .requiredOption("--description <text>")
  .option("--cwd <folder>", "Path to an existing Git worktree on the daemon")
  .action((projectId, title, options) => call("task.create", {
    projectId, title, description: options.description, cwd: options.cwd,
  }));
task.command("start <taskId> <providerId>").action((taskId, providerId) => call("task.start", { taskId, providerId }));
task.command("show <taskId>").action((taskId) => call("task.get", { taskId }));
task.command("message <taskId> <text>").description("Continue a task or ask a follow-up question")
  .option("--revise", "Return the task for changes and require a new submission")
  .action((taskId, text, { revise }) => call("task.message", { taskId, text, revise }));
task.command("finish <taskId>").description("Accept a submitted task")
  .option("--waiting", "Manually accept an idle task that is waiting to continue")
  .action((taskId, { waiting }) => call("task.finish", { taskId, fromWaiting: waiting }));
task.command("permission <taskId> <permissionId> <optionId>").action((taskId, permissionId, optionId) =>
  call("task.permission", { taskId, permissionId, optionId }));

// The desktop launcher runs cli.cjs with ELECTRON_RUN_AS_NODE. Its argv includes the script path.
program.parseAsync(process.argv, { from: "node" }).catch((error) => {
  if (program.args[0] === integration.name()) return integrationError(error);
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
