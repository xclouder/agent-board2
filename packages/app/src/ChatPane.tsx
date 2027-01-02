import { Slot } from "./client/Slot";
import { useLayout } from "./client/LayoutContext";
import type { Composer } from "./client/slots";
import { useFeature } from "./client/context";
import { shortTokens, tokenDetail } from "./tokenUsage";
import { historyError, olderHistorySummary, phoneHistoryPlaceholder, previousQuestion, withHistoryTimeout } from "./phoneHistory";
import { appendPage, loadReplyExport, olderCursor, canPrepend as canPrependPage, prependPage, prependPages, visibleHistoryChanged, type HistoryCursor, type HistoryStep, type LoadedConversation } from "./chatPages";
import * as Clipboard from "expo-clipboard";
import { getRandomValues } from "expo-crypto";
import { DaemonResponseError, ProtocolUpgradeError } from "@agentboard2/client";
import { canManageTeams, TeamNavigation } from "./teamNavigation";
import { useContext, useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Keyboard, PanResponder, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, View, type NativeScrollEvent } from "react-native";
import type { ChatAttachment, ConversationPage, GitHubLinkRepository, Message, ProviderApproval, QueuedMessage, Results, Task } from "@agentboard2/protocol";
import { acceptedChatPlan, chatOutlineEntries, chatPartId, isChatClearCommand, isChatPlanDocument, isCodexCompactionCommand, isRunningChatPlanDocument, type ChatPlan, type ChatOutlineEntry } from "@agentboard2/protocol";
import { type DesktopChatTranscriptPlaceholder } from "./DesktopChatTranscriptState";
import { desktopChatFollowDistance, desktopChatJumpDistance, distanceFromChatTail, gestureReachesChatTranscript,
  readerReachedChatTail, type DesktopChatScrollPosition } from "./desktopChatScroll";
import type { ResumeHistoryRequest } from "./ChatResumeHistory";
import { useChatReducedMotion } from "./useChatReplyStream";
import { captureChatReadingAnchor, restoreChatReadingAnchor, useDesktopChatWidthAnchor, type ChatRowAnchor } from "./useDesktopChatWidthAnchor";
import { chatBookmarkMessage, desktopChatBookmark, desktopChatBookmarkIndex, forgetDesktopChatBookmark, rememberDesktopChatBookmark, useChatDisclosures, useChatFindBar,
  type DesktopChatBookmark } from "./desktopChatViewMemory";
import { useDesktopChatUnread } from "./useDesktopChatUnread";
import { chatTextSizes, setChatTextSize, useChatTextSize, useReplyDetail, setChatDiffVisible, useChatDiffVisible,
  useChatMarkNewMessages, useChatScrollOnSend, useChatWorkspaceVisible } from "./chatDisplayPreferences";
import { type DesktopChatWorkspaceTarget } from "./DesktopChatWorkspaceFooter";
import { chatWidths, setChatWidth, useChatWidth } from "./chatWidthPreference";
import { setAgentForms, useAgentForms } from "./agentFormPreference";
import { buildChatTurnDiff, chatDiffPatch, type ChatTurnDiff } from "./chatTurnDiff";
import { browserAttachments, chatDraftKey, chooseAttachments, choosePhotos, emptyDraft, queueRecoveryKey, readDraft, restoreDetachedQueueEdit, stageQueueRecovery, writeDraft,
  type DetachedQueueEdit, type Draft, type PendingRewind, type RecoveredQueueDraft, type StoredDraft } from "./chatDrafts";
import { approvalIcons, ComposerIcon, ComposerIconButton, iconTarget, ProviderIcon } from "./ComposerIcons";
import { toolOutcome } from "./desktopChatToolActivity";
import { useDesktopChatFind } from "./desktopChatFind";
import { appendChatQuote, DesktopChatSelectionQuote, type ChatSelectionActions } from "./desktopChatSelection";
import { copyChatContextText, DesktopChatContextMenu, type ChatContextAction, type NativeChatFileAction, type OpenChatBrowser, type RemoteChatFileAction } from "./DesktopChatContextMenu";
import { chatFileRequestPath, chatReadPath, chatWorkspaceFilePath, isHtmlReport, isMarkdownFile, type ChatFileTarget } from "./desktopChatFileLink";
import { exportAndroidReply } from "./AndroidFileTransfer";
import { desktopBridge, type ReplyExportFormat } from "./connectionStorage";
import { downloadChatWorkspaceFile, loadLocalImageBlob } from "./downloadChatWorkspaceFile";
import { createChatFileLookup } from "./desktopChatFileLookup";
import { copyChatText, reserveClipboardWrite } from "./chatWorkspaceClipboard";
import { attachedChatImage, chatMessageImages, type ChatGalleryImage } from "./chatImageEntries";
import { ChatMediaContext, ChatThumbnailContext } from "./ChatMediaPreview";
import { chatMedia, type ChatMedia } from "./chatMedia";
import { copyMarkdownMathSelection } from "./chatMathSelection";
import { insertDictationText, type DictationAnchor } from "./dictationText";
import { AndroidWorkingSpinner, ChatWorkingLine, MobileChatTurnStatus } from "./MobileChatTurnStatus";
import { chatRowMessages, findMobileChatRow, isChatTurn, isDesktopChatWorkRun, isRunningChatTool, markMobileFork, mobileChatRows, runningChatCommands,
  restoreRewoundDraft, rewindMessageIds, chatRowFindOrder, type DesktopChatWorkRun, type MobileChatMessage, type MobileChatRow } from "./mobileChatTurns";
import { type PromptFieldHandle } from "./PromptField";
import { Button, canFinishTask, Dialog, ErrorText, Field, palette, Pending, stageStyle, taskDisplayStage } from "./ui";
import type { Machine, useFleet } from "./useFleet";
import { type DesktopChatQueueHandle } from "./DesktopChatQueue";
import { appendRecoveredQueueDraft, queuedDraftKey } from "./queuedChatDraft";
import type { QueueEditorMove } from "./useQueuedChatEditor";

function requestId() {
  return Array.from(getRandomValues(new Uint8Array(16)), (part) => part.toString(16).padStart(2, "0")).join("");
}

type Fleet = ReturnType<typeof useFleet>;
type Split = "right" | "down";
type HistoryAction = "older" | "question" | "newer";
const historyLoadDistance = 600;
const emptyMessages: Message[] = [];
const emptyOutline: ChatOutlineEntry[] = [];
const unconfirmedSend = "未收到主机的发送确认。草稿已保留，可以重试。";
const ignoreQueueRetention = () => {};
const desktopChatGutter = 16;

