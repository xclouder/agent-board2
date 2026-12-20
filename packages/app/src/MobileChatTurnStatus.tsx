import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Animated, Easing, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { ComposerIcon } from "./ComposerIcons";
import { chatDuration, isDesktopChatWorkRun, isRunningChatTool, type DesktopChatWorkRun, type MobileChatMessage, type MobileChatTurn } from "./mobileChatTurns";
import { palette } from "./ui";

// Match the rotating arc in react-native-web's ActivityIndicator.
export function AndroidWorkingSpinner() {
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.timing(progress, {
      toValue: 1, duration: 750, easing: Easing.linear, useNativeDriver: true, isInteraction: false,
    }));
    loop.start();
    return () => loop.stop();
  }, [progress]);

  const rotate = progress.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  return <Animated.View accessible={false} style={{ transform: [{ rotate }] }}>
    <Svg width={16} height={16} viewBox="0 0 32 32" fill="none">
      <Circle cx={16} cy={16} r={14} stroke={palette.muted} strokeWidth={4} opacity={0.2} />
      <Circle cx={16} cy={16} r={14} stroke={palette.muted} strokeWidth={4} strokeDasharray={[20, 80]} />
    </Svg>
  </Animated.View>;
}

export function ChatWorkingLine({ command, editing, planning, compacting, stopping, desktop, maxWidth }: {
  command: boolean; editing?: boolean; planning?: boolean; compacting?: boolean; stopping?: boolean; desktop?: boolean; maxWidth?: number;
}) {
  const activity = stopping ? "正在停止…" : compacting ? "正在压缩对话上下文" : planning ? "正在更新计划" : command ? "正在运行命令"
    : editing ? "正在编辑文件" : "处理中…";
  return <View style={[styles.working, desktop && styles.desktopWorking, desktop && { maxWidth }]}
    role={desktop ? "status" : undefined} accessibilityLiveRegion="polite">
    {Platform.OS === "android" ? <AndroidWorkingSpinner />
      : <ActivityIndicator size={desktop ? 16 : "small"} color={desktop ? palette.muted : "#696969"} />}
    <Text style={styles.label}>{activity}</Text>
  </View>;
}

