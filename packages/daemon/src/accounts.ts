import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import spawn from "cross-spawn";
import type { ProviderAccounts } from "@agentboard2/protocol";
import type { ProviderPlugin } from "@agentboard2/providers";
import { Store } from "./store.js";

const exec = promisify(execFile);
const sensitiveText = new RegExp("\\u001b\\[[0-9;]*m", "gu");

// Copy only the agy credential into a distinct Credential Manager entry on this host.
// The storage API never returns credential material over the application protocol.
const AGY_WINDOWS = String.raw`
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class AgentBoardCredential {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct Item {
    public uint Flags, Type;
    public string TargetName, Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist, AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias, UserName;
  }
  [DllImport("advapi32.dll", EntryPoint="CredReadW", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool Read(string target, int kind, int flags, out IntPtr data);
  [DllImport("advapi32.dll", EntryPoint="CredWriteW", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool Write(ref Item item, int flags);
  [DllImport("advapi32.dll", EntryPoint="CredDeleteW", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool Delete(string target, int kind, int flags);
  [DllImport("advapi32.dll", EntryPoint="CredFree")] static extern void Free(IntPtr buffer);
  public static void Copy(string from, string to) {
    IntPtr buffer;
    if (!Read(from, 1, 0, out buffer)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    try {
      Item item = Marshal.PtrToStructure<Item>(buffer);
      item.TargetName = to;
      item.TargetAlias = null;
      if (!Write(ref item, 0)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    } finally { Free(buffer); }
  }
  public static void Remove(string target) {
    if (!Delete(target, 1, 0) && Marshal.GetLastWin32Error() != 1168)
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
  }
}
"@
$live = 'gemini:antigravity'
$saved = 'AgentBoard2:agy:' + $env:AGENTBOARD2_ACCOUNT_SLOT
switch ($env:AGENTBOARD2_ACCOUNT_OPERATION) {
  'save' { [AgentBoardCredential]::Copy($live, $saved) }
  'select' { [AgentBoardCredential]::Copy($saved, $live) }
  'remove' { [AgentBoardCredential]::Remove($saved) }
  default { throw 'Unsupported account operation' }
}
`;

async function agyCredential(operation: "save" | "select" | "remove", id: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/u.test(id)) throw new Error("无效的账户标识");
  if (process.platform !== "win32") throw new Error("该主机请通过官方 agy CLI 管理共享登录");
  try {
    await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(AGY_WINDOWS, "utf16le").toString("base64")], {
      env: { ...process.env, AGENTBOARD2_ACCOUNT_SLOT: id, AGENTBOARD2_ACCOUNT_OPERATION: operation },
      timeout: 15_000, windowsHide: true,
    });
  } catch {
    throw new Error(operation === "save" ? "无法保存 agy 登录，请先在此主机完成 agy 登录" : "无法访问已保存的 agy 登录");
  }
}

export class Accounts {
  private closed = false;
  private readonly logins = new Map<string, {
    id: string;
    kill(): void;
    url?: string;
    code?: string;
    message?: string;
  }>();

  constructor(private readonly home: string, private readonly store: Store) {
    if (Object.values(store.state.providerAccounts ?? {}).some((group) => group.accounts.some((a) => a.status === "pending"))) {
      store.update((state) => {
        for (const group of Object.values(state.providerAccounts ?? {})) {
          for (const account of group.accounts) if (account.status === "pending") account.status = "error";
        }
      });
    }
  }

  status(plugin: ProviderPlugin): ProviderAccounts {
    const group = this.store.state.providerAccounts?.[plugin.id];
    const flow = this.logins.get(plugin.id);
    return {
      providerId: plugin.id, accounts: group?.accounts ?? [], selected: group?.selected,
      ...(flow && { signIn: { accountId: flow.id, url: flow.url, code: flow.code, message: flow.message } }),
    };
  }

  profile(plugin: ProviderPlugin, accountId?: string): string | undefined {
    return plugin.login?.profileEnv && accountId ? join(this.home, "accounts", plugin.id, accountId) : undefined;
  }

  environment(plugin: ProviderPlugin, accountId?: string): Record<string, string> {
    const directory = this.profile(plugin, accountId);
    return directory && plugin.login?.profileEnv ? { [plugin.login.profileEnv]: directory } : {};
  }