export function ChatPane({ task: latest, machine, fleet, chooseCliHistory, open, split, openSideChat, resumeHistory, phoneNavigation, desktopWorkspace, openSource, openBrowser, openPortPreview,
  desktopGroupActive = false, visible = true, focusRequest, closeSession, quickCommandAction, retainQueueEditor = ignoreQueueRetention, queueEditorMove }: {
  task: Task; machine: Machine; fleet: Fleet;
  chooseCliHistory(task: Task): void; open(id: string): void; split?(direction: Split): void; openSideChat?(id: string): void;
  resumeHistory?(request: ResumeHistoryRequest): void;
  desktopGroupActive?: boolean;
  visible?: boolean;
  closeSession?: { label: string; run(): void };
  quickCommandAction?: ChatContextAction;
  retainQueueEditor?(taskId: string, editing: boolean): void;
  queueEditorMove?: QueueEditorMove & { arrived(): void };
  focusRequest?: { complete(): void };
  phoneNavigation?: { workspace: string; tabs: number; unread: boolean; codeWrapChoices: Set<string>; back(): void; ask(): void; openTabs(): void; switchTab(direction: -1 | 1): void };
  desktopWorkspace?: DesktopChatWorkspaceTarget;
  openSource?(target: ChatFileTarget): void;
  openBrowser?: OpenChatBrowser;
  openPortPreview?(url: string): void;
}) {
  const { AndroidDictationButton, AndroidDictationMeter, useAndroidDictation, DictationSetup, DesktopDictationButton, DesktopDictationStatus, useDesktopDictation } = useFeature("dictation");
  const { AndroidChatSheet, AndroidChatActions, DesktopChatWorkspaceFooter, DesktopChatToast } = useFeature("chat-layout");
  const { AndroidFileTransfer, HtmlReportPreview } = useFeature("workspace-files");
  const { HistoryHandoff, ResumeMenu, ResumeMenuRow } = useFeature("history");
  const { ChatMessage, AttachmentPreview, DesktopChatTranscriptState, ChatTurnDiffCard, DesktopChatMessageRail, DesktopChatPlan, DesktopChatFilePatch, DesktopChatToolRun } = useFeature("transcript");
  const { ChatDraftImageThumbnail, DesktopChatImageGallery, DesktopSingleChatImage, ChatMediaPreview } = useFeature("media");
  const { ChatPlanDock, ChatWorkerDock, ChatWorkerSheet, useChatWorkers, AndroidWorkerForm } = useFeature("chat-workers");
  const { DesktopChatPrompt, AndroidChatPrompt, PromptField, ComposerPopover, ModelPicker, ReplyModePicker, ReplyDetailPicker, ChatTextSizePicker, DesktopChatAntigravityAuth } = useFeature("composer");
  const { AndroidChatQueue, DesktopChatQueue } = useFeature("queue");
  const { config: presentation } = useLayout();
  const navigateTeam = useContext(TeamNavigation);
  const key = `${machine.key}/${latest.id}`;
  const paneId = "agentboard2-chat-pane-" + useId();
  const draftKey = chatDraftKey(machine.key, latest.id);
  const conversation = fleet.conversations[key];
  const task = conversation?.task ?? latest;
  const online = machine.status === "online";
  const forkSource = task.forkedFrom && (machine.snapshot?.chats ?? machine.snapshot?.tasks)?.find(
    (chat) => chat.id === task.forkedFrom?.taskId && chat.projectId === task.projectId);
  const phoneLayout = Platform.OS === "android";
  const desktopLayout = Platform.OS === "web";
  const contextPaneActive = !desktopWorkspace || desktopGroupActive;
  const nativeFileSequence = useRef(0);
  useLayoutEffect(() => () => { nativeFileSequence.current++; }, [contextPaneActive, key, visible]);
  const workspaceVisible = useChatWorkspaceVisible();
  const markNewMessages = useChatMarkNewMessages();
  const scrollOnSend = useChatScrollOnSend();
  const modern = (machine.protocolVersion ?? 1) >= 2;
  const terminal = task.terminal?.active;
  const blank = task.providerId === "blank-terminal";
  const terminalChat = modern && ["codex", "claude", "codebuddy"].includes(task.providerId ?? "");
  const canReply = !blank && !task.nativeConversationPending && (task.stage === "running" || task.stage === "review");
  const reviewActions = modern && machine.snapshot?.capabilities?.taskReviewActions;
  const controls = task.controls;
  const replyMode = task.providerId === "codex" && modern ? controls?.options.find(option => option.id === "replyMode") : undefined;
  const provider = machine.snapshot?.providers.find(({ id }) => id === task.providerId);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [queueRecovery, setQueueRecovery] = useState<RecoveredQueueDraft[]>([]);
  const consumedQueueRecoveries = useRef(new Set<string>());
  const [detachedQueueEdit, setDetachedQueueEdit] = useState<DetachedQueueEdit>();
  const [queueRecoveryUncertain, setQueueRecoveryUncertain] = useState(false);
  const queueMove = useRef(queueEditorMove);
  queueMove.current = queueEditorMove;
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  const [promptFocused, setPromptFocused] = useState(false);
  const [optionSheetOpen, setOptionSheetOpen] = useState(false);
  const returnToPrompt = useRef(false);
  const focusTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [addPage, setAddPage] = useState<"main" | "file" | "skill" | "command">();
  const [addQuery, setAddQuery] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [historyReadFailure, setHistoryReadFailure] = useState<{ key: string; message: string }>();
  const [historyReadAttempt, setHistoryReadAttempt] = useState(0);
  const [readConnection, setReadConnection] = useState<string>();
  const currentConnection = `${key}/${machine.connectionEpoch ?? ""}`;
  const [edit, setEdit] = useState<QueuedMessage>();
  const [followUp, setFollowUp] = useState<{ turn?: string }>();
  const [foldedPrompt, setFoldedPrompt] = useState<string>();
  const restorePromptFocus = useRef(false);
  const [queueVoice, setQueueVoice] = useState(false);
  const [preview, setPreview] = useState<ChatAttachment & { sourcePath?: string }>();
  const [linkedFile, setLinkedFile] = useState<string>();
  const [fileImage, setFileImage] = useState<ChatGalleryImage>();
  const [mediaPreview, setMediaPreview] = useState<ChatMedia>();
  const [terminalInput, setTerminalInput] = useState("");
  const [terminalShown, setTerminalShown] = useState(true);
  const [terminalHistory, setTerminalHistory] = useState<Results["chat.terminal.history"]>();
  const [terminalSession, setTerminalSession] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [openingSideChat, setOpeningSideChat] = useState(false);
  const [error, setError] = useState<string>();
  const [download, setDownload] = useState<{ id: string; name: string }>();
  const [replyExport, setReplyExport] = useState<{ title: string; detail?: string; busy?: boolean; success?: boolean }>();
  useEffect(() => {
    if (!replyExport?.success) return;
    const timer = setTimeout(() => setReplyExport(undefined), 5000);
    return () => clearTimeout(timer);
  }, [replyExport]);
  async function exportReply(format: ReplyExportFormat, entry: MobileChatMessage) {
    if (replyExport?.busy) return;
    setDownload(undefined);
    setReplyExport({ title: `正在导出 ${format.toUpperCase()}…`, busy: true });
    try {
      let content = entry.exportContent;
      if (!content && entry.exportNeedsHistory && windowData) {
        if (!online) throw new Error("请连接主机以加载这条回复的完整提问");
        const peer = client();
        content = await loadReplyExport(windowData, entry.sourceMessageId ?? entry.id, async cursor => {
          const page = await withHistoryTimeout(() => peer.call("chat.page", { taskId: task.id, ...cursor }));
          if (historyKey !== currentHistoryKey.current) throw new Error("历史记录已变化，请重试");
          return page;
        });
      }
      if (!content) throw new Error("没有可导出的问答");
      if (phoneLayout && format !== "pdf") {
        const path = await exportAndroidReply(format, content);
        setReplyExport({ title: "问答已保存", detail: path, success: true });
      } else if (desktopBridge?.exportReply) {
        const { path, copied } = await desktopBridge.exportReply({ format, ...content });
        setReplyExport({ title: copied ? "已导出并复制文件" : "已导出，复制文件失败", detail: path, success: copied });
      } else throw new Error("当前客户端不支持此导出格式");
    } catch (error) {
      // Expo wraps the native message in a second line with the Java exception class.
      const detail = String(error).replace(/^.*(?:Error: |→ Caused by: [\w.]+: )/su, "");
      setReplyExport({ title: "导出失败", detail });
    }
  }
  const [caret, setCaret] = useState(0);
  const dictationAnchor = useRef<DictationAnchor>(undefined);
  const inputSelection = useRef<DictationAnchor>(undefined);
  const hostDictation = phoneLayout && machine.snapshot?.capabilities?.hostDictation === true;
  const dictationClient = hostDictation && online ? fleet.connectedClient(machine.key) : undefined;
  const dictationProject = machine.snapshot?.projects.find(({ id }) => id === task.projectId);
  const vocabularyScope = dictationProject && machine.snapshot?.capabilities?.dictationVocabulary ?
    { project: dictationProject, client: fleet.connectedClient(machine.key) } : undefined;
  const dictation = useAndroidDictation(phoneLayout && canReply && !terminal && !task.permission && (!task.active || modern), dictationClient, hostDictation, (text) => {
    const source = latestDraft.current;
    const inserted = insertDictationText(source.text, text, dictationAnchor.current);
    setDraft({ ...source, text: inserted.text });
    setCaret(inserted.caret);
  }, setError, task.projectId);
  const recording = Boolean(dictation.phase);
  const [desktopDictationSetup, setDesktopDictationSetup] = useState(false);
  const [queueEditing, setQueueEditing] = useState(false);
  const reportQueueEditing = useCallback((_taskId: string, retain: boolean) => { setQueueEditing(retain); }, []);
  const desktopVoiceClient = desktopLayout && fleet.machines.some(({ key, snapshot }) => key === "local" && snapshot?.capabilities?.hostDictation)
    ? fleet.connectedClient("local") : undefined;
  const desktopAnchor = useRef<DictationAnchor>(undefined);
  const dictationSend = useRef<{ intent: "queue" | "steer"; expectedTurn?: string }>(undefined);
  const [sendAfterDictation, setSendAfterDictation] = useState<typeof dictationSend.current>();
  const desktopDictation = useDesktopDictation({
    enabled: desktopLayout && online && canReply && !terminal && !task.permission,
    blocked: busy || !loaded, visible, client: desktopVoiceClient, targetId: key, targetLabel: task.title,
    project: dictationProject,
    onError: setError, onSetup: () => setDesktopDictationSetup(true),
    onStart: () => {
      const selection = prompt.current?.selection();
      desktopAnchor.current = selection && { ...selection, text: latestDraft.current.text };
      dictationSend.current = undefined;
      prompt.current?.focus();
    },
    onText: async (text, signal) => {
      const { flushSync } = require("react-dom") as { flushSync(update: () => void): void };
      const anchor = desktopAnchor.current;
      let position: number | undefined;
      // Commit against the current draft before taking its durable snapshot.
      flushSync(() => {
        setDraft((current) => {
          const inserted = insertDictationText(current.text, text, anchor);
          position = inserted.caret;
          return { ...current, text: inserted.text };
        });
      });
      if (position !== undefined) setCaret(position);
      if (visible && (document.activeElement === document.body || document.getElementById(paneId)?.contains(document.activeElement))) {
        prompt.current?.focus(position);
      }
      await writeDraft(draftKey, { ...latestDraft.current, queueRecovery, rewind: pendingRewind.current }, consumedQueueRecoveries.current);
      if (signal.aborted) return;
      const requested = dictationSend.current;
      dictationSend.current = undefined;
      if (requested) flushSync(() => setSendAfterDictation(requested));
    },
  });
  const desktopRecording = !!desktopDictation.recording;
  useLayoutEffect(() => {
    if (desktopLayout) retainQueueEditor(task.id, queueEditing || desktopRecording || !!sendAfterDictation || busy);
  }, [desktopLayout, task.id, queueEditing, desktopRecording, sendAfterDictation, busy, retainQueueEditor]);
  const [refs, setRefs] = useState<string[]>([]);
  const [fileResults, setFileResults] = useState<{ query: string; paths: string[] }>();
  const [dismissed, setDismissed] = useState("");
  const [suggestion, setSuggestion] = useState(0);
  const [recall, setRecall] = useState<number>();
  const [rename, setRename] = useState<string>();
  const [menu, setMenu] = useState(false);
  const [copyingContext, setCopyingContext] = useState(false);
  const [contextCopied, setContextCopied] = useState(false);
  const contextCopyGeneration = useRef(0);
  const [handoff, setHandoff] = useState(false);
  const appearanceWidth = useChatWidth();
  const textSize = useChatTextSize();
  const agentForms = useAgentForms();
  const chatMaxWidth = chatWidths.find(({ id }) => id === appearanceWidth)?.max;
  const desktopComposer = desktopLayout && !terminal && !blank;
  const handoffSource = useMemo(() => ({ source: "saved" as const, taskId: task.id }), [task.id]);
  const structuredHandoff = Boolean(machine.snapshot?.capabilities?.chatResumeActions &&
    (machine.key === "local" || machine.snapshot.resumeSearch?.enabled));
  const [workers, setWorkers] = useState(false);
  const [workerId, setWorkerId] = useState<string>();
  const [rewind, setRewind] = useState<Omit<PendingRewind, "id"> & { id?: string }>();
  const pendingRewind = useRef<PendingRewind>(undefined);
  const rewindCaret = useRef<number>(undefined);
  const rewinding = useRef(false);
  const findTab = desktopLayout ? key : undefined;
  const { find, query, setFind, setQuery } = useChatFindBar(findTab);
  const [matches, setMatches] = useState<Results["chat.find"]>();
  const [anchor, setAnchor] = useState<ConversationPage>();
  const [highlight, setHighlight] = useState<string>();
  const requestedJump = useRef<{ id: string; search?: string; position: number; current?: () => boolean }>(undefined);
  const jumpSequence = useRef(0);
  const findNavigation = useRef(0);
  const [atBottom, setAtBottom] = useState(true);
  const [outline, setOutline] = useState(false);
  const [historyLoad, setHistoryLoad] = useState<{ key: string; action: HistoryAction }>();
  const [pagingFailure, setPagingFailure] = useState<{ key: string; reason: string; action: HistoryAction }>();
  const [historyNotice, setHistoryNotice] = useState<{ key: string; text: string }>();
  const [historyAnchorPending, setHistoryAnchorPending] = useState<string>();
  const historyNavigation = useRef(0);
  const [showHistoryLoading, setShowHistoryLoading] = useState(false);
  const phoneHistoryRequested = useRef(false);
  const activeHistoryLoad = useRef<{ key: string; navigation: number }>(undefined);
  const historyPosition = useRef<{
    key: string; before?: string; sequence: number; scroller: HTMLElement; index?: number; messageId?: string;
    anchor: ChatRowAnchor | NonNullable<ReturnType<typeof captureChatReadingAnchor>>;
  }>(undefined);
  const { openTurns, setOpenTurns, diffExpansion, inlineDiffExpansion, codeWrap: desktopCodeWrap } =
    useChatDisclosures(desktopLayout ? key : undefined, desktopLayout ? conversation?.epoch : undefined);
  const bookmarkedReveal = useRef<string>(undefined);
  const [returningBookmark, setReturningBookmark] = useState<{ bookmark: DesktopChatBookmark; sequence: number }>();
  const reducedMotion = useChatReducedMotion();
  const [turnOnOpen] = useState(task.activeChatTurn);
  const watchedReplies = useMemo(() => task.activeChatTurn && task.activeChatTurn !== turnOnOpen
    ? new Set<string>() : undefined, [task.activeChatTurn, turnOnOpen]);
  const selectedDetail = useReplyDetail();
  // Search uses the complete projection so a match can reveal a folded entry.
  const detail = find ? undefined : selectedDetail;
  const diffVisible = useChatDiffVisible();
  const findInput = useRef<HTMLInputElement>(null);
  const findOrigin = useRef<HTMLElement>(undefined);
  const follow = useRef(true);
  const scrollingByTouch = useRef(false);
  const phoneScrollSettle = useRef<number>(undefined);
  const transcriptSize = useRef({ content: 0, viewport: 0 });
  const previousOffset = useRef(0);
  const desktopScrollIntent = useRef<{ direction: number; until: number; start: DesktopChatScrollPosition }>(undefined);
  const currentJump = useRef<{ index: number; retries: number; position: number }>(undefined);
  const rowCount = useRef(0);
  const latestTranscriptRows = useRef<readonly MobileChatRow[]>([]);
  const controlsRequested = useRef(false);
  const delivery = useRef<NonNullable<StoredDraft["delivery"]> & { draft: Draft }>(undefined);
  const transcript = useRef<FlatList<MobileChatRow>>(null);
  const getDesktopScroller = useCallback(() => {
    const node = transcript.current?.getScrollableNode();
    return node instanceof HTMLElement ? node : undefined;
  }, []);
  const [railSize, setRailSize] = useState({ width: 0, height: 0 });
  const [savedOutline, setSavedOutline] = useState<Results["chat.outline"]>();
  useEffect(() => () => {
    if (phoneScrollSettle.current !== undefined) cancelAnimationFrame(phoneScrollSettle.current);
  }, []);
  const prompt = useRef<PromptFieldHandle>(null);
  const desktopQueue = useRef<DesktopChatQueueHandle>(null);
  useEffect(() => {
    if (!desktopGroupActive || !focusRequest || !loaded) return;
    const frame = requestAnimationFrame(() => {
      if (!task.permission) prompt.current?.focus();
      const pane = document.getElementById(paneId);
      if (pane && !pane.contains(document.activeElement)) pane.focus({ preventScroll: true });
      focusRequest.complete();
    });
    return () => cancelAnimationFrame(frame);
  }, [desktopGroupActive, focusRequest, loaded, paneId, task.permission]);
  useEffect(() => {
    if (!desktopGroupActive || task.permission || !restorePromptFocus.current) return;
    restorePromptFocus.current = false;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body) prompt.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [desktopGroupActive, task.permission?.id]);
  useEffect(() => {
    if (rewind || rewindCaret.current === undefined) return;
    const position = rewindCaret.current;
    rewindCaret.current = undefined;
    if (!desktopLayout || !visible || !contextPaneActive) return;
    const frame = requestAnimationFrame(() => prompt.current?.focus(position));
    return () => cancelAnimationFrame(frame);
  }, [rewind, desktopLayout, visible, contextPaneActive]);
  const calls = useRef(fleet);
  calls.current = fleet;
  const navigation = useRef(phoneNavigation);
  navigation.current = phoneNavigation;
  const headerSwipe = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, gesture) => (navigation.current?.tabs ?? 0) > 1 &&
      Math.abs(gesture.dx) > 18 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.5,
    onPanResponderRelease: (_, { dx, vx }) => {
      if (Math.abs(dx) >= 55 || (Math.abs(dx) >= 22 && Math.abs(vx) > 0.7)) navigation.current?.switchTab(dx > 0 ? -1 : 1);
    },
  }), []);
  const client = () => calls.current.clientFor(machine.key);
  const loadThumbnail = useCallback(async (path: string) => {
    const image = await calls.current.clientFor(machine.key).call("chat.image", { taskId: task.id, path: chatReadPath(path, task.cwd) });
    if (image.kind !== "image") throw new Error("无法预览图片");
    return `data:${image.mimeType};base64,${image.data}`;
  }, [machine.key, task.id, task.cwd]);
  const githubPreviews = desktopLayout && visible && online && machine.snapshot?.capabilities?.chatGitHubLinkPreview === true;
  const [gitHubSource, setGitHubSource] = useState<{ scope: string; repository: GitHubLinkRepository | null }>();
  const gitHubScope = `${currentConnection}/${task.cwd}`;
  useEffect(() => {
    if (!githubPreviews) return;
    let current = true;
    let sequence = 0;
    async function refresh() {
      const request = ++sequence;
      const repository = await Promise.resolve().then(() => calls.current.clientFor(machine.key)
        .call("chat.githubReference", { taskId: task.id })).catch(() => undefined);
      if (current && request === sequence && repository !== undefined) {
        setGitHubSource((previous) => previous?.scope === gitHubScope && previous.repository?.host === repository?.host &&
          previous.repository?.owner === repository?.owner && previous.repository?.name === repository?.name
          ? previous : { scope: gitHubScope, repository });
      }
    }
    void refresh();
    window.addEventListener("focus", refresh);
    return () => { current = false; window.removeEventListener("focus", refresh); };
  }, [gitHubScope, githubPreviews, machine.key, task.id, task.active]);
  const checksFileLinks = desktopLayout && Boolean(machine.snapshot?.capabilities?.workspaceFileLinks);
  const fileLookup = useMemo(() => checksFileLinks && task.cwd ? createChatFileLookup(task.cwd, async (paths, fresh) => {
    const peer = calls.current.clientFor(machine.key);
    return (await peer.call("chat.workspace.fileLinks", { taskId: task.id, paths, fresh: fresh || undefined })).files;
  }) : undefined, [checksFileLinks, machine.key, task.cwd, task.id]);
  useEffect(() => {
    fileLookup?.setAvailable(online && visible);
    return () => fileLookup?.setAvailable(false);
  }, [fileLookup, machine.connectionEpoch, online, visible]);
  const wasWorkingForLinks = useRef(task.active);
  useEffect(() => {
    if (wasWorkingForLinks.current && !task.active) fileLookup?.recheck(true);
    wasWorkingForLinks.current = task.active;
  }, [fileLookup, task.active]);
  const historyWindow = anchor?.epoch === conversation?.epoch ? anchor : undefined;
  const windowData = historyWindow ?? conversation;
  const terminalChatShown = Boolean(terminal && terminalChat && !terminalShown);
  const hasChatTranscript = !(blank || (terminal || task.nativeConversationPending) && !terminalChatShown);
  const messages = (terminalChatShown ? terminalHistory?.messages : windowData?.messages) ?? emptyMessages;
  const canHandOff = modern && !terminal && !blank && (Boolean(conversation?.start) || messages.some(({ role }) => role === "user"));
  const firstRewindable = task.forkedFrom?.inheritedMessages ?? 0;
  const forkReplies = useMemo(() => {
    const byTurn = new Map<string, string>();
    for (const row of messages) {
      if (row.role === "assistant" && !row.pending && row.nativeTurnId) byTurn.set(row.nativeTurnId, row.id);
    }
    return byTurn;
  }, [messages]);
  const pageStart = windowData?.start ?? 0;
  const historyEnd = historyWindow ? historyWindow.start + historyWindow.messages.length : "live";
  const historyKey = `${key}:${machine.connectionEpoch}:${windowData?.epoch}:${historyEnd}`;
  const currentHistoryKey = useRef(historyKey);
  useLayoutEffect(() => { currentHistoryKey.current = historyKey; }, [historyKey]);
  const loadingHistory = historyLoad?.key === historyKey;
  const loadingOlder = loadingHistory && historyLoad.action !== "newer";
  const loadingNewer = loadingHistory && historyLoad.action === "newer";
  const olderFailure = pagingFailure?.key === historyKey && pagingFailure.action !== "newer" ? pagingFailure : undefined;
  const newerFailure = pagingFailure?.key === historyKey && pagingFailure.action === "newer" ? pagingFailure : undefined;
  const cursor = olderCursor(windowData);
  const phoneHistoryEnabled = phoneLayout && modern && !terminalChatShown && !!cursor;
  const cursorKey = cursor?.beforeText ? cursor.beforeText.id + ":" + cursor.beforeText.offset : String(cursor?.before);
  const endsAtLatest = !historyWindow || pageStart + messages.length >= Math.max(historyWindow.total, conversation?.total ?? 0);
  const rewindTargets = useMemo(() => !terminalChatShown
    ? rewindMessageIds(messages.slice(Math.max(0, firstRewindable - pageStart)), pageStart <= firstRewindable) : undefined,
  [messages, terminalChatShown, pageStart, firstRewindable]);
  const turnWorking = Boolean(task.active && !historyWindow && !terminalChatShown);
  const storedRunError = modern && !terminalChatShown && !historyWindow && task.error &&
    messages.some((row) => row.turnEnd?.state === "failed" && row.text === task.error?.slice(0, 16_000));
  const promptCollapsed = Boolean(task.permission && task.permission.id === foldedPrompt);
  const currentTurnStart = turnWorking ? messages.findIndex(({ id }) => id === task.activeChatTurn) : -1;
  const currentTurnRows = currentTurnStart >= 0 ? messages.slice(currentTurnStart) : [];
  const steerAllowed = controls?.steer === true && currentTurnRows[0]?.command !== "compact";
  const runningTools = currentTurnRows.filter(({ timeline }) => isRunningChatTool(timeline) ||
    isRunningChatPlanDocument(timeline) || desktopLayout && timeline?.kind === "file" && toolOutcome(timeline) === "running");
  const commands = runningChatCommands(runningTools);
  const transcriptRows = useMemo(() => {
    if (!modern || terminalChatShown) return messages.filter(({ timeline }) => timeline?.kind !== "input");
    const rows = mobileChatRows(messages, turnWorking, { cwd: task.cwd, startsAtBeginning: pageStart === 0, endsAtLatest,
      showDiffs: diffVisible, detail, desktopFooters: desktopLayout });
    return task.forkedFrom && task.forkedFrom.inheritedMessages !== 0 ? markMobileFork(rows, task.forkedFrom) : rows;
  }, [modern, terminalChatShown, messages, turnWorking, task.forkedFrom, task.cwd, pageStart, endsAtLatest, diffVisible, detail, desktopLayout]);
  const lastTranscriptRow = transcriptRows.at(-1);
  const compacting = turnWorking && currentTurnRows[0]?.command !== "compact" &&
    (currentTurnRows.some(({ timeline }) => timeline?.kind === "compaction" && timeline.status === "running") ||
      Boolean(lastTranscriptRow && "timeline" in lastTranscriptRow && lastTranscriptRow.timeline?.kind === "compaction"));
  const trailingTool = lastTranscriptRow && isDesktopChatWorkRun(lastTranscriptRow) && lastTranscriptRow.live
    ? lastTranscriptRow.work.findLast(({ timeline }) => timeline?.kind === "tool" || timeline?.kind === "file")?.timeline
    : undefined;
  const activeFileEdit = desktopLayout && runningTools.some(({ timeline }) => timeline?.kind === "file");
  const updatingPlanDocument = runningTools.some(({ timeline }) => isChatPlanDocument(timeline)) ||
    Boolean(turnWorking && lastTranscriptRow && "timeline" in lastTranscriptRow && isChatPlanDocument(lastTranscriptRow.timeline));
  const runningFileEdit = desktopLayout && !commands.length && (trailingTool?.kind === "file" || activeFileEdit);
  const bookmarkEpoch = conversation?.epoch;
  const readingMemoryEnabled = desktopComposer && modern && hasChatTranscript && !terminalChatShown;
  useLayoutEffect(() => {
    if (!visible) {
      bookmarkedReveal.current = undefined;
      setReturningBookmark(undefined);
      return;
    }
    if (!readingMemoryEnabled || bookmarkEpoch === undefined) return;
    const reveal = `${key}:${bookmarkEpoch}`;
    if (bookmarkedReveal.current === reveal) return;
    bookmarkedReveal.current = reveal;
    const bookmark = desktopChatBookmark(key);
    if (!bookmark) return;
    if (bookmark.epoch !== bookmarkEpoch) {
      forgetDesktopChatBookmark(key);
      return;
    }
    follow.current = false;
    setAtBottom(false);
    setReturningBookmark({ bookmark, sequence: ++jumpSequence.current });
  }, [visible, readingMemoryEnabled, key, bookmarkEpoch]);

  useLayoutEffect(() => {
    if (!returningBookmark || bookmarkEpoch === undefined || returningBookmark.bookmark.epoch === bookmarkEpoch) return;
    if (returningBookmark.sequence === jumpSequence.current) {
      jumpSequence.current++;
      follow.current = true;
      requestAnimationFrame(followLatest);
    }
    setReturningBookmark(undefined);
  }, [returningBookmark, bookmarkEpoch]);

  const resolveBookmark = useEffectEvent(async (request: NonNullable<typeof returningBookmark>, current: () => boolean) => {
    const { bookmark, sequence } = request;
    if (bookmark.epoch !== bookmarkEpoch || desktopChatBookmarkIndex(transcriptRows, bookmark.rowId, bookmark.messageId) >= 0 ||
      !online || readConnection !== currentConnection) return;
    const peer = calls.current.connectedClient(machine.key);
    if (!peer) return;
    const ownsRestore = () => current() && sequence === jumpSequence.current && calls.current.connectedClient(machine.key) === peer;
    const fallback = (forget: boolean) => {
      if (!ownsRestore()) return;
      if (forget) forgetDesktopChatBookmark(key);
      setReturningBookmark(undefined);
      follow.current = true;
      requestAnimationFrame(followLatest);
    };
    for (let attempt = 0; attempt < 2 && ownsRestore(); attempt++) {
      try {
        const page = await peer.call("chat.page", { taskId: task.id, aroundMessageId: bookmark.messageId });
        if (!ownsRestore()) return;
        if (page.epoch === bookmark.epoch && page.messages.some(({ id }) => id === bookmark.messageId)) setAnchor(page);
        else fallback(true);
        return;
      } catch (error) {
        if (error instanceof DaemonResponseError && error.message.includes("这条消息已不在当前记录中")) {
          fallback(true);
          return;
        }
      }
    }
    fallback(false);
  });
  useEffect(() => {
    if (!visible || !readingMemoryEnabled || !returningBookmark) return;
    let current = true;
    void resolveBookmark(returningBookmark, () => current);
    return () => { current = false; };
  }, [visible, readingMemoryEnabled, returningBookmark, online, readConnection, currentConnection, bookmarkEpoch]);

  useLayoutEffect(() => {
    if (!visible || !readingMemoryEnabled || !returningBookmark || returningBookmark.sequence !== jumpSequence.current ||
      returningBookmark.bookmark.epoch !== bookmarkEpoch) return;
    const { bookmark, sequence } = returningBookmark;
    const index = desktopChatBookmarkIndex(transcriptRows, bookmark.rowId, bookmark.messageId);
    const scroller = getDesktopScroller();
    if (index < 0) {
      if (historyWindow?.messages.some(({ id }) => id === bookmark.messageId)) {
        forgetDesktopChatBookmark(key);
        setReturningBookmark(undefined);
        setAnchor(undefined);
        follow.current = true;
        requestAnimationFrame(followLatest);
      }
      return;
    }
    if (!scroller?.clientHeight) return;
    historyPosition.current = { key: historyKey, sequence, scroller, messageId: bookmark.messageId,
      anchor: { rowId: transcriptRows[index].id, rowOffset: bookmark.rowOffset, content: true } };
    setHistoryAnchorPending(historyKey);
    setReturningBookmark(undefined);
  }, [visible, readingMemoryEnabled, returningBookmark, transcriptRows, historyWindow, historyKey, key, bookmarkEpoch, getDesktopScroller]);
  const unread = useDesktopChatUnread({
    key, enabled: desktopComposer && modern && markNewMessages,
    visible: visible && online && readConnection === currentConnection && !historyWindow,
    page: conversation, activeTurn: task.active ? task.activeChatTurn : undefined,
    following: follow,
  });
  const firstUnread = unread.marker ? transcriptRows.findIndex((row) => row.id === unread.marker ||
    chatRowMessages(row).some(({ id, sourceMessageId }) => id === unread.marker || sourceMessageId === unread.marker)) : -1;
  const preceding = transcriptRows[firstUnread - 1];
  const marked = transcriptRows[firstUnread];
  const unreadIndex = marked && isChatTurn(marked) && marked.replyId
    ? transcriptRows.findIndex(({ id }) => id === marked.replyId)
    : preceding && isChatTurn(preceding) && !preceding.replyId && !preceding.turnDiff ? firstUnread - 1 : firstUnread;
  const rowBeforeMarker = transcriptRows[unreadIndex - 1];
  const unreadRevealIndex = unreadIndex >= 0 && isChatTurn(transcriptRows[unreadIndex]) &&
    rowBeforeMarker && "role" in rowBeforeMarker && rowBeforeMarker.role === "user" ? unreadIndex - 1 : unreadIndex;
  useLayoutEffect(() => {
    if (!visible || !unread.reveal || unreadRevealIndex < 0) return;
    unread.markRevealed();
    follow.current = false;
    desktopScrollIntent.current = undefined;
    const target = { index: unreadRevealIndex, position: 0, retries: 0 };
    currentJump.current = target;
    requestAnimationFrame(() => {
      if (currentJump.current === target && unreadRevealIndex < rowCount.current) {
        transcript.current?.scrollToIndex({ index: unreadRevealIndex, animated: false, viewPosition: 0 });
      }
    });
  }, [visible, unread.reveal, unreadRevealIndex]);
  const historyFailure = historyReadFailure?.key === key ? historyReadFailure.message : undefined;
  const phonePlaceholder = phoneLayout && hasChatTranscript && !terminalChatShown && !historyWindow && !transcriptRows.length
    ? phoneHistoryPlaceholder(conversation, { online, read: readConnection === currentConnection, failure: historyFailure })
    : undefined;
  function retryHistoryRead() {
    setHistoryReadFailure(undefined);
    setHistoryReadAttempt((attempt) => attempt + 1);
  }
  let desktopPlaceholder: DesktopChatTranscriptPlaceholder | undefined;
  if (desktopComposer && hasChatTranscript && !transcriptRows.length && !historyWindow && !task.permission) {
    if (online && historyFailure) {
      desktopPlaceholder = { kind: "error", message: historyFailure, retry: () => {
        if (canReply) prompt.current?.focus();
        else document.getElementById(paneId)?.focus({ preventScroll: true });
        retryHistoryRead();
      } };
    } else if (online && (!conversation || task.active)) {
      desktopPlaceholder = { kind: "loading" };
    } else if (conversation && !task.active && !task.error && canReply && !pageStart) {
      desktopPlaceholder = { kind: "empty", agent: provider?.name ?? task.providerId ?? "Agent" };
    }
  }
  const coversTranscript = Boolean(desktopPlaceholder);
  useLayoutEffect(() => {
    const scroller = coversTranscript ? getDesktopScroller() : undefined;
    if (!scroller) return;
    const inert = scroller.inert;
    scroller.inert = true;
    return () => { scroller.inert = inert; };
  }, [coversTranscript, getDesktopScroller, key]);
  const railEnabled = Platform.OS === "web" && !terminal && !blank && !task.nativeConversationPending && railSize.width >= 512;
  const outlineSupport = machine.snapshot?.capabilities?.chatMessageOutline;
  const outlineClient = railEnabled && outlineSupport && online ? fleet.connectedClient(machine.key) : undefined;
  const epoch = conversation?.epoch;
  useEffect(() => {
    setCopyingContext(false);
    setContextCopied(false);
    return () => { contextCopyGeneration.current++; };
  }, [key, epoch, contextPaneActive]);
  useEffect(() => {
    if (!contextCopied) return;
    const timer = setTimeout(() => setContextCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [contextCopied]);
  const total = conversation?.persistedTotal ?? conversation?.total;
  useEffect(() => {
    if (!outlineClient || epoch === undefined) return;
    let live = true;
    void outlineClient.call("chat.outline", { taskId: task.id }).then((result) => {
      if (live) setSavedOutline(result);
    }).catch(() => {});
    return () => { live = false; };
  }, [outlineClient, epoch, total, task.id]);
  const railRows = useMemo(() => {
    if (!railEnabled) return emptyOutline;
    const stored = savedOutline?.epoch === epoch ? savedOutline?.rows ?? emptyOutline : emptyOutline;
    const loaded = chatOutlineEntries(messages, pageStart);
    const merged = new Map(stored.map((entry) => [entry.id, entry]));
    for (const entry of loaded) {
      const earlier = merged.get(entry.id);
      merged.set(entry.id, entry.reply || !earlier?.reply ? entry : { ...entry, reply: earlier.reply });
    }
    return [...merged.values()].sort((left, right) => left.index - right.index);
  }, [railEnabled, savedOutline, epoch, messages, pageStart]);
  const railOwners = useMemo(() => {
    if (!railEnabled) return [];
    const prompts = new Set(railRows.map(({ id }) => id));
    let owner = railRows.findLast(({ index }) => index < pageStart)?.id;
    return transcriptRows.map((row) => {
      if (prompts.has(row.id)) owner = row.id;
      return owner;
    });
  }, [railEnabled, railRows, pageStart, transcriptRows]);
  const resetScrollIntent = useCallback(() => { desktopScrollIntent.current = undefined; }, []);
  const rememberReaderPosition = useDesktopChatWidthAnchor({
    getScroller: getDesktopScroller, following: follow, layout: `${appearanceWidth}/${textSize}/${railRows.length > 0}`,
    visible: visible && hasChatTranscript && desktopComposer, cancelScrollIntent: resetScrollIntent,
  });
  rowCount.current = transcriptRows.length;
  useLayoutEffect(() => { latestTranscriptRows.current = transcriptRows; }, [transcriptRows]);
  const desktopImages = useMemo(() => phoneLayout || terminalChatShown ? [] : transcriptRows.flatMap((row) =>
    chatRowMessages(row).flatMap((entry) => entry.pending ? [] : chatMessageImages(entry))),
  [phoneLayout, terminalChatShown, transcriptRows]);
  const indexedFind = machine.snapshot?.capabilities?.chatFindOccurrences;
  const orderedFind = machine.snapshot?.capabilities?.chatFindOrdered === true;
  const proseOnlyFind = !!indexedFind && machine.snapshot?.capabilities?.chatFindProse === true;
  const findFileEdits = machine.snapshot?.capabilities?.chatFindFileEdits === true;
  const legacyFindCache = useRef<{ query: string; epoch?: number; total?: number; rows: Results["chat.find"]["matches"] }>(undefined);
  const latestConversation = useRef(conversation);
  latestConversation.current = conversation;
  const searchDeskHistory = useCallback(async (query: string, from: number, to: number, ordinal?: number, signal?: AbortSignal) => {
    const host = calls.current.clientFor(machine.key);
    if (indexedFind) return host.call("chat.find.occurrences", { taskId: task.id, query, from, to, ordinal, ordered: orderedFind, fileEdits: findFileEdits || undefined, proseOnly: proseOnlyFind || undefined });
    const { epoch, total } = latestConversation.current ?? {};
    let cached = legacyFindCache.current;
    if (!cached || cached.query !== query || cached.epoch !== epoch || cached.total !== total) {
      const rows: Results["chat.find"]["matches"] = [];
      let before: number | undefined;
      do {
        signal?.throwIfAborted();
        const page: Results["chat.find"] = await host.call("chat.find", { taskId: task.id, query, before, includePromptReplies: true });
        rows.push(...page.matches);
        if (page.next === before) break;
        before = page.next;
      } while (before !== undefined);
      signal?.throwIfAborted();
      cached = { query, epoch, total, rows: rows.reverse() };
      legacyFindCache.current = cached;
    }
    const hit = ordinal === undefined ? undefined : cached.rows[ordinal];
    return {
      total: cached.rows.length,
      before: cached.rows.filter(({ index }) => index < from).length,
      covered: cached.rows.filter(({ index }) => index >= from && index < to).map(({ id, index }) => ({ id, index, count: 1 })),
      ...(hit && { hit: { id: hit.id, index: hit.index, occurrence: 0 } }),
    };
  }, [indexedFind, orderedFind, findFileEdits, proseOnlyFind, machine.key, task.id]);
  const findIndexes = useMemo(() => new Map(messages.map(({ id }, offset) => [id, pageStart + offset])), [messages, pageStart]);
  const findOrder = useMemo(() => !find || phoneLayout ? [] : proseOnlyFind ? transcriptRows.flatMap(chatRowFindOrder) :
    orderedFind ? transcriptRows.flatMap((row) => chatRowMessages(row).map(chatPartId)) : [...findIndexes.keys()],
  [transcriptRows, orderedFind, proseOnlyFind, findIndexes, find, phoneLayout]);
  const desktopFind = useDesktopChatFind({
    open: Platform.OS === "web" && !phoneLayout && find,
    visible, query, tab: findTab,
    conversation: modern && epoch === undefined ? undefined : `${task.providerId}/${epoch ?? "legacy"}/${orderedFind}/${findFileEdits}/${proseOnlyFind}`,
    from: pageStart, to: pageStart + messages.length,
    order: findOrder,
    renderedDetailsOnly: proseOnlyFind,
    layoutRevision: `${chatMaxWidth}/${textSize}`,
    navigationVersion: () => findNavigation.current,
    revision: conversation ?? messages, getScroller: getDesktopScroller,
    getBar: () => findInput.current?.closest<HTMLElement>('[role="search"]') ?? undefined,
    search: modern && online && !terminalChatShown ? searchDeskHistory : undefined,
    reveal: ({ id, index, sourceId }, current) => jump(id, index, query.trim(), 0, current, sourceId),
    onRangeRevealed: (scrolledTranscript) => {
      jumpSequence.current++;
      setReturningBookmark(undefined);
      requestedJump.current = undefined;
      currentJump.current = undefined;
      if (scrolledTranscript) {
        desktopScrollIntent.current = undefined;
        follow.current = false;
      }
    },
  });
  useEffect(() => {
    const pending = requestedJump.current;
    if (!pending) return;
    if (pending.current && !pending.current()) {
      requestedJump.current = undefined;
      return;
    }
    if (!historyWindow && !pending.current) return;
    const result = transcriptResult(pending.id, pending.search, Boolean(pending.current));
    if (result.index < 0) return;
    requestedJump.current = undefined;
    showTranscriptResult(transcriptRows, result, pending.position, !pending.current);
  }, [historyWindow, transcriptRows]);
  const queued = conversation?.queued ?? [];
  const findResults = matches?.matches ?? (!modern && query.trim() ? messages.flatMap(({ id, text }, index) =>
    text.toLowerCase().includes(query.toLowerCase()) ? [{ id, excerpt: text, index }] : []) : []);
  const workerSupport = machine.snapshot?.capabilities?.chatWorkers === true && task.providerId === "codex";
  const workerClient = workerSupport && online ? fleet.connectedClient(machine.key) : undefined;
  const observedWorkers = (conversation?.messages ?? messages).flatMap(({ id, timeline }, index) =>
    timeline?.worker ? [{ worker: timeline.worker, messageId: id, messageIndex: (conversation?.start ?? pageStart) + index }] : []);
  const workersRevision = observedWorkers.map(({ worker }) => `${worker.id}:${worker.state}:${worker.canStop}:${worker.waiting}`).join(",");
  const roster = useChatWorkers(workerClient, task.id, workerSupport && !terminal, workersRevision, task.active);
  const workerDetails = useChatWorkers(workerClient, task.id, workerSupport && !!workerId && !terminal, workersRevision, task.active, workerId);
  const knownWorkers = new Map(observedWorkers.map((row) => [row.worker.id, row]));
  for (const row of roster.data?.workers ?? []) knownWorkers.set(row.worker.id, row);
  const displayedWorkers = [...knownWorkers.values()];
  const selectedWorker = workerDetails.data?.workers.find(({ worker }) => worker.id === workerId) ??
    displayedWorkers.find(({ worker }) => worker.id === workerId);
  const workerRequest = workerDetails.data?.prompt;
  const workerPaneId = `${paneId}-worker`;
  const planEntry = (desktopLayout ? conversation?.messages ?? messages : messages).findLast(acceptedChatPlan);
  const latestPlan = desktopLayout ? conversation?.latestPlan?.plan ?? planEntry?.timeline?.plan : planEntry?.timeline?.plan;
  const planPredecessors = useMemo(() => {
    const plans = { ...windowData?.precedingPlans };
    const previousById = new Map<string, ChatPlan>();
    if (!desktopLayout) return previousById;
    for (const row of messages) {
      const plan = acceptedChatPlan(row);
      if (!plan) continue;
      const source = plan.source ?? "legacy";
      const previous = plans[source] ?? plans.legacy;
      if (previous) previousById.set(row.id, previous);
      plans[source] = plan;
    }
    return previousById;
  }, [desktopLayout, messages, windowData?.precedingPlans]);
  const workItems = messages.filter(({ timeline }) => (timeline?.kind === "worker" && !workerSupport) ||
    (timeline?.kind === "plan" && !timeline.plan && !isChatPlanDocument(timeline))).slice(-12);
  const manualReadOnly = controls?.manualApproval === "read-only";
  const currentApproval = task.chatApproval ?? provider?.approval ?? "own";
  const approvalLabels: Record<ProviderApproval, string> = {
    manual: manualReadOnly ? "只读" : "手动审批", own: "Agent 自身设置", "full-access": "完全访问",
    automatic: "自动审批", "accept-edits": "允许编辑",
  };
  const approvalModes: ProviderApproval[] = ["manual", "own", "full-access"];
  if (provider?.automaticApproval) approvalModes.push("automatic");
  if (provider?.acceptEditsApproval && !manualReadOnly) approvalModes.push("accept-edits");
  const approvalDescriptions: Partial<Record<ProviderApproval, string>> = {
    manual: manualReadOnly ? "以只读模式续接 Cursor CLI 会话。" : "执行需要审批的编辑或命令前先询问。",
    own: "使用当前 Agent 的审批设置。",
    automatic: "由 Agent 处理审批请求。", "full-access": "允许 Agent 编辑文件和访问网络。",
  };
  const planMode = controls?.options.find(({ choices }) => choices.some(({ id }) => id === "plan") && choices.some(({ id }) => id === "default"));
  const before = draft.text.slice(0, caret);
  const mention = /(?:^|\s)@([^\s]*)$/u.exec(before);
  const slash = /^\/([^\s]*)$/u.exec(before);
  const token = mention?.[0] ?? slash?.[0];
  const localResume = modern && !terminal;
  const resumeMatch = localResume && /^\/resume(?:\s+([\s\S]*))?$/iu.exec(draft.text.trim());
  const resumeQuery = resumeMatch ? resumeMatch[1]?.trim() ?? "" : undefined;
  const localForkCommands = Boolean(modern && !terminal && controls?.fork && machine.snapshot?.capabilities?.chatForkFromReply);
  const canForkWhileRunning = localForkCommands && task.providerId === "codex";
  const forkCommand = localForkCommands ? /^\/(fork|btw|side)(?:\s+([\s\S]*))?$/iu.exec(draft.text.trim()) : null;
  const clearSupported = modern && !terminal && !blank && machine.snapshot?.capabilities?.chatContextClear === true;
  const clearChoice = { name: "clear", description: "清除对话上下文", kind: undefined };
  const localCommands = [
    ...(navigateTeam && canManageTeams(machine) && !phoneLayout ? [
      { name: "agent-teams", description: "打开团队协作，可用 --profile 模板名 指定分工" },
    ] : []),
    ...(clearSupported ? [clearChoice] : []),
    ...(localResume ? [{ name: "resume", description: "搜索并打开已有会话" }] : []),
    ...(localForkCommands ? [
      { name: "fork", description: "从最近完成的回复分叉" },
      { name: "btw", description: phoneLayout ? "在桌面端使用分屏追问" : "在分屏中追问" },
      { name: "side", description: phoneLayout ? "在桌面端使用分屏追问" : "打开分屏对话" },
    ] : []),
  ];
  const providerCommands = (controls?.commands ?? []).filter(({ name }) => !localCommands.some((local) => local.name === name.toLowerCase()));
  const suggestions = token === dismissed ? [] : mention
    ? refs.map((path) => ({ label: `@${path}`, path }))
    : slash ? [...localCommands, ...providerCommands].filter(({ name }) => name.toLowerCase().startsWith(slash[1].toLowerCase()))
      .slice(0, 14).map(({ name, description }) => ({ label: `/${name}`, name, description })) : [];
  const hasDraft = Boolean(draft.text.trim() || draft.attachments.length);
  const draftLimit = draft.attachments.length > 3 ? "一条消息最多发送 3 个附件。请移除多余附件后再发送。"
    : draft.text.trim().length > 100_000 ? "消息太长，请缩短后再发送。" : undefined;
  const returnQueueDraft = useCallback((draft: Draft, notice: string, id = requestId(), alreadyStaged = false) => {
    const recovery = { draft, notice, id };
    if (desktopLayout && !alreadyStaged) {
      void stageQueueRecovery(draftKey, recovery).catch(() => setError("无法在设备上保存恢复的排队草稿"));
    }
    setQueueRecovery((current) => current.some((item) => item.id === id) ? current : [...current, recovery]);
  }, [desktopLayout, draftKey]);
  const compactCommand = task.providerId === "codex" && isCodexCompactionCommand(draft.text);
  const clearCommand = !terminal && !blank && isChatClearCommand(draft.text);
  const canChooseFollowUp = !compactCommand && !clearCommand && phoneLayout && modern && task.active && steerAllowed &&
    online && canReply && loaded && !busy && !task.permission && hasDraft && !draftLimit && !forkCommand && resumeQuery === undefined;
  useEffect(() => {
    if (followUp && (!canChooseFollowUp || followUp.turn !== task.activeChatTurn)) setFollowUp(undefined);
  }, [canChooseFollowUp, followUp, task.activeChatTurn]);
  const collapsedComposer = phoneLayout && !recording && !promptFocused && !draft.text && !draft.attachments.length &&
    !suggestions.length && !optionSheetOpen && !addPage;
  const history = (conversation?.messages ?? []).filter(({ role, text }) => role === "user" && text);

  useEffect(() => {
    if (!phoneLayout) return;
    const keyboard = Keyboard.addListener("keyboardDidHide", () => {
      // Android Back can hide the IME without releasing focus on the editor.
      prompt.current?.blur();
      setPromptFocused(false);
    });
    return () => { keyboard.remove(); clearTimeout(focusTimer.current); };
  }, [phoneLayout]);

  useEffect(() => {
    let live = true;
    const movedEdit = queueMove.current?.arrive();
    if (movedEdit) queueMove.current?.arrived();
    void readDraft(draftKey).then((value) => {
      if (!live || !value) return;
      const saved: StoredDraft = JSON.parse(value);
      if (typeof saved.text === "string" && Array.isArray(saved.attachments)) {
        const restored = { text: saved.text, attachments: saved.attachments };
        if (saved.delivery && typeof saved.delivery.id === "string" &&
            (saved.delivery.intent === "queue" || saved.delivery.intent === "steer" || saved.delivery.intent === "revise")) {
          delivery.current = { ...saved.delivery, draft: restored };
        }
        if (saved.rewind?.id && saved.rewind.entry?.id && typeof saved.rewind.entry.text === "string") {
          pendingRewind.current = saved.rewind;
          setRewind(saved.rewind);
        }
        if (Array.isArray(saved.queueRecovery)) {
          const restoredRecovery = saved.queueRecovery.filter((item) => typeof item?.draft?.text === "string" &&
            Array.isArray(item.draft.attachments) && typeof item.notice === "string");
          setQueueRecovery((current) => [...restoredRecovery.filter((item) => !item.id || !current.some(({ id }) => id === item.id)), ...current]);
        }
        if (desktopLayout && !movedEdit && saved.detachedQueueEdit?.id && typeof saved.detachedQueueEdit.unsaved?.text === "string" &&
            Array.isArray(saved.detachedQueueEdit.unsaved.attachments)) setDetachedQueueEdit(saved.detachedQueueEdit);
        setDraft(restored);
        setCaret(restored.text.length);
      }
    }).catch(() => {}).finally(() => { if (live) setLoaded(true); });
    return () => { live = false; };
  }, [draftKey, desktopLayout]);

  useEffect(() => {
    if (!loaded) return;
    const sent = delivery.current?.draft === draft ? delivery.current : undefined;
    const pending = sent && { id: sent.id, intent: sent.intent, command: sent.command };
    void writeDraft(draftKey, { ...draft, delivery: pending, rewind: pendingRewind.current, queueRecovery }, consumedQueueRecoveries.current)
      .catch(() => setError("无法在设备上保存草稿"));
  }, [draft, draftKey, loaded, queueRecovery]);

  const recoverDetachedEdit = useCallback(async (edit: DetachedQueueEdit, confirmed: boolean) => {
    const draft = confirmed && edit.attempt ? edit.attempt.saved : edit.unsaved;
    const notice = confirmed ? "已保存排队消息。保存后新增的编辑已放回输入框。" : "未保存的排队消息编辑已放回输入框。";
    try {
      if (await restoreDetachedQueueEdit(draftKey, edit.id, { draft, notice, id: edit.id }) && (draft.text || draft.attachments.length)) {
        returnQueueDraft(draft, notice, edit.id, true);
      }
      setDetachedQueueEdit(undefined);
      setQueueRecoveryUncertain(false);
    } catch { setError("无法在设备上恢复排队草稿"); }
  }, [draftKey, returnQueueDraft]);

  const queueHost = desktopLayout && online ? fleet.connectedClient(machine.key) : undefined;
  const queueEditReceipts = machine.snapshot?.capabilities?.chatQueueEditReceipts;
  useEffect(() => {
    if (!loaded || !detachedQueueEdit) return;
    const edit = detachedQueueEdit;
    const lease = edit.leaseId && { taskId: task.id, messageId: edit.messageId, leaseId: edit.leaseId };
    if (!edit.attempt) {
      if (lease && queueHost) void queueHost.call("chat.queue.editLease", { ...lease, action: "release" }).catch(() => {});
      void recoverDetachedEdit(edit, false);
      return;
    }
    if (!queueHost) return;
    let current = true;
    const attempt = edit.attempt;
    void (async () => {
      if (lease) await queueHost.call("chat.queue.editLease", { ...lease, action: "release" });
      if (lease && queueEditReceipts && attempt.receipts) {
        const confirmed = await queueHost.call("chat.queue.editStatus", lease);
        if (current) await recoverDetachedEdit(edit, confirmed);
      } else {
        const { queued, messages } = await queueHost.call("chat.page", { taskId: task.id });
        if (!current) return;
        const row = queued?.find(({ id }) => id === edit.messageId) ?? messages.find(({ id, role }) => id === edit.messageId && role === "user");
        if (row && attempt.bodyKey && queuedDraftKey(row) === attempt.bodyKey) await recoverDetachedEdit(edit, true);
        else setQueueRecoveryUncertain(true);
      }
    })().catch(() => { if (current) setQueueRecoveryUncertain(true); });
    return () => { current = false; };
  }, [detachedQueueEdit, loaded, queueHost, queueEditReceipts, recoverDetachedEdit, task.id]);

  useEffect(() => {
    if (!loaded || busy || !queueRecovery.length) return;
    const submitted = delivery.current?.draft === draft ? delivery.current : undefined;
    if (submitted && !conversation?.queued?.some(({ id }) => id === submitted.id) &&
      !conversation?.messages.some(({ id, role }) => id === submitted.id && role === "user")) return;
    if (submitted) delivery.current = undefined;
    for (const item of queueRecovery) consumedQueueRecoveries.current.add(queueRecoveryKey(item));
    setDraft((current) => queueRecovery.reduce((merged, item) => appendRecoveredQueueDraft(merged, item.draft),
      submitted?.draft === current ? emptyDraft : current));
    setError(queueRecovery.at(-1)?.notice);
    setQueueRecovery((current) => current.filter((item) => !queueRecovery.includes(item)));
  }, [loaded, busy, draft, conversation, queueRecovery]);

  const pendingDelivery = delivery.current?.draft === draft ? delivery.current : undefined;
  const deliveryVisible = !!pendingDelivery && (conversation?.queued?.some(({ id }) => id === pendingDelivery.id) ||
    conversation?.messages.some(({ id, role, timeline }) => id === pendingDelivery.id &&
      (role === "user" || timeline?.kind === "context-clear")));
  const sendStatusSupported = modern && machine.snapshot?.chatSendStatus;
  useEffect(() => {
    if (!loaded || busy || !pendingDelivery) return;
    let live = true;
    const confirm = (accepted: boolean) => {
      if (!live || !accepted || delivery.current !== pendingDelivery || latestDraft.current !== draft) return;
      delivery.current = undefined;
      setDraft((current) => current === draft ? emptyDraft : current);
      setRecall(undefined);
      setError((current) => current === unconfirmedSend ? undefined : current);
    };
    if (deliveryVisible) confirm(true);
    else if (online && sendStatusSupported) {
      void calls.current.connectedClient(machine.key)?.call("chat.send.status", { taskId: task.id, messageId: pendingDelivery.id })
        .then(confirm).catch(() => undefined);
    }
    return () => { live = false; };
  }, [loaded, busy, pendingDelivery, draft, deliveryVisible, online, sendStatusSupported, machine.key, task.id, currentConnection]);

  useEffect(() => {
    if (!online) return;
    let current = true;
    setHistoryReadFailure(undefined);
    void calls.current.openTask(machine.key, task.id).then(() => {
      if (current) setReadConnection(currentConnection);
    }).catch((err: unknown) => {
      if (current) setHistoryReadFailure({ key, message: err instanceof Error ? err.message : String(err) });
    });
    return () => { current = false; };
  }, [key, machine.key, task.id, online, modern, currentConnection, historyReadAttempt]);

  useEffect(() => {
    if (conversation) setHistoryReadFailure(undefined);
  }, [conversation]);

  useEffect(() => {
    controlsRequested.current = false;
  }, [machine.key, task.id, task.providerId, online]);

  useEffect(() => {
    if (!online || task.active || terminal || !canReply || controlsRequested.current) return;
    controlsRequested.current = true;
    void calls.current.clientFor(machine.key).call("chat.controls", { taskId: task.id }).catch(() => {
      controlsRequested.current = false;
    });
  }, [machine.key, task.id, task.providerId, online, task.active, terminal, canReply]);

  const mentionQuery = mention?.[1];
  useEffect(() => {
    if (!online || mentionQuery === undefined) { setRefs([]); return; }
    let live = true;
    const timer = setTimeout(() => {
      void calls.current.clientFor(machine.key).call("project.files", { projectId: task.projectId, taskId: task.id, query: mentionQuery })
        .then((paths) => { if (live) setRefs(paths.slice(0, 14)); }).catch(() => {});
    }, 120);
    return () => { live = false; clearTimeout(timer); };
  }, [machine.key, task.id, task.projectId, online, mentionQuery]);

  useEffect(() => {
    if (!online || addPage !== "file") { setFileResults(undefined); return; }
    let live = true;
    const timer = setTimeout(() => {
      void calls.current.clientFor(machine.key).call("project.files", { projectId: task.projectId, taskId: task.id, query: addQuery })
        .then((paths) => { if (live) setFileResults({ query: addQuery, paths: paths.slice(0, 14) }); })
        .catch((err: unknown) => { if (live) setError(err instanceof Error ? err.message : String(err)); });
    }, 120);
    return () => { live = false; clearTimeout(timer); };
  }, [machine.key, task.id, task.projectId, online, addPage, addQuery]);

  useEffect(() => { setSuggestion(0); setDismissed(""); }, [token]);

  useEffect(() => {
    if (!phoneLayout || !find || !online || !modern || !query.trim()) { setMatches(undefined); return; }
    let live = true;
    const timer = setTimeout(() => {
      void calls.current.clientFor(machine.key).call("chat.find", { taskId: task.id, query, includePromptReplies: true })
        .then((result) => { if (live) setMatches(result); }).catch((err: unknown) => { if (live) setError(String(err)); });
    }, 150);
    return () => { live = false; clearTimeout(timer); };
  }, [find, query, machine.key, task.id, modern, online, phoneLayout]);

  useEffect(() => {
    if (!desktopGroupActive) return;
    const handle = (event: KeyboardEvent) => {
      const pane = document.getElementById(paneId);
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
          !pane?.getClientRects().length) return;
      if (event.target instanceof Element && event.target !== document.body &&
          (!pane.closest("[data-group-id]")?.contains(event.target) ||
           event.target.closest('[role="dialog"], [data-testid="history-log-editor"], [data-global-chat-actions]'))) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        openDesktopFind();
      }
      if (event.key === "Escape" && find && !event.defaultPrevented) {
        event.preventDefault();
        closeDesktopFind();
      }
      if (split && event.shiftKey && event.code === "KeyD" && (event.ctrlKey || event.altKey) && !(event.ctrlKey && event.altKey)) {
        event.preventDefault();
        split(event.altKey ? "down" : "right");
      }
      if (event.ctrlKey && event.shiftKey && event.key === "F11" && terminal && terminalChat) {
        event.preventDefault();
        setTerminalShown((shown) => !shown);
      }
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [desktopGroupActive, paneId, find, terminal, terminalChat, split]);

  function openDesktopFind() {
    if (!find && document.activeElement instanceof HTMLElement) findOrigin.current = document.activeElement;
    setFind(true);
    requestAnimationFrame(() => { findInput.current?.focus(); findInput.current?.select(); });
  }

  function closeDesktopFind() {
    const active = document.activeElement;
    setFind(false);
    const origin = findOrigin.current;
    findOrigin.current = undefined;
    if (active && active !== document.body && !active.closest('[role="search"]')) return;
    requestAnimationFrame(() => {
      const pane = document.getElementById(paneId);
      if (origin && pane?.contains(origin) && origin.getClientRects().length) origin.focus({ preventScroll: true });
      else if (!task.permission) prompt.current?.focus();
      else pane?.focus({ preventScroll: true });
    });
  }

  useEffect(() => {
    if (!terminalChatShown || !online) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const history = await calls.current.clientFor(machine.key).call("chat.terminal.history", {
          taskId: task.id, sessionId: terminalSession,
        });
        if (live) setTerminalHistory(history);
      } catch (err) {
        if (live) setError(err instanceof Error ? err.message : String(err));
      } finally { if (live) timer = setTimeout(refresh, 4500); }
    };
    void refresh();
    return () => { live = false; clearTimeout(timer); };
  }, [machine.key, task.id, terminalChatShown, terminalSession, online]);

  async function act(work: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try { await work(); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  }

  async function respondToPrompt(work: () => Promise<unknown>) {
    const atEnd = readerAtLatest();
    let sent = false;
    await act(async () => { await work(); sent = true; });
    if (sent) afterOwnSend(atEnd);
    return sent;
  }

  function resume(query: string) {
    if (busy || !loaded) return;
    if (!resumeHistory) return;
    if (phoneLayout) Keyboard.dismiss();
    else prompt.current?.focus();
    setDraft((current) => ({ ...current, text: "" }));
    setCaret(0);
    setSuggestion(0);
    setRecall(undefined);
    setError(undefined);
    resumeHistory({ task, query });
  }

  function send(intent: "queue" | "steer" | "revise" = "queue", expectedTurn?: string, textOnly = false) {
    if (desktopRecording) {
      if (intent === "revise") return;
      const turn = expectedTurn ?? task.activeChatTurn;
      if (intent !== "steer" || turn) dictationSend.current = { intent, expectedTurn: intent === "steer" ? turn : undefined };
      else setError("当前回合已结束，转写会留在草稿中");
      desktopDictation.stop();
      return;
    }
    if (!textOnly && resumeQuery !== undefined) { resume(resumeQuery); return; }
    if (!online || !canReply || busy || !loaded || task.permission || !hasDraft || draftLimit || task.active && !modern) return;
    const launchTeam = /^\/(?:team|agent-teams)(?:\s+--profile\s+(\S+))?(?:\s+([\s\S]+))?$/u.exec(draft.text.trim());
    if (!textOnly && launchTeam && navigateTeam && canManageTeams(machine)) {
      if (draft.attachments.length) { setError("团队规划仅支持文本，请先移除附件"); return; }
      navigateTeam({ machineKey:machine.key, id: task.teamId, projectId: task.projectId, sourceTaskId: task.id,
        goal: launchTeam[2] ?? "", providerId: task.providerId, profile: launchTeam[1] });
      return;
    }
    if (!textOnly && forkCommand) {
      const side = forkCommand[1].toLowerCase() !== "fork";
      const question = side ? forkCommand[2]?.trim() ?? "" : "";
      void act(async () => {
        if (side && !openSideChat) throw new Error(phoneLayout ? "请在桌面端使用分屏追问" : "请在主会话中打开分屏追问");
        if (!side && forkCommand[2]?.trim()) throw new Error("请单独发送 /fork，再在新会话里输入消息");
        const response = conversation?.messages.findLast((row) => row.role === "assistant" && !row.pending &&
          (task.providerId !== "codex" || row.nativeTurnId));
        if (!response) throw new Error("第一条回复完成后才可分叉");
        if (task.active && !canForkWhileRunning) throw new Error("请等待当前回复完成后再分叉");
        if (!side && draft.attachments.length) throw new Error("请先移除附件再分叉");
        const next = await client().call("chat.fork", { taskId: task.id, messageId: response.nativeTurnId ? response.id : undefined });
        let sideError: unknown;
        if (question || side && draft.attachments.length) {
          const messageId = requestId();
          const childKey = chatDraftKey(machine.key, next.id);
          const first: Draft = { text: question, attachments: draft.attachments };
          await writeDraft(childKey, { ...first, delivery: { id: messageId, intent: "queue" } });
          try {
            await client().call("chat.send", { taskId: next.id, messageId, draft: first });
            await writeDraft(childKey, emptyDraft);
          } catch (error) { sideError = error; }
        }
        if (latestDraft.current === draft) {
          try { await writeDraft(draftKey, { ...emptyDraft, queueRecovery }); }
          catch (error) { sideError ??= error; }
          setDraft((current) => current === draft ? emptyDraft : current);
          delivery.current = undefined;
          setRecall(undefined);
          if (phoneLayout) Keyboard.dismiss();
        }
        if (side) openSideChat?.(next.id);
        else open(next.id);
        if (sideError !== undefined) throw sideError;
      });
      return;
    }
    const command = delivery.current?.draft === draft ? delivery.current.command
      : textOnly ? undefined : clearCommand ? "clear" : compactCommand ? "compact" : undefined;
    if (command) {
      if (draft.attachments.length) {
        setError("使用聊天会话命令前，请先移除附件");
        return;
      }
      const supported = command === "clear" ? clearSupported : machine.snapshot?.capabilities?.chatCompaction;
      if (!supported) {
        setError(command === "clear" ? "此主机的 daemon 需要更新后才能清除上下文" : "此主机的 daemon 需要更新后才能压缩上下文");
        return;
      }
      intent = "queue";
      expectedTurn = undefined;
    }
    const atEnd = readerAtLatest();
    void act(async () => {
      if (modern) {
        if (delivery.current?.draft !== draft) delivery.current = { draft, id: requestId(), intent, command };
        else delivery.current.intent = intent;
        const pending = { id: delivery.current.id, intent: delivery.current.intent, command: delivery.current.command };
        await writeDraft(draftKey, { ...draft, delivery: pending, rewind: pendingRewind.current, queueRecovery });
        try {
          await client().call("chat.send", { taskId: task.id, messageId: pending.id, draft, intent: pending.intent, expectedTurn, command: pending.command });
        } catch (error) {
          if (error instanceof DaemonResponseError || error instanceof ProtocolUpgradeError) throw error;
          throw new Error(unconfirmedSend);
        }
      } else await client().call("task.message", { taskId: task.id, text: draft.text.trim() || "请查看附件", attachments: draft.attachments });
      afterOwnSend(atEnd);
      if (phoneLayout && latestDraft.current === draft) Keyboard.dismiss();
      setDraft((current) => current === draft ? emptyDraft : current);
      setRecall(undefined);
      delivery.current = undefined;
    });
  }

  useEffect(() => {
    if (!sendAfterDictation || desktopRecording || busy) return;
    setSendAfterDictation(undefined);
    send(sendAfterDictation.intent, sendAfterDictation.expectedTurn, true);
  }, [sendAfterDictation, desktopRecording, busy]);

  function append(attachments: ChatAttachment[]) {
    setDraft((current) => current.attachments.length >= 3 ? current
      : { ...current, attachments: [...current.attachments, ...attachments].slice(0, 3) });
  }

  function focusPhonePrompt(position?: number, afterModal = false) {
    setPromptFocused(true);
    clearTimeout(focusTimer.current);
    if (afterModal) focusTimer.current = setTimeout(() => prompt.current?.focus(position), 280);
    else requestAnimationFrame(() => prompt.current?.focus(position));
  }

  function setOptionSheet(open: boolean) {
    if (open) returnToPrompt.current = promptFocused;
    setOptionSheetOpen(open);
    if (!open && returnToPrompt.current) focusPhonePrompt(undefined, true);
  }

  function pickAttachment(photos = false) {
    setAddPage(undefined);
    if (phoneLayout) Keyboard.dismiss();
    void act(async () => append(photos ? await choosePhotos(3 - draft.attachments.length) : await chooseAttachments()));
  }

  function chooseSuggestion(index: number) {
    const item = suggestions[index];
    if (!item || !token) return;
    if (localResume && "name" in item && item.name === "resume") {
      resume(draft.text.replace(/^\s*\/\S*/u, "").trim());
      return;
    }
    const start = caret - token.trimStart().length;
    if ("path" in item && draft.attachments.length >= 3) { setError("最多添加 3 个附件"); return; }
    const replacement = "path" in item ? "" : `/${item.name} `;
    setDraft((current) => ({
      text: current.text.slice(0, start) + replacement + current.text.slice(caret),
      attachments: "path" in item ? [...current.attachments, { kind: "reference", name: item.path, path: item.path }] : current.attachments,
    }));
    setDismissed(token);
    setCaret(start + replacement.length);
    prompt.current?.focus(start + replacement.length);
  }

  const stop = () => {
    if (online && task.active && !task.turnStopping && !busy) {
      void act(() => client().call("task.cancel", { taskId: task.id, expectedTurn: task.activeChatTurn }));
    }
  };
  function keys(value: string, modifiers: { shift: boolean; command: boolean }): boolean {
    if (value === "Escape") {
      if (suggestions.length && token) { setDismissed(token); return true; }
      if (find) { setFind(false); return true; }
      if (task.active) { stop(); return true; }
    }
    if (suggestions.length && !modifiers.shift && !modifiers.command) {
      if (value === "ArrowDown" || value === "ArrowUp") {
        setSuggestion((current) => (current + (value === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length);
        return true;
      }
      if (value === "Enter" || value === "Tab") { chooseSuggestion(suggestion); return true; }
    }
    if (value === "Enter" && (modifiers.command || !modifiers.shift)) {
      if (modifiers.command && modifiers.shift && queued[0]) {
        if (desktopLayout && modern) desktopQueue.current?.sendHead();
        else if (online && !busy && !task.turnStopping && !task.permission) {
          void act(() => client().call("chat.queue.send", { taskId: task.id, messageId: queued[0].id }));
        }
      } else send(modifiers.command && task.active && steerAllowed ? "steer" : "queue");
      return true;
    }
    if ((value === "ArrowUp" || value === "ArrowDown") && (recall !== undefined || !hasDraft && value === "ArrowUp") && history.length) {
      const next = Math.max(0, Math.min(history.length, (recall ?? history.length) + (value === "ArrowUp" ? -1 : 1)));
      const row = history[next];
      setRecall(next);
      setDraft(row ? { text: row.text, attachments: row.attachments ?? [] } : emptyDraft);
      prompt.current?.focus(row?.text.length ?? 0);
      return true;
    }
    return false;
  }

  function quote(text: string) {
    const quoted = text.split("\n").map((line) => `> ${line}`).join("\n") + "\n\n";
    setDraft((current) => ({ ...current, text: quoted + current.text }));
    setCaret(quoted.length);
    if (phoneLayout) focusPhonePrompt(quoted.length, true);
    else prompt.current?.focus(quoted.length);
  }

  const canQuoteSelection = desktopLayout && !phoneLayout && canReply && loaded && !terminal && !task.permission &&
    (!task.active || modern);
  function quoteSelection(text: string) {
    if (!canQuoteSelection) return;
    const current = latestDraft.current;
    const next = { ...current, text: appendChatQuote(current.text, text) };
    latestDraft.current = next;
    setDraft(next);
    setCaret(next.text.length);
    setRecall(undefined);
    window.getSelection()?.removeAllRanges();
    prompt.current?.focus(next.text.length);
  }

  const sideChat = desktopLayout && modern && online && task.providerId && !blank && !terminal &&
    !task.nativeConversationPending && !busy && !task.pendingRewindMessageId ? openSideChat : undefined;
  const selectionActions: ChatSelectionActions = ({ text, turnId }) => {
    const actions: ChatContextAction[] = [];
    if (canQuoteSelection) actions.push({ label: "添加到聊天", icon: "quote", run: () => quoteSelection(text) });
    const { providerId, projectId, cwd } = task;
    if (!sideChat || !providerId) return actions;
    const messageId = providerId === "codex" && turnId ? forkReplies.get(turnId) : undefined;
    const canFork = localForkCommands && (providerId === "codex" ? !!messageId : !task.active);
    actions.push({
      label: "侧边聊天中提问", icon: "splitRight",
      title: !canFork ? "在新对话中引用选中文字，仅带入选区" : messageId ? "继承到这条回复为止的对话" : "继承当前完整对话",
      run: () => void act(async () => {
        const quoted = appendChatQuote("", text);
        if (quoted.trim().length > 100_000) throw new Error("选中的内容太长，请缩短后再提问。");
        window.getSelection()?.removeAllRanges();
        setOpeningSideChat(true);
        const next = canFork
          ? await client().call("chat.fork", { taskId: task.id, messageId })
          : await client().call("chat.create", { projectId, providerId, cwd });
        await writeDraft(chatDraftKey(machine.key, next.id), { text: quoted, attachments: [] });
        sideChat(next.id);
      }).finally(() => setOpeningSideChat(false)),
    });
    return actions;
  };

  function jumpLatest() {
    forgetDesktopChatBookmark(key);
    setReturningBookmark(undefined);
    historyNavigation.current++;
    findNavigation.current++;
    cancelPhoneScrollSettle();
    scrollingByTouch.current = false;
    requestedJump.current = undefined;
    jumpSequence.current++;
    currentJump.current = undefined;
    desktopScrollIntent.current = undefined;
    setAnchor(undefined);
    setHighlight(undefined);
    follow.current = true;
    setAtBottom(true);
    requestAnimationFrame(followLatest);
  }

  function readerAtLatest() {
    const scroller = getDesktopScroller();
    return !historyWindow && (follow.current || !!scroller && distanceFromChatTail(scroller) <= desktopChatJumpDistance);
  }

  function afterOwnSend(readerWasAtEnd: boolean) {
    if (!desktopComposer) return;
    unread.dismiss();
    if (scrollOnSend || readerWasAtEnd) jumpLatest();
    else if (historyWindow) setAnchor(undefined);
  }

  useEffect(() => {
    if (!desktopLayout || phoneLayout || !hasChatTranscript) return;
    const element = getDesktopScroller();
    if (!element) return;
    const before = element.style.overflowAnchor;
    const oldTabIndex = element.getAttribute("tabindex");
    const oldRole = element.getAttribute("role");
    const oldLabel = element.getAttribute("aria-label");
    element.tabIndex = 0;
    element.setAttribute("role", "region");
    element.setAttribute("aria-label", "对话记录");
    if (!terminalChatShown) element.dataset.chatTranscriptScroll = "";
    element.style.overflowAnchor = "none";
    const markReader = (direction: number) => onDesktopGesture(element, direction);
    const wheel = (event: WheelEvent) => {
      if (event.deltaY && !event.ctrlKey && gestureReachesChatTranscript(event.target, element, event.deltaY, event.deltaX)) {
        markReader(Math.sign(event.deltaY));
      }
    };
    let lastTouch: Touch | undefined;
    const touchStart = (event: TouchEvent) => { lastTouch = event.touches.length === 1 ? event.touches[0] : undefined; };
    const touchMove = (event: TouchEvent) => {
      const previous = lastTouch;
      touchStart(event);
      if (!previous || !lastTouch) return;
      const dy = previous.clientY - lastTouch.clientY;
      const dx = previous.clientX - lastTouch.clientX;
      if (dy && gestureReachesChatTranscript(event.target, element, dy, dx)) markReader(Math.sign(dy));
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
        event.shiftKey && event.key !== " " || !(event.target instanceof Element) ||
        event.target.closest("input,textarea,select,[contenteditable]") ||
        event.key === " " && event.target.closest("button,[role='button']")) return;
      const up = ["ArrowUp", "PageUp", "Home"].includes(event.key) || event.key === " " && event.shiftKey;
      const down = ["ArrowDown", "PageDown", "End"].includes(event.key) || event.key === " " && !event.shiftKey;
      const direction = up ? -1 : down ? 1 : 0;
      if (direction && gestureReachesChatTranscript(event.target, element, direction)) markReader(direction);
    };
    let scrollbar = false;
    const pointerDown = (event: PointerEvent) => {
      const bounds = element.getBoundingClientRect();
      scrollbar = event.button === 0 && event.target === element &&
        event.clientX > bounds.right - Math.max(8, element.offsetWidth - element.clientWidth - element.clientLeft);
      if (scrollbar) markReader(0);
    };
    const pointerMove = (event: PointerEvent) => { if (scrollbar && event.buttons) markReader(0); };
    const pointerUp = () => { scrollbar = false; };
    const copyMath = (event: ClipboardEvent) => copyMarkdownMathSelection(event, element);
    element.addEventListener("wheel", wheel, { passive: true });
    element.addEventListener("touchstart", touchStart, { passive: true });
    element.addEventListener("touchmove", touchMove, { passive: true });
    element.addEventListener("keydown", keyboard);
    element.addEventListener("pointerdown", pointerDown);
    element.addEventListener("copy", copyMath);
    window.addEventListener("pointermove", pointerMove, { passive: true });
    window.addEventListener("pointerup", pointerUp);
    window.addEventListener("pointercancel", pointerUp);
    return () => {
      element.removeEventListener("wheel", wheel);
      element.removeEventListener("touchstart", touchStart);
      element.removeEventListener("touchmove", touchMove);
      element.removeEventListener("keydown", keyboard);
      element.removeEventListener("pointerdown", pointerDown);
      element.removeEventListener("copy", copyMath);
      window.removeEventListener("pointermove", pointerMove);
      window.removeEventListener("pointerup", pointerUp);
      window.removeEventListener("pointercancel", pointerUp);
      if (oldTabIndex === null) element.removeAttribute("tabindex");
      else element.setAttribute("tabindex", oldTabIndex);
      if (oldRole === null) element.removeAttribute("role");
      else element.setAttribute("role", oldRole);
      if (oldLabel === null) element.removeAttribute("aria-label");
      else element.setAttribute("aria-label", oldLabel);
      delete element.dataset.chatTranscriptScroll;
      element.style.overflowAnchor = before;
    };
  }, [desktopLayout, getDesktopScroller, hasChatTranscript, phoneLayout, terminalChatShown]);

  const onDesktopGesture = useEffectEvent(markDesktopReader);
  function markDesktopReader(element: HTMLElement, direction: number) {
    setReturningBookmark(undefined);
    const { scrollTop, scrollHeight, clientHeight } = element;
    findNavigation.current++;
    jumpSequence.current++;
    requestedJump.current = undefined;
    currentJump.current = undefined;
    desktopScrollIntent.current = { direction, until: performance.now() + 350, start: { scrollTop, scrollHeight, clientHeight } };
    if (direction <= 0 && scrollTop > 0) follow.current = false;
    // A wheel or key press at the boundary may not produce a scroll event.
    if (direction < 0 && scrollTop <= historyLoadDistance) loadHistory("older");
    if (direction > 0 && historyWindow && distanceFromChatTail(element) <= historyLoadDistance) loadHistory("newer");
    if (direction > 0 && !historyWindow && distanceFromChatTail(element) <= desktopChatFollowDistance) {
      follow.current = true;
      forgetDesktopChatBookmark(key);
      setAtBottom(true);
    }
  }

  function scrollThroughRail(delta: number) {
    const element = getDesktopScroller();
    if (!element || !delta) return;
    markDesktopReader(element, Math.sign(delta));
    element.scrollTop += delta;
  }

  function alignTranscriptMessage(row: HTMLElement, onlyIfAbove = false) {
    const scroller = getDesktopScroller();
    if (!scroller || !scroller.contains(row)) return;
    const offset = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    if (onlyIfAbove && offset >= 0) return;
    setReturningBookmark(undefined);
    historyNavigation.current++;
    jumpSequence.current++;
    findNavigation.current++;
    requestedJump.current = undefined;
    currentJump.current = undefined;
    desktopScrollIntent.current = undefined;
    follow.current = false;
    scroller.scrollTop += offset;
    setAtBottom(distanceFromChatTail(scroller) <= desktopChatJumpDistance);
  }

  function followLatest() {
    if (!follow.current || scrollingByTouch.current) return;
    if (phoneLayout) {
      const { content, viewport } = transcriptSize.current;
      if (viewport > 0) transcript.current?.scrollToOffset({ offset: Math.max(0, content - viewport), animated: false });
    } else if (desktopLayout) {
      // Streaming text and input chrome can resize before FlatList has updated its row measurements.
      const scroller = getDesktopScroller();
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
    } else transcript.current?.scrollToEnd({ animated: false });
  }

  function cancelPhoneScrollSettle() {
    if (phoneScrollSettle.current !== undefined) cancelAnimationFrame(phoneScrollSettle.current);
    phoneScrollSettle.current = undefined;
  }

  function phoneAtTail({ contentOffset, contentSize, layoutMeasurement }: NativeScrollEvent) {
    return contentSize.height - contentOffset.y - layoutMeasurement.height < 16;
  }

  function finishPhoneScroll(atTail: boolean) {
    if (!scrollingByTouch.current) return;
    cancelPhoneScrollSettle();
    scrollingByTouch.current = false;
    follow.current = atTail && !historyWindow && !activeHistoryLoad.current;
    setAtBottom(atTail);
    if (follow.current) followLatest();
  }

  function showTranscriptResult(rows: readonly MobileChatRow[], result: { id: string; index: number }, position = 0.25, mark = true) {
    const target = { index: result.index, retries: 0, position };
    currentJump.current = target;
    if (mark) setHighlight(result.id);
    const row = rows[result.index];
    if (mark && isChatTurn(row)) setOpenTurns((current) => new Set(current).add(row.id));
    requestAnimationFrame(() => {
      if (currentJump.current === target && target.index < rowCount.current) {
        transcript.current?.scrollToIndex({ index: target.index, animated: false, viewPosition: target.position });
      }
    });
  }

  function transcriptResult(id: string, search?: string, exactFind = false) {
    if (exactFind) {
      const matches = (entry: MobileChatMessage) => (orderedFind ? chatPartId(entry) : entry.sourceMessageId ?? entry.id) === id;
      const index = transcriptRows.findIndex((row) => row.id === id ||
        (isChatTurn(row) && row.desktopDetails?.some((detail) => detail.id === id)) || chatRowMessages(row).some(matches));
      if (index >= 0) return { id, index };
    }
    return findMobileChatRow(transcriptRows, id, search);
  }

  async function jump(id: string, index?: number, search?: string, position = 0.25, current?: () => boolean, sourceId = id) {
    if (!current) findNavigation.current++;
    setReturningBookmark(undefined);
    historyNavigation.current++;
    const sequence = ++jumpSequence.current;
    requestedJump.current = undefined;
    const result = transcriptResult(id, search, Boolean(current));
    cancelPhoneScrollSettle();
    scrollingByTouch.current = false;
    currentJump.current = undefined;
    desktopScrollIntent.current = undefined;
    follow.current = false;
    if (result.index >= 0) {
      showTranscriptResult(transcriptRows, result, position, !current);
      return true;
    }
    if (index === undefined) return false;
    // Older hosts expose only saved rows to around/aroundMessageId.
    if (current && historyWindow && conversation?.persistedTotal === undefined && index >= (conversation?.total ?? Infinity)) {
      requestedJump.current = { id, search, position, current };
      setAnchor(undefined);
      return true;
    }
    try {
      const page = await client().call("chat.page", (position === 0 || search && conversation?.persistedTotal !== undefined) && outlineSupport
        ? { taskId: task.id, around: index, aroundMessageId: sourceId } : { taskId: task.id, before: index + 1 });
      if (jumpSequence.current !== sequence || (current && !current())) return false;
      if (!page.messages.some((message) => message.id === sourceId)) throw new Error("这条消息已不在当前记录中");
      requestedJump.current = { id, search, position, current };
      setAnchor(page);
      setAtBottom(false);
      return true;
    } catch (error) {
      if (jumpSequence.current === sequence && (!current || current())) setError(error instanceof Error ? error.message : String(error));
      return false;
    }
  }

  function loadHistory(action: HistoryAction, manual = false) {
    const newer = action === "newer";
    const navigation = historyNavigation.current;
    if (!modern || !online || !visible || !windowData || terminalChatShown || (newer ? endsAtLatest : !cursor) ||
      (!manual && ((newer ? newerFailure : olderFailure) || historyAnchorPending === historyKey || returningBookmark)) ||
      activeHistoryLoad.current?.key === historyKey && activeHistoryLoad.current.navigation === navigation) return;
    follow.current = false;
    desktopScrollIntent.current = undefined;
    const request = { key: historyKey, navigation, action };
    activeHistoryLoad.current = request;
    setHistoryLoad(request);
    setPagingFailure(undefined);
    setHistoryNotice(undefined);
    const sameHistory = () => activeHistoryLoad.current === request && currentHistoryKey.current === historyKey &&
      historyNavigation.current === navigation;
    const preservePosition = () => {
      if (!sameHistory()) return false;
      if (follow.current || !desktopLayout) return;
      const scroller = getDesktopScroller();
      if (!scroller?.clientHeight) return;
      const anchor = captureChatReadingAnchor(scroller);
      if (anchor) {
        historyPosition.current = { key: historyKey, before: cursorKey, sequence: jumpSequence.current, scroller, anchor };
        setHistoryAnchorPending(historyKey);
      }
    };
    const rowsFor = (state: LoadedConversation) => {
      const start = state.start ?? 0;
      const rows = mobileChatRows(state.messages, turnWorking, {
        cwd: task.cwd,
        startsAtBeginning: start === 0,
        endsAtLatest: !historyWindow || start + state.messages.length >= Math.max(state.total ?? 0, conversation?.total ?? 0),
        showDiffs: diffVisible, detail,
        desktopFooters: desktopLayout,
      });
      return task.forkedFrom && task.forkedFrom.inheritedMessages !== 0 ? markMobileFork(rows, task.forkedFrom) : rows;
    };
    const load = async () => {
      const peer = client();
      if (action === "question") {
        const outline = await (phoneLayout
          ? withHistoryTimeout(() => peer.call("chat.outline", { taskId: task.id }))
          : peer.call("chat.outline", { taskId: task.id }));
        if (!sameHistory()) return;
        const target = previousQuestion(outline, pageStart, epoch);
        if (!target) {
          const omitted = phoneLayout ? "请先加载更多消息" : "更早的提问不在目录中，请逐页加载";
          setHistoryNotice({ key: historyKey, text: outline.omitted ? omitted : "没有更早的提问" });
          return;
        }
        const page = await (phoneLayout
          ? withHistoryTimeout(() => peer.call("chat.page", { taskId: task.id, around: target.index, aroundMessageId: target.id }))
          : peer.call("chat.page", { taskId: task.id, around: target.index, aroundMessageId: target.id }));
        if (!sameHistory()) return;
        if (page.epoch !== epoch || !page.messages.some(row => row.id === target.id)) {
          throw new Error("提问位置已变化，请重试");
        }
        cancelPhoneScrollSettle();
        scrollingByTouch.current = false;
        follow.current = false;
        jumpSequence.current++;
        findNavigation.current++;
        requestedJump.current = { id: target.id, position: 0 };
        setAnchor(page);
        setAtBottom(false);
        return;
      }
      const maxPages = phoneLayout ? 8 : 12;
      const beforeRows = transcriptRows;
      if (newer) {
        if (!historyWindow) return;
        let next = historyWindow;
        for (let i = 0; i < maxPages; i++) {
          const end = next.start + next.messages.length;
          if (end >= Math.max(next.total, conversation?.total ?? 0)) break;
          // Hosts without around support can safely advance one row at a time.
          const target = outlineSupport ? { around: end } : { before: end + 1 };
          const read = () => peer.call("chat.page", { taskId: task.id, ...target });
          let page: ConversationPage;
          try {
            page = await (phoneLayout ? withHistoryTimeout(read) : read());
          } catch (error) {
            if (next === historyWindow) throw error;
            break;
          }
          if (!sameHistory()) return;
          const appended = appendPage(next, page);
          if (appended === next) throw new Error("历史记录已变化，请重新打开会话");
          next = appended;
          if (visibleHistoryChanged(beforeRows, rowsFor(next), openTurns)) break;
        }
        if (sameHistory()) setAnchor(current => current === historyWindow ? next : current);
        return;
      }
      let accumulated: LoadedConversation = windowData;
      let stepCursor: HistoryCursor | undefined = cursor;
      const steps: HistoryStep[] = [];
      let visibleChanged = false;
      for (let pageIndex = 0; pageIndex < maxPages && stepCursor; pageIndex++) {
        let older: ConversationPage;
        try {
          older = await (phoneLayout
            ? withHistoryTimeout(() => peer.call("chat.page", { taskId: task.id, ...stepCursor! }))
            : peer.call("chat.page", { taskId: task.id, ...stepCursor! }));
        } catch (error) {
          if (!steps.length) throw error;
          break;
        }
        if (!sameHistory()) return;
        if (!canPrependPage(accumulated, older, stepCursor)) {
          if (!steps.length) throw new Error("历史记录已变化，请重新打开会话");
          break;
        }
        accumulated = prependPage(accumulated, older, stepCursor);
        steps.push({ cursor: stepCursor, page: older });
        if (visibleHistoryChanged(beforeRows, rowsFor(accumulated), openTurns)) {
          visibleChanged = true;
          break;
        }
        stepCursor = olderCursor(accumulated);
      }
      if (!steps.length || !sameHistory()) return;
      if (historyWindow) {
        preservePosition();
        setAnchor(current => current === historyWindow ? prependPages(historyWindow, steps) : current);
      } else {
        calls.current.applyHistory(machine.key, task.id, steps, peer, preservePosition);
      }
      if (phoneLayout) {
        if (!olderCursor(accumulated)) setHistoryNotice({ key: historyKey, text: "已到开头" });
        else if (!visibleChanged) setHistoryNotice({ key: historyKey, text: detail === "summary" ? "已加载过程记录，切换到详细信息查看" : "已加载，展开详情查看" });
      } else if (!visibleChanged) {
        setHistoryNotice({ key: historyKey, text: olderHistorySummary(steps, visibleChanged) });
      }
    };
    void load().catch(error => {
      if (sameHistory()) setPagingFailure({ key: historyKey, reason: historyError(error, phoneLayout), action });
    }).finally(() => {
      if (activeHistoryLoad.current !== request) return;
      activeHistoryLoad.current = undefined;
      setHistoryLoad(undefined);
    });
  }
  useLayoutEffect(() => () => { activeHistoryLoad.current = undefined; }, []);
  const fillShortHistory = useEffectEvent(() => {
    const scroller = getDesktopScroller();
    if (scroller?.clientHeight && scroller.scrollHeight <= scroller.clientHeight) loadHistory("newer");
  });
  useEffect(() => {
    if (!desktopLayout || endsAtLatest || !visible || !online || returningBookmark || historyAnchorPending) return;
    const frame = requestAnimationFrame(fillShortHistory);
    return () => cancelAnimationFrame(frame);
  }, [desktopLayout, endsAtLatest, historyKey, visible, online, returningBookmark, historyAnchorPending]);
  useEffect(() => {
    if (!loadingHistory || phoneLayout) return;
    const timer = setTimeout(() => setShowHistoryLoading(true), 200);
    return () => { clearTimeout(timer); setShowHistoryLoading(false); };
  }, [loadingHistory, phoneLayout]);
  useLayoutEffect(() => {
    const saved = historyPosition.current;
    if (!saved || historyAnchorPending !== saved.key) return;
    const finish = () => {
      if (historyPosition.current !== saved) return;
      historyPosition.current = undefined;
      setHistoryAnchorPending(undefined);
    };
    if (saved.key !== historyKey || saved.sequence !== jumpSequence.current || !visible) {
      finish();
      return;
    }
    if (saved.before !== undefined && cursorKey === saved.before) {
      if (!loadingHistory) finish();
      return;
    }
    const prependedIndex = transcriptRows.findIndex((row) => row.id === saved.anchor.rowId);
    const deadline = performance.now() + 300;
    let frames = 0;
    let frame = 0;
    const restore = () => {
      if (historyPosition.current !== saved || saved.sequence !== jumpSequence.current || follow.current) {
        finish();
        return;
      }
      const rows = latestTranscriptRows.current;
      const index = saved.messageId ? desktopChatBookmarkIndex(rows, saved.anchor.rowId, saved.messageId) : prependedIndex;
      const { scroller } = saved;
      const anchor = saved.messageId && index >= 0 ? { ...saved.anchor, rowId: rows[index].id } : saved.anchor;
      if (restoreChatReadingAnchor(scroller, anchor)) desktopScrollIntent.current = undefined;
      else if (index >= 0 && frames % 4 === 0) {
        saved.index = index;
        transcript.current?.scrollToIndex({ index, animated: false, viewPosition: 0, viewOffset: anchor.rowOffset });
      }
      if (performance.now() >= deadline) finish();
      else {
        frames++;
        frame = requestAnimationFrame(restore);
      }
    };
    restore();
    return () => cancelAnimationFrame(frame);
  }, [historyKey, historyAnchorPending, cursorKey, loadingHistory, visible]);

  const fork = (messageId?: string) => void act(async () => {
    const next = await client().call("chat.fork", { taskId: task.id, messageId });
    open(next.id);
  });
  const pendingRewindMessage = task.pendingRewindMessageId;
  const recoveringRewind = !!rewind?.id && (pendingRewind.current?.id === rewind.id || pendingRewindMessage === rewind.entry.id);
  const rewindDraftOnly = recoveringRewind && !pendingRewindMessage && (rewind.recoveryOnly ||
    rewind.epoch !== undefined && conversation?.epoch !== undefined && rewind.epoch !== conversation.epoch);
  const openRewindRecovery = () => {
    const saved = pendingRewind.current;
    if (saved && !pendingRewindMessage) {
      setRewind(saved);
    } else if (pendingRewindMessage) {
      void act(async () => {
        const page = await client().call("chat.page", { taskId: task.id, aroundMessageId: pendingRewindMessage });
        const entry = page.messages.find(({ id }) => id === pendingRewindMessage);
        if (!entry || page.task.pendingRewindMessageId !== pendingRewindMessage) throw new Error("待确认的回退已更新");
        setRewind({ entry: { id: entry.id, text: entry.text, attachments: entry.attachments },
          epoch: page.epoch, total: page.total, id: requestId(), recoveryOnly: true });
      });
    }
  };
  const rewindUnavailable = !online || !loaded ? "请等待聊天完成连接"
    : rewinding.current ? "请等待对话回溯到更早的消息"
      : busy || task.active ? "聊天空闲时可用"
        : queued.length ? "请先处理待发消息" : undefined;
  const canRewind = online && loaded && !busy && !rewindDraftOnly && (recoveringRewind || !task.active && !queued.length);
  const closeRewind = () => { if (!rewinding.current) setRewind(undefined); };
  const restoreRewind = async (entry: PendingRewind["entry"]) => {
    const restored = restoreRewoundDraft(latestDraft.current, entry);
    await writeDraft(draftKey, { ...restored, queueRecovery });
    pendingRewind.current = undefined;
    setDraft(restored);
    setCaret(restored.text.length);
    if (desktopLayout) rewindCaret.current = restored.text.length;
  };
  const runRewind = (work: () => Promise<void>) => {
    rewinding.current = true;
    void act(work).finally(() => { rewinding.current = false; });
  };
  const recoverRewindDraft = () => {
    if (!rewind || rewinding.current || busy) return;
    runRewind(async () => {
      await restoreRewind(rewind.entry);
      setRewind(undefined);
    });
  };
  const confirmRewind = () => {
    if (!rewind || rewinding.current || !canRewind) return;
    runRewind(async () => {
      const peer = client();
      if (rewind.id) {
        const request = { ...rewind, id: rewind.id };
        if (!machine.snapshot?.capabilities?.chatRewindReceipts) {
          const page = await peer.call("chat.page", { taskId: task.id });
          if (request.epoch !== undefined && page.epoch !== request.epoch || request.total !== undefined && page.total !== request.total) {
            throw new Error("会话记录已更新，请重新选择要回退的消息");
          }
        }
        await writeDraft(draftKey, { ...latestDraft.current, rewind: request, queueRecovery });
        pendingRewind.current = request;
      }
      await peer.call("chat.rewind", { taskId: task.id, messageId: rewind.entry.id, expectedEpoch: rewind.epoch,
        expectedTotal: rewind.total, requestId: rewind.id, recoveryOnly: rewind.recoveryOnly });
      await restoreRewind(rewind.entry);
      setRewind(undefined);
      jumpLatest();
    });
  };
  const openFile = (path: string) => {
    const media = chatMedia(path, undefined, false, true);
    if (media && (phoneLayout || media.kind === "video" || machine.snapshot?.capabilities?.chatImages)) { setMediaPreview(media); return; }
    if (modern && online) void act(async () => {
      const sourcePath = chatReadPath(path.replace(/:\d+(?::\d+)?$/u, ""), task.cwd);
      if (machine.snapshot?.capabilities?.workspaceDownload) {
        if (isHtmlReport(sourcePath)) {
          if (desktopLayout && desktopBridge?.workspaceDownload) {
            const attempt = ++nativeFileSequence.current;
            await downloadChatWorkspaceFile(client(), desktopBridge.workspaceDownload, { taskId: task.id, path: sourcePath },
              false, () => attempt === nativeFileSequence.current, true);
          } else setLinkedFile(sourcePath);
          return;
        }
        if (phoneLayout) {
          try {
            const file = await client().call("chat.workspace.open", { taskId: task.id, path: sourcePath });
            setPreview({ ...file, sourcePath });
          } catch {
            // Binary files and large documents are still available for streaming.
            setLinkedFile(sourcePath);
          }
          return;
        }
      }
      const file = await client().call("chat.file", { taskId: task.id, path });
      if (!phoneLayout && file.kind === "image") setFileImage(attachedChatImage(file, task.id, 0));
      else setPreview({ ...file, sourcePath: chatWorkspaceFilePath(path, task.cwd)?.path });
    });
    else void Clipboard.setStringAsync(path).catch(() => {});
  };
  const nativeFileHost = desktopLayout && online && machine.key === "local" && machine.snapshot?.capabilities?.workspaceNativePaths
    ? machine.snapshot.host.id : undefined;
  const nativeFileAction: NativeChatFileAction | undefined = nativeFileHost && desktopBridge?.workspaceNativeFile
    ? (action, target) => void openNativeWorkspaceFile(nativeFileHost, action, target) : undefined;
  const saveRemoteFile = desktopBridge?.workspaceDownload;
  const remoteFileAction: RemoteChatFileAction | undefined =
    desktopLayout && online && machine.snapshot?.capabilities?.workspaceDownload && saveRemoteFile
      ? (action, target) => {
        const attempt = ++nativeFileSequence.current;
        const current = () => visible && contextPaneActive && attempt === nativeFileSequence.current;
        let path: string;
        try { path = chatReadPath(target.path, task.cwd); }
        catch (e) { setError((e as Error).message); return; }
        setError(undefined);
        setDownload(undefined);
        void downloadChatWorkspaceFile(client(), saveRemoteFile, { taskId: task.id, path }, action === "download-open", current)
          .then((saved) => { if (current() && action === "download") setDownload(saved); })
          .catch((cause: unknown) => {
            if (current()) setError((cause instanceof Error ? cause.message : String(cause))
              .replace(/^Error invoking remote method '[^']+': (?:Error: )?/u, ""));
          });
      } : undefined;

  async function openNativeWorkspaceFile(hostId: string, action: Parameters<NativeChatFileAction>[0], target: ChatFileTarget) {
    const attempt = ++nativeFileSequence.current;
    const current = () => visible && contextPaneActive && attempt === nativeFileSequence.current;
    function inChat() {
      if (!current()) return;
      setWorkerId(undefined);
      if (openSource) openSource(target);
      else openFile(chatFileRequestPath(target));
    }
    try {
      setError(undefined);
      const location = chatWorkspaceFilePath(target.path, task.cwd, true);
      const path = location?.path ?? chatReadPath(target.path, task.cwd);
      const handled = await desktopBridge?.workspaceNativeFile?.({ hostId, taskId: task.id, path, action });
      if (!handled && action === "prefer-editor") inChat();
    } catch (failure) {
      if (action === "prefer-editor") { inChat(); return; }
      const message = failure instanceof Error ? failure.message : String(failure);
      if (current()) setError(message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/u, ""));
    }
  }
  function copyProviderSessionId() {
    return act(async () => {
      const info = await client().call("chat.session.info", { taskId: task.id });
      if (!info.id) throw new Error("Agent 尚未启动");
      copyChatContextText(info.id);
      setMenu(false);
    });
  }
  async function copyContext() {
    if (!online || copyingContext) return;
    const attempt = ++contextCopyGeneration.current;
    const clipboardIntent = reserveClipboardWrite();
    setCopyingContext(true);
    setContextCopied(false);
    setError(undefined);
    try {
      const { text } = await client().call("chat.context.copy", { taskId: task.id, epoch });
      if (attempt !== contextCopyGeneration.current) return;
      if (!text) throw new Error("没有可复制的会话上下文");
      if (await copyChatText(text, clipboardIntent) && attempt === contextCopyGeneration.current) setContextCopied(true);
    } catch (error) {
      if (attempt === contextCopyGeneration.current) setError(error instanceof Error ? error.message : String(error));
    } finally {
      if (attempt === contextCopyGeneration.current) setCopyingContext(false);
    }
  }
  const paneContextActions: ChatContextAction[][] = [
    [{ label: "在对话中查找", icon: "search", shortcut: "Ctrl+F", run: openDesktopFind },
      ...(quickCommandAction ? [quickCommandAction] : []),
      ...(canHandOff ? [{ label: "交接给智能体", icon: "handoff" as const, disabled: !online || busy, run: () => setHandoff(true) }] : []),
      ...(machine.snapshot?.capabilities?.chatContextCopy ? [{ label: "复制上下文", icon: "copy" as const,
        disabled: !online || copyingContext, run: () => void copyContext() }] : [])],
    split ? [{ label: "向右拆分", icon: "splitRight", shortcut: "Ctrl+Shift+D", run: () => split("right") },
      { label: "向下拆分", icon: "splitDown", shortcut: "Alt+Shift+D", run: () => split("down") }] : [],
    [...(modern && task.providerId ? [{ label: "复制 Agent 会话 ID", icon: "copy" as const, disabled: !online || busy,
      run: () => void copyProviderSessionId() }] : []),
    { label: "复制 AgentBoard2 会话 ID", icon: "copy", run: () => copyChatContextText(task.id) }],
    closeSession ? [{ ...closeSession, icon: "close", destructive: true }] : [],
  ];
  const renderTurnDiff = (diff: ChatTurnDiff | undefined) => diffVisible && diff && <ChatTurnDiffCard diff={diff} cwd={task.cwd} desktop={desktopLayout}
    expansion={diffExpansion} openFile={openFile} hide={() => setChatDiffVisible(false)} />;
  const renderForkMarker = (fork: NonNullable<Task["forkedFrom"]>) => {
    const sourceTitle = forkSource?.title ?? fork.title;
    const label = `打开原会话 ${sourceTitle}`;
    const openSource = () => { if (online && forkSource) open(forkSource.id); };
    return <View style={styles.forkMarker}>
      <View style={styles.forkLine} />
      {online && forkSource ? phoneLayout
        ? <Text style={styles.forkLabel}>分支来自 <Text style={styles.forkLink} accessibilityRole="link"
          accessibilityLabel={label} onPress={openSource}>{sourceTitle}</Text></Text>
        : <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={openSource}
          style={({ pressed }) => [styles.forkButton, pressed && styles.forkButtonActive]}>
          <ComposerIcon name="branch" size={13} />
          <Text style={styles.forkCaption}>分支来自</Text>
          <Text numberOfLines={1} style={styles.forkTitle}>{forkSource.forkedFrom && "分支 · "}{sourceTitle}</Text>
          <View style={styles.forkChevron}><ComposerIcon name="chevron" size={12} /></View>
        </Pressable>
        : <Text style={styles.forkLabel}>分支来自 {online && machine.snapshot && !forkSource ? "另一个会话" : sourceTitle}</Text>}
      <View style={styles.forkLine} />
    </View>;
  };
  const suppressFindDetails = desktopFind.suppressDetails;
  const setDisclosureOpen = useCallback((id: string, open: boolean) => {
    if (!open) suppressFindDetails(id);
    setOpenTurns((current) => {
      if (current.has(id) === open) return current;
      const next = new Set(current);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  }, [setOpenTurns, suppressFindDetails]);
  const findItemId = (entry: MobileChatMessage) => orderedFind ? chatPartId(entry) : entry.sourceMessageId ?? entry.id;
  const findOpens = (id: string, entries: readonly MobileChatMessage[]) =>
    !!desktopFind.revealId && !desktopFind.collapsedDetails?.has(id) && entries.some((entry) => findItemId(entry) === desktopFind.revealId);
  const renderMessage = (entry: MobileChatMessage, insideToolRun?: boolean) => {
    const forkReply = entry.nativeTurnId && forkReplies.get(entry.nativeTurnId);
    const messageId = entry.sourceMessageId ?? entry.id;
    const findId = findItemId(entry);
    const searchMatch = !proseOnlyFind && desktopFind.activeId === findId;
    const searchQuery = insideToolRun && searchMatch ? query.trim() : undefined;
    const disclosure = `tool:${entry.id}`;
    const temporaryOpen = desktopFind.revealId === findId && !desktopFind.collapsedDetails?.has(disclosure);
    const subject = { entry, task, machine, quote, agentForms };
    const message = <Slot name="message.wrap" value={subject}>
    <Slot name="message.content" value={subject}>
    <ChatMessage entry={entry} highlighted={highlight === entry.id} searchMatch={searchMatch} searchQuery={searchQuery}
    revealSearchMatch={temporaryOpen} findFileEdits={findFileEdits} findRenderedDetails={proseOnlyFind}
    insideToolRun={insideToolRun}
    eventOpen={desktopLayout && !terminalChatShown && entry.timeline ? openTurns.has(disclosure) || temporaryOpen : undefined}
    userMessageOpen={desktopLayout && !terminalChatShown && entry.role === "user" ? openTurns.has(`user:${entry.id}`) : undefined}
    setDisclosureOpen={setDisclosureOpen}
    quote={quote} openFile={openFile}
    openWorker={workerSupport ? setWorkerId : undefined}
    renderPlan={insideToolRun ? (entry) => {
      const plan = acceptedChatPlan(entry);
      const disclosure = `plan:${entry.id}`;
      return plan && <DesktopChatPlan plan={plan} title={entry.timeline?.title ?? "计划"} previous={planPredecessors.get(entry.id)}
        open={openTurns.has(disclosure) || findOpens(disclosure, [entry])}
        setOpen={(open) => setDisclosureOpen(disclosure, open)} searchQuery={searchQuery} />;
    } : undefined}
    renderFileEdits={(entry) => {
      if (insideToolRun) return entry.timeline?.fileChanges?.files.map((edit, index) => {
        const patch = chatDiffPatch(entry.id, index, index, edit);
        const disclosure = `file-edit:${patch.key}`;
        const open = openTurns.has(disclosure);
        return <DesktopChatFilePatch key={patch.key} patch={patch} cwd={task.cwd} openFile={openFile} open={open}
          setOpen={(next) => setDisclosureOpen(disclosure, next)} searchable={findFileEdits}
          searchQuery={findFileEdits ? searchQuery : undefined} revealSearchMatch={findOpens(disclosure, [entry])} />;
      });
      const diff = buildChatTurnDiff([entry], task.cwd, false);
      return diff && <ChatTurnDiffCard diff={diff} cwd={task.cwd} expansion={inlineDiffExpansion} openFile={openFile} reveal />;
    }}
    phoneLayout={phoneLayout} desktopTranscript={!phoneLayout && !terminalChatShown} fontSize={Math.max(11, textSize + presentation.font - 14)} reducedMotion={reducedMotion}
    alignDesktopRow={desktopLayout && modern && !terminalChatShown ? alignTranscriptMessage : undefined}
    desktopResponseFooter={entry.desktopResponseFooter}
    exportReply={(entry.exportContent || entry.exportNeedsHistory) && (phoneLayout || desktopBridge?.exportReply)
      ? (format) => void exportReply(format, entry) : undefined}
    exporting={replyExport?.busy}
    runningTool={runningTools.some(({ id }) => id === entry.id)}
    nativeChat={!terminalChatShown ? { key: `${key}/${entry.markdownKey ?? entry.id}`,
      wrapChoices: phoneLayout ? phoneNavigation?.codeWrapChoices : desktopCodeWrap, streaming: entry.pending, desktop: !phoneLayout,
      watchedReplies } : undefined}
    forkDisabled={!online || busy || task.active && !canForkWhileRunning}
    fork={modern && controls?.fork && forkReply && entry.role === "assistant" &&
      !entry.pending && (phoneLayout || !entry.sourceMessageId && forkReply === entry.id)
      ? () => { if (online && !busy && (!task.active || canForkWhileRunning)) fork(forkReply); } : undefined}
    rewindDisabledReason={phoneLayout ? undefined : rewindUnavailable}
    rewind={modern && (!phoneLayout || !task.active) && controls?.rewind && entry.nativeTurnId && entry.role === "user" &&
      rewindTargets?.has(entry.id) ? () => {
      if (!phoneLayout && rewindUnavailable) return;
      if (phoneLayout) Keyboard.dismiss();
      setError(undefined);
      if (pendingRewind.current || pendingRewindMessage) openRewindRecovery();
      else setRewind({ entry: { id: entry.id, text: entry.text, attachments: entry.attachments }, epoch: conversation?.epoch,
        total: conversation?.total, id: requestId() });
    } : undefined} />
    </Slot>
    <Slot name="message.footer" value={subject} />
    <Slot name="message.actions" value={subject} />
    </Slot>;
    return <>{Platform.OS === "web" && !phoneLayout
      ? <div data-chat-find-message={findId} data-chat-find-index={findIndexes.get(messageId)}
        data-chat-find-source={findId === messageId ? undefined : messageId} style={{ display: "contents" }}>{message}</div>
      : message}{renderTurnDiff(entry.turnDiff)}</>;
  };
  const renderWorkRun = (run: DesktopChatWorkRun) => {
    const manuallyOpen = openTurns.has(run.id);
    const temporary = !manuallyOpen && findOpens(run.id, run.work);
    const first = run.work[0];
    const sourceId = first?.sourceMessageId ?? first?.id;
    const searchIndex = proseOnlyFind && sourceId ? findIndexes.get(sourceId) : undefined;
    return <>
      <DesktopChatToolRun run={run} open={manuallyOpen || temporary} temporary={temporary} searchIndex={searchIndex}
        searchSource={searchIndex !== undefined ? sourceId : undefined}
        setOpen={setDisclosureOpen} highlight={highlight} blocked={Boolean(task.permission || task.turnStopping)}
        onReadHistory={() => { follow.current = false; }} renderEntry={renderMessage} />
      {renderTurnDiff(run.turnDiff)}
    </>;
  };
  const composer: Composer = {
    machine, task, disabled: !loaded || busy || !!recording,
    insert(text) {
      const current = latestDraft.current;
      const next = { ...current, text: current.text + (current.text && !current.text.endsWith("\n") ? "\n" : "") + text + "\n" };
      latestDraft.current = next;
      setDraft(next);
      setCaret(next.text.length);
      setRecall(undefined);
      requestAnimationFrame(() => prompt.current?.focus(next.text.length));
    },
  };
  const changeText = (text: string) => {
    unread.dismiss();
    setDraft(current => ({ ...current, text }));
    setRecall(undefined);
  };
  const taskStage = task.kind === "chat" ? undefined : stageStyle[taskDisplayStage(task)].title;
  const addAttachment = <ComposerIconButton icon="plus" phone={phoneLayout} hoverTip label={phoneLayout ? "添加到消息" : "添加附件"}
    disabled={!loaded || busy || !phoneLayout && draft.attachments.length >= 3}
    onPress={() => {
      if (phoneLayout) { Keyboard.dismiss(); setAddPage("main"); }
      else pickAttachment();
    }} />;
  const content = <View nativeID={paneId} tabIndex={desktopLayout ? -1 : undefined}
    {...(desktopLayout && { dataSet: { desktopChatPane: contextPaneActive ? "active" : "inactive" } })}
    style={{ flex: 1, minHeight: 0 }}>
    {phoneNavigation ? <View style={styles.phoneHeader} {...headerSwipe.panHandlers}>
      <ComposerIconButton icon="sidebar" phone label="机器与项目" onPress={phoneNavigation.back} />
      <Pressable accessibilityRole="button" accessibilityLabel={task.title} style={styles.phoneHeading}
        onPress={() => { Keyboard.dismiss(); setMenu(true); }}>
        <View style={styles.phoneTitleRow}>
          {provider && <ProviderIcon id={provider.id} label={provider.name} size={16} />}
          <Text numberOfLines={1} style={styles.phoneTitle}>{task.title}</Text>
        </View>
        <Text numberOfLines={1} style={styles.hint}>
          {task.tokens && shortTokens(task.tokens.total) + " Tokens · "}{phoneNavigation.workspace}{!online ? " · 离线" : taskStage ? ` · ${taskStage}` : ""}
        </Text>
      </Pressable>
      <View pointerEvents="none" style={{ flex: 1 }} />
      <ComposerIconButton icon="question" phone label="快速问答" onPress={phoneNavigation.ask} />
      <ComposerIconButton icon="more" phone label="会话菜单" onPress={() => { Keyboard.dismiss(); setMenu(true); }} />
      <Pressable accessibilityRole="button" accessibilityLabel={`会话页签，${phoneNavigation.tabs} 条`} style={styles.phoneTabsHit}
        onPress={phoneNavigation.openTabs}>
        <View style={styles.phoneTabsCount}><Text style={styles.phoneTabsText}>{phoneNavigation.tabs}</Text></View>
        {phoneNavigation.unread && <View accessibilityLabel="未读消息" style={styles.phoneUnreadDot} />}
      </Pressable>
    </View> : desktopLayout ? <View style={styles.paneActions} testID="desktop-chat-pane-actions">
      {task.tokens && <Pressable accessibilityRole="button" accessibilityLabel="查看 Token 用量" onPress={() => setMenu(true)}>
        <Text style={styles.hint} numberOfLines={1}>{shortTokens(task.tokens.total)} Tokens</Text>
      </Pressable>}
      <ComposerIconButton compact icon="search" label="查找消息" onPress={find ? closeDesktopFind : openDesktopFind} />
      {!railRows.length && <ComposerIconButton compact icon="queue" label="消息导航" onPress={() => setOutline(!outline)} />}
      <ComposerIconButton compact icon="more" label="会话菜单" onPress={() => setMenu(true)} />
      {canHandOff && <ComposerIconButton compact icon="handoff" label="交接给智能体" disabled={!online || busy}
        onPress={() => setHandoff(true)} />}
      {split && <ComposerIconButton compact icon="splitRight" label="向右分屏" onPress={() => split("right")} />}
      <span title="聊天设置" style={{ display: "flex" }}>
        {visible && <ComposerPopover label="聊天设置" width={178} height={280} preferBelow restoreFocus hasPopup="menu" triggerStyle={styles.paneMenuTrigger}
          trigger={<ComposerIcon name="settings" size={14} />}>
          {(close) => <ResumeMenu focusSelected>
            <ScrollView keyboardShouldPersistTaps="handled">
              <Text style={styles.paneMenuHeading}>宽度</Text>
              <View accessibilityRole="radiogroup" accessibilityLabel="聊天宽度">
                {chatWidths.map(({ id, label }) => <ResumeMenuRow key={id} label={label} checked={appearanceWidth === id} radio
                  onPress={() => { setChatWidth(id); close(); }} />)}
              </View>
              <Text style={styles.paneMenuHeading}>消息字号 · {textSize}</Text>
              <View accessibilityRole="radiogroup" accessibilityLabel="消息字号">
                {chatTextSizes.map(({ id, label }) => <ResumeMenuRow key={id} label={label} note={String(id)} checked={textSize === id} radio
                  onPress={() => { setChatTextSize(id); close(); }} />)}
              </View>
              <ResumeMenuRow label="A2UI 交互界面" checked={agentForms} onPress={() => { setAgentForms(!agentForms); close(); }} />
            </ScrollView>
          </ResumeMenu>}
        </ComposerPopover>}
      </span>
    </View> : <View style={styles.header}>
      <View style={{ flex: 1, minWidth: 60 }}>
        <Text numberOfLines={1} style={styles.label}>{task.title}</Text>
        <Text numberOfLines={1} style={styles.hint}>{blank ? "空白终端" : provider?.name ?? task.providerId ?? "Agent"}
          {taskStage && ` · ${taskStage}`}</Text>
      </View>
      <Button label="查找消息" kind="ghost" onPress={() => phoneLayout ? setFind(!find) : find ? closeDesktopFind() : openDesktopFind()}>查找</Button>
      {!railRows.length && <Button label="消息导航" kind="ghost" onPress={() => setOutline(!outline)}>目录</Button>}
      <Button label="会话菜单" kind="ghost" onPress={() => setMenu(true)}>···</Button>
    </View>}
    {phoneLayout && find && <View style={styles.overlay}>
      <Field label="搜索当前会话" value={query} onChange={setQuery} placeholder="输入要查找的内容" />
      <ScrollView style={{ maxHeight: 145 }} keyboardShouldPersistTaps="handled">
        {findResults.map((match) =>
          <Pressable key={match.id} onPress={() => { jump(match.id, modern ? match.index : undefined, query); setFind(false); }}
            style={styles.row}><Text numberOfLines={2} style={styles.label}>{match.excerpt}</Text></Pressable>)}
        {matches?.next !== undefined && <Button kind="ghost" disabled={busy} onPress={() => void act(async () => {
          const more = await client().call("chat.find", { taskId: task.id, query, before: matches.next, includePromptReplies: true });
          setMatches({ matches: [...matches.matches, ...more.matches], next: more.next });
        })}>更多结果</Button>}
      </ScrollView>
    </View>}
    {outline && <View style={styles.overlay}><ScrollView style={{ maxHeight: 140 }}>
      {messages.filter((row) => row.role === "user").map((row) => <Pressable key={row.id} style={styles.row}
        onPress={() => { jump(row.id); setOutline(false); }}><Text numberOfLines={1} style={styles.label}>{row.text}</Text></Pressable>)}
    </ScrollView></View>}
    <DesktopChatContextMenu enabled={desktopLayout && !terminal && !blank && !task.nativeConversationPending}
      active={contextPaneActive}
      cwd={task.cwd} openFile={openFile} openLinkedFile={openSource} nativeFileAction={nativeFileAction} remoteFileAction={remoteFileAction}
      fileLookup={fileLookup} openBrowser={openBrowser && ((url, placement) => { setError(undefined); openBrowser(url, placement); })}
      remoteBrowserSource={machine.key !== "local"} openPortPreview={openPortPreview} onLinkError={setError}
      loadLinkPreview={visible && online && machine.snapshot?.capabilities?.chatLinkPreview
        ? async (url) => client().call("chat.linkPreview", { url }) : undefined}
      loadGitHubPreview={githubPreviews ? async (url) => client().call("chat.githubLinkPreview", { taskId: task.id, url }) : undefined}
      githubReference={gitHubSource?.scope === gitHubScope ? gitHubSource.repository ?? undefined : undefined}
      selectionActions={selectionActions}
      paneActions={paneContextActions}>
    <View tabIndex={desktopLayout ? -1 : undefined} testID={desktopLayout ? "chat-transcript-region" : undefined} style={styles.transcriptRegion} onLayout={Platform.OS === "web" ? ({ nativeEvent }) => {
      const { height, width } = nativeEvent.layout;
      setRailSize((old) => old.width === width && old.height === height ? old : { width, height });
    } : undefined}>
    {desktopLayout && <style>{`
      @media (hover: hover) {
        [data-chat-message-actions="hover"] { opacity: 0; pointer-events: none; }
        [data-chat-message-row]:hover [data-chat-message-actions="hover"],
        [data-chat-message-row]:focus-within [data-chat-message-actions="hover"] { opacity: 1; pointer-events: auto; }
      }
      [data-chat-user-folded] { mask-image: linear-gradient(black calc(100% - 28px), transparent); }
      [data-chat-time-tooltip] { display: none; }
      [data-chat-message-time]:hover [data-chat-time-tooltip],
      [data-chat-message-time]:focus-within [data-chat-time-tooltip] { display: block; }
      [data-chat-rewind-action] { background: transparent; }
      [data-chat-rewind-action]:hover { background: ${palette.canvas}; }
      [data-chat-rewind-hint] { display: none; }
      [data-chat-rewind-action]:hover [data-chat-rewind-hint],
      [data-chat-rewind-action]:focus-visible [data-chat-rewind-hint] { display: block; }
      [data-chat-message-time] time:focus-visible { outline: 2px solid ${palette.accent}; outline-offset: 2px; }
      [data-chat-transcript-scroll] {
        scrollbar-width: thin; scrollbar-gutter: stable both-edges; scrollbar-color: ${palette.muted}66 transparent;
      }
      [data-chat-transcript-scroll]:focus-visible { outline: 1px solid ${palette.accent}; outline-offset: -1px; }
      [data-chat-unread-line] {
        display: flex; align-items: center; gap: 12px; color: ${palette.accent}; pointer-events: none;
        font-size: 11px; font-weight: 600; letter-spacing: .05em; margin-bottom: 8px;
      }
      [data-chat-unread-line]::after { content: ""; display: block; flex: 1; height: 1px; background: ${palette.accent}66; }
      [data-chat-unread-announcement] { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
      [data-chat-jump-latest] {
        position: absolute; bottom: 12px; left: 50%; translate: -50% 0; z-index: 1;
        display: grid; place-items: center; width: 32px; height: 32px; padding: 0;
        border: 1px solid ${palette.edge}; border-radius: 50%; background-color: ${palette.paper}d9;
        box-shadow: 0 2px 5px #1820361a; backdrop-filter: blur(8px); cursor: pointer;
        transition: opacity 150ms ease-out, translate 150ms ease-out, background-color 150ms ease-out;
      }
      [data-chat-jump-latest]:hover { background-color: ${palette.paper}; }
      [data-chat-jump-latest]:focus-visible { outline: 2px solid ${palette.accent}; outline-offset: 2px; }
      [data-chat-jump-latest][data-shown="false"] { opacity: 0; translate: -50% 4px; pointer-events: none; }
      @media (prefers-reduced-motion: reduce) { [data-chat-jump-latest] { transition: none; } }
    `}</style>}
    {phoneLayout && visible && replyExport && <View style={styles.phoneExport} accessibilityLiveRegion="polite">
      {replyExport.busy ? <ActivityIndicator color={palette.accent} /> : <ComposerIcon name={replyExport.success ? "check" : "warning"} size={18} />}
      <View style={{ flex: 1 }}>
        <Text style={styles.label}>{replyExport.title}</Text>
        {replyExport.detail && <Text selectable style={styles.hint}>{replyExport.detail}</Text>}
      </View>
      {!replyExport.busy && <ComposerIconButton icon="close" label="关闭导出提示" onPress={() => setReplyExport(undefined)} />}
    </View>}
    {desktopLayout && visible && replyExport && <DesktopChatToast icon={replyExport.success ? "check" : replyExport.busy ? "download" : "warning"}
      title={replyExport.title} detail={replyExport.detail} closeLabel="关闭导出提示" close={() => setReplyExport(undefined)} />}
    {desktopLayout && visible && !replyExport && download && saveRemoteFile && <DesktopChatToast icon="download"
      title={`已下载 ${download.name}`} closeLabel="关闭下载提示" close={() => setDownload(undefined)}>
      <Button onPress={() => void act(() => saveRemoteFile({ action: "open", id: download.id }))}>打开</Button>
    </DesktopChatToast>}
    {!hasChatTranscript
      ? <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.transcript}>
        <Text selectable style={styles.code}>{task.terminal?.transcript}</Text>
      </ScrollView>
      : <FlatList ref={transcript} style={{ flex: 1 }} contentContainerStyle={[styles.transcript,
        phoneLayout ? styles.phoneTranscript : !terminalChatShown && styles.desktopTranscript,
        railRows.length > 0 && styles.transcriptWithRail]}
        ListEmptyComponent={phonePlaceholder === "loading" ? <View style={styles.phoneEmpty}>
          <ActivityIndicator size="large" color={palette.accent} />
          <Text accessibilityLiveRegion="polite" style={styles.hint}>正在加载历史消息…</Text>
        </View> : phonePlaceholder === "error" ? <View style={styles.phoneEmpty}>
          <Text accessibilityRole="alert" style={styles.historyError}>{historyError(historyFailure || "无法加载历史消息")}</Text>
          <Button onPress={retryHistoryRead}>重试</Button>
        </View> : phonePlaceholder === "empty" && provider && !task.active && !task.permission && !task.error
          ? <View style={styles.phoneEmpty}>
            <ProviderIcon id={provider.id} label={provider.name} size={28} />
            <Text style={styles.phoneTitle}>与 {provider.name} 开始对话</Text>
          </View> : undefined}
        keyboardShouldPersistTaps="handled"
        // Keep native pull feedback only during the gesture. The header animates for every load path.
        refreshControl={phoneLayout ? <RefreshControl enabled={phoneHistoryEnabled && online && !loadingHistory}
          colors={[palette.accent]} refreshing={false}
          onRefresh={() => { phoneHistoryRequested.current = true; loadHistory("older", true); }} /> : undefined}
        data={transcriptRows} keyExtractor={(item) => ("markdownKey" in item && item.markdownKey) || item.id}
        initialNumToRender={40} maxToRenderPerBatch={20} windowSize={9}
        onScrollToIndexFailed={({ index, averageItemLength }) => {
          const reading = historyPosition.current;
          if (reading?.index === index && reading.sequence === jumpSequence.current) {
            transcript.current?.scrollToOffset({ offset: Math.max(0, index * averageItemLength - reading.anchor.rowOffset), animated: false });
            return;
          }
          const target = currentJump.current;
          if (!phoneLayout && target?.index !== index) return;
          transcript.current?.scrollToOffset({ offset: index * averageItemLength, animated: false });
          if (phoneLayout || target?.index !== index || target.retries >= 2) return;
          target.retries += 1;
          setTimeout(() => {
            if (currentJump.current === target && index < rowCount.current) {
              transcript.current?.scrollToIndex({ index, animated: false, viewPosition: target.position });
            }
          }, 90);
        }}
        onLayout={({ nativeEvent }) => {
          transcriptSize.current.viewport = nativeEvent.layout.height;
          const scroller = desktopLayout && !phoneLayout ? getDesktopScroller() : undefined;
          if (scroller && !follow.current) setAtBottom(distanceFromChatTail(scroller) <= desktopChatJumpDistance);
          requestAnimationFrame(followLatest);
        }}
        onScrollBeginDrag={phoneLayout ? ({ nativeEvent }) => {
          cancelPhoneScrollSettle();
          scrollingByTouch.current = true;
          follow.current = false;
          phoneHistoryRequested.current = false;
          previousOffset.current = nativeEvent.contentOffset.y;
        } : undefined}
        onScrollEndDrag={phoneLayout ? ({ nativeEvent }) => {
          if (!scrollingByTouch.current) return;
          const atTail = phoneAtTail(nativeEvent);
          cancelPhoneScrollSettle();
          phoneScrollSettle.current = requestAnimationFrame(() => finishPhoneScroll(atTail));
        } : undefined}
        onMomentumScrollBegin={phoneLayout ? () => {
          cancelPhoneScrollSettle();
          scrollingByTouch.current = true;
          follow.current = false;
        } : undefined}
        onMomentumScrollEnd={phoneLayout ? ({ nativeEvent }) => finishPhoneScroll(phoneAtTail(nativeEvent)) : undefined}
        onScroll={({ nativeEvent }) => {
          const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
          const nearEnd = contentSize.height - contentOffset.y - layoutMeasurement.height < 16;
          const movingUp = contentOffset.y < previousOffset.current;
          const movingDown = contentOffset.y > previousOffset.current;
          previousOffset.current = contentOffset.y;
          if (phoneLayout) {
            setAtBottom(nearEnd || follow.current);
            if (scrollingByTouch.current && movingUp && contentOffset.y < 60 && !phoneHistoryRequested.current) {
              phoneHistoryRequested.current = true;
              loadHistory("older");
            } else if (scrollingByTouch.current && movingDown && nearEnd && !endsAtLatest) {
              loadHistory("newer");
            }
            return;
          }
          const intent = desktopScrollIntent.current;
          const scroller = getDesktopScroller();
          const position = scroller ?? {
            scrollTop: contentOffset.y, scrollHeight: contentSize.height, clientHeight: layoutMeasurement.height,
          };
          if (historyWindow) follow.current = false;
          else if (intent && intent.direction >= 0 && intent.until >= performance.now() &&
            readerReachedChatTail(intent.start, position)) {
            desktopScrollIntent.current = undefined;
            follow.current = true;
            forgetDesktopChatBookmark(key);
          }
          setAtBottom(follow.current || distanceFromChatTail(position) <= desktopChatJumpDistance);
          rememberReaderPosition();
          const restoringOffset = historyAnchorPending === historyKey && historyPosition.current?.sequence === jumpSequence.current;
          if (visible && readingMemoryEnabled && bookmarkEpoch !== undefined &&
            returningBookmark?.sequence !== jumpSequence.current && !restoringOffset) {
            if (!follow.current && scroller) rememberDesktopChatBookmark(key, bookmarkEpoch, scroller);
          }
          if (!follow.current && intent && intent.until >= performance.now()) {
            if (intent.direction <= 0 && position.scrollTop < intent.start.scrollTop && position.scrollTop <= historyLoadDistance)
              loadHistory("older");
            if (intent.direction >= 0 && position.scrollTop > intent.start.scrollTop && distanceFromChatTail(position) <= historyLoadDistance)
              loadHistory("newer");
          }
        }} scrollEventThrottle={32}
        onContentSizeChange={(_width, height) => {
          transcriptSize.current.content = height;
          if (!follow.current) {
            const scroller = desktopLayout && !phoneLayout ? getDesktopScroller() : undefined;
            setAtBottom(scroller ? distanceFromChatTail(scroller) <= desktopChatJumpDistance
              : height - previousOffset.current - transcriptSize.current.viewport < 16);
          }
          requestAnimationFrame(followLatest);
        }}
        maintainVisibleContentPosition={phoneLayout ? { minIndexForVisible: 1 }
          : historyAnchorPending === historyKey ? { minIndexForVisible: 0 } : undefined}
        ListHeaderComponentStyle={desktopLayout && !terminalChatShown ? styles.desktopHistoryHeader : undefined}
        ListHeaderComponent={terminalChatShown && !messages.length
          ? <View style={styles.dock}><Text style={styles.hint}>{terminalHistory?.candidates.length
            ? "选择当前终端的对话" : "等待 Agent 保存终端会话"}</Text>
            {terminalHistory?.candidates.map((candidate) => <Button key={candidate.id}
              onPress={() => setTerminalSession(candidate.id)}>{candidate.title}</Button>)}
            <Button kind="ghost" onPress={() => setTerminalShown(true)}>显示终端</Button>
          </View>
          : !terminalChatShown && cursor ? (desktopLayout ? <div data-chat-older-history=""
            style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 4, minHeight: 36, padding: "4px 0" }}>
            {olderFailure ? <View style={styles.olderHistoryStatus}>
              <Text accessibilityRole="alert" style={styles.hint}>{olderFailure.reason}</Text>
              <Button kind="ghost" disabled={!online} onPress={() => loadHistory(olderFailure.action, true)}>
                {olderFailure.action === "question" ? "重试跳转" : "重试"}
              </Button>
            </View> : loadingOlder ? (showHistoryLoading &&
              <View style={styles.olderHistoryStatus}>
                <ActivityIndicator size={16} color={palette.muted} accessibilityLabel="正在加载更早的消息" />
                <Text style={styles.hint}>正在加载更早的消息…</Text>
              </View>)
              : <>
                {historyNotice?.key === historyKey &&
                  <Text accessibilityLiveRegion="polite" style={styles.hint}>{historyNotice.text}</Text>}
                <View style={styles.olderHistoryStatus}>
                  <Button kind="ghost" disabled={!online} onPress={() => loadHistory("older", true)}>加载更早的消息</Button>
                  {outlineSupport && pageStart > 0 &&
                    <Button kind="ghost" disabled={!online} onPress={() => loadHistory("question", true)}>跳到更早提问</Button>}
                </View>
              </>}
          </div> : <View style={styles.phoneHistory}>
            {!online ? <Text accessibilityRole="alert" style={styles.hint}>主机离线</Text>
              : loadingOlder ? <View style={styles.olderHistoryStatus}>
                <AndroidWorkingSpinner />
                <Text accessibilityLiveRegion="polite" style={styles.hint}>加载中</Text>
              </View>
              : <>
                {historyNotice?.key === historyKey &&
                  <Text accessibilityLiveRegion="polite" style={styles.hint}>{historyNotice.text}</Text>}
                <View style={[styles.olderHistoryStatus, { flexWrap: "wrap" }]}>
                  {olderFailure && <Text accessibilityRole="alert" style={styles.historyError}>{olderFailure.reason}</Text>}
                  <Button kind="ghost" onPress={() => loadHistory("older", true)}>{olderFailure?.action === "older" ? "重试" : "加载更多"}</Button>
                  {outlineSupport && pageStart > 0 && <Button kind="ghost" onPress={() => loadHistory("question", true)}>
                    {olderFailure?.action === "question" ? "重试跳转" : "上一问"}
                  </Button>}
                </View>
              </>}
          </View>) : !terminalChatShown && messages.length > 0 && historyNotice?.key === historyKey
            ? (desktopLayout ? <div data-chat-older-history=""
                style={{ display: "flex", alignItems: "center", justifyContent: "center", minHeight: 28 }}>
                <Text accessibilityLiveRegion="polite" style={styles.hint}>{historyNotice.text}</Text>
              </div>
              : phoneLayout ? <View style={styles.phoneHistory}>
                <Text accessibilityLiveRegion="polite" style={styles.hint}>{historyNotice.text}</Text>
              </View> : null)
            : null}
        ListFooterComponent={!terminalChatShown && !endsAtLatest
          ? <View style={[styles.olderHistoryStatus, { minHeight: 36, marginBottom: desktopLayout ? 32 : 0 }]}>
            {loadingNewer ? (phoneLayout || showHistoryLoading) && <Text accessibilityLiveRegion="polite" style={styles.hint}>正在加载后续消息…</Text>
              : <>
                {newerFailure && <Text accessibilityRole="alert" style={styles.historyError}>{newerFailure.reason}</Text>}
                <Button kind="ghost" disabled={!online || loadingHistory} onPress={() => loadHistory("newer", true)}>
                  {newerFailure ? "重试" : "加载后续消息"}
                </Button>
              </>}
          </View> : phoneLayout && promptCollapsed && task.permission
          ? <View style={styles.waiting}><ComposerIcon name={task.permission.kind === "question" ? "question" : "shield"} size={15} />
            <Text style={styles.waitingText}>{task.permission.kind === "question" ? "等待你的回答" : "等待审批"}</Text></View>
          : task.active && !task.permission && phonePlaceholder !== "loading" ? modern && !terminalChatShown
            ? turnWorking && (phoneLayout || desktopLayout)
              ? <ChatWorkingLine commands={commands} editing={runningFileEdit} planning={updatingPlanDocument} compacting={compacting} stopping={task.turnStopping} desktop={desktopLayout} maxWidth={chatMaxWidth} /> : null
            : <Pending /> : null}
        renderItem={({ item, index }) => {
          const turn = isChatTurn(item);
          const manuallyOpen = turn && openTurns.has(item.id);
          const temporary = turn && !manuallyOpen && findOpens(item.id, item.details);
          const turnOpen = manuallyOpen || temporary;
          const row = turn ? <><MobileChatTurnStatus turn={item} desktop={!phoneLayout} expanded={turnOpen} highlight={highlight}
          renderEntry={renderMessage} renderWorkRun={desktopLayout ? renderWorkRun : undefined}
          toggle={() => setDisclosureOpen(item.id, !turnOpen)} />{renderTurnDiff(item.turnDiff)}</> : isDesktopChatWorkRun(item) ? renderWorkRun(item)
            : "fork" in item ? renderForkMarker(item.fork) : renderMessage(item);
          return desktopLayout ? <div data-chat-row={item.id} data-chat-rail-owner={railOwners[index]}
            data-chat-find-temporary={temporary ? "" : undefined} data-chat-position-message={readingMemoryEnabled ? chatBookmarkMessage(item) : undefined}
            style={terminalChatShown ? undefined : { width: "100%", maxWidth: chatMaxWidth, paddingInline: 5, boxSizing: "border-box", marginInline: "auto" }}>
            {unreadIndex === index && <div role="separator" aria-label="新消息" data-chat-unread-line>新消息</div>}
            {row}
          </div> : row;
        }} />}
    {desktopPlaceholder && <DesktopChatTranscriptState state={desktopPlaceholder} />}
    {desktopComposer && <div aria-live="polite" data-chat-unread-announcement>{unreadIndex >= 0 ? "你离开期间有新消息" : null}</div>}
    {railRows.length > 0 && <DesktopChatMessageRail rows={railRows}
      truncated={savedOutline?.epoch === epoch && Boolean(savedOutline?.omitted)} viewport={railSize.height} getScroller={getDesktopScroller}
      pick={({ id, index }) => jump(id, index, undefined, 0)} wheel={scrollThroughRail} />}
    {desktopLayout && !phoneLayout && hasChatTranscript && <button type="button" aria-label="返回最新" title="返回最新"
      data-chat-jump-latest data-shown={!atBottom || Boolean(historyWindow)} inert={atBottom && !historyWindow}
      aria-hidden={atBottom && !historyWindow || undefined} onMouseDown={(event) => event.preventDefault()} onClick={(event) => {
        if (event.currentTarget === document.activeElement) getDesktopScroller()?.focus({ preventScroll: true });
        jumpLatest();
      }}>
      <ComposerIcon name="arrowDown" size={16} />
    </button>}
    </View>
    </DesktopChatContextMenu>
    {contextCopied && <View pointerEvents="none" style={styles.contextCopied}>
      <Text accessibilityLiveRegion="polite" style={styles.label}>已复制上下文</Text>
    </View>}
    {desktopLayout && !phoneLayout && <DesktopChatSelectionQuote enabled={desktopGroupActive && (canQuoteSelection || !!sideChat)}
      getScroller={getDesktopScroller} selectionActions={selectionActions} />}
    {!phoneLayout && find && <View accessibilityRole="search" style={styles.desktopFindBar}>
      <style>{desktopFind.highlightCSS}</style>
      <input ref={findInput} value={query} aria-label="搜索当前会话" placeholder="在对话中查找"
        maxLength={180}
        style={{ flex: 1, minWidth: 0, padding: "4px 6px", color: palette.ink, backgroundColor: "transparent", border: 0, outline: 0, fontSize: 13 }}
        onChange={(event) => setQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); desktopFind.move(event.shiftKey ? -1 : 1); }
        }} />
      <Text accessibilityLiveRegion="polite" style={styles.hint}>{query.trim() && !desktopFind.waiting && (desktopFind.total
        ? `${Math.min(desktopFind.total, (desktopFind.ordinal ?? -1) + 1)}/${desktopFind.total}` : "无结果")}</Text>
      <View style={styles.desktopFindDivider} />
      <Pressable accessibilityRole="button" accessibilityLabel="上一个匹配项" disabled={!desktopFind.total}
        onPress={() => desktopFind.move(-1)} style={[styles.desktopFindButton, { transform: [{ rotate: "180deg" }] }]}><ComposerIcon name="chevron" size={15} /></Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="下一个匹配项" disabled={!desktopFind.total}
        onPress={() => desktopFind.move(1)} style={styles.desktopFindButton}><ComposerIcon name="chevron" size={15} /></Pressable>
      <View style={styles.desktopFindDivider} />
      <Pressable accessibilityRole="button" accessibilityLabel="关闭查找" onPress={closeDesktopFind} style={styles.desktopFindButton}>
        <ComposerIcon name="close" size={15} />
      </Pressable>
    </View>}
    {phoneLayout && (!atBottom || historyWindow) && <View style={{ alignSelf: "center", marginVertical: 4 }}>
      <Button onPress={jumpLatest}>↓ 返回最新</Button></View>}
    <View style={[styles.composer, phoneLayout && styles.phoneComposer, desktopComposer && styles.desktopComposer,
      desktopComposer && chatMaxWidth !== undefined && { maxWidth: chatMaxWidth + 2 * desktopChatGutter }]}>
      {!online && <Text style={styles.hint}>机器离线，显示最近同步的对话。</Text>}
      {openingSideChat && <Text accessibilityLiveRegion="polite" style={styles.hint}>正在打开侧边聊天…</Text>}
      <ErrorText error={error ?? (desktopPlaceholder?.kind === "error" || phonePlaceholder === "error" ? undefined : historyFailure) ??
        (storedRunError ? undefined : task.error) ?? draftLimit} />
      {queueRecovery.length > 0 && delivery.current?.draft === draft &&
        <Text style={styles.hint}>排队编辑已暂存，将在当前草稿的发送结果确认后放回输入框。</Text>}
      {(pendingRewind.current || pendingRewindMessage) && !rewind && <Button kind="ghost"
        disabled={!online || busy} onPress={openRewindRecovery}>处理上次回退</Button>}
      {terminal && <>
        <Field label="终端输入" value={terminalInput} onChange={setTerminalInput} />
        <View style={styles.actions}>
          <Button disabled={!online} onPress={() => void act(async () => {
            await client().call("chat.terminal.input", { taskId: task.id, text: terminalInput + "\r" });
            setTerminalInput("");
          })}>送入终端</Button>
          <Button disabled={!online} onPress={() => void act(() => client().call("chat.terminal.input", { taskId: task.id, text: "\x03" }))}>Ctrl+C</Button>
        </View>
      </>}
      {!terminal && phoneLayout && modern && <AndroidChatQueue taskId={task.id} projectId={task.projectId}
        client={online ? fleet.connectedClient(machine.key) : undefined} rows={queued}
        active={task.active === true} activeTurn={task.activeChatTurn} stopping={task.turnStopping}
        paused={conversation?.queuePaused} prompt={!!task.permission}
        canSteer={steerAllowed} advanced={machine.snapshot?.capabilities?.chatQueueActions} busy={busy}
        receipts={machine.snapshot?.capabilities?.chatQueueEditReceipts} returnDraft={returnQueueDraft}
        hostDictation={hostDictation} hostName={machine.name} voiceBusy={recording} onVoiceBusy={setQueueVoice} />}
      {!terminal && desktopLayout && modern && <DesktopChatQueue ref={desktopQueue} taskId={task.id} rows={queued}
        client={queueHost} draftKey={draftKey} blockEdit={!loaded || !!detachedQueueEdit} retain={reportQueueEditing}
        visible={visible} voiceClient={desktopVoiceClient} project={dictationProject} openDictationSetup={() => setDesktopDictationSetup(true)}
        move={queueEditorMove}
        active={task.active === true} activeTurn={task.activeChatTurn} paused={conversation?.queuePaused}
        stopping={task.turnStopping} prompt={!!task.permission} canSteer={steerAllowed}
        advanced={machine.snapshot?.capabilities?.chatQueueActions} busy={busy}
        receipts={machine.snapshot?.capabilities?.chatQueueEditReceipts} returnDraft={returnQueueDraft}
        captureSendReveal={() => {
          const atEnd = readerAtLatest();
          return () => afterOwnSend(atEnd);
        }}
        focusComposer={() => prompt.current?.focus()} />}
      {detachedQueueEdit?.attempt && <View style={styles.actions}>
        <Text style={styles.hint}>{queueRecoveryUncertain ? "无法确认排队消息是否已保存。" : "等待主机确认排队消息是否已保存。"}</Text>
        {queueRecoveryUncertain && <Button kind="ghost" onPress={() => void recoverDetachedEdit(detachedQueueEdit, false)}>放回输入框</Button>}
      </View>}
      {!terminal && !((phoneLayout || desktopLayout) && modern) && queued.length > 0 && <View style={styles.dock}>
        <View style={styles.actions}><Text style={[styles.label, { flex: 1 }]}>排队消息 · {queued.length}
          {conversation?.queuePaused ? " · 已暂停" : ""}</Text>
          {conversation?.queuePaused && <Button kind="ghost" disabled={busy || !online}
            onPress={() => void act(() => client().call("chat.queue.resume", { taskId: task.id }))}>继续发送</Button>}
        </View>
        <ScrollView style={{ maxHeight: 125 }} keyboardShouldPersistTaps="handled">
          {queued.map((row, index) => <View key={row.id} style={[styles.actions, styles.row]}>
            <Text numberOfLines={2} style={[styles.hint, { flex: 1, minWidth: 62 }]}>{row.text}
              {row.attachments?.length ? ` · ${row.attachments.length} 个附件` : ""}</Text>
            <Button kind="ghost" label="上移排队消息" disabled={!index || busy || !online}
              onPress={() => void act(() => client().call("chat.queue.move", { taskId: task.id, messageId: row.id, direction: "up" }))}>↑</Button>
            <Button kind="ghost" label="下移排队消息" disabled={index + 1 === queued.length || busy || !online}
              onPress={() => void act(() => client().call("chat.queue.move", { taskId: task.id, messageId: row.id, direction: "down" }))}>↓</Button>
            <Button kind="ghost" disabled={!online || busy} onPress={() => setEdit(row)}>编辑</Button>
            <Button kind="ghost" disabled={!online || busy || (task.active && (!steerAllowed || row.command === "compact"))}
              onPress={() => void act(() => client().call("chat.queue.send", { taskId: task.id, messageId: row.id }))}>
              {task.active ? "插话" : "现在发送"}</Button>
            <Button kind="ghost" label="删除排队消息" disabled={!online || busy}
              onPress={() => void act(() => client().call("chat.queue.remove", { taskId: task.id, messageId: row.id }))}>×</Button>
          </View>)}
        </ScrollView>
      </View>}
      {!terminal && !desktopLayout && latestPlan?.steps.length ? <ChatPlanDock plan={latestPlan}
        jump={planEntry ? () => jump(planEntry.id) : undefined} /> : null}
      {!terminal && workerSupport && <ChatWorkerDock workers={displayedWorkers} open={setWorkerId} />}
      {!terminal && desktopLayout && latestPlan?.steps.length ? <ChatPlanDock plan={latestPlan} desktop /> : null}
      {!terminal && workItems.length > 0 && <View style={styles.dock}>
        <Button kind="ghost" onPress={() => setWorkers(!workers)}>{workers ? "▾" : "▸"} 后台任务与计划 · {workItems.length}</Button>
        {workers && <ScrollView style={{ maxHeight: 125 }}>{workItems.map((item) =>
          <Pressable key={item.id} style={styles.row} onPress={() => jump(item.id)}>
            <Text numberOfLines={1} style={styles.label}>{item.timeline?.title} · {item.timeline?.status ?? "进行中"}</Text>
          </Pressable>)}</ScrollView>}
      </View>}
      {task.permission && !terminal && (phoneLayout ? <AndroidChatPrompt key={task.permission.id} request={task.permission}
        submitForm={answers => act(() => client().call("chat.question", { taskId: task.id, permissionId: task.permission!.id, answers }))}
        folded={promptCollapsed} disabled={!online || busy}
        toggle={() => setFoldedPrompt(promptCollapsed ? undefined : task.permission?.id)} stop={stop}
        submit={(optionId, answer) => act(() => client().call("task.permission", { taskId: task.id, permissionId: task.permission!.id, optionId, answer }))} />
        : <DesktopChatPrompt key={task.permission.id} request={task.permission} paneId={paneId} activePane={desktopGroupActive}
          focusRequested={Boolean(focusRequest)}
          disabled={!online || busy} stop={stop} openFile={openFile}
          memoryKey={`${key}/${task.permission.id}`}
          restoreInputFocus={() => { restorePromptFocus.current = true; }}
          choose={(optionId, answer) => respondToPrompt(() => client().call("task.permission", { taskId: task.id, permissionId: task.permission!.id, optionId, answer }))}
          answer={(answers) => respondToPrompt(() => client().call("chat.question", { taskId: task.id, permissionId: task.permission!.id, answers }))} />)}
      {!terminal && canReply && !task.permission && (!task.active || modern) && <View
        testID={desktopComposer ? "desktop-chat-composer" : undefined}
        style={[styles.promptBox, phoneLayout && styles.phonePromptBox, collapsedComposer && styles.compactPromptBox]}>
        {visible && desktopRecording && <DesktopDictationStatus dictation={desktopDictation} aboveComposer />}
        {!recording && suggestions.length > 0 && <ScrollView style={{ maxHeight: 145 }} keyboardShouldPersistTaps="handled">
          {suggestions.map((row, index) => <Pressable key={row.label} accessibilityRole="button"
            style={[styles.row, suggestion === index && { backgroundColor: palette.accentSoft }]}
            onPress={() => chooseSuggestion(index)}>
            <Text style={styles.label}>{row.label}</Text>
            {"description" in row && row.description && <Text style={styles.hint}>{row.description}</Text>}
          </Pressable>)}
        </ScrollView>}
        {!recording && draft.attachments.length > 0 && <View style={styles.actions}>{draft.attachments.map((attachment, index) => {
          const remove = () => setDraft((current) => ({ ...current, attachments: current.attachments.filter((_, offset) => offset !== index) }));
          const attachmentKey = `${attachment.name}/${index}`;
          return attachment.kind === "image" ? <ChatDraftImageThumbnail key={attachmentKey} image={attachment} remove={remove} open={() => {
            if (phoneLayout) { Keyboard.dismiss(); setPreview(attachment); }
            else setFileImage(attachedChatImage(attachment, task.id, index));
          }} /> :
            <View key={attachmentKey} style={styles.attachment}>
            <Button kind="ghost" onPress={() => {
              if (phoneLayout) Keyboard.dismiss();
              const media = attachment.kind === "reference" && chatMedia(attachment.path, attachment.name, false, true);
              if (media) setMediaPreview(media);
              else if (attachment.kind === "reference" && isMarkdownFile(attachment.path) && modern && online) openFile(attachment.path);
              else setPreview(attachment);
            }}>{attachment.name.slice(0, 24)}</Button>
            <Button kind="ghost" label={`移除附件 ${attachment.name}`} onPress={remove}>×</Button>
          </View>;
        })}</View>}
        {collapsedComposer && addAttachment}
        {/* Keep the same native editor under the first tap as the toolbar moves below it. */}
        {!recording && <View style={collapsedComposer && styles.compactPromptField}>
          <Slot name="composer.input" value={{ ...composer, text: draft.text, change: changeText, submit: () => send() }}>
          <PromptField ref={prompt} phoneLayout={phoneLayout} compact={collapsedComposer} focusChanged={setPromptFocused}
            label={task.stage === "review" ? "审核反馈" : "继续对话"} value={draft.text}
            change={changeText}
            caret={setCaret} selectionChanged={(start, end) => { inputSelection.current = { start, end, text: draft.text }; }}
            keys={keys} receive={(files) => void act(async () => append(await browserAttachments(files)))} />
          </Slot>
        </View>}
        {recording && <Text numberOfLines={3} style={[styles.phonePlaceholderText, styles.dictationPreview,
          (dictation.preview || draft.text) && { color: palette.ink }]}>{dictation.preview || draft.text || "随心输入"}</Text>}
        <View style={[styles.composerToolbar, phoneLayout && styles.phoneToolbar, desktopComposer && styles.desktopComposerToolbar]}>
          {dictation.phase ? <>
            <ComposerIconButton icon="close" phone label="取消录音" onPress={dictation.cancel} />
            <AndroidDictationMeter phase={dictation.phase} level={dictation.level} seconds={dictation.seconds}
              hostName={hostDictation ? machine.name : undefined} />
          </> : <>
          {!collapsedComposer && <Slot name="composer.toolbar" value={{ ...composer, attachment: addAttachment }} />}
          {visible && !phoneLayout && !collapsedComposer && modern && <ComposerPopover label="访问权限" width={212} height={244} align="start" triggerStyle={iconTarget}
            hoverTip={`访问权限 · ${approvalLabels[currentApproval]}`}
            trigger={<ComposerIcon name={approvalIcons[currentApproval]} />} disabled={!online || busy || task.active}>
            {(close) => <ScrollView style={styles.accessMenu} keyboardShouldPersistTaps="handled">
              {approvalModes.map((id) => {
                const selected = id === currentApproval;
                return <Pressable key={id} accessibilityRole="menuitem" accessibilityState={{ selected }}
                  disabled={busy} style={({ pressed }) => [styles.accessRow, (selected || pressed) && styles.accessActive]}
                  onPress={() => void act(async () => {
                    await client().call("chat.approval", { taskId: task.id, approval: id });
                    close();
                  })}>
                  <ComposerIcon name={approvalIcons[id]} size={15} />
                  <Text style={styles.accessLabel}>{approvalLabels[id]}</Text>
                  {selected && <ComposerIcon name="check" size={15} />}
                </Pressable>;
              })}
              {task.chatApproval && <Pressable accessibilityRole="menuitem" disabled={busy} style={styles.accessRow}
                onPress={() => void act(async () => {
                  await client().call("chat.approval", { taskId: task.id, approval: null });
                  close();
                })}>
                <ComposerIcon name={approvalIcons.default} size={15} />
                <Text style={styles.accessLabel}>恢复 Provider 默认</Text>
              </Pressable>}
              <ErrorText error={error} />
            </ScrollView>}
          </ComposerPopover>}
          {visible && replyMode && <ReplyModePicker option={replyMode} phone={phoneLayout}
            disabled={!online || busy || task.active} select={value => void act(async () => {
              if (replyMode.current !== value) await client().call("chat.option", { taskId: task.id, option: replyMode.id, value });
              if (value === "interactive" && !agentForms) setAgentForms(true);
            })} />}
          {!phoneLayout && <View style={styles.toolbarSpace} />}
          {visible && !collapsedComposer && provider && <ModelPicker provider={provider} providers={machine.snapshot?.providers ?? []}
            options={controls?.options.filter(option => option !== replyMode) ?? []} selectedModel={task.selectedOptions?.model}
            client={online ? fleet.connectedClient(machine.key) : undefined}
            canList={machine.snapshot?.capabilities?.providerModels} canSwitch={machine.snapshot?.capabilities?.chatProviderSwitch}
            disabled={!online || busy || task.active}
            onOpenChange={setOptionSheet}
            approval={phoneLayout && modern ? {
              current: currentApproval,
              choices: [...approvalModes.map((id) => ({ id, label: approvalLabels[id], description: approvalDescriptions[id] })),
                ...(task.chatApproval ? [{ id: "default" as const, label: "恢复 Provider 默认" }] : [])],
              select: async (id) => {
                await client().call("chat.approval", { taskId: task.id, approval: id === "default" ? null : id });
              },
            } : undefined}
            select={async (option, value) => { await client().call("chat.option", { taskId: task.id, option, value }); }}
            changeProvider={async (providerId, model) => {
              await client().call("chat.switchProvider", { taskId: task.id, providerId, model });
            }} />}
          {phoneLayout && !collapsedComposer && <View style={styles.toolbarSpace} />}
          </>}
          {phoneLayout && <AndroidDictationButton key="dictation" phase={dictation.phase} disabled={!loaded || busy || queueVoice}
            start={() => { dictationAnchor.current = promptFocused ? inputSelection.current : undefined; void dictation.start(); }} stop={dictation.stop} />}
          {visible && desktopLayout && desktopVoiceClient && <DesktopDictationButton dictation={desktopDictation} />}
          {!recording && !collapsedComposer && <Slot name="composer.actions" value={composer} />}
          {!recording && !phoneLayout && task.active && hasDraft && <ComposerIconButton icon="stop" label="停止" danger disabled={!online || busy || task.turnStopping} onPress={stop} />}
          {!recording && (task.active && !hasDraft && !desktopRecording
            ? <ComposerIconButton icon={phoneLayout ? "stopFilled" : "stop"} phone={phoneLayout} label="停止" danger disabled={!online || busy || task.turnStopping} onPress={stop} />
            : (!phoneLayout || hasDraft) && <ComposerIconButton icon="send" phone={phoneLayout} primary
              disabled={!loaded || busy || !hasDraft && !desktopRecording || resumeQuery === undefined && (!online || !!draftLimit)}
              label={resumeQuery !== undefined ? "打开会话历史" : forkCommand ? forkCommand[1].toLowerCase() === "fork" ? "分叉对话" : "分屏追问"
                : task.active && !phoneLayout ? "加入队列" : task.stage === "review" ? (reviewActions ? "发送追问" : "退回继续执行") : "发送消息"}
              onPress={() => send()} onLongPress={canChooseFollowUp ? () => setFollowUp({ turn: task.activeChatTurn }) : undefined} />)}
        </View>
      </View>}
      <Slot name="workspace.statusBar" value={{ task, machine, footer:
        visible && desktopWorkspace && workspaceVisible && !terminal && canReply && <DesktopChatWorkspaceFooter
        task={task} machineKey={machine.key} host={machine.name} workspace={desktopWorkspace}
        client={online ? fleet.connectedClient(machine.key) : undefined} details={Boolean(machine.snapshot?.capabilities?.workspaceComposer)}
        legacyIdentity={Boolean(machine.snapshot?.capabilities?.workspaceGitActions)}
        branchSwitch={Boolean(machine.snapshot?.capabilities?.workspaceBranchSwitch)}
        account={task.providerId === "antigravity" && machine.snapshot?.capabilities?.workspaceComposer
          ? <DesktopChatAntigravityAuth client={online ? fleet.connectedClient(machine.key) : undefined} /> : undefined} />
      }} />
      {!terminal && canManageTeams(machine) && task.teamId && navigateTeam &&
        <Button kind="ghost" onPress={() => navigateTeam({ machineKey:machine.key, id: task.teamId })}>查看团队</Button>}
      {canFinishTask(task, reviewActions) && !recording && !desktopRecording &&
        <View style={styles.reviewActions}>
          {task.stage === "review" && reviewActions && hasDraft && !forkCommand && !compactCommand && !clearCommand &&
            resumeQuery === undefined && <>
              <Text style={styles.reviewHint}>直接发送为追问</Text>
              <Button disabled={!online || !loaded || busy || !!draftLimit || !!queued.length}
                onPress={() => send("revise")}>退回继续执行</Button>
            </>}
          {!hasDraft && <Button disabled={!online || !loaded || busy || !!queued.length}
            onPress={() => void act(() => client().call("task.finish", { taskId: task.id, fromWaiting: task.stage === "running" }))}>
            {task.stage === "running" ? "手动验收完成" : "验收完成"}
          </Button>}
        </View>}
      {!modern && task.active && !terminal && !task.permission && <Button disabled={!online || busy} onPress={stop}>停止</Button>}
    </View>
    {followUp && canChooseFollowUp && followUp.turn === task.activeChatTurn && <AndroidChatActions close={() => setFollowUp(undefined)} actions={[
      { icon: "queue", label: "加入队列", hint: "当前回合结束后发送", checked: true, run: () => send("queue") },
      { icon: "steer", label: "插话", hint: "发给正在执行的 Agent", run: () => send("steer", followUp.turn) },
    ]} />}
    {dictation.setupOpen && <DictationSetup client={dictationClient} close={dictation.closeSetup} />}
    {visible && desktopDictationSetup && <DictationSetup client={desktopVoiceClient} scope={vocabularyScope} close={() => setDesktopDictationSetup(false)} />}
    {addPage && <AndroidChatSheet title={{ main: "添加到消息", file: "工作区文件", skill: "技能", command: "命令" }[addPage]}
      close={() => setAddPage(undefined)}>
      <ScrollView style={styles.addSheet} contentContainerStyle={styles.addContent} keyboardShouldPersistTaps="handled">
        {addPage === "main" ? <>
          <View style={styles.addGroup}>
            <AddRow icon="photo" title="照片" disabled={draft.attachments.length >= 3} onPress={() => pickAttachment(true)} />
            <AddRow icon="file" title="文件" disabled={draft.attachments.length >= 3} onPress={() => pickAttachment()} />
          </View>
          <View style={styles.addGroup}>
            <AddRow icon="at" title="工作区文件" disabled={!online || draft.attachments.length >= 3}
              onPress={() => { setAddQuery(""); setAddPage("file"); }} />
            <AddRow icon="command" title="技能" disabled={!controls?.commands.some(({ kind }) => kind === "skill")}
              onPress={() => { setAddQuery(""); setAddPage("skill"); }} />
            <AddRow icon="command" title="命令" disabled={!clearSupported && !providerCommands.some(({ kind }) => kind !== "skill")}
              onPress={() => { setAddQuery(""); setAddPage("command"); }} />
          </View>
          {planMode && <View style={styles.addGroup}>
            <View style={styles.addRow}>
              <Text style={[styles.addLabel, { flex: 1 }]}>先制定计划</Text>
              <Switch accessibilityLabel="先制定计划" disabled={!online || busy || task.active} value={planMode.current === "plan"}
                onValueChange={(plan) => void act(() => client().call("chat.option", { taskId: task.id, option: planMode.id, value: plan ? "plan" : "default" }))} />
            </View>
          </View>}
        </> : <>
          <Field label={addPage === "file" ? "搜索工作区文件" : addPage === "skill" ? "搜索技能" : "搜索命令"}
            value={addQuery} onChange={setAddQuery} />
          {addPage === "file" ? <View style={styles.addGroup}>
            {fileResults?.query === addQuery && fileResults.paths.map((path) => <AddRow key={path} icon="file" title={path}
              onPress={() => { append([{ kind: "reference", name: path, path }]); setAddPage(undefined); }} />)}
            {fileResults?.query === addQuery ? !fileResults.paths.length && <Text style={styles.hint}>没有匹配的文件</Text>
              : !error && <Text style={styles.hint}>正在查找…</Text>}
          </View> : <View style={styles.addGroup}>
            {[...(clearSupported ? [clearChoice] : []), ...providerCommands].filter(({ name, kind }) => (addPage === "skill" ? kind === "skill" : kind !== "skill") &&
              name.toLowerCase().includes(addQuery.trim().toLowerCase())).map(({ name }) =>
              <AddRow key={name} icon="command" title={`/${name}`} onPress={() => {
                const prefix = `/${name} `;
                setDraft((current) => ({ ...current, text: prefix + current.text }));
                setAddPage(undefined);
                focusPhonePrompt(prefix.length, true);
              }} />)}
          </View>}
        </>}
        <ErrorText error={error} />
      </ScrollView>
    </AndroidChatSheet>}
    {visible && <>
    {handoff && desktopLayout && structuredHandoff && <HistoryHandoff client={online ? fleet.connectedClient(machine.key) : undefined}
      session={handoffSource} title={task.title} sourceName={provider?.name ?? task.providerId ?? "Agent"}
      providers={machine.snapshot?.providers.filter((item) => item.enabled && item.surface !== "cli" && item.detection?.chat !== false) ?? []}
      canListModels={machine.snapshot?.capabilities?.providerModels}
      close={() => setHandoff(false)} open={(next) => { setHandoff(false); open(next.id); }} />}
    {handoff && (!desktopLayout || !structuredHandoff) && <Dialog title="交接给 Agent" close={() => setHandoff(false)}>
      <Text style={styles.hint}>所选 Agent 将在当前工作区开新会话并收到最近对话。</Text>
      <ScrollView style={{ maxHeight: 285 }}>{machine.snapshot?.providers.filter((item) => item.enabled &&
        item.surface !== "cli" && (!item.detection || item.detection.chat)).map((item) => <Button key={item.id} disabled={busy || !online}
          onPress={() => void act(async () => {
            const next = await client().call("chat.handoff", { taskId: task.id, providerId: item.id });
            setHandoff(false);
            open(next.id);
          })}>{item.name}</Button>)}</ScrollView>
      <ErrorText error={error} />
    </Dialog>}
    {linkedFile && (phoneLayout ? <AndroidChatSheet title={linkedFile.split(/[/\\]/u).pop() || "文件"} close={() => setLinkedFile(undefined)}>
      <AndroidFileTransfer client={fleet.connectedClient(machine.key)} taskId={task.id} machineKey={machine.key} path={linkedFile} />
    </AndroidChatSheet> : <HtmlReportPreview client={fleet.connectedClient(machine.key)} taskId={task.id} path={linkedFile} close={() => setLinkedFile(undefined)} />)}
    {preview && <AttachmentPreview key={preview.sourcePath} attachment={preview} close={() => setPreview(undefined)}
      actions={phoneLayout && preview.sourcePath && machine.snapshot?.capabilities?.workspaceDownload &&
        <AndroidFileTransfer inline={preview.kind !== "image"} client={fleet.connectedClient(machine.key)}
          taskId={task.id} machineKey={machine.key} path={preview.sourcePath} />}
      links={preview.sourcePath ? { path: preview.sourcePath, open: ({ path }) => openFile(path) } : undefined} />}
    {fileImage && <DesktopSingleChatImage entry={fileImage} close={() => setFileImage(undefined)} />}
    {visible && mediaPreview && <ChatMediaPreview media={mediaPreview} client={fleet.connectedClient(machine.key)}
      machineKey={machine.key} taskId={task.id} cwd={task.cwd} close={() => setMediaPreview(undefined)} />}
    {edit && <Dialog title="编辑排队消息" close={() => setEdit(undefined)}>
      <Field label="排队消息" multiline value={edit.text} onChange={(text) => setEdit({ ...edit, text })} />
      <View style={styles.actions}>
        {edit.attachments?.map((attachment, index) => <Button key={index}
          onPress={() => setEdit({ ...edit, attachments: edit.attachments?.filter((_, offset) => offset !== index) })}>{attachment.name} ×</Button>)}
        <Button disabled={(edit.attachments?.length ?? 0) >= 3} onPress={() => void act(async () => {
          const attachments = await chooseAttachments();
          setEdit((current) => current ? { ...current, attachments: [...current.attachments ?? [], ...attachments].slice(0, 3) } : current);
        })}>＋ 附件</Button>
      </View>
      <ErrorText error={error} />
      <Button kind="primary" disabled={busy || !online || !edit.text.trim() && !edit.attachments?.length}
        onPress={() => void act(async () => {
          await client().call("chat.queue.edit", { taskId: task.id, messageId: edit.id, draft: edit });
          setEdit(undefined);
        })}>保存</Button>
    </Dialog>}
    {menu && <Dialog title="会话操作" close={() => setMenu(false)}>
      <ScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ gap: 6 }}>
        {!blank && <View style={{ padding: 10, backgroundColor: palette.canvas, borderRadius: 8, gap: 5 }}>
          <Text selectable style={styles.label}>Token 用量 · {task.tokens?.total.toLocaleString() ?? "未上报"}</Text>
          {task.tokens && <Text selectable style={styles.hint}>{tokenDetail(task.tokens)}</Text>}
          {task.controls?.usage?.map((w, i) => <Text style={styles.hint} key={i}>
            {[provider?.name, task.controls?.plan, w.label].filter(Boolean).join(" · ")} 已用 {w.usedPercent}%
          </Text>)}
        </View>}
        {modern && !terminalChatShown && <>
          <Text style={styles.hint}>回复显示 · 本设备所有会话</Text>
          <ReplyDetailPicker dismiss={() => setMenu(false)} />
        </>}
        <View style={styles.actions}>
          <Text style={[styles.hint, { flex: 1 }]}>消息字号 · {textSize}</Text>
          <ChatTextSizePicker size={textSize} />
        </View>
        {phoneNavigation && <>
          <Button onPress={() => { setMenu(false); if (phoneLayout) setFind(!find); else if (find) closeDesktopFind(); else openDesktopFind(); }}>查找消息</Button>
          <Button onPress={() => { setMenu(false); setOutline(!outline); }}>消息导航</Button>
          {hostDictation && <Button onPress={() => { setMenu(false); dictation.openSetup(); }}>设置语音输入</Button>}
        </>}
        <Button label="重命名会话" onPress={() => { setMenu(false); setRename(task.title); }}>重命名</Button>
        {modern && <Button disabled={!online || busy} onPress={() => void copyProviderSessionId()}>复制 Agent 会话 ID</Button>}
        <Button onPress={() => void act(async () => {
          await Clipboard.setStringAsync(messages.filter((row) => row.text).map((row) => row.text).join("\n\n"));
          setMenu(false);
        })}>复制可见的对话内容</Button>
        {(terminal ? terminalChat : task.nativeConversationPending) && <Button disabled={!online || busy || task.active} onPress={() => {
          setMenu(false);
          if (terminal) setTerminalShown(!terminalShown);
          else chooseCliHistory(task);
        }}>{terminal ? terminalShown ? "显示会话记录" : "显示终端" : "继续聊天"}</Button>}
        {terminalChat && !terminal && !task.nativeConversationPending && task.terminal && controls?.fork &&
          <Button disabled={!online || busy || task.active} onPress={() => void act(async () => {
            const next = await client().call("chat.continue", { taskId: task.id, surface: "chat" });
            setMenu(false);
            open(next.id);
          })}>在新 Chat 中继续</Button>}
        {terminal && <Button disabled={!online || busy} onPress={() => void act(async () => {
          await client().call("chat.terminal.close", { taskId: task.id });
          setMenu(false);
        })}>退出终端</Button>}
        {!desktopLayout && modern && !terminal && <Button disabled={!online || busy || !messages.some((row) => row.role === "user")}
          onPress={() => { setMenu(false); setHandoff(true); }}>交接给 Agent</Button>}
        {modern && controls?.fork && !terminal && <Button disabled={!online || task.active || busy}
          onPress={() => { setMenu(false); fork(); }}>分叉到新对话</Button>}
        {split && <View style={styles.actions}>
          <Button onPress={() => { setMenu(false); split("right"); }}>向右分屏</Button>
          <Button onPress={() => { setMenu(false); split("down"); }}>向下分屏</Button>
        </View>}
        {phoneLayout && <Button onPress={() => setAgentForms(!agentForms)}>A2UI 交互界面 · {agentForms ? "已开启" : "已关闭"}</Button>}
        <ErrorText error={error} />
      </ScrollView>
    </Dialog>}
    {rename !== undefined && <Dialog title="重命名会话" close={() => setRename(undefined)}>
      <Field label="会话名称" value={rename} onChange={setRename} />
      <Button kind="primary" disabled={!rename.trim() || !online || busy} onPress={() => void act(async () => {
        await client().call("chat.rename", { taskId: task.id, title: rename });
        setRename(undefined);
      })}>保存</Button>
    </Dialog>}
    {selectedWorker && <ChatWorkerSheet paneId={workerPaneId} worker={selectedWorker.worker} workers={workerDetails.data?.workers ?? displayedWorkers}
      close={() => setWorkerId(undefined)} switchTo={setWorkerId} error={workerDetails.error ?? error}
      loading={!workerDetails.data && !workerDetails.error && !!workerClient}
      jump={() => { setWorkerId(undefined); jump(selectedWorker.messageId, selectedWorker.messageIndex); }}
      stop={(!workerRequest || phoneLayout) && online && !busy && selectedWorker.worker.canStop ? () => void act(() => client().call("chat.worker.stop", {
        taskId: task.id, workerId: selectedWorker.worker.id,
      })) : undefined}
      prompt={workerRequest && (phoneLayout ? workerRequest.kind === "question" &&
        <AndroidWorkerForm key={workerRequest.id} request={workerRequest} disabled={!online || busy}
          stop={() => void act(() => client().call("chat.worker.stop", { taskId: task.id, workerId: selectedWorker.worker.id }))}
          answer={answers => act(() => client().call("chat.worker.respond", {
            taskId: task.id, workerId: selectedWorker.worker.id, promptId: workerRequest.id, response: { kind: "answers", answers },
          }))} /> : <DesktopChatPrompt key={workerRequest.id} request={workerRequest}
        paneId={workerPaneId} activePane={desktopGroupActive} inWorkerSheet memoryKey={`${key}/${selectedWorker.worker.id}/${workerRequest.id}`}
        disabled={!online || busy}
        stop={() => { if (online && !busy) void act(() => client().call("chat.worker.stop", { taskId: task.id, workerId: selectedWorker.worker.id })); }}
        openFile={(path) => { setWorkerId(undefined); openFile(path); }}
        choose={(optionId) => respondToPrompt(() => client().call("chat.worker.respond", {
          taskId: task.id, workerId: selectedWorker.worker.id, promptId: workerRequest.id, response: { kind: "option", optionId },
        }))}
        answer={(answers) => respondToPrompt(() => client().call("chat.worker.respond", {
          taskId: task.id, workerId: selectedWorker.worker.id, promptId: workerRequest.id, response: { kind: "answers", answers },
        }))} />)}>
      <DesktopChatContextMenu enabled={desktopLayout} cwd={task.cwd} fileLookup={fileLookup} nativeFileAction={nativeFileAction} remoteFileAction={remoteFileAction}
        remoteBrowserSource={machine.key !== "local"} openPortPreview={openPortPreview} onLinkError={setError}
        openBrowser={openBrowser ? (url, placement) => { setWorkerId(undefined); openBrowser(url, placement); } : undefined}
        openLinkedFile={openSource ? (target) => { setWorkerId(undefined); openSource(target); } : undefined}
        openFile={(path) => { setWorkerId(undefined); openFile(path); }}>
      {(workerDetails.data?.messages ?? messages.filter(({ timeline }) => timeline?.workerId === workerId)).map((row) => {
        const role = row.timeline?.workerRole;
        const entry = role ? { ...row, role, text: row.timeline?.text ?? "", timeline: undefined, pending: row.timeline?.status === "running" } : row;
        const openWorkerFile = (path: string) => { setWorkerId(undefined); openFile(path); };
        return <ChatMessage key={row.id} entry={entry} openFile={openWorkerFile} quote={(text) => { setWorkerId(undefined); quote(text); }}
          fontSize={textSize} phoneLayout={phoneLayout} desktopTranscript={!phoneLayout}
          runningTool={isRunningChatTool(row.timeline)}
          waitingForPermission={!!workerRequest?.timelineItemId && workerRequest.timelineItemId === row.timeline?.id}
          nativeChat={{ key: `${key}/worker/${row.id}`, desktop: !phoneLayout, streaming: entry.pending }}
          renderFileEdits={(event) => {
            const diff = buildChatTurnDiff([event], task.cwd, false);
            return diff && <ChatTurnDiffCard diff={diff} cwd={task.cwd} expansion={inlineDiffExpansion} openFile={openWorkerFile} reveal />;
          }} />;
      })}
      </DesktopChatContextMenu>
    </ChatWorkerSheet>}
    {rewind && (phoneLayout ? <AndroidChatSheet close={closeRewind} background="#f3f3f3">
      <View style={styles.rewindSheet}>
        <Text accessibilityRole="header" style={styles.rewindTitle}>{rewindDraftOnly ? "恢复回退草稿" : recoveringRewind ? "确认上次回退" : "回退到这条消息？"}</Text>
        <Text style={styles.rewindDescription}>{rewindDraftOnly ? "会话记录已更新，可以把原消息恢复到草稿。" : recoveringRewind ? "可以重试确认，也可以把保留的原消息恢复到草稿。"
          : "这条消息和之后的对话将被移除。此消息会回到输入框，你可以编辑后重新发送。磁盘上的文件改动会保留。"}</Text>
        <ErrorText error={error || (queued.length ? "请先处理待发消息。" : undefined)} />
        {recoveringRewind && <Button kind="ghost" disabled={busy} onPress={recoverRewindDraft}>恢复原消息到草稿</Button>}
        <View style={styles.rewindActions}>
          <Pressable accessibilityRole="button" onPress={closeRewind} disabled={rewinding.current} style={styles.rewindButton}>
            <Text style={styles.rewindCancel}>取消</Text>
          </Pressable>
          {!rewindDraftOnly && <Pressable accessibilityRole="button" onPress={confirmRewind} disabled={!canRewind}
            style={[styles.rewindButton, styles.rewindConfirm, !canRewind && styles.rewindDisabled]}>
            <Text style={styles.rewindConfirmText}>{busy ? "正在回退…" : "回退"}</Text>
          </Pressable>}
        </View>
      </View>
    </AndroidChatSheet> : <Dialog title={rewindDraftOnly ? "恢复回退草稿" : recoveringRewind ? "确认上次回退" : "回溯到此处？"} close={closeRewind} confirmation>
      <Text style={styles.desktopRewindDescription}>{rewindDraftOnly ? "会话记录已更新，可以把原消息恢复到草稿。" : recoveringRewind ? "可以重试确认，也可以把保留的原消息恢复到草稿。"
        : "要丢弃此消息及其之后的所有内容吗？该消息会返回到输入框，以便你编辑并重新发送，磁盘上的文件更改会保留。"}</Text>
      <ErrorText error={error || (queued.length ? "请先处理待发消息。" : undefined)} />
      <View style={styles.desktopRewindActions}>
        <Pressable accessibilityRole="button" onPress={closeRewind} disabled={busy}
          style={[styles.desktopRewindButton, busy && styles.rewindDisabled]}>
          <Text style={styles.rewindCancel}>取消</Text>
        </Pressable>
        {recoveringRewind && <Button kind="ghost" disabled={busy} onPress={recoverRewindDraft}>恢复原消息到草稿</Button>}
        {!rewindDraftOnly && <Pressable accessibilityRole="button" disabled={!canRewind} onPress={confirmRewind}
          style={[styles.desktopRewindButton, styles.desktopRewindConfirm, !canRewind && styles.rewindDisabled]}>
          <Text style={styles.rewindConfirmText}>{busy ? "正在回溯…" : "回溯"}</Text>
        </Pressable>}
      </View>
    </Dialog>)}
    </>}
  </View>;
  return <ChatThumbnailContext.Provider value={visible && online ? loadThumbnail : undefined}>
    <ChatMediaContext.Provider value={setMediaPreview}>{phoneLayout ? content :
    <DesktopChatImageGallery visible={visible && !terminalChatShown} images={desktopImages}
    download={remoteFileAction && ((path) => remoteFileAction("download", { path }))}
    loadLarge={machine.key === "local" ? (path, current) =>
      loadLocalImageBlob(client(), { taskId: task.id, path: chatReadPath(path, task.cwd) }, current) : undefined}
    loadFile={async (path) => {
      if (!machine.snapshot?.capabilities?.chatImages) throw new Error("当前主机不支持正文图片预览");
      return client().call("chat.image", { taskId: task.id, path: chatReadPath(path, task.cwd) });
    }}>{content}</DesktopChatImageGallery>}</ChatMediaContext.Provider>
  </ChatThumbnailContext.Provider>;
}