export function MobileChatTurnStatus({ turn, expanded, toggle, renderEntry, renderWorkRun, highlight, searchMatch, desktop }: {
  turn: MobileChatTurn;
  expanded: boolean;
  toggle(): void;
  renderEntry(entry: MobileChatMessage): ReactNode;
  renderWorkRun?(run: DesktopChatWorkRun): ReactNode;
  highlight?: string;
  searchMatch?: string;
  desktop?: boolean;
}) {
  const [observedAt] = useState(() => Date.now());
  const [clock, setClock] = useState(observedAt);
  useEffect(() => {
    if (!turn.working) return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [turn.working]);

  const startedAt = Number.isFinite(turn.startedAt) ? Math.min(turn.startedAt, observedAt) : observedAt;
  const elapsed = Math.max(0, Math.floor((clock - startedAt) / 1000));
  const duration = turn.elapsedSeconds === undefined ? undefined : chatDuration(turn.elapsedSeconds);
  let label = duration ? `工作了 ${duration}` : "执行详情";
  if (turn.outcome === "interrupted") label = duration ? `${duration}后中断` : "已中断";
  if (turn.outcome === "failed") label = duration ? `${duration}后失败` : "执行失败";
  if (turn.working) label = `已工作 ${chatDuration(elapsed)}`;
  const canExpand = turn.details.length > 0;
  const runs: MobileChatMessage[][] = [];
  if (expanded && !renderWorkRun) {
    for (const entry of turn.details) {
      const previous = runs.at(-1);
      if (entry.timeline?.kind === "tool" && previous?.[0]?.timeline?.kind === "tool") previous.push(entry);
      else runs.push([entry]);
    }
  }
  const barStyle = [styles.bar, desktop && styles.desktopBar,
    desktop && turn.beforeCompaction && (!canExpand || !expanded) && styles.compactionBar];
  return <View>
    {canExpand ? <Pressable accessibilityRole="button" accessibilityLabel={`${label}，切换回合详情`} aria-expanded={expanded}
      onPress={toggle} style={barStyle} hitSlop={{ top: 6, bottom: 6 }}>
      <Text style={[styles.label, desktop && styles.desktopLabel]}>{label}</Text>
      <View style={{ transform: [{ rotate: expanded ? "0deg" : "-90deg" }] }}>
        <ComposerIcon name="chevron" size={14} color="#666" />
      </View>
    </Pressable> : <View style={barStyle}>
      <Text style={[styles.label, desktop && styles.desktopLabel]}>{label}</Text>
    </View>}
    {expanded && canExpand && <View style={styles.details}>
      {renderWorkRun ? (turn.desktopDetails ?? turn.details).map((row) => <View key={row.id}>
        {isDesktopChatWorkRun(row) ? renderWorkRun(row) : renderEntry(row)}
      </View>) : runs.map((run) => run.length === 1 ? <View key={run[0].id}>{renderEntry(run[0])}</View>
        : <ToolRun key={run[0].id} run={run} working={turn.working} highlight={highlight} searchMatch={searchMatch} renderEntry={renderEntry} />)}
    </View>}
  </View>;
}

function ToolRun({ run, working, renderEntry, highlight, searchMatch }: {
  run: MobileChatMessage[]; working: boolean; highlight?: string; searchMatch?: string; renderEntry(entry: MobileChatMessage): ReactNode;
}) {
  const selected = run.find(({ id, sourceMessageId }) => id === highlight || (sourceMessageId ?? id) === searchMatch)?.id;
  const [open, setOpen] = useState(Boolean(selected));
  useEffect(() => { if (selected) setOpen(true); }, [selected]);
  const commands = run.every(({ timeline }) => timeline?.toolType === "command");
  const running = working && run.some(({ timeline }) => isRunningChatTool(timeline));
  const label = commands ? `${running ? "正在运行" : "运行了"} ${run.length} 个命令`
    : `${running ? "正在调用" : "调用了"} ${run.length} 次工具`;
  return <View>
    <Pressable accessibilityRole="button" accessibilityLabel={label} aria-expanded={open}
      style={styles.run} onPress={() => setOpen(!open)}>
      <ComposerIcon name="command" size={17} />
      <Text style={[styles.label, { flex: 1 }]}>{label}</Text>
      <View style={{ transform: [{ rotate: open ? "0deg" : "-90deg" }] }}>
        <ComposerIcon name="chevron" size={14} />
      </View>
    </Pressable>
    {open && <View style={styles.members}>{run.map((entry) => <View key={entry.id}>{renderEntry(entry)}</View>)}</View>}
  </View>;
}

const styles = StyleSheet.create({
  working: { minHeight: 40, flexDirection: "row", alignItems: "center", paddingHorizontal: 4, gap: Platform.OS === "android" ? 6 : 11 },
  desktopWorking: { minHeight: 24, width: "100%", alignSelf: "center", gap: 6, paddingHorizontal: 5 },
  bar: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 32, marginHorizontal: -16,
    paddingHorizontal: 16, borderBottomColor: "#e2e2e2", borderBottomWidth: StyleSheet.hairlineWidth },
  label: { fontSize: 13, color: "#666", fontVariant: ["tabular-nums"] },
  desktopBar: { marginHorizontal: 0, paddingHorizontal: 0, borderBottomColor: palette.edge },
  compactionBar: { borderBottomColor: "transparent" },
  desktopLabel: { color: palette.muted },
  details: { paddingVertical: 6 },
  run: { flexDirection: "row", alignItems: "center", minHeight: 40, gap: 9, paddingHorizontal: 8 },
  members: { paddingLeft: 13 },
});
