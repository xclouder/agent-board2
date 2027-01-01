import { rpcPlugin } from "./plugin.js";
import { getLinkPreview } from "../link-preview/index.js";

export default rpcPlugin("host", ["host", "board"], ({ host, board }) => ({
  "workspace.open": (input) => host.openWorkspace(input),
  "diagnostics.upload": (input) => host.diagnostics.upload(input),
  "diagnostics.ping": () => ({ relayMs: host.account.latency() }),
  "chat.linkPreview": (input) => getLinkPreview(input.url),
  "chat.githubReference": (input) => board.getGitHubReference(input),
  "chat.githubLinkPreview": (input) => board.getGitHubLinkPreview(input),
  "chat.browser": (command, owner) => {
    if (!host.browser) throw new Error("主机不支持内置浏览器");
    if (command.action === "open") board.assertPreviewWorkspace(command.taskId);
    return host.browser.request(owner, command);
  },
}));
