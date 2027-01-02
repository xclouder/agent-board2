import { LayoutEditor } from "./LayoutEditor";
import { Platform, Text } from "react-native";
import { AccountPanel } from "../AccountPanel";
import { desktopBridge } from "../connectionStorage";
import { DiagnosticsPanel } from "../DiagnosticsPanel";
import { ExecuteConfigSettings } from "../ExecuteConfigSettings";
import { DictationSettings } from "../DictationSetup";
import { LibraryPanel } from "../LibraryPanel";
import { PluginSettings } from "../PanelPlugins";
import { ProjectParentSettings } from "../ProjectPicker";
import { ProviderCatalog, ui } from "../ProviderSettings";
import { QuickAskSettings } from "../QuickAsk";
import { DesktopShortcutSettings } from "../QuickAskTriggers";
import { BoardMiddleClickSettings, ChatSettings, ProviderAccountsPanel, RecentProjectSettings, UpdateSettings,
  type SettingsItem } from "../SettingsPanel";
import { canManageTeams } from "../teamNavigation";
import { ErrorText } from "../ui";

const offline = <Text style={ui.hint}>请先连接运行 Agent 的机器。</Text>;

export const settings = {
  providers: { id: "providers", label: "Agents", icon: "bot", group: "执行环境", order: 10, host: true,
    View: ({ machine, client }) => machine ? <ProviderCatalog key={machine.key} machine={machine} client={client} /> : offline },
  execution: { id: "execution", label: "执行配置", icon: "tool", order: 15, host: true,
    View: ({ machine, fleet }) => machine?.status === "online"
      ? <ExecuteConfigSettings key={machine.key} machine={machine} fleet={fleet} /> : offline },
  accounts: { id: "accounts", label: "AI Provider 账号", icon: "user", order: 20, host: true,
    View: ({ machine, client }) => machine ? <ProviderAccountsPanel key={machine.key} machine={machine} client={client} /> : offline },
  projects: { id: "projects", label: "项目", icon: "folder", order: 30, host: true,
    View: ({ machine, fleet }) => <>
      <RecentProjectSettings />
      {machine ? <ProjectParentSettings key={machine.key} machine={machine} client={fleet.connectedClient(machine.key)} /> : offline}
    </> },
  library: { id: "library", label: "能力库", icon: "branch", group: "能力与扩展", order: 40,
    enabled: Platform.OS === "web", fullHeight: true, host: true,
    View({ machine, fleet }) {
      const client = machine?.status === "online" && canManageTeams(machine) && fleet.connectedClient(machine.key);
      return machine?.snapshot && client ?
        <LibraryPanel key={machine.key} fleet={fleet} hostKey={machine.key} client={client} snapshot={machine.snapshot} />
        : <ErrorText error="请选择在线且有权限管理能力库的个人主机" />;
    } },
  plugins: { id: "plugins", label: "插件管理", icon: "tool", order: 50, enabled: !!desktopBridge,
    View: ({ plugins, pluginId }) => <PluginSettings manager={plugins} initial={pluginId} /> },
  layout: { id: "layout", label: "界面布局", icon: "board", order: 65, View: LayoutEditor },
  chat: { id: "chat", label: "聊天", icon: "comment", group: "使用偏好", order: 60,
    View: ({ fleet }) => <ChatSettings fleet={fleet} /> },
  shortcuts: { id: "shortcuts", label: "快捷键", icon: "board", order: 70,
    enabled: !!(desktopBridge?.boardShortcut || desktopBridge?.boardMiddleClick),
    View: () => <>
      {desktopBridge?.boardShortcut && <DesktopShortcutSettings
        shortcut={desktopBridge.boardShortcut} defaultKey="Ctrl+Shift+K" title="全局看板"
        description="应用运行时，从任意窗口唤起主窗口并切换到全局看板。" />}
      {desktopBridge?.boardMiddleClick && <BoardMiddleClickSettings toggle={desktopBridge.boardMiddleClick} />}
    </> },
  ask: { id: "ask", label: "快速问答", icon: "question", order: 80,
    View: ({ fleet }) => <QuickAskSettings fleet={fleet} /> },
  voice: { id: "voice", label: "语音输入", icon: "mic", order: 90, enabled: Platform.OS === "web",
    View({ fleet, project, primaryMachine }) {
      const machine = fleet.machines.find(({ key }) => key === primaryMachine);
      const scope = project && machine?.snapshot?.capabilities?.dictationVocabulary ?
        { project, client: fleet.connectedClient(machine.key) } : undefined;
      return <DictationSettings client={fleet.connectedClient("local")} scope={scope} />;
    } },
  devices: { id: "devices", label: "账号与设备", icon: "computer", group: "账号与应用", order: 100, fullHeight: true,
    View: ({ fleet, server, address, close }) => <AccountPanel fleet={fleet} server={server ?? ""} address={address} close={close} /> },
  diagnostics: { id: "diagnostics", label: "调试与诊断", icon: "connection", order: 110, enabled: Platform.OS === "android", host: true,
    View: ({ machine, fleet, version }) => <DiagnosticsPanel key={machine?.key} machine={machine}
      client={machine && fleet.connectedClient(machine.key)} version={version} /> },
  updates: { id: "updates", label: "应用更新", icon: "download", order: 120,
    View: ({ updates }) => <UpdateSettings updates={updates} /> },
} satisfies Record<string, SettingsItem>;
