import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { ComposerIcon } from "./ComposerIcons";
import type { SettingsItem, SettingsPage } from "./SettingsPanel";
import { palette } from "./ui";
import { useChatReducedMotion } from "./useChatReplyStream";

function Header({ title, back, backLabel, children }: {
  title: string; back(): void; backLabel: string; children: ReactNode;
}) {
  return <View style={styles.header}>
    <Pressable accessibilityRole="button" accessibilityLabel={backLabel} onPress={back}
      style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
      <ComposerIcon name="back" size={25} color={palette.ink} />
    </Pressable>
    <Text accessibilityRole="header" style={styles.title}>{title}</Text>
    {children}
  </View>;
}

export function MobileSettings({ pages, title, host, open, direct, select, back, newTask, children }: {
  pages: SettingsItem[]; title: string; host: ReactNode; open: boolean; direct: boolean;
  select(page: SettingsPage): void; back(): void; newTask(): void; children: ReactNode;
}) {
  const { width } = useWindowDimensions();
  const reducedMotion = useChatReducedMotion();
  const progress = useRef(new Animated.Value(open ? 1 : 0)).current;
  const [retained, setRetained] = useState(open);
  useEffect(() => {
    if (reducedMotion) {
      progress.setValue(open ? 1 : 0);
      setRetained(open);
      return;
    }
    if (open) setRetained(true);
    const transition = Animated.timing(progress, {
      toValue: open ? 1 : 0,
      duration: open ? 290 : 230,
      easing: Easing.bezier(0.2, 0, 0, 1),
      useNativeDriver: Platform.OS !== "web",
    });
    transition.start(({ finished }) => {
      if (finished && !open) setRetained(false);
    });
    return () => transition.stop();
  }, [open, progress, reducedMotion]);

  const groups: { title: string; items: SettingsItem[] }[] = [];
  for (const item of pages) {
    if (item.group || !groups.length) groups.push({ title: item.group ?? "设置", items: [] });
    groups[groups.length - 1].items.push(item);
  }
  const directoryX = progress.interpolate({ inputRange: [0, 1], outputRange: [0, -width * 0.24] });
  const pageX = progress.interpolate({ inputRange: [0, 1], outputRange: [width, 0] });
  return <View style={styles.stack}>
    {!direct && <Animated.View pointerEvents={open ? "none" : "auto"} aria-hidden={open}
      importantForAccessibility={open ? "no-hide-descendants" : "auto"}
      style={[styles.screen, !reducedMotion && { transform: [{ translateX: directoryX }] }]}>
      <Header title="设置" back={back} backLabel="返回工作台">
        <Pressable accessibilityRole="button" accessibilityLabel="新建任务" onPress={newTask}
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
          <ComposerIcon name="taskAdd" color={palette.ink} size={22} />
        </Pressable>
      </Header>
      <ScrollView contentContainerStyle={styles.directory}>
        {groups.map(group => <View key={group.title}>
          <Text accessibilityRole="header" style={styles.caption}>{group.title}</Text>
          <View style={styles.group}>
            {group.items.map((item, index) => <Pressable key={item.id} accessibilityRole="button"
              accessibilityLabel={item.label} onPress={() => select(item.id)}
              style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
              <ComposerIcon name={item.icon} size={21} color={palette.accent} />
              <View style={[styles.entry, index > 0 && styles.separator]}>
                <Text style={styles.label}>{item.label}</Text>
                <ComposerIcon name="forward" size={18} color={palette.muted} />
              </View>
            </Pressable>)}
          </View>
        </View>)}
      </ScrollView>
      {!reducedMotion && <Animated.View pointerEvents="none" style={[styles.scrim, { opacity: progress }]} />}
    </Animated.View>}
    {(open || (retained && !reducedMotion)) && <Animated.View pointerEvents={open ? "auto" : "none"} aria-hidden={!open}
      importantForAccessibility={open ? "auto" : "no-hide-descendants"}
      style={[styles.screen, !reducedMotion && { transform: [{ translateX: pageX }] }]}>
      <Header title={title} back={back} backLabel={direct ? "返回工作台" : "返回设置"}>
        {host && <View style={styles.host}>{host}</View>}
      </Header>
      {children}
    </Animated.View>}
  </View>;
}

const styles = StyleSheet.create({
  stack: { flex: 1, overflow: "hidden", backgroundColor: palette.canvas },
  screen: { ...StyleSheet.absoluteFill, backgroundColor: palette.canvas },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(25, 28, 49, 0.24)" },
  header: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 60, paddingHorizontal: 10 },
  title: { flex: 1, color: palette.ink, fontSize: 21, fontWeight: "600" },
  action: { width: 46, height: 46, borderRadius: 23, alignItems: "center", justifyContent: "center" },
  host: { maxWidth: "44%", marginRight: 4 },
  directory: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 28, gap: 24 },
  caption: { marginLeft: 16, marginBottom: 9, color: palette.secondary, fontSize: 13, fontWeight: "600" },
  group: { backgroundColor: palette.paper, borderRadius: 20, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", paddingLeft: 18, gap: 16 },
  entry: { flex: 1, flexDirection: "row", alignItems: "center", minHeight: 58, paddingRight: 16, paddingVertical: 12 },
  separator: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.edge },
  label: { flex: 1, color: palette.ink, fontSize: 16, fontWeight: "500" },
  pressed: { backgroundColor: palette.accentSoft },
});
