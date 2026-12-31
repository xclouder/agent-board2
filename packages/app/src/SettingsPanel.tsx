import AsyncStorage from "@react-native-async-storage/async-storage";
import { nativeApplicationVersion } from "expo-application";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BackHandler, Keyboard, Linking, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View, useWindowDimensions } from "react-native";
import type { AntigravityChatAccount, AntigravityChatAuth, Project, ProviderAccount, ProviderAccounts, ProviderInfo } from "@agentboard2/protocol";
import { PluginSettings, type usePanelPlugins } from "./PanelPlugins";
import { AccountPanel } from "./AccountPanel";
import { ComposerIcon } from "./ComposerIcons";
import { MobileSettings } from "./MobileSettings";
import { LibraryPanel } from "./LibraryPanel";
import { canManageTeams } from "./teamNavigation";
import { ProjectParentSettings, setRecentCount, useRecentCount } from "./ProjectPicker";
import { defaultRecentCount, maxRecentCount } from "./recentProjects";
import { desktopBridge } from "./connectionStorage";
import { setChatDiffVisible, setChatLinkPreviews, setChatLinksInApp, setChatMarkNewMessages, setChatScrollOnSend, setChatWorkspaceVisible,
  useChatDiffVisible, useChatLinkPreviews, useChatLinksInApp, useChatMarkNewMessages, useChatScrollOnSend, useChatTextSize, useChatWorkspaceVisible } from "./chatDisplayPreferences";
import { ChatLayoutChoices, ChatTextSizePicker } from "./ChatLayoutChoices";
import { chatWidths, setChatWidth, useChatWidth } from "./chatWidthPreference";
import { DictationSettings } from "./DictationSetup";

import { DiagnosticsPanel } from "./DiagnosticsPanel";
import { openProviderLink, ProviderCatalog, SettingMenu, SettingsGroup, ui } from "./ProviderSettings";
import { invalidateProviderModels } from "./providerModelsCache";
import { Button, Dialog, ErrorText, Field, palette } from "./ui";
import { checkAndroidUpdate, releasePage, type UpdateState } from "./updates";
import { downloadAndroidApk, installAndroidApk } from "./androidUpdateInstall";
import type { File } from "expo-file-system";
import { DesktopShortcutSettings } from "./QuickAskTriggers";
import { QuickAskSettings } from "./QuickAsk";
import { ReplyDetailPicker } from "./ReplyDetailPicker";
import type { useFleet } from "./useFleet";

type Fleet = ReturnType<typeof useFleet>;
const installed = nativeApplicationVersion ?? "0.0.37";
const ignoreKey = "agentboard2:update-ignore";

export function useReleaseUpdates() {
  const [state, setState] = useState<UpdateState>({ kind: "idle", installed });
  const [ignored, setIgnored] = useState<string>();
  const request = useRef<AbortController | undefined>(undefined);
  const androidAction = useRef<AbortController | undefined>(undefined);
  const androidPackage = useRef<{ version?: string; file: File }>(undefined);
  const check = async () => {
    if (desktopBridge) {
      const next = await desktopBridge.update("check");
      if (next) setState(next);
      return;
    }
    if (Platform.OS !== "android" || androidAction.current) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setState({ kind: "checking", installed });
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const next = await checkAndroidUpdate(installed, fetch, controller.signal);
      if (request.current !== controller) return;
      clearTimeout(timer);
      if (next.kind === "available" && next.apk) await download(next);
      else setState(next);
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
      return () => { clearTimeout(timer); request.current?.abort(); androidAction.current?.abort(); };
    }
  }, []);
  async function download(update: UpdateState) {
    if (androidAction.current) return;
    const controller = new AbortController();
    androidAction.current = controller;
    try {
      const cached = androidPackage.current;
      if (!cached || cached.version !== update.version || !cached.file.exists) {
        setState({ ...update, kind: "downloading" });
        const file = await downloadAndroidApk(update, controller.signal, (percent) => {
          if (!controller.signal.aborted) setState((current) => current.kind === "downloading" && current.percent !== percent
            ? { ...current, percent } : current);
        });
        if (controller.signal.aborted) return;
        androidPackage.current = { version: update.version, file };
      }
      setState({ ...update, kind: "downloaded", message: undefined });
    } catch (error) {
      if (!controller.signal.aborted) setState({ ...update, kind: "available",
        message: error instanceof Error ? error.message : String(error) });
    } finally { androidAction.current = undefined; }
  }
  const open = async () => {
    if (desktopBridge && state.kind === "downloaded") await desktopBridge.update("install");
    else if (Platform.OS === "android" && state.apk) {
      if (androidAction.current) return;
      const cached = androidPackage.current;
      if (state.kind !== "downloaded" || !cached?.file.exists || cached.version !== state.version) {
        await download(state);
        return;
      }
      androidAction.current = new AbortController();
      try { await installAndroidApk(cached.file); }
      catch (error) { setState({ ...state, message: error instanceof Error ? error.message : String(error) }); }
      finally { androidAction.current = undefined; }
    } else if (state.url) await Linking.openURL(state.url);
  };
  const dismiss = () => {
    if (!state.version) return;
    setIgnored(state.version);
    void AsyncStorage.setItem(ignoreKey, state.version).catch(() => {});
  };
  return { state, show: Boolean(state.version && state.version !== ignored && state.kind === "downloaded"), check, open, dismiss };
}

