import AsyncStorage from "@react-native-async-storage/async-storage";
import { nativeApplicationVersion } from "expo-application";
import { useEffect, useRef, useState } from "react";
import { Linking, Platform, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import type { AntigravityChatAccount, AntigravityChatAuth, ProviderAccounts, ProviderConfig, ProviderInfo } from "@agentboard2/protocol";
import { desktopBridge } from "./connectionStorage";
import { ChoiceList } from "./forms";
import { Button, Dialog, ErrorText, Field, palette } from "./ui";
import { checkAndroidUpdate, releasePage, type UpdateState } from "./updates";
import type { useFleet } from "./useFleet";

type Fleet = ReturnType<typeof useFleet>;
const installed = nativeApplicationVersion ?? "0.0.1";
const ignoreKey = "agentboard2:update-ignore";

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
    if (Platform.OS !== "android") return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setState({ kind: "checking", installed });
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const next = await checkAndroidUpdate(installed, fetch, controller.signal);
      if (request.current === controller) setState(next);
    } catch (err) {
      if (request.current === controller) {
        setState({ kind: "error", installed, message: err instanceof Error ? err.message : String(err) });
      }
    } finally { clearTimeout(timer); }
  };
  useEffect(() => {
    void AsyncStorage.getItem(ignoreKey).then((value) => setIgnored(value ?? undefined)).catch(() => {});
    if (desktopBridge) {
      void desktopBridge.update("status").then((value) => { if (value) setState(value); }).catch(() => {});
      return desktopBridge.onUpdate(setState);
    }
    if (Platform.OS === "android") {
      const timer = setTimeout(() => void check(), 4500);
      return () => { clearTimeout(timer); request.current?.abort(); };
    }
  }, []);
  const open = async () => {
    if (desktopBridge && state.kind === "available") await desktopBridge.update("download");
    else if (desktopBridge && state.kind === "downloaded") await desktopBridge.update("install");
    else if (state.url) await Linking.openURL(state.url);
  };
  const dismiss = () => {
    if (!state.version) return;
    setIgnored(state.version);
    void AsyncStorage.setItem(ignoreKey, state.version).catch(() => {});
  };
  return { state, show: Boolean(state.version && state.version !== ignored && state.kind === "available"), check, open, dismiss };
}

export function SettingsPanel({ fleet, close, primaryMachine, updates, initial = "providers" }: {
  fleet: Fleet;
  close(): void;
  primaryMachine?: string;
  updates: ReturnType<typeof useReleaseUpdates>;
  initial?: "providers" | "updates";
}) {
  const [section, setSection] = useState(initial);
  const [key, setKey] = useState(primaryMachine ?? "");
  const machine = fleet.machines.find((item) => item.key === key) ?? fleet.machines.find((item) => item.status === "online");
  const selectedKey = machine?.key;
  const online = machine?.status === "online";
  const [chosenProvider, setChosenProvider] = useState<string>();
  const providers = machine?.snapshot?.providers ?? [];
  const selectedProvider = providers.find((provider) => provider.id === chosenProvider);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();
  const access = useRef(fleet.clientFor);
  access.current = fleet.clientFor;
  const client = () => {
    if (!selectedKey) throw new Error("请先连接运行 Agent 的机器");
    return access.current(selectedKey);
  };
  const detect = async () => {
    setWorking(true);
    setError(undefined);
    try { await client().call("provider.detect", {}); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setWorking(false); }
  };
  useEffect(() => {
    if (section === "providers" && online) void detect();
  }, [selectedKey, section, online]);

  return <Dialog title="设置" close={close}>
    <ChoiceList options={[{ id: "providers", label: "Provider" }, { id: "updates", label: "应用更新" }]}
      selected={section} onChange={(id) => setSection(id === "updates" ? "updates" : "providers")} />
    <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 570, flexGrow: 0, flexShrink: 1 }}
      contentContainerStyle={{ gap: 10, paddingBottom: 4 }}>
      {section === "updates" ? <UpdateSettings updates={updates} /> : <>
        <ChoiceList options={fleet.machines.map(({ key, name }) => ({ id: key, label: name }))}
          selected={selectedKey ?? ""} onChange={setKey} />
        <View style={styles.row}>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>Agent Provider</Text>
            <Text style={styles.hint}>{online ? "检测此主机的 CLI 与聊天协议" : "请先连接机器"}</Text>
          </View>
          <Button onPress={() => void detect()} disabled={!online || working}>{working ? "检测中" : "重新检测"}</Button>
        </View>
        <ErrorText error={error} />
        {selectedProvider && selectedKey && <ProviderEditor key={`${selectedKey}/${selectedProvider.id}`} plugin={selectedProvider}
          client={client} online={online} close={() => setChosenProvider(undefined)} />}
        {!selectedProvider && [...providers].sort((a, b) =>
          Number(Boolean(b.detection?.installed)) - Number(Boolean(a.detection?.installed))).map((provider) =>
          <View key={provider.id} style={styles.provider}>
            <View style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text style={styles.title}>{provider.name}{provider.default ? " · 默认" : ""}</Text>
                <Text numberOfLines={2} style={styles.hint}>
                  {provider.detection?.installed ? `${provider.detection.version ?? "已安装"} · ${provider.detection.chat ? "聊天可用" : "CLI"}`
                    : provider.detection ? "未安装" : "未检测"}
                </Text>
              </View>
              <Switch accessibilityLabel={`启用 ${provider.name}`} value={provider.enabled} disabled={!online}
                onValueChange={(enabled) => void client().call("provider.set", { providerId: provider.id, config: { enabled } })
                  .catch((problem: unknown) => setError(String(problem)))} />
              <Button label={`配置 ${provider.name}`} onPress={() => setChosenProvider(provider.id)}>配置</Button>
            </View>
          </View>)}
      </>}
    </ScrollView>
  </Dialog>;
}

