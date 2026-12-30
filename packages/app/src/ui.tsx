import { useEffect, useRef, type ReactNode, type Ref } from "react";
import {
  AccessibilityInfo, ActivityIndicator, Animated, Easing, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle,
} from "react-native";
import type { Stage, Task } from "@agentboard2/protocol";
import Svg, { Path } from "react-native-svg";

export const palette = {
  canvas: "#f5f6fa", paper: "#ffffff", ink: "#1b2134", secondary: "#526077",
  muted: "#64718a", edge: "#e1e5ef", accent: "#4a49c7", accentSoft: "#eeedff",
  dark: "#191c31", dark2: "#242942", onDark: "#f0f1fa", darkMuted: "#aab2cd",
  danger: "#a63646", errorBg: "#fff1f2",
};

export type TaskDisplayStage = Stage | "waiting";

export function taskDisplayStage(task: Pick<Task, "stage" | "active">): TaskDisplayStage {
  return task.stage === "running" && !task.active ? "waiting" : task.stage;
}

export function canFinishTask(task: Task, reviewActions?: boolean) {
  return task.kind !== "chat" && task.providerId !== "blank-terminal" && !task.nativeConversationPending &&
    !task.active && !task.terminal?.active && !task.permission && !task.pendingRewindMessageId &&
    (task.stage === "review" || (task.stage === "running" && !!reviewActions));
}

export const stageStyle: Record<TaskDisplayStage, { title: string; color: string; soft: string; empty: string }> = {
  todo: { title: "待办", color: "#5a657a", soft: "#e9edf5", empty: "暂无待办任务" },
  running: { title: "执行中", color: "#3451b0", soft: "#e7ecff", empty: "暂无执行中的任务" },
  waiting: { title: "等待继续", color: "#596984", soft: "#e9edf5", empty: "暂无等待继续的任务" },
  review: { title: "待审核", color: "#905219", soft: "#fff0da", empty: "暂无待审核任务" },
  done: { title: "已完成", color: "#247453", soft: "#e0f3e9", empty: "暂无已完成任务" },
};

export function Button({ children, onPress, kind = "secondary", disabled = false, loading = false, label, style }: {
  children: ReactNode;
  onPress(): void;
  kind?: "primary" | "secondary" | "ghost" | "dark";
  disabled?: boolean;
  loading?: boolean;
  label?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const color = kind === "primary" || kind === "dark" ? palette.paper : palette.ink;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} aria-busy={loading || undefined} disabled={disabled || loading}
    onPress={onPress} style={({ pressed }) => [
      styles.button, styles[kind], style, disabled && !loading && styles.disabled, pressed && { opacity: 0.78 },
    ]}>
    <Text style={[styles.buttonText, { color }, loading && { opacity: 0 }]}>{children}</Text>
    {loading && <ActivityIndicator style={StyleSheet.absoluteFill} size="small" color={color} />}
  </Pressable>;
}

export function Field({ label, value, onChange, placeholder, multiline = false, secret = false, autoFocus, selectTextOnFocus,
  onKeyPress, inputRef, inputStyle, trailing }: {
  label: string;
  value: string;
  onChange(value: string): void;
  placeholder?: string;
  multiline?: boolean;
  secret?: boolean;
  autoFocus?: boolean;
  selectTextOnFocus?: boolean;
  onKeyPress?: TextInputProps["onKeyPress"];
  inputRef?: Ref<TextInput>;
  inputStyle?: TextInputProps["style"];
  trailing?: ReactNode;
}) {
  const input = <TextInput ref={inputRef} accessibilityLabel={label} value={value} onChangeText={onChange} placeholder={placeholder}
    autoFocus={autoFocus} selectTextOnFocus={selectTextOnFocus} onKeyPress={onKeyPress}
    placeholderTextColor={palette.muted} multiline={multiline} secureTextEntry={secret}
    autoCapitalize="none" style={[styles.input, multiline && styles.multiline, inputStyle]} />;
  return <View style={{ gap: 6 }}>
    <Text style={styles.label}>{label}</Text>
    {trailing ? <View style={styles.fieldRow}>{input}{trailing}</View> : input}
  </View>;
}