function AddRow({ icon, title, disabled, onPress }: {
  icon: "photo" | "file" | "at" | "command" | "plus"; title: string; disabled?: boolean; onPress(): void;
}) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.addRow, pressed && styles.addPressed, disabled && { opacity: 0.42 }]}>
    <ComposerIcon name={icon} size={17} />
    <Text style={[styles.addLabel, { flex: 1 }]}>{title}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  phoneHistory: { minHeight: 48, alignItems: "center", justifyContent: "center", paddingVertical: 4, gap: 4 },
  historyError: { fontSize: 13, color: "#b42318", textAlign: "center" },
  olderHistoryStatus: { minHeight: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  phoneExport: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.edge, backgroundColor: palette.paper },
  desktopHistoryHeader: { zIndex: 1 },
  forkMarker: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10, minHeight: 40 },
  forkLine: { flex: 1, minWidth: 12, height: StyleSheet.hairlineWidth, backgroundColor: palette.edge },
  forkLabel: { flexShrink: 1, color: palette.muted, fontSize: 12, textAlign: "center" },
  forkLink: { color: palette.accent, textDecorationLine: "underline" },
  forkButton: { maxWidth: "80%", flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 4,
    paddingHorizontal: 10, borderWidth: 1, borderColor: palette.edge, borderRadius: 999, backgroundColor: palette.canvas },
  forkButtonActive: { borderColor: palette.accent },
  forkCaption: { flexShrink: 0, color: palette.muted, fontSize: 12 },
  forkTitle: { flexShrink: 1, minWidth: 0, color: palette.ink, fontSize: 12, fontWeight: "600" },
  forkChevron: { transform: [{ rotate: "-90deg" }] },
  rewindSheet: { paddingHorizontal: 16, paddingBottom: 8, gap: 9 },
  rewindTitle: { paddingHorizontal: 14, fontSize: 16, color: "#171717", fontWeight: "600" },
  rewindDescription: { paddingHorizontal: 14, color: "#555", fontSize: 13, lineHeight: 19 },
  rewindActions: { flexDirection: "row", gap: 8, marginTop: 5 },
  rewindButton: { minHeight: 40, flex: 1, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: "#fff" },
  rewindCancel: { color: "#4b4b4b", fontSize: 14, fontWeight: "600" },
  rewindConfirm: { backgroundColor: "#d70923" },
  rewindConfirmText: { color: "#fff", fontSize: 14, fontWeight: "600" },
  rewindDisabled: { opacity: 0.55 },
  header: { flexDirection: "row", alignItems: "center", gap: 4, padding: 8, borderBottomWidth: 1, borderColor: palette.edge },
  paneActions: { height: 27, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", paddingRight: 3 },
  paneMenuTrigger: { height: 26, minHeight: 26, width: 26, justifyContent: "center", borderRadius: 5 },
  paneMenuHeading: { paddingVertical: 5, paddingHorizontal: 8, color: palette.muted, fontSize: 11 },
  phoneHeader: { height: 52, paddingHorizontal: 12, flexDirection: "row", alignItems: "center", gap: 6 },
  phoneHeading: { position: "absolute", left: 88, right: 88, top: 0, bottom: 0, justifyContent: "center", alignItems: "center", gap: 1 },
  phoneTitleRow: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%" },
  phoneTitle: { color: "#171717", flexShrink: 1, fontSize: 16, fontWeight: "600" },
  phoneTabsHit: { width: 36, height: 36, borderRadius: 18, backgroundColor: "#f3f3f3", alignItems: "center", justifyContent: "center" },
  phoneUnreadDot: { position: "absolute", right: 1, top: 1, width: 9, height: 9, borderRadius: 5, backgroundColor: palette.accent },
  phoneTabsCount: { minWidth: 20, height: 19, paddingHorizontal: 3, borderWidth: 1.5, borderColor: "#171717",
    borderRadius: 5, alignItems: "center", justifyContent: "center" },
  phoneTabsText: { fontSize: 11, fontWeight: "700", color: palette.ink, includeFontPadding: false },
  transcript: { paddingHorizontal: 14, paddingVertical: 10, gap: 10 },
  transcriptRegion: { flex: 1, minHeight: 0, position: "relative" },
  contextCopied: { position: "absolute", right: 22, bottom: 145, zIndex: 3, backgroundColor: palette.paper,
    borderColor: palette.edge, borderWidth: 1, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 12 },
  desktopTranscript: { paddingHorizontal: desktopChatGutter, paddingTop: 12, paddingBottom: 20, gap: 14 },
  transcriptWithRail: { paddingHorizontal: 36 },
  desktopFindBar: { position: "absolute", top: 8, right: 16, zIndex: 2, width: 340, maxWidth: "92%", paddingHorizontal: 4, paddingVertical: 3,
    borderRadius: 8, borderWidth: 1, borderColor: palette.edge, backgroundColor: palette.paper, flexDirection: "row",
    alignItems: "center", gap: 3, boxShadow: "0 4px 16px #1820361a" },
  desktopFindButton: { width: 25, height: 25, alignItems: "center", justifyContent: "center" },
  desktopFindDivider: { width: 1, height: 16, backgroundColor: palette.edge },
  desktopRewindDescription: { color: palette.muted, fontSize: 13, lineHeight: 19 },
  desktopRewindActions: { flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 14 },
  desktopRewindButton: { minHeight: 32, paddingHorizontal: 12, alignItems: "center", justifyContent: "center",
    backgroundColor: palette.paper, borderColor: palette.edge, borderWidth: 1, borderRadius: 8 },
  desktopRewindConfirm: { backgroundColor: "#d70923", borderColor: "#d70923" },
  phoneTranscript: { paddingHorizontal: 16, paddingVertical: 16, gap: 12, flexGrow: 1 },
  phoneEmpty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12 },
  waiting: { padding: 7, flexDirection: "row", alignItems: "center", gap: 10 },
  waitingText: { color: "#ad4208", fontSize: 13 },
  overlay: { paddingHorizontal: 12, paddingVertical: 6, borderBottomWidth: 1, borderColor: palette.edge },
  composer: { padding: 8, gap: 6, backgroundColor: palette.paper, borderTopWidth: 1, borderColor: palette.edge },
  desktopComposer: { width: "100%", alignSelf: "center", paddingHorizontal: desktopChatGutter, paddingBottom: 16, borderTopWidth: 0 },
  phoneComposer: { paddingHorizontal: 12, borderTopWidth: 0 },
  promptBox: { borderWidth: 1, borderColor: palette.edge, borderRadius: 14, padding: 6, gap: 2 },
  phonePromptBox: { borderRadius: 24, borderColor: "rgba(10, 10, 10, 0.11)", padding: 8, gap: 6 },
  compactPromptBox: { flexDirection: "row", alignItems: "center" },
  compactPromptField: { flex: 1 },
  phonePlaceholderText: { fontSize: 16, lineHeight: 22, includeFontPadding: false, color: palette.muted },
  dictationPreview: { minHeight: 30, paddingHorizontal: 6, paddingVertical: 2 },
  phoneToolbar: { minHeight: 38, gap: 6 },
  composerToolbar: { flexDirection: "row", alignItems: "center", gap: 2 },
  desktopComposerToolbar: { flexWrap: "wrap" },
  toolbarSpace: { flex: 1, minWidth: 2 },
  reviewActions: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 10 },
  reviewHint: { fontSize: 12, color: palette.secondary },
  accessMenu: { padding: 5, maxHeight: 230, flexGrow: 0, flexShrink: 1 },
  accessRow: { minHeight: 32, paddingHorizontal: 8, alignItems: "center", gap: 7, flexDirection: "row", borderRadius: 6 },
  accessLabel: { flex: 1, color: palette.ink, fontSize: 13, fontWeight: "600" },
  accessActive: { backgroundColor: palette.accentSoft },
  addSheet: { flexGrow: 0, flexShrink: 1 },
  addContent: { padding: 12, gap: 12 },
  addGroup: { backgroundColor: palette.canvas, borderRadius: 14, paddingHorizontal: 10, overflow: "hidden" },
  addRow: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 8,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.edge },
  addPressed: { backgroundColor: palette.accentSoft },
  addLabel: { color: palette.ink, fontSize: 16 },
  attachment: { flexDirection: "row", borderRadius: 6, backgroundColor: palette.canvas },
  dock: { borderWidth: 1, borderColor: palette.edge, borderRadius: 9, padding: 6, gap: 5 },
  row: { padding: 5, borderBottomWidth: 1, borderColor: palette.edge },
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 5 },
  hint: { color: palette.secondary, fontSize: 12 },
  label: { color: palette.ink, fontSize: 13, fontWeight: "600" },
  code: { fontFamily: Platform.OS === "android" ? "monospace" : "Consolas", color: palette.ink, fontSize: 12 },
});
