import { useEffect, useRef, type ReactNode } from "react";
import {
  AccessibilityInfo, ActivityIndicator, Animated, Easing, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable,
  StyleSheet, Text, TextInput, View,
} from "react-native";
import type { Stage } from "@agentboard2/protocol";

export const palette = {
  canvas: "#f5f6fa", paper: "#ffffff", ink: "#1b2134", secondary: "#526077",
  muted: "#64718a", edge: "#e1e5ef", accent: "#4a49c7", accentSoft: "#eeedff",
  dark: "#191c31", dark2: "#242942", onDark: "#f0f1fa", darkMuted: "#aab2cd",
  danger: "#a63646", errorBg: "#fff1f2",
};

export const stageStyle: Record<Stage, { title: string; color: string; soft: string; empty: string }> = {
  todo: { title: "待办", color: "#5a657a", soft: "#e9edf5", empty: "暂无待办任务" },
  running: { title: "执行中", color: "#3451b0", soft: "#e7ecff", empty: "暂无执行中的任务" },
  review: { title: "待审核", color: "#905219", soft: "#fff0da", empty: "暂无待审核任务" },
  done: { title: "已完成", color: "#247453", soft: "#e0f3e9", empty: "暂无已完成任务" },
};

export function Button({ children, onPress, kind = "secondary", disabled = false, label }: {
  children: ReactNode;
  onPress(): void;
  kind?: "primary" | "secondary" | "ghost" | "dark";
  disabled?: boolean;
  label?: string;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
    onPress={onPress} style={({ pressed }) => [
      styles.button, styles[kind], disabled && styles.disabled, pressed && { opacity: 0.78 },
    ]}>
    <Text style={[styles.buttonText, (kind === "primary" || kind === "dark") && { color: "#fff" }]}>{children}</Text>
  </Pressable>;
}

export function Field({ label, value, onChange, placeholder, multiline = false, secret = false, readOnly = false }: {
  label: string;
  value: string;
  onChange(value: string): void;
  placeholder?: string;
  multiline?: boolean;
  secret?: boolean;
  readOnly?: boolean;
}) {
  return <View style={{ gap: 6 }}>
    <Text style={styles.label}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={onChange} placeholder={placeholder}
      placeholderTextColor={palette.muted} multiline={multiline} secureTextEntry={secret} editable={!readOnly}
      autoCapitalize="none" style={[styles.input, multiline && styles.multiline]} />
  </View>;
}

export function Dialog({ title, children, close, maxWidth }: {
  title: string; children: ReactNode; close(): void; maxWidth?: number;
}) {
  const requestClose = () => {
    if (Platform.OS === "android" && Keyboard.isVisible()) Keyboard.dismiss();
    else close();
  };
  return <Modal transparent animationType="fade" onRequestClose={requestClose}>
    <KeyboardAvoidingView behavior={Platform.OS === "android" ? "height" : Platform.OS === "ios" ? "padding" : undefined}
      style={styles.backdrop}>
      <View style={[styles.dialog, maxWidth === undefined ? undefined : { maxWidth }]}>
        <View style={styles.dialogHeader}>
          <Text accessibilityRole="header" style={styles.dialogTitle}>{title}</Text>
          <Button label="关闭弹窗" kind="ghost" onPress={close}>×</Button>
        </View>
        {children}
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}

export function ErrorText({ error }: { error?: string }) {
  return error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null;
}

export function Pending() {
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
    <Animated.Text style={[styles.label, styles.pendingLabel, { opacity }]}>Agent 正在处理</Animated.Text>
  </View>;
}

export const styles = StyleSheet.create({
  button: { borderWidth: 1, borderRadius: 8, minHeight: 36, paddingHorizontal: 12, alignItems: "center", justifyContent: "center" },
  primary: { backgroundColor: palette.accent, borderColor: palette.accent },
  secondary: { backgroundColor: palette.paper, borderColor: palette.edge },
  ghost: { backgroundColor: "transparent", borderColor: "transparent" },
  dark: { backgroundColor: palette.dark2, borderColor: "#3b4365" },
  disabled: { opacity: 0.42 },
  buttonText: { fontWeight: "600", color: palette.ink, fontSize: 13 },
  label: { color: palette.secondary, fontWeight: "600", fontSize: 13 },
  pending: { flexDirection: "row", gap: 8, alignItems: "center" },
  pendingLabel: { color: palette.ink },
  input: { borderWidth: 1, borderColor: palette.edge, borderRadius: 8, color: palette.ink, fontSize: 14, minHeight: 40, padding: 10, backgroundColor: palette.paper },
  multiline: { minHeight: 84, textAlignVertical: "top" },
  backdrop: { flex: 1, padding: 20, backgroundColor: "#161a3566", alignItems: "center", justifyContent: "center" },
  dialog: { backgroundColor: palette.paper, borderRadius: 14, padding: 22, width: "100%", maxWidth: 520, maxHeight: "100%", gap: 14 },
  dialogHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  dialogTitle: { fontSize: 20, fontWeight: "700", color: palette.ink },
  error: { color: palette.danger, backgroundColor: palette.errorBg, fontSize: 13, padding: 9, borderRadius: 7 },
});
