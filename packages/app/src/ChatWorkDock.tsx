import { useLayoutEffect, useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { chatPlanStepLabel, type ChatPlan, type ChatPlanStep, type ChatWorker, type ChatWorkerState } from "@agentboard2/protocol";
import type { BoardClient } from "@agentboard2/client";
import { ComposerIcon } from "./ComposerIcons";
import { ChatFindText } from "./desktopChatFind";
import { Button, Dialog, ErrorText, palette, stageStyle } from "./ui";

export function useChatWorkers(client: BoardClient | undefined, taskId: string, enabled: boolean, revision: string,
  active?: boolean, workerId?: string) {
  const [response, setResponse] = useState<{ taskId: string; workerId?: string; data: ChatWorkerState }>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!client || !enabled) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    setError(undefined);
    const refresh = async () => {
      try {
        const data = await client.call("chat.workers", { taskId, workerId });
        if (!current) return;
        setResponse({ taskId, workerId, data });
        setError(undefined);
        if (!active && !data.workers.some(({ worker }) => isWorkerActive(worker))) return;
      } catch (cause) {
        if (!current) return;
        setError(cause instanceof Error ? cause.message : String(cause));
      }
      timer = setTimeout(refresh, workerId ? 350 : 950);
    };
    void refresh();
    return () => { current = false; clearTimeout(timer); };
  }, [client, taskId, enabled, revision, active, workerId]);
  const data = response?.taskId === taskId && response.workerId === workerId ? response.data : undefined;
  return { data, error };
}

function isWorkerActive(worker: ChatWorker) {
  return !worker.disconnected && (worker.state === "running" || worker.state === "pending");
}

export function workerStatus(worker: ChatWorker) {
  if (worker.disconnected) return "状态暂不可用";
  if (worker.waiting) return "等你处理";
  return { pending: "正在启动", running: "执行中", completed: "已完成", failed: "失败", stopped: "已停止" }[worker.state];
}

export function ChatPlanStepRow({ step, desktop, compact, searchable, change }: {
  step: ChatPlanStep; desktop?: boolean; compact?: boolean; searchable?: boolean; change?: string;
}) {
  const { state } = step;
  const text = change ?? chatPlanStepLabel(step);
  const status = state === "completed" ? "已完成" : state === "running" ? "进行中" : "待处理";
  return <View accessible accessibilityLabel={`${status}，${text}`} style={[styles.step, desktop && styles.desktopPlanStep, desktop && !compact && styles.inlinePlanStep]}>
    {desktop ? <View accessibilityElementsHidden aria-hidden style={styles.planIcon}>
      <ComposerIcon name={state === "completed" ? "planComplete" : state === "running" ? "planRunning" : "planPending"}
        size={14} color={state === "running" ? palette.ink : palette.muted} />
    </View> : <Text aria-hidden style={[styles.dot, state === "completed" && { color: stageStyle.done.color },
      state === "running" && { color: palette.accent }]}>{state === "completed" ? "✓" : state === "running" ? "◉" : "○"}</Text>}
    <ChatFindText enabled={searchable}><Text selectable style={[styles.stepText, desktop && styles.desktopPlanText, compact && styles.compactPlanText,
      desktop && state === "running" && styles.runningPlanText, !change && state === "completed" && styles.completed]}>{text}</Text></ChatFindText>
  </View>;
}

export function ChatPlanSteps({ plan, searchable, desktop, compact, explanation = true }: {
  plan: ChatPlan; searchable?: boolean; desktop?: boolean; compact?: boolean; explanation?: boolean;
}) {
  return <View style={[styles.steps, desktop && styles.desktopSteps]} accessibilityLabel="计划步骤">
    {plan.steps.map((step, index) => <ChatPlanStepRow key={index} step={step} desktop={desktop} compact={compact} searchable={searchable} />)}
    {desktop && !plan.steps.length && <Text style={styles.subtle}>暂无任务</Text>}
    {explanation && !!plan.explanation && <ChatFindText enabled={searchable}>
      <Text selectable style={styles.subtle}>{plan.explanation}</Text>
    </ChatFindText>}
  </View>;
}

