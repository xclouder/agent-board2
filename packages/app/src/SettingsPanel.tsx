import AsyncStorage from "@react-native-async-storage/async-storage";
import { nativeApplicationVersion } from "expo-application";
import { Directory, File, Paths } from "expo-file-system";
import { useEffect, useRef, useState } from "react";
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import type { AntigravityChatAccount, AntigravityChatAuth, ProviderAccount, ProviderAccounts, ProviderInfo } from "@agentboard2/protocol";
import { desktopBridge } from "./connectionStorage";
import { RelaySettings } from "./RelaySettings";
import { openProviderLink, ProviderCatalog, SettingMenu, SettingsGroup, ui } from "./ProviderSettings";
import { Button, Dialog, ErrorText, Field, palette } from "./ui";
import { checkAndroidUpdate, releasePage, type UpdateState } from "./updates";
import type { useFleet } from "./useFleet";

type Fleet = ReturnType<typeof useFleet>;
const installed = nativeApplicationVersion ?? "0.0.1";
const ignoreKey = "agentboard2:update-ignore";

function androidUpdateDirectory() {
  return new Directory(Paths.cache, "agentboard2-updates");
}

function androidUpdateFile(version: string) {
  return new File(androidUpdateDirectory(), `AgentBoard2-${version}.apk`);
}

export function useReleaseUpdates() {
  const [state, setState] = useState<UpdateState>({ kind: "idle", installed });
  const [ignored, setIgnored] = useState<string>();
  const request = useRef<AbortController | undefined>(undefined);
  const check = async () => {
    if (desktopBridge) {
      const next = await desktopBridge.update("check");
      if (next) setState(next);
      return;
    }
    if (Platform.OS !== "android" || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setState({ kind: "checking", installed });
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const next = await checkAndroidUpdate(installed, fetch, controller.signal);
      if (request.current !== controller) return;
      if (next.kind === "current") {
        setState({ kind: "current", installed });
        return;
      }
      clearTimeout(timer);
      const { version, url } = next;
      const apk = androidUpdateFile(version);
      if (!apk.exists) {
        const directory = androidUpdateDirectory();
        if (directory.exists) directory.delete();
        directory.create();
        const partial = new File(directory, "download.apk.part");
        setState({ kind: "downloading", installed, version });
        const file = await File.downloadFileAsync(url, partial, {
          signal: controller.signal,
          onProgress: ({ bytesWritten, totalBytes }) => {
            if (request.current === controller && totalBytes > 0) {
              setState({ kind: "downloading", installed, version, percent: bytesWritten / totalBytes * 100 });
            }
          },
        });
        if (!file.size) throw new Error("下载的安装包为空，请重试");
        await file.move(apk);
      }
      if (request.current === controller) setState({ kind: "downloaded", installed, version });
    } catch (err) {
      if (request.current === controller) {
        setState({ kind: "error", installed, message: err instanceof Error ? err.message : String(err) });
      }
    } finally {
      clearTimeout(timer);
      if (request.current === controller) request.current = undefined;
    }
  };
  useEffect(() => {
    void AsyncStorage.getItem(ignoreKey).then((value) => setIgnored(value ?? undefined)).catch(() => {});
    if (desktopBridge) {
      void desktopBridge.update("status").then((value) => { if (value) setState(value); }).catch(() => {});
      return desktopBridge.onUpdate(setState);
    }
    if (Platform.OS === "android") {
      const timer = setTimeout(() => void check(), 4500);
      return () => {
        clearTimeout(timer);
        request.current?.abort();
        request.current = undefined;
      };
    }
  }, []);
  const open = async () => {
    if (state.kind !== "downloaded") return;
    if (desktopBridge) {
      await desktopBridge.update("install");
    } else if (Platform.OS === "android" && state.version) {
      try {
        const apk = androidUpdateFile(state.version);
        if (!apk.exists) {
          await check();
          return;
        }
        const { startActivityAsync } = await import("expo-intent-launcher");
        await startActivityAsync("android.intent.action.VIEW", {
          data: apk.contentUri,
          type: "application/vnd.android.package-archive",
          flags: 1, // FLAG_GRANT_READ_URI_PERMISSION
        });
      } catch (err) {
        setState({ ...state, message: err instanceof Error ? err.message : String(err) });
      }
    }
  };
  const dismiss = () => {
    if (!state.version) return;
    setIgnored(state.version);
    void AsyncStorage.setItem(ignoreKey, state.version).catch(() => {});
  };
  return { state, show: Boolean(state.version && state.version !== ignored && state.kind === "downloaded"), check, open, dismiss };
}

