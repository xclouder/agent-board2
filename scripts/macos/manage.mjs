import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { BoardClient } from "@agentboard2/client";
import { createPairingLink, relayEndpointSchema } from "@agentboard2/protocol";
import QRCode from "qrcode";
import { WebSocket } from "ws";

process.umask(0o077);
const here = import.meta.dirname;
const home = join(homedir(), ".agentboard2");
const base = join(homedir(), ".local/share/agentboard2-daemon");
const current = join(base, "current");
const launcher = join(homedir(), ".local/bin/agentboard2-daemon");
const label = "app.agentboard2.daemon";
const domain = "gui/" + process.getuid?.();
const service = domain + "/" + label;
const plist = join(homedir(), "Library/LaunchAgents", label + ".plist");
const log = join(home, "daemon.log");
const cli = join(here, "daemon.cjs");
const launch = (...args) => execFileSync("/bin/launchctl", args, { stdio: ["ignore", "pipe", "pipe"] });
const loaded = () => spawnSync("/bin/launchctl", ["print", service], { stdio: "ignore" }).status === 0;
const read = path => existsSync(path) ? readFileSync(path, "utf8") : undefined;
const version = JSON.parse(read(join(here, "release.json"))).version;

function linkTarget(path) {
  try { return readlinkSync(path); } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
}

function switchLink(target) {
  const temp = current + "." + process.pid;
  symlinkSync(target, temp);
  renameSync(temp, current);
}

async function probe() {
  const data = read(join(home, "connection.json"));
  if (!data) throw new Error("Daemon has not started");
  const { pid, direct } = JSON.parse(data);
  const client = new BoardClient(direct, {}, url => new WebSocket(url));
  try {
    await client.connect();
    return { pid, ...await client.call("relay.settings", {}) };
  } finally { client.close(); }
}

async function status() {
  const { pid, connected, endpoint, pairing } = await probe();
  console.log("Daemon", version, "PID", pid, pairing?.name ?? "", "Relay:",
    !endpoint ? "unconfigured" : connected ? "connected" : "disconnected");
}

async function stop() {
  if (loaded()) launch("bootout", service);
  for (let i = 0; i < 80 && existsSync(join(home, "daemon.lock")); i++) await sleep(250);
  if (existsSync(join(home, "daemon.lock"))) throw new Error("Another daemon is using " + home);
}

async function start() {
  if (!loaded()) launch("bootstrap", domain, plist);
  for (let i = 0; i < 80; i++) {
    await sleep(250);
    try {
      const pid = /\bpid = (\d+)/.exec(launch("print", service).toString())?.[1];
      if (pid && String(JSON.parse(read(join(home, "connection.json"))).pid) === pid) return await status();
    } catch { /* launchd may still be starting or retrying the process */ }
  }
  throw new Error("Startup failed. Check " + log);
}

function agent(options) {
  const xml = s => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const args = [join(current, "bin/node"), join(current, "daemon.cjs"), "daemon", "start"];
  for (const key of ["relay", "public-relay", "name"]) {
    if (options[key]) args.push("--" + key, options[key]);
  }
  const path = [process.env.PATH, "/opt/homebrew/bin", "/usr/local/bin", dirname(launcher), join(current, "bin")].join(":");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<plist version="1.0"><dict>',
    "<key>Label</key><string>" + label + "</string>",
    "<key>ProgramArguments</key><array>" + args.map(s => "<string>" + xml(s) + "</string>").join("") + "</array>",
    "<key>EnvironmentVariables</key><dict><key>PATH</key><string>" + xml(path) + "</string>",
    "<key>AGENTBOARD2_HOME</key><string>" + xml(home) + "</string></dict>",
    "<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer>",
    "<key>StandardOutPath</key><string>" + xml(log) + "</string>",
    "<key>StandardErrorPath</key><string>" + xml(log) + "</string>",
    "</dict></plist>",
  ].join("\n");
}

async function install(args) {
  const { values } = parseArgs({ args, options: {
    name: { type: "string" }, relay: { type: "string" }, "public-relay": { type: "string" }, update: { type: "boolean" },
  } });
  const old = linkTarget(current);
  const previous = read(plist);
  const active = loaded();
  const target = join(current, "agentboard2-daemon");
  const existing = linkTarget(launcher);
  if (existing && existing !== target) throw new Error("Unmanaged launcher at " + launcher);
  if (!old && (previous || active)) throw new Error("Unmanaged service at " + plist);
  if (old === here) throw new Error("Use the installer script to reinstall");
  if (old && version.localeCompare(JSON.parse(read(join(old, "release.json"))).version, "en", { numeric: true }) < 0) {
    throw new Error("Refusing to downgrade an existing installation");
  }
  const config = join(base, "options.json");
  const saved = read(config);
  const options = { ...JSON.parse(saved ?? "{}"), ...values };
  delete options.update;
  if (values.relay && !values["public-relay"]) delete options["public-relay"];
  for (const key of ["relay", "public-relay"]) {
    if (options[key] !== undefined) relayEndpointSchema.parse(options[key]);
  }
  if (options["public-relay"] && !options.relay) throw new Error("--public-relay requires --relay");
  execFileSync(process.execPath, ["--input-type=module", "-e",
    "import 'node-pty';import 'koffi';import '@vscode/ripgrep-universal';import 'transcribe-cpp'"], { cwd: here });
  for (const path of [home, dirname(plist), dirname(launcher)]) mkdirSync(path, { recursive: true });
  await stop();
  try {
    switchLink(here);
    writeFileSync(plist, agent(options));
    if (!existing) symlinkSync(target, launcher);
    await start();
    writeFileSync(config, JSON.stringify(options));
    console.log("Installed. Run", launcher, options.relay ? "pair --qr" : "status");
  } catch (error) {
    console.error(error.message);
    if (loaded()) launch("bootout", service);
    if (old) switchLink(old);
    else rmSync(current);
    if (!existing) rmSync(launcher, { force: true });
    if (previous) writeFileSync(plist, previous);
    else rmSync(plist, { force: true });
    if (saved) writeFileSync(config, saved);
    else rmSync(config, { force: true });
    if (active) await start();
    throw new Error("Installation failed. Restored previous configuration.");
  }
}

async function run([command, ...args]) {
  switch (command) {
    case "install": return install(args);
    case "start": return start();
    case "stop": return stop();
    case "restart": await stop(); return start();
    case "version": case "--version": return console.log(version);
    case "status": return status();
    case "pair": {
      const { pairing } = await probe();
      if (!pairing) throw new Error("Configure --relay with the installer first");
      const link = createPairingLink(pairing);
      return console.log(args.includes("--link") ? link : await QRCode.toString(link, { type: "terminal", small: true }));
    }
    case "logs": case "group": case "cli": {
      const logs = command === "logs";
      const params = logs ? ["-n", "100", ...(args.includes("-f") ? ["-f"] : []), log]
        : [cli, ...(command === "group" ? ["daemon", "group"] : []), ...args];
      const child = spawnSync(logs ? "/usr/bin/tail" : process.execPath, params,
        { stdio: "inherit", env: { ...process.env, AGENTBOARD2_HOME: home } });
      if (child.error) throw child.error;
      process.exitCode = child.status ?? 1;
      return;
    }
    default:
      console.log("agentboard2-daemon start|stop|restart|status|logs [-f]|pair [--qr|--link]|group ...|cli ...|version|update");
      if (command && !["help", "--help"].includes(command)) process.exitCode = 1;
  }
}

run(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
