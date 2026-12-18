import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import MarkdownIt from "markdown-it";
import { parseChatFileLink, type Message } from "@agentboard2/protocol";

const markdown = new MarkdownIt({ html: false });
const validate = markdown.validateLink;
markdown.validateLink = href => /^file:\/\//iu.test(href) || validate(href);
const links = new WeakMap<Message, Set<string>>();

function assistantFiles(message: Message) {
  const cached = links.get(message);
  if (cached) return cached;
  const files = new Set<string>();
  if (message.text.includes("]")) {
    for (const block of markdown.parse(message.text, {})) {
      for (const token of block.children ?? []) {
        const href = token.type === "image" ? token.attrGet("src") : token.type === "link_open" ? token.attrGet("href") : null;
        if (typeof href !== "string" || !href) continue;
        const file = parseChatFileLink(href)?.path.replace(/^\/(?=[a-z]:[/\\])/iu, "");
        if (file && isAbsolute(file) && !/^[/\\]{2}/u.test(file) && !file.split(/[/\\]/u).includes("..")) files.add(resolve(file));
      }
    }
  }
  links.set(message, files);
  return files;
}

// Only read operations use this exception. Never grant a directory, sibling,
// write access or a path inferred from a user message or a tool's output.
export async function chatReadTarget(cwd: string, path: string, createdAt: string, messages: readonly Message[]) {
  if (!isAbsolute(path)) return { cwd, path };
  const denied = () => new Error("只能读取工作区或当前会话中 Agent 提供的文件");
  if (/^[/\\]{2}/u.test(path) || path.includes("\0") || path.split(/[/\\]/u).includes("..")) throw denied();
  const target = resolve(path);
  const inner = relative(cwd, target);
  if (!isAbsolute(inner) && inner !== ".." && !inner.startsWith(".." + sep)) {
    return { cwd, path: inner.split(sep).join("/") };
  }
  const components = target.split(sep).slice(1);
  if (components.some(part => part.startsWith(".") || /[:\x00-\x1f]/u.test(part) ||
      /^(?:credentials?|auth|secrets?|tokens?|id_rsa|id_ed25519)(?:\.|$)/iu.test(part)) ||
      /\.(?:pem|key|p12|pfx|kdbx|jks|keystore)$/iu.test(target)) throw denied();
  if (!messages.findLast(message => message.role === "assistant" && !message.timeline && !message.pending &&
      assistantFiles(message).has(target))) throw denied();

  const info = await lstat(target);
  if (!info.isFile() || info.nlink !== 1 || relative(target, await realpath(target)) !== "") throw denied();
  if (Math.max(info.mtimeMs, info.birthtimeMs) < Date.parse(createdAt) - 2000) throw denied();
  return { cwd: dirname(target), path: basename(target) };
}