export function ChatPlanDock({ plan, desktop, jump }: { plan: ChatPlan; desktop?: boolean; jump?(): void }) {
  const [expanded, setExpanded] = useState(false);
  const done = plan.steps.filter(({ state }) => state === "completed").length;
  if (!plan.steps.length) return null;
  const label = desktop ? "任务" : "任务计划";
  return <View style={[styles.dock, desktop && styles.desktopPlanDock]} testID={desktop ? "desktop-chat-plan-dock" : undefined}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${label}，${done}/${plan.steps.length}`}
      aria-expanded={expanded} onPress={() => setExpanded(!expanded)} style={[styles.header, desktop && styles.desktopPlanHeader]}>
      <ComposerIcon name={desktop ? "checklist" : "file"} size={15} /><Text style={[styles.heading, desktop && styles.desktopPlanHeading]}>{label}</Text>
      <Text style={styles.subtle}>{done}/{plan.steps.length}</Text><Chevron expanded={expanded} />
    </Pressable>
    {expanded && <View style={desktop && styles.desktopPlanContent}>
      <ScrollView style={{ maxHeight: desktop ? 160 : 148 }} nestedScrollEnabled><ChatPlanSteps plan={plan} desktop={desktop} compact={desktop} /></ScrollView>
      {jump && !desktop && <Button kind="ghost" onPress={jump}>在对话中查看</Button>}
    </View>}
  </View>;
}

export function ChatWorkerDock({ workers, open }: { workers: ChatWorkerState["workers"]; open(id: string): void }) {
  const [expanded, setExpanded] = useState(false);
  if (!workers.length) return null;
  const running = workers.filter(({ worker }) => isWorkerActive(worker)).length;
  const waiting = workers.filter(({ worker }) => worker.waiting).length;
  const summary = waiting ? `${waiting} 个等你处理` : running ? `${running} 个执行中` : `${workers.length} 个`;
  return <View style={styles.dock}>
    <Pressable accessibilityRole="button" accessibilityLabel={`后台 Agent，${summary}`}
      accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)} style={styles.header}>
      <ComposerIcon name="bot" size={15} /><Text style={styles.heading}>后台 Agent</Text>
      <Text style={styles.subtle}>{summary}</Text><Chevron expanded={expanded} />
    </Pressable>
    {expanded && <ScrollView style={{ maxHeight: 160 }} keyboardShouldPersistTaps="handled">
      {workers.map(({ worker }) => <Pressable key={worker.id} accessibilityRole="button" onPress={() => open(worker.id)}
        accessibilityLabel={`查看后台 Agent ${worker.name}，${workerStatus(worker)}`} style={({ pressed }) => [styles.worker, pressed && styles.pressed]}>
        <ComposerIcon name={worker.state === "completed" ? "check" : "bot"} size={15}
          color={isWorkerActive(worker) ? palette.accent : worker.state === "failed" ? palette.danger : palette.muted} />
        <View style={styles.line}>
          <Text numberOfLines={1} style={styles.heading}>{worker.name}</Text>
          <Text numberOfLines={1} style={styles.subtle}>{worker.note || workerStatus(worker)}</Text>
        </View>
        <Text style={styles.subtle}>{workerStatus(worker)}</Text>
        <Chevron expanded={false} />
      </Pressable>)}
    </ScrollView>}
  </View>;
}

function Chevron({ expanded }: { expanded: boolean }) {
  return <View style={{ transform: [{ rotate: expanded ? "0deg" : "-90deg" }] }}><ComposerIcon name="chevron" size={14} /></View>;
}

export function ChatWorkerSheet({ worker, workers, children, close, switchTo, jump, stop, error, loading, prompt, paneId }: {
  worker: ChatWorker; workers: ChatWorkerState["workers"]; children: ReactNode; close(): void; switchTo(id: string): void;
  jump?: () => void; stop?: () => void; error?: string; loading?: boolean;
  prompt?: ReactNode; paneId: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const transcript = useRef<ScrollView>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const opener = document.activeElement;
    element.showModal();
    element.querySelector<HTMLElement>("[data-worker-prompt-focus]")?.focus({ preventScroll: true });
    return () => {
      element.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => { follow.current = true; transcript.current?.scrollToEnd({ animated: false }); }, [worker.id]);

  const body = <View style={styles.sheetBody}>
    <View style={styles.sheetHeader}>
      <ComposerIcon name="bot" size={20} color={palette.accent} />
      <View style={styles.line}>
        <Text accessibilityRole="header" numberOfLines={2} style={styles.sheetTitle}>{worker.name}</Text>
        <Text style={styles.subtle}>{[workerStatus(worker), worker.model, worker.effort].filter(Boolean).join(" · ")}</Text>
      </View>
      {Platform.OS === "web" && <Pressable accessibilityRole="button" accessibilityLabel="关闭后台 Agent" onPress={close} style={styles.close}>
        <ComposerIcon name="close" size={17} />
      </Pressable>}
    </View>
    {workers.length > 1 && <ScrollView horizontal style={styles.switcher} contentContainerStyle={{ gap: 5 }}>
      {workers.map(({ worker: other }) => <Pressable key={other.id} accessibilityRole="button" accessibilityState={{ selected: worker.id === other.id }}
        onPress={() => switchTo(other.id)} style={[styles.tab, worker.id === other.id && styles.tabSelected]}>
        <Text numberOfLines={1} style={styles.subtle}>{other.name}</Text>
      </Pressable>)}
    </ScrollView>}
    <ScrollView ref={transcript} scrollEventThrottle={32} style={styles.transcript} contentContainerStyle={styles.messages}
      onScroll={({ nativeEvent: { contentSize, contentOffset, layoutMeasurement } }) => {
        follow.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 36;
      }}
      onContentSizeChange={() => { if (follow.current) transcript.current?.scrollToEnd({ animated: false }); }}>
      {worker.instruction && <Text selectable style={styles.instruction}>{worker.instruction}</Text>}
      {children}
      {loading && <Text style={styles.subtle}>正在读取消息…</Text>}
      {worker.partial && <Text style={styles.subtle}>部分早期详情未保留</Text>}
      {worker.note && <Text selectable style={styles.note}>{worker.note}</Text>}
    </ScrollView>
    {prompt && <View style={styles.promptSlot}>{prompt}</View>}
    <View style={styles.footer}>
      <ErrorText error={error} />
      {jump && <Button kind="ghost" onPress={jump}>定位到对话</Button>}
      {stop && <Button onPress={stop}>停止后台 Agent</Button>}
    </View>
  </View>;
  if (Platform.OS !== "web") return <Dialog close={close} title="后台 Agent">{body}</Dialog>;
  return <dialog id={paneId} ref={dialog} aria-label="后台 Agent 对话" onCancel={(event) => { event.preventDefault(); close(); }}
    onKeyDownCapture={(event) => {
      if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }}
    style={{ position: "fixed", inset: "0 0 0 auto", margin: 0, padding: 0, maxWidth: "100%", width: "min(570px, 100vw)",
      height: "100dvh", maxHeight: "100dvh", background: palette.paper, border: `1px solid ${palette.edge}`, boxSizing: "border-box",
      boxShadow: "-8px 0 30px #191c3126" }}>{body}</dialog>;
}

const styles = StyleSheet.create({
  dock: { borderWidth: 1, borderColor: palette.edge, borderRadius: 8, alignSelf: "center", width: "100%", maxWidth: Platform.OS === "web" ? undefined : 726 },
  header: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, minHeight: 33 },
  heading: { flex: 1, color: palette.ink, fontWeight: "600", fontSize: 13 },
  subtle: { color: palette.muted, fontSize: 12 },
  steps: { gap: 4, paddingHorizontal: 10, paddingVertical: 6 },
  step: { flexDirection: "row", alignItems: "flex-start", gap: 5, minHeight: 19 },
  dot: { width: 18, textAlign: "center", color: palette.muted, fontSize: 13 },
  stepText: { flex: 1, color: palette.ink, fontSize: 13 },
  completed: { color: palette.muted, textDecorationLine: "line-through" },
  desktopPlanDock: { backgroundColor: palette.canvas },
  desktopPlanHeader: { minHeight: 31, paddingHorizontal: 12 },
  desktopPlanHeading: { color: palette.muted, fontWeight: "500", fontSize: 12 },
  desktopPlanContent: { paddingHorizontal: 12, paddingBottom: 6 },
  desktopSteps: { paddingHorizontal: 0, paddingVertical: 3, gap: 4 },
  desktopPlanStep: { gap: 6, minHeight: 16 },
  planIcon: { paddingTop: 1 },
  inlinePlanStep: { minHeight: 18 },
  desktopPlanText: { color: palette.muted },
  compactPlanText: { fontSize: 12 },
  runningPlanText: { color: palette.ink, fontWeight: "600" },
  worker: { minHeight: 42, paddingHorizontal: 9, gap: 8, flexDirection: "row", alignItems: "center", borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.edge },
  pressed: { backgroundColor: palette.canvas },
  line: { flex: 1, minWidth: 0, gap: 2 },
  sheetBody: { flex: 1, height: "100%", minHeight: 0 },
  sheetHeader: { padding: 13, gap: 8, flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderColor: palette.edge },
  sheetTitle: { color: palette.ink, fontSize: 15, fontWeight: "700" },
  close: { width: 28, height: 28, justifyContent: "center", alignItems: "center" },
  switcher: { flexGrow: 0, paddingHorizontal: 12, paddingVertical: 5 },
  tab: { paddingHorizontal: 7, paddingVertical: 4, borderRadius: 6, borderWidth: 1, borderColor: palette.edge, maxWidth: 160 },
  tabSelected: { backgroundColor: palette.accentSoft, borderColor: palette.accent },
  transcript: { flex: 1, minHeight: 0 },
  messages: { padding: 14, gap: 9 },
  instruction: { color: palette.ink, fontSize: 13, borderRadius: 8, backgroundColor: palette.canvas, padding: 10 },
  note: { color: palette.secondary, fontSize: 13, lineHeight: 19, padding: 8, backgroundColor: palette.canvas, borderRadius: 8 },
  promptSlot: { padding: 8, borderTopWidth: 1, borderColor: palette.edge },
  footer: { borderTopWidth: 1, borderColor: palette.edge, flexDirection: "row", justifyContent: "flex-end", gap: 5, padding: 8 },
});
