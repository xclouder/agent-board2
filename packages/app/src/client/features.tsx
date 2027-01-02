import { SkillReceipt } from "../LocalLibrary";
import { installShell, installNavigation, OutlineInput, Bubble } from "./shell";
import { MenuItem } from "../WorkbenchUI";
import { feature } from "./runtime";
import { settings } from "./settings";
import { useFleet } from "../useFleet";
import { ProjectDrawer } from "../ProjectDrawer";
import { ProjectNavigation, RemoveProjectDialog } from "../ProjectNavigation";
import { BoardForm } from "../forms";
import { CompactCard, KeyAction, TaskCard, TaskBoard, TaskActionDialog, TodoDetail, useBoard } from "../TaskBoard";
import { TeamHostBar } from "../TeamSharing";
import { TeamPanel } from "../TeamPanel";
import { TokenDashboard } from "../TokenDashboard";
import { QuickAskDialog, QuickAskSettings } from "../QuickAsk";
import { useAndroidAsk } from "../QuickAskTriggers";
import { SettingsPanel, useReleaseUpdates } from "../SettingsPanel";
import { ChatWorkspace } from "../ChatWorkspace";
import { AskWindow, Workspace } from "../Workbench";
import { PluginPanel, usePanelPlugins, TaskSource } from "../PanelPlugins";
import { ChatPane } from "../ChatPane";
import { ChatSplitLanding } from "../ChatSplitLanding";
import { DesktopChatGroups } from "../DesktopChatGroups";
import { DesktopChatBrowser } from "../DesktopChatBrowser";
import { DesktopChatToast } from "../DesktopChatToast";
import { DesktopChatFiles } from "../DesktopChatSource";
import { ChatResumeHistory } from "../ChatResumeHistory";
import { HistoryLog } from "../ChatHistoryLog";
import { AndroidChatSheet, AndroidChatActions } from "../AndroidChatSheet";
import { AndroidWorkspacePanel } from "../AndroidWorkspacePanel";
import { ProjectLocations } from "../ProjectLocations";
import { ChatDraftImageThumbnail } from "../AndroidChatImageViewer";
import { AndroidDictationButton, AndroidDictationMeter, useAndroidDictation } from "../AndroidDictation";
import { DictationSetup } from "../DictationSetup";
import { BackgroundDictationStatus, DesktopDictationButton, DesktopDictationStatus, useDesktopDictation } from "../DesktopDictation";
import { AttachmentPreview, ChatMessage } from "../ChatTranscript";
import { DesktopChatTranscriptState } from "../DesktopChatTranscriptState";
import { ChatPlanDock, ChatWorkerDock, ChatWorkerSheet, useChatWorkers } from "../ChatWorkDock";
import { ChatTurnDiffCard } from "../ChatTurnDiffCard";
import { HistoryHandoff } from "../ChatHistoryActions";
import { ReplyDetailPicker } from "../ReplyDetailPicker";
import { ChatTextSizePicker } from "../ChatLayoutChoices";
import { DesktopChatWorkspaceFooter } from "../DesktopChatWorkspaceFooter";
import { DesktopChatAntigravityAuth } from "../DesktopChatAntigravityAuth";
import { ComposerPopover } from "../ComposerPopover";
import { ResumeMenu, ResumeMenuRow } from "../ResumeHistoryControls";
import { DesktopChatImageGallery, DesktopSingleChatImage } from "../DesktopChatImageGallery";
import { DesktopChatPrompt } from "../DesktopChatPrompt";
import { DesktopChatMessageRail } from "../DesktopChatMessageRail";
import { DesktopChatPlan } from "../DesktopChatPlan";
import { DesktopChatFilePatch } from "../DesktopChatFilePatch";
import { DesktopChatToolRun } from "../DesktopChatToolRun";
import { AndroidFileTransfer } from "../AndroidFileTransfer";
import { HtmlReportPreview } from "../HtmlReportPreview";
import { ChatMediaPreview } from "../ChatMediaPreview";
import { ModelPicker } from "../ModelPicker";
import { PromptField } from "../PromptField";
import { AndroidChatQueue } from "../AndroidChatQueue";
import { DesktopChatQueue } from "../DesktopChatQueue";
import { AndroidChatPrompt, AndroidWorkerForm } from "../AndroidChatPrompt";
import { AgentDashboard } from "../AgentDashboard";
import { ReplyModePicker } from "../ReplyModePicker";

