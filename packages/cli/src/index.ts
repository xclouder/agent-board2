#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { Command } from "commander";
import { BoardClient } from "@agentboard2/client";
import { defaultHome, readConnection, runDaemon } from "@agentboard2/daemon";
import { createPairingLink, parsePairingInput, providerConfig, type Method, type Params } from "@agentboard2/protocol";
import { WebSocket } from "ws";

const program = new Command()
  .name("agentboard2")
  .description("Manage AgentBoard2 machines, projects and tasks")
  .version("0.0.1")
  .option("--home <folder>", "Local daemon data directory", defaultHome())
  .option("--pair <file>", "Connect using a relay pairing JSON file");

function write(value: unknown): void { console.log(JSON.stringify(value, null, 2)); }

function home(): string { return program.opts<{ home: string }>().home; }

async function call<M extends Method>(method: M, params: Params<M>): Promise<void> {
  const pair = program.opts<{ pair?: string }>().pair;
  const connection = pair
    ? parsePairingInput(readFileSync(pair, "utf8")).connection
    : readConnection(home()).direct;
  const client = new BoardClient(connection, {}, (url) => new WebSocket(url) as unknown as globalThis.WebSocket);
  try {
    await client.connect();
    write(await client.call(method, params));
  } finally { client.close(); }
}

const daemon = program.command("daemon").description("Run and pair a daemon");
daemon.command("start")
  .description("Run the daemon in the foreground")
  .option("--port <n>", "Local loopback WebSocket port", (port) => {
    if (!/^\d+$/u.test(port) || Number(port) > 65535) throw new Error("Invalid TCP port");
    return Number(port);
  })
  .option("--name <name>", "Display name of the machine")
  .option("--relay <url>", "Relay connection URL, e.g. wss://relay.example.com")
  .option("--public-relay <url>", "Alternate URL for connecting clients")
  .action(async (options) => runDaemon({ ...options, home: home() }));
daemon.command("status").description("Show daemon and board status").action(() => call("board.get", {}));
daemon.command("pair").description("Print the running daemon's relay pairing information")
  .option("--link", "Print a link that opens in AgentBoard2").action(({ link }) => {
  const pair = readConnection(home()).pairing;
  if (!pair) throw new Error("Start the daemon with --relay to generate relay pairing information");
  if (link) console.log(createPairingLink(pair));
  else write(pair);
});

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

const task = program.command("task").description("Manage the task lifecycle");
task.command("add <projectId> [title]")
  .requiredOption("--description <text>")
  .option("--cwd <folder>", "Path to an existing Git worktree on the daemon")
  .action((projectId, title, options) => call("task.create", {
    projectId, title, description: options.description, cwd: options.cwd,
  }));
task.command("start <taskId> <providerId>").action((taskId, providerId) => call("task.start", { taskId, providerId }));
task.command("show <taskId>").action((taskId) => call("task.get", { taskId }));
task.command("message <taskId> <text>").description("Continue a task or send review feedback")
  .action((taskId, text) => call("task.message", { taskId, text }));
task.command("finish <taskId>").description("Accept a submitted task").action((taskId) => call("task.finish", { taskId }));
task.command("permission <taskId> <permissionId> <optionId>").action((taskId, permissionId, optionId) =>
  call("task.permission", { taskId, permissionId, optionId }));

program.parseAsync().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