const pages = [
  { id: "providers", label: "Agents", icon: "bot", group: "执行环境" },
  { id: "accounts", label: "AI Provider 账号", icon: "user" },
  { id: "projects", label: "项目", icon: "folder" },
  { id: "library", label: "能力库", icon: "branch", group: "能力与扩展" },
  { id: "plugins", label: "插件管理", icon: "tool" },
  { id: "chat", label: "聊天", icon: "comment", group: "使用偏好" },
  { id: "shortcuts", label: "快捷键", icon: "board" },
  { id: "ask", label: "快速问答", icon: "question" },
  { id: "voice", label: "语音输入", icon: "mic" },
  { id: "devices", label: "账号与设备", icon: "computer", group: "账号与应用" },
  { id: "diagnostics", label: "调试与诊断", icon: "connection" },
  { id: "updates", label: "应用更新", icon: "download" },
] as const;
export type SettingsItem = typeof pages[number];
export type SettingsPage = SettingsItem["id"];

export function SettingsPanel({ plugins, pluginId, fleet, close, server, address, newTask, primaryMachine, project, updates, initial }: {
  fleet: Fleet;
  close(): void;

  primaryMachine?: string;
  project?: Project;
  updates: ReturnType<typeof useReleaseUpdates>;
  plugins: ReturnType<typeof usePanelPlugins>;
  pluginId?: string;
  initial?: SettingsPage;
  server?: string;
  address(server?: string): void;
  newTask(): void;
}) {
  const [section, setSection] = useState<SettingsPage>(initial ?? "providers");
  const [showPage, setShowPage] = useState(!!initial);
  const [key, setKey] = useState(primaryMachine ?? "");
  const machine = fleet.machines.find((item) => item.key === key)
    ?? fleet.machines.find((item) => item.status === "online") ?? fleet.machines[0];
  const { width, height } = useWindowDimensions();
  const compact = width < 760 || (Platform.OS !== "web" && height < 600);
  const canPop = compact && showPage && !initial;
  function back() {
    if (!canPop) return close();
    setShowPage(false);
    address(undefined);
  }
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (Keyboard.isVisible()) Keyboard.dismiss();
      else back();
      return true;
    });
    return () => subscription.remove();
  }, [canPop, address, close]);
  function select(page: SettingsPage) {
    address(page === "devices" ? fleet.account.session?.server ?? "" : undefined);
    setSection(page);
    setShowPage(true);
  }
  const projectMachine = fleet.machines.find(({ key }) => key === primaryMachine);
  const vocabularyProject = project && projectMachine?.snapshot?.capabilities?.dictationVocabulary ?
    { project, client: fleet.connectedClient(projectMachine.key) } : undefined;
  const client = () => {
    if (!machine) throw new Error("请先连接运行 Agent 的机器");
    return fleet.clientFor(machine.key);
  };
  const localPage = section === "library" || section === "devices";
  const available = pages.filter(({ id }) => (id !== "plugins" || !!desktopBridge) &&
    (id !== "shortcuts" || !!(desktopBridge?.boardShortcut || desktopBridge?.boardMiddleClick)) &&
    (id !== "library" || Platform.OS === "web") && (id !== "voice" || Platform.OS === "web") &&
    (id !== "diagnostics" || Platform.OS === "android"));
  const sharedHost = ["providers", "accounts", "projects", "diagnostics", "library"].includes(section);
  const libraryClient = machine?.status === "online" && canManageTeams(machine) && fleet.connectedClient(machine.key);
  const title = pages.find(({ id }) => id === section)!.label;
  const host = sharedHost && machine && <SettingMenu label="Agent 主机" value={machine.name}
    options={fleet.machines.map(({ key, name }) => ({ id: key, label: name }))} onSelect={setKey} />;
  const content = <View style={[styles.content, compact && {padding:12}]}>
    {!compact && <View style={styles.row}>
      <Text accessibilityRole="header" style={styles.pageTitle}>{title}</Text>
      {host}
    </View>}
    {section === "devices" && <AccountPanel fleet={fleet} server={server ?? ""} address={address} close={close} />}
    {section === "library" && (machine?.snapshot && libraryClient ?
      <LibraryPanel key={machine.key} fleet={fleet} hostKey={machine.key} client={libraryClient} snapshot={machine.snapshot} />
      : <ErrorText error="请选择在线且有权限管理能力库的个人主机" />)}
    {!localPage && <ScrollView key={section} keyboardShouldPersistTaps="handled" accessibilityLabel="设置内容"
      style={{flex:1}} contentContainerStyle={{gap:14,paddingBottom:24}}>
    {section === "diagnostics" ? <DiagnosticsPanel key={machine?.key} machine={machine} client={machine && fleet.connectedClient(machine.key)} version={installed} /> :
      section === "updates" ? <UpdateSettings updates={updates} /> :
      section === "plugins" ? <PluginSettings manager={plugins} initial={pluginId} /> :
      section === "shortcuts" && (desktopBridge?.boardShortcut || desktopBridge?.boardMiddleClick) ? <>
        {desktopBridge.boardShortcut && <DesktopShortcutSettings
          shortcut={desktopBridge.boardShortcut} defaultKey="Ctrl+Shift+K" title="全局看板"
          description="应用运行时，从任意窗口唤起主窗口并切换到全局看板。" />}
        {desktopBridge.boardMiddleClick && <BoardMiddleClickSettings toggle={desktopBridge.boardMiddleClick} />}
      </> :
      section === "ask" ? <QuickAskSettings fleet={fleet} /> :
      section === "chat" ? <ChatSettings fleet={fleet} /> :
      section === "voice" ? <DictationSettings client={fleet.connectedClient("local")} scope={vocabularyProject} /> :
      section === "projects" ? <>
        <RecentProjectSettings />
        {machine ? <ProjectParentSettings key={machine.key} machine={machine} client={fleet.connectedClient(machine.key)} />
          : <Text style={styles.hint}>请先连接运行 Agent 的机器。</Text>}
      </> : !machine
      ? <Text style={styles.hint}>请先连接运行 Agent 的机器。</Text>
      : section === "providers"
        ? <ProviderCatalog key={machine.key} machine={machine} client={client} />
        : <ProviderAccountsPanel key={machine.key} machine={machine} client={client} />}
    </ScrollView>}
  </View>;
  if (compact) return <MobileSettings pages={available} title={title} host={host} open={showPage} direct={!!initial}
    select={select} back={back} newTask={newTask}>{content}</MobileSettings>;
  return <View style={styles.layout}>
    <View style={styles.navigation}>
      <View style={styles.brand}>
        <ComposerIcon name="settings" color="#b7b2ff" size={22} />
        <Text style={styles.brandText}>设置</Text>
      </View>
      <ScrollView style={{flex:1}} contentContainerStyle={{gap:4}}>
        <Pressable accessibilityRole="button" onPress={close} style={styles.navItem}>
          <ComposerIcon name="back" color={palette.onDark} /><Text style={styles.navText}>返回工作台</Text>
        </Pressable>
        {available.map(item => <View key={item.id}>
          {"group" in item && <Text style={styles.group}>{item.group}</Text>}
          <Pressable accessibilityRole="button" accessibilityLabel={item.label} accessibilityState={{ selected: section === item.id }}
            onPress={() => { if (section !== item.id) select(item.id); }}
            style={({pressed})=>[styles.navItem, (pressed || section === item.id) && styles.navSelected]}>
            <ComposerIcon name={item.icon} color="#b7b2ff" />
            <Text style={styles.navText}>{item.label}</Text>
          </Pressable>
        </View>)}
      </ScrollView>
    </View>
    <View style={{flex:1, minWidth:0}}>
      <View style={styles.topbar}>
        <Text style={styles.hint}>工作台　›　设置</Text>
        <Button kind="primary" label="新建任务" onPress={newTask}>＋ 新建任务</Button>
      </View>
      {content}
    </View>
  </View>;
}