function ProviderEditor({ plugin, client, online, close }: {
  plugin: ProviderInfo;
  client(): ReturnType<Fleet["clientFor"]>;
  online?: boolean;
  close(): void;
}) {
  const [command, setCommand] = useState(plugin.command);
  const [args, setArgs] = useState(JSON.stringify(plugin.args));
  const [env, setEnv] = useState("");
  const [surface, setSurface] = useState(plugin.surface ?? "chat");
  const [approval, setApproval] = useState(plugin.approval ?? "manual");
  const [accounts, setAccounts] = useState<ProviderAccounts>();
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const access = useRef(client);
  access.current = client;
  const providerId = plugin.id;
  useEffect(() => {
    if (!online) return;
    let live = true;
    const tick = () => void access.current().call("provider.accounts", { providerId }).then((value) => {
      if (live) setAccounts(value);
    }).catch(() => {});
    tick();
    const interval = setInterval(tick, 2000);
    return () => { live = false; clearInterval(interval); };
  }, [online, providerId]);

  async function act(callback: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try { await callback(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  function save() {
    void act(async () => {
      const values: unknown = JSON.parse(args);
      if (!Array.isArray(values) || values.some((value) => typeof value !== "string")) throw new Error("启动参数必须为字符串数组");
      const environment: ProviderConfig["env"] = env.trim() ? JSON.parse(env) as ProviderConfig["env"] : undefined;
      await client().call("provider.set", { providerId, config: {
        command, args: values, surface, approval, ...(environment && { env: environment }),
      } });
      setEnv("");
    });
  }
  const openUrl = (url: string) => desktopBridge ? desktopBridge.openExternal(url) : Linking.openURL(url);

  return <View style={styles.editor}>
    <View style={styles.row}><Text style={[styles.title, { flex: 1 }]}>{plugin.name}</Text><Button onPress={close}>返回</Button></View>
    {plugin.detection?.path && <Text selectable style={styles.hint}>{plugin.detection.path}</Text>}
    {plugin.detection?.detail && <Text style={styles.hint}>{plugin.detection.detail}</Text>}
    <Field label="可执行命令" value={command} onChange={setCommand} />
    <Field label="启动参数 JSON" value={args} onChange={setArgs} />
    <Field label="替换环境变量 JSON（可选）" value={env} onChange={setEnv} secret
      placeholder={plugin.envKeys.length ? plugin.envKeys.join(", ") : "留空保留当前值"} />
    <Text style={styles.hint}>新会话的默认界面</Text>
    <ChoiceList options={[{ id: "chat", label: "Chat" }, { id: "cli", label: "CLI" }]} selected={surface}
      onChange={(value) => setSurface(value === "cli" ? "cli" : "chat")} />
    <Text style={styles.hint}>新会话的权限策略</Text>
    <ChoiceList options={[{ id: "manual", label: "手动审批" }, { id: "automatic", label: "按 Agent 自动处理" }]}
      selected={approval} onChange={(value) => setApproval(value === "automatic" ? "automatic" : "manual")} />
    <View style={styles.actions}>
      <Button kind="primary" disabled={!online || busy || !command.trim()} onPress={save}>保存配置</Button>
      <Button disabled={!online || busy || !plugin.enabled} onPress={() => void act(() =>
        client().call("provider.default", { providerId: plugin.default ? undefined : providerId }))}>
        {plugin.default ? "取消默认" : "设为默认"}</Button>
      {plugin.installUrl && <Button onPress={() => void act(() => openUrl(plugin.installUrl!))}>安装说明</Button>}
    </View>
    {plugin.accountSupport === "antigravity" && <AntigravityAuth client={client} online={online} />}
    <Text accessibilityRole="header" style={styles.title}>账号</Text>
    <View style={styles.row}>
      <Text style={[styles.hint, { flex: 1 }]}>{plugin.accountSupport === "isolated"
        ? "可以为此 Provider 保留多个独立登录"
        : "此 Provider 使用主机共享的登录"}</Text>
      {plugin.accountSupport !== "provider" && <Button disabled={!online || busy || !accounts?.selected} onPress={() => void act(async () => {
        setAccounts(await client().call("provider.account.select", { providerId }));
      })}>使用主机登录</Button>}
    </View>
    {accounts?.accounts.map((account) => <View key={account.id} style={styles.row}>
      <View style={{ flex: 1 }}>
        <Text style={styles.title}>{account.label}</Text>
        <Text style={styles.hint}>{accounts.selected === account.id ? "当前账号" :
          ({ ready: "已登录", pending: "等待登录", error: "登录未完成" })[account.status]}</Text>
      </View>
      {plugin.accountSupport !== "provider" && <Button disabled={!online || busy || account.status !== "ready" || accounts.selected === account.id}
        onPress={() => void act(async () => setAccounts(await client().call("provider.account.select", { providerId, accountId: account.id })))}>切换</Button>}
      <Button disabled={!online || busy} onPress={() => void act(async () =>
        setAccounts(await client().call("provider.account.remove", { providerId, accountId: account.id })))}>移除</Button>
    </View>)}
    {plugin.accountSupport ? <>
      <Field label="新账号的显示名称" value={label} onChange={setLabel} />
      <Button disabled={!online || busy || !label.trim() || !!accounts?.signIn} onPress={() => void act(async () => {
        setAccounts(await client().call("provider.account.add", { providerId, label }));
        setLabel("");
      })}>{plugin.accountSupport === "antigravity" ? "保存当前 agy 登录"
          : plugin.accountSupport === "provider" ? "登录或更换主机账号" : "添加并登录"}</Button>
    </> : <Text style={styles.hint}>在运行 Agent 的机器上，通过官方 CLI 管理此 Provider 的登录。</Text>}
    {accounts?.signIn && <View style={styles.editor}>
      <Text style={styles.hint}>{accounts.signIn.message}</Text>
      {accounts.signIn.code && <Text selectable style={styles.title}>{accounts.signIn.code}</Text>}
      {accounts.signIn.url && <Button onPress={() => void act(() => openUrl(accounts.signIn!.url!))}>打开登录页面</Button>}
    </View>}
    <ErrorText error={error} />
  </View>;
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
    <ChoiceList options={antigravityMethods} selected={method}
      onChange={(id) => setMethod(antigravityMethods.find((item) => item.id === id)?.id)} />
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
    {state.version && <Text style={styles.hint}>新版本 {state.version}{state.kind === "downloading" ? ` · 已下载 ${Math.round(state.percent ?? 0)}%` : ""}</Text>}
    <ErrorText error={state.message} />
    <View style={styles.actions}>
      <Button disabled={state.kind === "checking" || state.kind === "downloading"} onPress={() => void updates.check()}>
        {state.kind === "checking" ? "检查中" : "检查更新"}
      </Button>
      {(state.kind === "available" || state.kind === "downloaded") &&
        <Button kind="primary" onPress={() => void updates.open()}>
          {state.kind === "downloaded" ? "重启并安装" : desktopBridge ? "下载更新" : "打开下载页"}
        </Button>}
      <Button onPress={() => void (desktopBridge ? desktopBridge.openExternal(releasePage) : Linking.openURL(releasePage))}>发行记录</Button>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 7 },
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 7 },
  title: { fontSize: 14, fontWeight: "700", color: palette.ink },
  hint: { fontSize: 12, color: palette.secondary },
  provider: { padding: 10, borderRadius: 8, borderWidth: 1, borderColor: palette.edge },
  editor: { padding: 12, gap: 8, backgroundColor: palette.canvas, borderRadius: 8 },
});