function DialogCloseButton({ close }: { close(): void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel="关闭弹窗" onPress={close}
    hitSlop={Platform.OS === "web" ? 0 : 6}
    style={(state) => [
      styles.dialogClose,
      "hovered" in state && state.hovered === true && styles.dialogCloseHover,
      state.pressed && styles.dialogClosePressed,
    ]}>
    <Svg width={18} height={18} viewBox="0 0 18 18" pointerEvents="none">
      <Path d="M4 4L14 14M14 4L4 14" stroke={palette.secondary} strokeWidth={1.8} strokeLinecap="round" />
    </Svg>
  </Pressable>;
}

export function Dialog({ title, children, close, keyboardClose, maxWidth, height, compact, subtitle, headerActions,
  confirmation = false }: {
  title: string; children: ReactNode; close(): void; keyboardClose?(): void; maxWidth?: number; height?: number;
  compact?: boolean; subtitle?: string; headerActions?: ReactNode; confirmation?: boolean;
}) {
  const resizeWithWindow = Platform.OS === "android" && height !== undefined;
  const requestClose = () => {
    if (Platform.OS === "android" && Keyboard.isVisible()) Keyboard.dismiss();
    else (keyboardClose ?? close)();
  };
  return <Modal transparent animationType="fade" onRequestClose={requestClose}>
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : Platform.OS === "android" && !resizeWithWindow ? "height" : undefined}
      style={styles.backdrop}>
      {confirmation && Platform.OS === "web" && <div aria-hidden="true" onClick={close}
        style={{ position: "absolute", inset: 0 }} />}
      <View style={[styles.dialog, compact && styles.compactDialog, confirmation && styles.confirmationDialog,
        maxWidth === undefined ? undefined : { maxWidth },
        resizeWithWindow ? { height: "100%", maxHeight: height } : height === undefined ? undefined : { height }]}>
        <View style={styles.dialogHeader}>
          <View style={styles.dialogHeading}>
            <Text accessibilityRole="header" style={[styles.dialogTitle, (compact || confirmation) && styles.compactTitle]}>{title}</Text>
            {subtitle && <Text numberOfLines={1} style={styles.dialogSubtitle}>{subtitle}</Text>}
          </View>
          {(!confirmation || headerActions) && <View style={styles.dialogActions}>
            {headerActions}
            {!confirmation && <DialogCloseButton close={close} />}
          </View>}
        </View>
        {children}
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}

export function ErrorText({ error }: { error?: string }) {
  return error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null;
}

export function Pending({ label = "Agent 正在处理" }: { label?: string }) {
  const opacity = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    let cancelled = false;
    const timing = (toValue: number) => Animated.timing(opacity, {
      toValue, duration: 800, easing: Easing.inOut(Easing.ease), useNativeDriver: Platform.OS !== "web", isInteraction: false,
    });
    const pulse = Animated.loop(Animated.sequence([timing(0.72), timing(1)]));
    const update = (reduceMotion: boolean) => {
      if (cancelled) return;
      pulse.stop();
      pulse.reset();
      if (!reduceMotion) pulse.start();
    };
    void AccessibilityInfo.isReduceMotionEnabled().then(update, () => {});
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", update);
    return () => {
      cancelled = true;
      subscription?.remove();
      pulse.stop();
    };
  }, [opacity]);

  return <View style={styles.pending}>
    <ActivityIndicator size="small" color={palette.accent} accessibilityLabel="处理中" />
    <Animated.Text style={[styles.label, styles.pendingLabel, { opacity }]}>{label}</Animated.Text>
  </View>;
}

export const styles = StyleSheet.create({
  pending: { flexDirection: "row", gap: 8, alignItems: "center" },
  pendingLabel: { color: palette.ink },
  button: { borderWidth: 1, borderRadius: 8, minHeight: 36, paddingHorizontal: 12, alignItems: "center", justifyContent: "center" },
  primary: { backgroundColor: palette.accent, borderColor: palette.accent },
  secondary: { backgroundColor: palette.paper, borderColor: palette.edge },
  ghost: { backgroundColor: "transparent", borderColor: "transparent" },
  dark: { backgroundColor: palette.dark2, borderColor: "#3b4365" },
  disabled: { opacity: 0.42 },
  buttonText: { fontWeight: "600", color: palette.ink, fontSize: 13 },
  label: { color: palette.secondary, fontWeight: "600", fontSize: 13 },
  fieldRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  input: { borderWidth: 1, borderColor: palette.edge, borderRadius: 8, color: palette.ink, fontSize: 14, minHeight: 40, padding: 10, backgroundColor: palette.paper },
  multiline: { minHeight: 84, textAlignVertical: "top" },
  backdrop: { flex: 1, padding: 20, backgroundColor: "#161a3566", alignItems: "center", justifyContent: "center" },
  dialog: { backgroundColor: palette.paper, borderRadius: 14, padding: 22, width: "100%", maxWidth: 520, maxHeight: "100%", gap: 14 },
  compactDialog: { padding: 11, gap: 8, borderRadius: 10 },
  confirmationDialog: { padding: 20, gap: 6, maxWidth: 420, borderRadius: 10 },
  dialogHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  dialogHeading: { flex: 1, minWidth: 0 },
  dialogActions: { flexDirection: "row", alignItems: "center", gap: 3 },
  dialogTitle: { fontSize: 20, fontWeight: "700", color: palette.ink },
  compactTitle: { fontSize: 14 },
  dialogSubtitle: { fontSize: 11, color: palette.muted },
  dialogClose: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: palette.canvas },
  dialogCloseHover: { backgroundColor: "#e8ebf3" },
  dialogClosePressed: { backgroundColor: "#dce1ed", transform: [{ scale: 0.94 }] },
  error: { color: palette.danger, backgroundColor: palette.errorBg, fontSize: 13, padding: 9, borderRadius: 7 },
});