const pages = [
  { id: "providers", label: "Agents" },
  { id: "accounts", label: "AI Provider 账号" },
  { id: "updates", label: "应用更新" },
  { id: "relay", label: "Relay" },
] as const;

export function SettingsPanel({ fleet, close, primaryMachine, updates, connect, initial = "providers" }: {
  fleet: Fleet;
  close(): void;
  connect(): void;
  primaryMachine?: string;
  updates: ReturnType<typeof useReleaseUpdates>;
  initial?: "providers" | "updates";
}) {
  const [section, setSection] = useState<typeof pages[number]["id"]>(initial);
  const [key, setKey] = useState(primaryMachine ?? "");
  const machine = fleet.machines.find((item) => item.key === key)
    ?? fleet.machines.find((item) => item.status === "online") ?? fleet.machines[0];
  const compact = useWindowDimensions().width < 760;
  const client = () => {
    if (!machine) throw new Error("请先连接运行 Agent 的机器");
    return fleet.clientFor(machine.key);
  };
  return <Dialog title="设置" close={close} maxWidth={1020}>
    <View style={[styles.layout, compact && { flexDirection: "column" }]}>
      <View style={[styles.navigation, compact && styles.mobileNavigation]}>
        {pages.map(({ id, label }) => <Pressable key={id} accessibilityRole="button" accessibilityState={{ selected: section === id }}
          onPress={() => setSection(id)} style={[styles.navItem, section === id && styles.navSelected]}>
          <Text style={[styles.title, section === id && { color: palette.accent }]}>{label}</Text>
        </Pressable>)}
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" accessibilityLabel="设置内容"
        style={{ flex: 1 }} contentContainerStyle={{ gap: 14, paddingBottom: 6 }}>
        <View style={styles.row}>
          <Text accessibilityRole="header" style={styles.pageTitle}>{pages.find(({ id }) => id === section)?.label}</Text>
          {(section === "providers" || section === "accounts") && machine && <SettingMenu label="Agent 主机" value={machine.name}
            options={fleet.machines.map(({ key, name }) => ({ id: key, label: name }))} onSelect={setKey} />}
        </View>
        {section === "relay" ? <RelaySettings connect={connect} /> : section === "updates" ? <UpdateSettings updates={updates} /> : !machine
          ? <Text style={styles.hint}>请先连接运行 Agent 的机器。</Text>
          : section === "providers"
            ? <ProviderCatalog key={machine.key} machine={machine} client={client} />
            : <ProviderAccountsPanel key={machine.key} machine={machine} client={client} />}
      </ScrollView>
    </View>
  </Dialog>;
}

function ProviderAccountsPanel({ machine, client }: {
  machine: NonNullable<Fleet["machines"][number]>;
  client(): ReturnType<Fleet["clientFor"]>;
}) {
  const providers = machine.snapshot?.providers ?? [];
  const supported = machine.snapshot?.capabilities?.providerSettings === true;
  const ordered = ["claude", "codex", "antigravity", "cursor"].flatMap((id) => providers.filter((item) => item.id === id));
  return <View style={ui.page}>
    <Text style={styles.hint}>管理所选主机上 Agent 的登录和账号切换。</Text>
    {machine.status !== "online" && <ErrorText error={machine.error ?? "正在连接 Agent 主机…"} />}
    {machine.status === "online" && !supported && <ErrorText error="这台机器的 daemon 版本过旧。更新并重启 daemon 后会自动重新连接。" />}
    {ordered.map((item) => <ProviderAccountGroup key={item.id} plugin={item} client={client}
      online={machine.status === "online" && supported} />)}
  </View>;
}

type AccountAction = { kind: "add" } | { kind: "rename" | "remove"; account: ProviderAccount };

