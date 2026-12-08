import { useMemo, type ComponentProps, type ReactNode } from "react";
import { KeyboardAvoidingView, Modal, PanResponder, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ComposerIcon, ComposerIconButton } from "./ComposerIcons";
import { palette } from "./ui";

export function AndroidChatSheet({ title, subtitle, close, back, done, cancelLabel, confirm, background, expanded, fullScreen, children }: {
  title?: string; subtitle?: string; close(): void; back?(): void; done?: boolean; cancelLabel?: string;
  confirm?: { label: string; run(): void; disabled?: boolean }; background?: string; expanded?: boolean; fullScreen?: boolean; children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const swipe = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, { dy }) => dy > 6,
    onPanResponderRelease: (_, { dy, vy }) => { if (dy > 36 || (dy > 8 && vy > 0.4)) close(); },
  }), [close]);
  return <Modal animationType="slide" transparent statusBarTranslucent navigationBarTranslucent onRequestClose={back ?? close}>
    {fullScreen ? <View accessibilityViewIsModal style={[styles.fullScreen,
      { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
      <View style={styles.fullHeader}>
        <Text accessibilityRole="header" style={styles.fullTitle}>{title}</Text>
        <ComposerIconButton icon="close" label="关闭文本选择" onPress={close} />
      </View>
      {children}
    </View> : <KeyboardAvoidingView behavior="padding" style={styles.root}>
      <Pressable accessibilityRole="button" accessibilityLabel={`关闭${title ?? "菜单"}`} onPress={close} style={StyleSheet.absoluteFill} />
      <View accessibilityViewIsModal style={[styles.sheet, expanded && styles.expanded,
        { paddingBottom: insets.bottom + 8, backgroundColor: background ?? palette.paper }]}>
        <View style={styles.handleArea} {...swipe.panHandlers}><View style={styles.handle} /></View>
        {(title || subtitle || back || cancelLabel || done || confirm) && <View style={styles.header}>
          {(back || cancelLabel) && <Pressable accessibilityRole="button" accessibilityLabel={cancelLabel ?? "返回"}
            onPress={back ?? close} style={[styles.action, styles.back]}>
            <Text style={styles.actionText}>{cancelLabel ?? "‹"}</Text>
          </Pressable>}
          <Text accessibilityRole="header" style={styles.title}>{title}</Text>
          {subtitle && <Text style={styles.subtitle}>{subtitle}</Text>}
          {(done || confirm) && <Pressable accessibilityRole="button" disabled={confirm?.disabled} onPress={confirm?.run ?? close}
            style={[styles.action, styles.done, confirm?.disabled && styles.disabled]}>
            <Text style={styles.actionText}>{confirm?.label ?? "完成"}</Text>
          </Pressable>}
        </View>}
        {children}
      </View>
    </KeyboardAvoidingView>}
  </Modal>;
}

type ChatAction = {
  icon: ComponentProps<typeof ComposerIcon>["name"]; label: string; hint?: string;
  checked?: boolean; disabled?: boolean; destructive?: boolean; run(): void;
};

export function AndroidChatActionRows({ actions }: { actions: ChatAction[] }) {
  return <View style={styles.menu}>
    {actions.map(({ icon, label, hint, checked, disabled, destructive, run }, index) =>
      <Pressable key={label} accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint}
        accessibilityState={{ disabled, selected: checked }} disabled={disabled}
        style={[styles.menuRow, index > 0 && styles.divided, disabled && styles.disabled]} onPress={run}>
        <ComposerIcon name={icon} size={18} color={destructive ? "#a3212b" : "#575757"} />
        <View style={styles.actionBody}>
          <Text style={[styles.menuLabel, destructive && styles.danger]}>{label}</Text>
          {hint && <Text style={styles.menuHint}>{hint}</Text>}
        </View>
        {checked && <ComposerIcon name="check" size={19} color="#171717" />}
      </Pressable>)}
  </View>;
}

export function AndroidChatActions({ title, actions, close }: { title?: string; actions: ChatAction[]; close(): void }) {
  return <AndroidChatSheet title={title} close={close} background="#f3f3f3">
    <AndroidChatActionRows actions={actions.map((action) => ({ ...action, run: () => { close(); action.run(); } }))} />
  </AndroidChatSheet>;
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.38)" },
  fullScreen: { flex: 1, backgroundColor: "#fff" },
  fullHeader: { minHeight: 52, flexDirection: "row", paddingHorizontal: 16, alignItems: "center", justifyContent: "space-between",
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "#e2e2e2" },
  fullTitle: { fontSize: 18, fontWeight: "600", color: "#171717" },
  sheet: { maxHeight: "90%", borderTopLeftRadius: 24, borderTopRightRadius: 24, overflow: "hidden" },
  expanded: { height: "96%", maxHeight: "96%" },
  handleArea: { height: 20, alignItems: "center", justifyContent: "center" },
  handle: { height: 4, width: 34, borderRadius: 2, backgroundColor: palette.edge },
  header: { minHeight: 44, justifyContent: "center", alignItems: "center", paddingHorizontal: 66 },
  title: { fontSize: 17, fontWeight: "600", color: palette.ink, textAlign: "center" },
  subtitle: { fontSize: 12, color: "#5a5a5a", textAlign: "center" },
  action: { position: "absolute", paddingHorizontal: 12, minHeight: 38, justifyContent: "center", borderRadius: 20, backgroundColor: "#f3f3f3" },
  back: { left: 12 },
  done: { right: 12 },
  disabled: { opacity: 0.38 },
  actionText: { color: palette.ink, fontSize: 14, fontWeight: "600" },
  menu: { backgroundColor: "#fff", borderRadius: 16, margin: 15, marginTop: 6, overflow: "hidden" },
  menuRow: { minHeight: 47, flexDirection: "row", alignItems: "center", paddingVertical: 10, paddingHorizontal: 16, gap: 14 },
  menuLabel: { color: "#171717", fontSize: 15 },
  menuHint: { color: "#595959", fontSize: 12 },
  actionBody: { flex: 1, minWidth: 0, gap: 3 },
  divided: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: "#d8d8d8" },
  danger: { color: "#a3212b" },
});