function RecentProjectSettings() {
  const count = useRecentCount();
  const options = Array.from({ length: maxRecentCount + 1 }, (_, n) => ({
    id: String(n), label: n === 0 ? "关闭" : n === defaultRecentCount ? `${n} 个（推荐）` : `${n} 个`,
  }));
  return <SettingsGroup title="最近项目" description="执行设置按主机列出最近选过或有任务、聊天更新的项目。">
    <View style={ui.groupRow}>
      <Text style={[ui.label, { flex: 1 }]}>本设备显示数量</Text>
      <SettingMenu label="最近项目显示数量" value={options[count].label} options={options}
        onSelect={id => setRecentCount(Number(id))} />
    </View>
  </SettingsGroup>;
}

function ChatSettingsRow({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return <View style={[ui.groupRow, styles.chatSettingsRow]}>
    <View style={styles.chatSettingCopy}>
      <Text style={ui.label}>{title}</Text>
      {hint && <Text style={ui.hint}>{hint}</Text>}
    </View>
    {children}
  </View>;
}

const chatSwitchColors = { true: palette.accent, false: palette.edge };

function ChatSettingsSwitch({ title, hint, label = title, value, onChange, disabled }: {
  title: string; hint?: string; label?: string; value: boolean; onChange(value: boolean): void; disabled?: boolean;
}) {
  return <ChatSettingsRow title={title} hint={hint}>
    <Switch accessibilityLabel={label} value={value} onValueChange={onChange} disabled={disabled}
      trackColor={chatSwitchColors} thumbColor={palette.paper} />
  </ChatSettingsRow>;
}

function BoardMiddleClickSettings({ toggle }: {
  toggle(enabled?: boolean): Promise<{ enabled: boolean; active: boolean; supported: boolean }>;
}) {
  const [state, setState] = useState<{ enabled: boolean; active: boolean; supported: boolean }>();
  const [error, setError] = useState<string>();
  async function update(enabled?: boolean) {
    setError(undefined);
    try { setState(await toggle(enabled)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  }
  useEffect(() => { void update(); }, [toggle]);
  return <SettingsGroup title="双击鼠标滚轮"
    description="应用运行时，从任意窗口连续两次按下鼠标滚轮，唤起主窗口并切换到全局看板。">
    <ChatSettingsSwitch
      title="全局连续两次按鼠标滚轮打开全局看板"
      hint={state?.supported === false ? "当前系统暂不支持全局鼠标中键监听。" : "与全局看板键盘快捷键等效，不会拦截原有中键操作。"}
      value={Boolean(state?.enabled)}
      disabled={!state || !state.supported}
      onChange={(enabled) => void update(enabled)}
    />
    {(error || (state?.supported && state.enabled && !state.active)) && <View style={styles.chatSettingsError}>
      <ErrorText error={error ?? "全局鼠标滚轮监听未生效，请重启应用后重试"} />
    </View>}
  </SettingsGroup>;
}

function ChatSettings({ fleet }: { fleet: Fleet }) {
  const visible = useChatDiffVisible();
  const workspaceVisible = useChatWorkspaceVisible();
  const width = useChatWidth();
  const textSize = useChatTextSize();
  const markNewMessages = useChatMarkNewMessages();
  const scrollOnSend = useChatScrollOnSend();
  const linksInApp = useChatLinksInApp();
  const linkPreviews = useChatLinkPreviews();
  const local = fleet.machines.find(({ key }) => key === "local");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  async function configure(method: "chat.resume.search.configure" | "chat.readRestriction.configure", enabled: boolean) {
    setSaving(true);
    setError(undefined);
    try { await fleet.clientFor("local").call(method, { enabled }); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setSaving(false); }
  }
  return <>
    <SettingsGroup title="回复显示" description="适用于本设备上的所有会话，可在会话菜单中随时切换。">
      <ReplyDetailPicker />
    </SettingsGroup>
    <SettingsGroup title="布局">
      {Platform.OS === "web" && <ChatSettingsRow title="聊天宽度" hint="设置宽窗格中消息和输入框的最大宽度。">
        <ChatLayoutChoices label="聊天宽度" options={chatWidths} value={width} onChange={setChatWidth} />
      </ChatSettingsRow>}
      <ChatSettingsRow title="消息字号" hint={`当前字号为 ${textSize}，适用于本设备上的所有会话。`}>
        <ChatTextSizePicker size={textSize} />
      </ChatSettingsRow>
    </SettingsGroup>
    <SettingsGroup title="消息区">
      {Platform.OS === "web" && <>
        <ChatSettingsSwitch title="发送时滚动到最新消息" hint="发送后跳到最新消息并跟随回复。关闭后保持当前位置。"
          value={scrollOnSend} onChange={setChatScrollOnSend} />
        <ChatSettingsSwitch title="返回聊天时标记新消息" hint="用「新消息」分隔线标记离开期间收到的消息。"
          value={markNewMessages} onChange={setChatMarkNewMessages} />
        <ChatSettingsSwitch title="链接预览" label="切换链接预览" hint="悬停时由会话所在主机请求网页并显示预览。"
          value={linkPreviews} onChange={setChatLinkPreviews} />
      </>}
      <ChatSettingsSwitch title="显示每轮文件变更汇总" value={visible} onChange={setChatDiffVisible} />
    </SettingsGroup>
    {Platform.OS === "web" && desktopBridge?.chatBrowserPartition && <SettingsGroup title="浏览器">
      <ChatSettingsSwitch title="在内置浏览器打开聊天链接" hint="Ctrl＋点击使用首选浏览器，Ctrl＋Shift＋点击使用另一个浏览器。"
        value={linksInApp} onChange={setChatLinksInApp} />
    </SettingsGroup>}
    {Platform.OS === "web" && <SettingsGroup title="输入框">
      <ChatSettingsSwitch title="显示工作区详情" value={workspaceVisible} onChange={setChatWorkspaceVisible} />
    </SettingsGroup>}
    {local?.snapshot?.chatReadRestricted !== undefined && <SettingsGroup title="文件读取">
      <ChatSettingsSwitch title="限制聊天文件读取范围"
        hint="开启后，只能读取工作区或当前会话中 Agent 提供的文件。关闭后，已连接的设备也能通过绝对路径读取本机工作区外的普通文件。"
        value={local.snapshot.chatReadRestricted} disabled={saving || local.status !== "online"}
        onChange={(enabled) => void configure("chat.readRestriction.configure", enabled)} />
    </SettingsGroup>}
    {local?.snapshot?.resumeSearch && <SettingsGroup title="会话历史">
      <ChatSettingsSwitch title="全文搜索" label="会话全文搜索" hint="为本机应用会话及支持的 CLI 会话建立索引，本人已连接的设备也可搜索。"
        value={local.snapshot.resumeSearch.enabled} disabled={saving || local.status !== "online"}
        onChange={(enabled) => void configure("chat.resume.search.configure", enabled)} />
    </SettingsGroup>}
    {error && <View style={styles.chatSettingsError}><ErrorText error={error} /></View>}
  </>;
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
      {accounts?.selected && <Button disabled={disabled} onPress={() => void run(async () => {
        const targetClient = client();
        const next = await targetClient.call("provider.account.select", { providerId });
        invalidateProviderModels(targetClient, providerId);
        return next;
      })}>选择</Button>}
    </View>}
    {accounts?.accounts.map((account) => <View key={account.id} style={ui.groupRow}>
      <View style={{ flex: 1 }}>
        <Text style={styles.title}>{account.label}</Text>
        <Text style={styles.hint}>{accounts.selected === account.id ? "当前使用" :
          ({ ready: "已登录", pending: "等待登录", error: "登录未完成" })[account.status]}</Text>
      </View>
      {!shared && accounts.selected !== account.id && <Button disabled={disabled || account.status !== "ready"}
        onPress={() => void run(async () => {
          const targetClient = client();
          const next = await targetClient.call("provider.account.select", { providerId, accountId: account.id });
          invalidateProviderModels(targetClient, providerId);
          return next;
        })}>选择</Button>}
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
        <Button kind="primary" disabled={disabled || (action.kind !== "remove" && !label.trim())} onPress={() => void run(async () => {
          const targetClient = client();
          const next = await (action.kind === "remove" ? targetClient.call("provider.account.remove", { providerId, accountId: action.account.id })
            : action.kind === "rename" ? targetClient.call("provider.account.rename", { providerId, accountId: action.account.id, label })
              : targetClient.call("provider.account.add", { providerId, label }));
          if (action.kind !== "rename") invalidateProviderModels(targetClient, providerId);
          return next;
        })}>{action.kind === "remove" ? "移除" : "保存"}</Button>
      </View>
    </Dialog>}
  </SettingsGroup>;
}

export const antigravityMethods: Array<{ id: AntigravityChatAuth["method"]; label: string }> = [
  { id: "oauth-personal", label: "Google 个人账号" },
  { id: "oauth-business", label: "Gemini Enterprise" },
  { id: "gemini-api-key", label: "Gemini API Key" },
  { id: "agent-platform", label: "Google Agent Platform" },
];

export function AntigravityAuth({ client, online, initialMethod }: {
  client(): ReturnType<Fleet["clientFor"]>; online?: boolean; initialMethod?: AntigravityChatAuth["method"];
}) {
  const [status, setStatus] = useState<AntigravityChatAccount>();
  const [methodDraft, setMethod] = useState(initialMethod);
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
      const targetClient = client();
      const next = await targetClient.call("provider.antigravity.configure", { auth, apiKey });
      invalidateProviderModels(targetClient, "antigravity");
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
          const targetClient = client();
          const next = await targetClient.call("provider.antigravity.answer", { flowId: flow.id!, answer: code.trim() });
          invalidateProviderModels(targetClient, "antigravity");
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
    {state.version && <Text style={styles.hint}>新版本 {state.version}{state.kind === "downloading" ?
      state.percent === undefined ? " · 正在下载" : ` · 已下载 ${Math.round(state.percent)}%` : ""}</Text>}
    <ErrorText error={state.message} />
    <View style={styles.actions}>
      <Button disabled={state.kind === "checking" || state.kind === "downloading"} onPress={() => void updates.check()}>
        {state.kind === "checking" ? "检查中" : "检查更新"}
      </Button>
      {(state.kind === "available" || state.kind === "downloaded") &&
        <Button kind="primary" onPress={() => void updates.open()}>
          {state.kind === "downloaded" ? desktopBridge ? "重启并安装" : "安装更新" : "重试下载"}
        </Button>}
      <Button onPress={() => void (desktopBridge ? desktopBridge.openExternal(releasePage) : Linking.openURL(releasePage))}>发行记录</Button>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  layout: { flex:1, flexDirection:"row", backgroundColor:palette.canvas },
  navigation: { width:226, backgroundColor:palette.dark, padding:14 },
  brand: { flexDirection:"row", alignItems:"center", gap:10, padding:10, marginBottom:8 },
  brandText: { color:palette.onDark, fontSize:19, fontWeight:"700", flex:1 },
  group: { fontSize:12, color:"#abb4ce", paddingHorizontal:10, marginTop:20, marginBottom:8 },
  navItem: { flexDirection:"row", alignItems:"center", gap:10, paddingHorizontal:12, minHeight:40, borderRadius:8 },
  navText: { color:palette.onDark, fontSize:14, fontWeight:"600" },
  navSelected: { backgroundColor:palette.dark2 },
  topbar: { flexDirection:"row", alignItems:"center", justifyContent:"space-between", paddingHorizontal:22,
    minHeight:58, backgroundColor:palette.paper, borderBottomWidth:1, borderColor:palette.edge },
  content: { width:"100%", maxWidth:1020, alignSelf:"center", padding:26, gap:18, flex:1 },
  pageTitle: { fontSize: 24, fontWeight: "700", color: palette.ink, flex: 1 },
  accountContent: { padding: 10, borderTopWidth: 1, borderColor: palette.edge, gap: 7 },
  row: { flexDirection: "row", alignItems: "center", gap: 7 },
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 7 },
  chatSettingsRow: { flexWrap: "nowrap", gap: 16, paddingVertical: 10, minHeight: 46 },
  chatSettingCopy: { flex: 1, minWidth: 0, gap: 3 },
  chatSettingsError: { paddingHorizontal: 14, paddingBottom: 10 },
  title: { fontSize: 14, fontWeight: "700", color: palette.ink },
  hint: { fontSize: 12, color: palette.secondary },
  editor: { padding: 12, gap: 8, backgroundColor: palette.canvas, borderRadius: 8 },
});