  async add(plugin: ProviderPlugin, label: string, env: Record<string, string> = {}): Promise<ProviderAccounts> {
    if (this.logins.has(plugin.id)) throw new Error("已有登录正在进行");
    const id = randomUUID();
    if (plugin.accountSupport === "antigravity") {
      await agyCredential("save", id);
      this.store.update((state) => {
        const all = state.providerAccounts ??= {};
        const group = all[plugin.id] ??= { accounts: [] };
        group.accounts.push({ id, label, status: "ready" });
        group.selected = id;
      });
      return this.status(plugin);
    }
    if (!plugin.login) throw new Error("请通过该 Provider 的官方 CLI 登录");
    const directory = this.profile(plugin, id);
    if (directory) {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (plugin.id === "codex") {
        const config = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "config.toml");
        if (existsSync(config)) copyFileSync(config, join(directory, "config.toml"));
      }
    }
    this.store.update((state) => {
      const all = state.providerAccounts ??= {};
      const group = all[plugin.id] ??= { accounts: [] };
      group.accounts.push({ id, label, status: "pending" });
    });
    const child = spawn(plugin.login.command, plugin.login.args, {
      cwd: directory ?? this.home, env: { ...process.env, ...env, ...this.environment(plugin, id) },
      stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    });
    let settled = false;
    let tail = "";
    const flow: NonNullable<ProviderAccounts["signIn"]> = {
      accountId: id, message: "正在等待 Provider 登录",
    };
    const pending = { id, kill: () => { child.kill(); }, url: flow.url, code: flow.code, message: flow.message };
    this.logins.set(plugin.id, pending);
    const timeout = setTimeout(() => { child.kill(); finish(false); }, 10 * 60_000);
    const collect = (chunk: Buffer) => {
      tail = (tail + String(chunk)).replace(sensitiveText, "").slice(-4096);
      const urls = tail.match(/https:\/\/[^\s<>"']+/gu) ?? [];
      for (const candidate of urls) {
        try {
          const url = new URL(candidate.replace(/[),.]+$/u, ""));
          if (!url.username && !url.password) pending.url = url.href;
        } catch { /* Ignore incomplete progress lines. */ }
      }
      pending.code = tail.match(/\b[A-Z0-9]{4,5}-[A-Z0-9]{4,5}\b/u)?.[0];
    };
    const finish = (success: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      this.logins.delete(plugin.id);
      if (this.closed) return;
      this.store.update((state) => {
        const group = state.providerAccounts?.[plugin.id];
        const account = group?.accounts.find((item) => item.id === id);
        if (!account || !group) return;
        account.status = success ? "ready" : "error";
        if (success) {
          if (plugin.accountSupport === "provider") group.accounts = [account];
          group.selected = id;
        }
      });
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    child.once("error", () => finish(false));
    child.once("close", (code) => finish(code === 0));
    return this.status(plugin);
  }

  async select(plugin: ProviderPlugin, id?: string): Promise<ProviderAccounts> {
    if (id !== undefined && !this.status(plugin).accounts.some((account) => account.id === id && account.status === "ready")) {
      throw new Error("此账号尚未登录或已移除");
    }
    if (plugin.accountSupport === "antigravity" && id) await agyCredential("select", id);
    this.store.update((state) => {
      const group = state.providerAccounts?.[plugin.id];
      if (group) group.selected = id;
    });
    return this.status(plugin);
  }

  async remove(plugin: ProviderPlugin, id: string): Promise<ProviderAccounts> {
    if (!this.status(plugin).accounts.some((account) => account.id === id)) throw new Error("账号不存在");
    if (plugin.accountSupport === "antigravity") await agyCredential("remove", id);
    if (this.logins.get(plugin.id)?.id === id) this.logins.get(plugin.id)?.kill();
    this.store.update((state) => {
      const group = state.providerAccounts?.[plugin.id];
      if (!group) return;
      group.accounts = group.accounts.filter((item) => item.id !== id);
      if (group.selected === id) delete group.selected;
    });
    return this.status(plugin);
  }

  rename(plugin: ProviderPlugin, id: string, label: string): ProviderAccounts {
    this.store.update((state) => {
      const account = state.providerAccounts?.[plugin.id]?.accounts.find((account) => account.id === id);
      if (!account) throw new Error("账号不存在");
      account.label = label;
    });
    return this.status(plugin);
  }

  close(): void {
    this.closed = true;
    for (const flow of this.logins.values()) flow.kill();
  }
}