function Application({ quick }: { quick: boolean }) { return quick ? <AskWindow /> : <Workspace />; }
function Plain({ children }: { children?: React.ReactNode }) { return <>{children}</>; }
function Footer({ footer }: { footer: React.ReactNode }) { return <>{footer}</>; }

export const builtins = [
  feature("fleet", { useFleet }, {
    settings: [settings.devices],
    commands: [{ id: "devices", slot: "projects", label: "管理账号主机", icon: "plus", run: a => a.devices() }],
  }),
  feature("providers", {}, { requires: ["fleet"], settings: [settings.providers, settings.execution, settings.accounts] }),
  feature("board", { TaskBoard, useBoard }, {
    declares: {
      "board.toolbar": ["list", "看板工具栏"], "board.card": ["single", "任务卡片"],
      "board.column": ["single", "看板列"], "task.badges": ["list", "任务徽标"],
      "task.actions": ["list", "卡片操作"], "task.contextMenu": ["list", "任务右键菜单"],
    },
    setup({ slots }) {
      slots.register("board.card", { id: "default", label: "标准卡片", component: TaskCard, priority: -100 });
      slots.register("board.card", { id: "compact", label: "紧凑卡片", component: CompactCard, priority: -110 });
      slots.register("task.contextMenu", { id: "team", label: "查看所属团队", order: -30, select: v => !!v.team,
        component: ({ team, close }) => <MenuItem label="查看所属团队" run={() => { close(); team?.(); }} /> });
      slots.register("task.contextMenu", { id: "edit", label: "编辑", order: -20,
        component: ({ act, close }) => <MenuItem label="编辑" run={() => { close(); act("edit"); }} /> });
      slots.register("task.contextMenu", { id: "finish", label: "标记完成", order: -10, select: v => v.canFinish,
        component: ({ finish, close }) => <MenuItem label="标记完成" run={() => { close(); finish(); }} /> });
      slots.register("task.contextMenu", { id: "delete", label: "删除", order: 100,
        component: ({ act, close }) => <MenuItem label="删除" destructive run={() => { close(); act("delete"); }} /> });
      slots.register("task.actions", { id: "star", label: "标记关键任务", component: KeyAction });
    },
    requires: ["fleet"],
    commands: [{ id: "board", slot: "home", label: "全局看板", icon: "board", run: a => a.board() }],
  }),
  feature("tasks", { BoardForm, TaskActionDialog, TodoDetail }, { requires: ["board", "providers"] }),
  feature("projects", { ProjectNavigation, ProjectDrawer, RemoveProjectDialog }, {
    requires: ["tasks"], settings: [settings.projects],
    declares: {
      sidebar: ["single", "导航栏"], "sidebar.header": ["single", "导航栏顶部"],
      "sidebar.items": ["list", "导航入口"], "sidebar.projects": ["list", "项目快捷按钮"],
      "sidebar.footer": ["list", "导航栏底部"],
    },
    commands: [{ id: "project", slot: "projects", label: "添加项目", icon: "addProject", run: a => a.project() }],
  }),
  feature("usage", {}, { requires: ["fleet"], pages: [{
    id: "usage", icon: "usage", label: "Token 看板",
    View: ({ fleet, compact, openChat }) => <TokenDashboard fleet={fleet} compact={compact} open={openChat} />,
  }] }),
  feature("teams", { TeamPanel, TeamHostBar }, { requires: ["tasks"] }),
  feature("library", {}, { requires: ["fleet"], settings: [settings.library] }),
  feature("panels", { PluginPanel, usePanelPlugins, TaskSource }, { requires: ["tasks"], settings: [settings.plugins] }),
  feature("quick-ask", { QuickAskDialog, QuickAskSettings, useAndroidAsk }, {
    requires: ["providers"], settings: [settings.ask, settings.shortcuts],
    commands: [{ id: "ask", slot: "quick", label: "快速问答", icon: "question", run: a => a.ask() }],
  }),
  feature("dictation", { BackgroundDictationStatus, AndroidDictationButton, AndroidDictationMeter, useAndroidDictation, DictationSetup, DesktopDictationButton, DesktopDictationStatus, useDesktopDictation },
    { requires: ["fleet"], settings: [settings.voice] }),
  feature("chat-layout", { ChatSplitLanding, DesktopChatGroups, AndroidChatSheet, AndroidChatActions, ProjectLocations, DesktopChatWorkspaceFooter, DesktopChatToast }),
  feature("workspace-files", { DesktopChatFiles, AndroidWorkspacePanel, AndroidFileTransfer, HtmlReportPreview }),
  feature("chat-browser", { DesktopChatBrowser }),
  feature("history", { ChatResumeHistory, HistoryLog, HistoryHandoff, ResumeMenu, ResumeMenuRow }),
  feature("transcript", { ChatMessage, AttachmentPreview, DesktopChatTranscriptState, ChatTurnDiffCard, DesktopChatMessageRail, DesktopChatPlan, DesktopChatFilePatch, DesktopChatToolRun }),
  feature("media", { ChatDraftImageThumbnail, DesktopChatImageGallery, DesktopSingleChatImage, ChatMediaPreview }),
  feature("chat-workers", { ChatPlanDock, ChatWorkerDock, ChatWorkerSheet, useChatWorkers, AgentDashboard, AndroidWorkerForm }),
  feature("composer", { DesktopChatPrompt, AndroidChatPrompt, PromptField, ComposerPopover, ModelPicker, ReplyModePicker, ReplyDetailPicker, ChatTextSizePicker, DesktopChatAntigravityAuth }),
  feature("queue", { AndroidChatQueue, DesktopChatQueue }),
  feature("conversation", { ChatPane }, {
    declares: {
      "message.content": ["chain", "消息渲染器"], "message.wrap": ["hoc", "消息样式"],
      "message.footer": ["list", "消息底部"], "message.actions": ["list", "消息操作"],
      "composer.input": ["single", "输入框"], "composer.toolbar": ["list", "输入工具栏"],
      "composer.actions": ["list", "发送区操作"], "workspace.statusBar": ["list", "会话状态栏"],
    },
    setup({ slots }) {
      slots.register("message.content", { id: "saved-skill", label: "已保存 Skill", select: v => !!v.entry.savedSkill,
        component: ({ entry }) => <SkillReceipt skill={entry.savedSkill!} /> });
      slots.register("message.content", { id: "dashboard", label: "交互表单", select: v => !!v.entry.ui && v.agentForms,
        component: ({ entry }) => <AgentDashboard surface={entry.ui!} /> });
      slots.register("message.wrap", { id: "bubble", label: "气泡边框", component: Bubble, hidden: true });
      slots.register("composer.toolbar", { id: "attachment", label: "添加附件", order: -10, component: ({ attachment }) => <>{attachment}</> });
      slots.register("composer.input", { id: "standard", label: "标准输入框", component: Plain, priority: -100 });
      slots.register("composer.input", { id: "outline", label: "强调色边框", component: OutlineInput, priority: -110 });
      slots.register("workspace.statusBar", { id: "workspace", label: "工作区与分支", component: Footer });
    },
    requires: ["dictation", "chat-layout", "workspace-files", "history", "transcript", "media", "chat-workers", "composer", "queue"],
  }),
  feature("chat", { ChatWorkspace }, {
    declares: {
      "chat.tabs": ["list", "会话页签栏"], "chat.header": ["list", "会话顶部"],
      "chat.view": ["keyed", "会话视图"], "workspace.panels": ["list", "会话详情面板"],
    },
    requires: ["panels", "conversation", "chat-browser", "history", "chat-layout", "workspace-files"], settings: [settings.chat],
  }),
  feature("updates", { useReleaseUpdates }, { settings: [settings.updates] }),
  feature("diagnostics", {}, { requires: ["fleet"], settings: [settings.diagnostics] }),
  feature("settings", { SettingsPanel }, {
    requires: ["providers", "updates", "panels"], settings: [settings.layout],
    declares: { "settings.pages": ["keyed", "设置页面"], "settings.sections": ["list", "设置扩展"] },
    commands: [{ id: "settings", slot: "footer", label: "设置", icon: "settings", run: a => a.settings() }],
  }),
  feature("workbench", { AskWindow, Workspace }, {
    requires: ["projects", "teams", "settings", "quick-ask", "chat"],
    declares: {
      "layout.main": ["keyed", "主工作区"], "layout.left": ["list", "左侧面板"],
      "layout.right": ["list", "右侧面板"], "layout.bottom": ["list", "底部面板"],
      "layout.overlay": ["list", "浮层"],
    },
    setup(ctx) {
      ctx.slots.register("root", { id: "workbench", component: Application, priority: -100 });
      installShell(ctx);
      installNavigation(ctx);
    },
  }),
] as const;