function ProviderAccountGroup({ plugin, client, online }: {
  plugin: ProviderInfo;
  client(): ReturnType<Fleet["clientFor"]>;
  online: boolean;
}) {
  const [accounts, setAccounts] = useState<ProviderAccounts>();
  const [action, setAction] = useState<AccountAction>();
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const access = useRef(client);
  access.current = client;
  const providerId = plugin.id;
  const isAgy = plugin.accountSupport === "antigravity";
  const shared = plugin.accountSupport === "provider";
  useEffect(() => {
    if (!online) return;
    let live = true;
    const tick = () => void access.current().call("provider.accounts", { providerId }).then((value) => {
      if (live) setAccounts(value);
    }).catch(() => {});
    tick();
    const timer = setInterval(tick, 2000);
    return () => { live = false; clearInterval(timer); };
  }, [online, providerId]);

  async function run(work: () => Promise<ProviderAccounts>) {
    setBusy(true);
    setError(undefined);
    try { setAccounts(await work()); setAction(undefined); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  }

  function edit(next: AccountAction) {
    setLabel(next.kind === "add" ? "" : next.account.label);
    setError(undefined);
    setAction(next);
  }

  const description = isAgy ? "Chat 可以使用 agy 的 Google 账号、Gemini API Key 或 Google Agent Platform。"
    : shared ? "使用此主机上 Provider 的登录。"
    : "添加独立账号后，可以选择新会话使用的账号。";
  const add = isAgy ? "保存当前账号" : shared ? "登录" : "添加账号";
  const disabled = !online || busy;
  return <SettingsGroup title={plugin.name} description={description} action={<Button kind="ghost"
    label={`刷新 ${plugin.name} 账号`} disabled={disabled} onPress={() => void run(() =>
      client().call("provider.accounts", { providerId }))}>⟳</Button>}>
    {isAgy && <View style={styles.accountContent}><AntigravityAuth client={client} online={online} /></View>}
    {!shared && <View style={ui.groupRow}>
      <View style={{ flex: 1 }}><Text style={styles.title}>主机默认登录</Text>
        {!accounts?.selected && <Text style={styles.hint}>当前使用</Text>}</View>
      {accounts?.selected && <Button disabled={disabled} onPress={() => void run(() =>
        client().call("provider.account.select", { providerId }))}>选择</Button>}
    </View>}
    {accounts?.accounts.map((account) => <View key={account.id} style={ui.groupRow}>
      <View style={{ flex: 1 }}>
        <Text style={styles.title}>{account.label}</Text>
        <Text style={styles.hint}>{accounts.selected === account.id ? "当前使用" :
          ({ ready: "已登录", pending: "等待登录", error: "登录未完成" })[account.status]}</Text>
      </View>
      {!shared && accounts.selected !== account.id && <Button disabled={disabled || account.status !== "ready"}
        onPress={() => void run(() => client().call("provider.account.select", { providerId, accountId: account.id }))}>选择</Button>}
      <SettingMenu label={`${account.label} 操作`} value="···" icon disabled={disabled}
        options={[{ id: "rename", label: "重命名" }, { id: "remove", label: "移除" }]}
        onSelect={(kind) => edit({ kind: kind === "rename" ? "rename" : "remove", account })} />
    </View>)}
    {accounts?.signIn && <View style={styles.accountContent}>
      <Text style={styles.hint}>{accounts.signIn.message}</Text>
      {accounts.signIn.code && <Text selectable style={styles.title}>{accounts.signIn.code}</Text>}
      {accounts.signIn.url && <Button onPress={() => void openProviderLink(accounts.signIn!.url!)
        .catch(() => setError("无法打开登录页面"))}>打开登录页面</Button>}
    </View>}
    <View style={[ui.groupRow, { justifyContent: "flex-start" }]}>
      <Button kind="ghost" disabled={disabled || !!accounts?.signIn} onPress={() => edit({ kind: "add" })}>＋ {add}</Button>
    </View>
    {!action && error && <View style={styles.accountContent}><ErrorText error={error} /></View>}
    {action && <Dialog title={action.kind === "add" ? add : action.kind === "rename" ? "重命名账号" : "移除账号"}
      close={() => { if (!busy) { setAction(undefined); setError(undefined); } }}>
      {action.kind === "remove" ? <Text style={styles.hint}>移除账号「{action.account.label}」？</Text>
        : <Field label="账号名称" value={label} onChange={setLabel} />}
      <ErrorText error={error} />
      <View style={[styles.actions, { justifyContent: "flex-end" }]}>
        <Button disabled={busy} onPress={() => { setAction(undefined); setError(undefined); }}>取消</Button>
        <Button kind="primary" disabled={disabled || (action.kind !== "remove" && !label.trim())} onPress={() => void run(() =>
          action.kind === "remove" ? client().call("provider.account.remove", { providerId, accountId: action.account.id })
            : action.kind === "rename" ? client().call("provider.account.rename", { providerId, accountId: action.account.id, label })
              : client().call("provider.account.add", { providerId, label }))}>{action.kind === "remove" ? "移除" : "保存"}</Button>
      </View>
    </Dialog>}
  </SettingsGroup>;
}

const antigravityMethods: Array<{ id: AntigravityChatAuth["method"]; label: string }> = [
  { id: "oauth-personal", label: "Google 个人账号" },
  { id: "oauth-business", label: "Gemini Enterprise" },
  { id: "gemini-api-key", label: "Gemini API Key" },
  { id: "agent-platform", label: "Google Agent Platform" },
];

function AntigravityAuth({ client, online }: { client(): ReturnType<Fleet["clientFor"]>; online?: boolean }) {
  const [status, setStatus] = useState<AntigravityChatAccount>();
  const [methodDraft, setMethod] = useState<AntigravityChatAuth["method"]>();
  const [cloudDraft, setCloud] = useState<{ project: string; location: string }>();
  const [key, setKey] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const access = useRef(client);
  access.current = client;
  useEffect(() => {
    if (!online) return;
    let active = true;
    const refresh = () => void access.current().call("provider.antigravity.auth", {}).then((next) => {
      if (active) setStatus(next);
    }).catch(() => {});
    refresh();
    const timer = setInterval(refresh, 1500);
    return () => { active = false; clearInterval(timer); };
  }, [online]);

  async function act(run: () => Promise<AntigravityChatAccount>) {
    setBusy(true);
    setError(undefined);
    try { setStatus(await run()); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  }

  const method = methodDraft ?? status?.auth.method ?? "oauth-personal";
  const saved = status?.auth;
  const cloud = cloudDraft ?? {
    project: saved && "gcpProject" in saved ? saved.gcpProject ?? "" : "",
    location: saved && "gcpLocation" in saved ? saved.gcpLocation ?? "" : "",
  };
  const phase = status?.flow?.phase;
  const flow = status?.flow;
  const inProgress = phase === "starting" || phase === "waiting" || phase === "verifying";
  const googleLogin = method === "oauth-personal" || method === "oauth-business";
  const needsCloud = method === "oauth-business" || method === "agent-platform";
  const invalid = method === "oauth-business" && (!cloud.project.trim() || !cloud.location.trim());
  const disabled = !online || !status || busy;

  function save(apiKey?: string | null) {
    void act(async () => {
      const auth: AntigravityChatAuth = needsCloud
        ? { method, gcpProject: cloud.project, gcpLocation: cloud.location }
        : { method };
      const next = await client().call("provider.antigravity.configure", { auth, apiKey });
      setMethod(undefined);
      setCloud(undefined);
      setKey("");
      return next;
    });
  }

  const phaseLabel = {
    starting: "正在启动 Google 登录", waiting: "等待 Google 验证码", verifying: "正在验证", signedIn: "Google 登录成功",
    cancelled: "登录已取消", failed: "登录失败", expired: "登录已超时",
  };

  return <View style={styles.editor}>
    <Text accessibilityRole="header" style={styles.title}>Antigravity Chat 登录</Text>
    <View style={styles.row}>
      <Text style={[styles.hint, { flex: 1 }]}>Chat 账号类型</Text>
      <SettingMenu label="Chat 账号类型" value={antigravityMethods.find((item) => item.id === method)?.label ?? method}
        options={antigravityMethods} disabled={disabled || inProgress}
        onSelect={(id) => { setMethod(antigravityMethods.find((item) => item.id === id)?.id); setCloud(undefined); }} />
    </View>
    {needsCloud && <>
      <Field label="Google Cloud 项目" value={cloud.project}
        onChange={(project) => setCloud({ ...cloud, project })} placeholder={method === "agent-platform" ? "留空使用主机 gcloud 项目" : undefined} />
      <Field label="Google Cloud 区域" value={cloud.location}
        onChange={(location) => setCloud({ ...cloud, location })} placeholder="例如 global" />
    </>}
    {method === "gemini-api-key" && <Field label="Gemini API Key" value={key} secret onChange={setKey}
      placeholder={status?.savedKey ? "已保存，留空保留" : status?.environmentKey ? "使用主机环境变量" : "输入 API Key"} />}
    {method === "agent-platform" && <Text style={styles.hint}>使用 Agent 主机上的 Google 应用默认凭据。</Text>}
    <View style={styles.actions}>
      <Button disabled={disabled || invalid || inProgress} onPress={() => save(key.trim() || undefined)}>保存 Chat 登录方式</Button>
      {method === "gemini-api-key" && status?.savedKey &&
        <Button disabled={disabled || inProgress} onPress={() => save(null)}>移除已保存的 Key</Button>}
      {googleLogin && <Button disabled={disabled || inProgress || method !== status?.auth.method || Boolean(cloudDraft)} onPress={() => {
        setCode("");
        void act(() => client().call("provider.antigravity.login", {}));
      }}>登录主机 Google 账号</Button>}
    </View>
    {phase && <Text style={styles.hint}>{phaseLabel[phase]}</Text>}
    {flow?.id && inProgress && <>
      {phase === "waiting" && <>
        {flow.url && <Button onPress={() => {
          const open = desktopBridge ? desktopBridge.openExternal(flow.url!) : Linking.openURL(flow.url!);
          void open.catch(() => setError("无法打开 Google 登录页面"));
        }}>打开 Google 登录页面</Button>}
        <Field label="Google 验证码或回调页地址" value={code} onChange={setCode} secret />
      </>}
      <View style={styles.actions}>
        {phase === "waiting" && <Button kind="primary" disabled={disabled || !code.trim()} onPress={() => void act(async () => {
          const next = await client().call("provider.antigravity.answer", { flowId: flow.id!, answer: code.trim() });
          setCode("");
          return next;
        })}>提交验证码</Button>}
        <Button disabled={disabled} onPress={() => void act(() => client().call("provider.antigravity.cancel", { flowId: flow.id! }))}>取消 Google 登录</Button>
      </View>
    </>}
    <ErrorText error={error ?? flow?.error} />
  </View>;
}

function UpdateSettings({ updates }: { updates: ReturnType<typeof useReleaseUpdates> }) {
  const { state } = updates;
  return <View style={styles.editor}>
    <Text style={styles.title}>AgentBoard2 {state.installed}</Text>
    {state.kind === "current" && <Text style={styles.hint}>当前已是最新版本</Text>}
    {state.kind === "downloading" && <Text style={styles.hint}>
      正在下载 {state.version}{state.percent === undefined ? "" : ` · ${Math.round(state.percent)}%`}
    </Text>}
    {state.kind === "downloaded" && <Text style={styles.hint}>新版本 {state.version} 已下载</Text>}
    <ErrorText error={state.message} />
    <View style={styles.actions}>
      <Button disabled={state.kind === "checking" || state.kind === "downloading" || Boolean(desktopBridge && state.kind === "downloaded")}
        onPress={() => void updates.check()}>
        {state.kind === "checking" ? "检查中" : "检查更新"}
      </Button>
      {state.kind === "downloaded" &&
        <Button kind="primary" onPress={() => void updates.open()}>
          {desktopBridge ? "重启并安装" : "安装更新"}
        </Button>}
      <Button onPress={() => void (desktopBridge ? desktopBridge.openExternal(releasePage) : Linking.openURL(releasePage))}>发行记录</Button>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  layout: { flexDirection: "row", gap: 14, height: 650, maxHeight: "87%", minHeight: 0 },
  navigation: { width: 178, borderRightWidth: 1, borderColor: palette.edge, gap: 4, paddingRight: 9 },
  mobileNavigation: { width: "100%", flexDirection: "row", flexWrap: "wrap", borderRightWidth: 0, borderBottomWidth: 1, paddingBottom: 7 },
  navItem: { paddingHorizontal: 10, paddingVertical: 9, borderRadius: 7 },
  navSelected: { backgroundColor: palette.accentSoft },
  pageTitle: { fontSize: 18, fontWeight: "700", color: palette.ink, flex: 1 },
  accountContent: { padding: 10, borderTopWidth: 1, borderColor: palette.edge, gap: 7 },
  row: { flexDirection: "row", alignItems: "center", gap: 7 },
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 7 },
  title: { fontSize: 14, fontWeight: "700", color: palette.ink },
  hint: { fontSize: 12, color: palette.secondary },
  editor: { padding: 12, gap: 8, backgroundColor: palette.canvas, borderRadius: 8 },
});
