import { useState, type MouseEvent, type ReactNode } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type PressableProps } from "react-native";
import { palette } from "./ui";

export function MenuItem({ label, run, destructive }: { label: string; run(): void; destructive?: boolean }) {
  return <Pressable accessibilityRole="menuitem" onPress={run}
    style={({ pressed }) => [styles.contextMenuItem, pressed && { backgroundColor: destructive ? palette.errorBg : palette.canvas }]}>
    <Text style={[styles.contextMenuLabel, destructive && { color: palette.danger }]}>{label}</Text>
  </Pressable>;
}

export function ContextMenuButton({ options, extra, extraCount = 0, ...props }: PressableProps & {
  extraCount?: number;
  extra?(close: () => void): ReactNode;
  options?: Array<{ label: string; run(): void; destructive?: boolean }>;
}) {
  const [point, setPoint] = useState<{ x: number; y: number }>();
  const { width, height } = useWindowDimensions();
  const close = () => setPoint(undefined);
  const count = (options?.length ?? 0) + extraCount;
  const web = Platform.OS === "web" && count ? {
    onContextMenu(event: MouseEvent<HTMLElement>) {
      event.preventDefault();
      event.stopPropagation();
      const { left, bottom } = event.currentTarget.getBoundingClientRect();
      setPoint({ x: event.clientX || left, y: event.clientY || bottom });
    },
  } : {};
  return <>
    <Pressable {...props} {...web} accessibilityRole="button" onLongPress={Platform.OS !== "web" && count
      ? ({ nativeEvent }) => setPoint({ x: nativeEvent.pageX, y: nativeEvent.pageY }) : undefined} />
    {point && count > 0 && <Modal transparent animationType="none" onRequestClose={close}>
      <View style={{ flex: 1 }}>
        <Pressable accessibilityLabel="关闭菜单" onPress={close} style={StyleSheet.absoluteFill} />
        <View accessibilityRole="menu" style={[styles.contextMenu, extra && { width: 176 }, {
          left: Math.max(8, Math.min(point.x, width - (extra ? 184 : 144))),
          top: Math.max(8, Math.min(point.y, height - count * 38 - 18)),
        }]}>
          <ScrollView style={{ maxHeight: height - 28 }} keyboardShouldPersistTaps="handled">
            {options?.map(({ label, run, destructive }) => <MenuItem key={label} label={label} destructive={destructive}
              run={() => { close(); run(); }} />)}
            {extra?.(close)}
          </ScrollView>
        </View>
      </View>
    </Modal>}
  </>;
}

export const styles = StyleSheet.create({
  updateNotice: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: palette.accentSoft },
  shell: { flex: 1, flexDirection: "row", backgroundColor: palette.canvas },
  rail: { width: 226, backgroundColor: palette.dark, padding: 14, paddingTop: 19 },
  compactRail: { width: "100%", flex: 1, paddingHorizontal: 16, paddingTop: 14 },
  brand: { flexDirection: "row", alignItems: "center", gap: 10, padding: 5, marginBottom: 25 },
  drawerBrand: { marginBottom: 16 },
  brandIcon: { width: 33, height: 33 },
  brandName: { flex: 1, color: palette.onDark, fontWeight: "700", fontSize: 19, letterSpacing: -0.7 },
  navItem: { flexDirection: "row", minHeight: 38, paddingHorizontal: 10, alignItems: "center", borderRadius: 8, gap: 9 },
  navCurrent: { backgroundColor: "#333757" },
  navText: { color: palette.onDark, fontSize: 14, fontWeight: "600" },
  railHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 10, marginTop: 26, marginBottom: 6 },
  railActions: { flexDirection: "row", alignItems: "center", gap: 4 },
  railLabel: { color: palette.darkMuted, fontWeight: "600", fontSize: 12 },
  dot: { width: 8, height: 8, borderRadius: 4, flexShrink: 0 },
  offline: { color: palette.darkMuted, fontSize: 10 },
  machineError: { color: palette.darkMuted, paddingLeft: 14, fontSize: 11 },
  navProject: { flexDirection: "row", paddingHorizontal: 10, alignItems: "center", marginLeft: 6, borderRadius: 8, minHeight: 34, gap: 8 },
  contextMenu: { position: "absolute", width: 136, padding: 4, borderRadius: 8, backgroundColor: palette.paper,
    borderWidth: 1, borderColor: palette.edge, elevation: 6, shadowColor: "#000", shadowOpacity: 0.15, shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 } },
  contextMenuItem: { borderRadius: 5, paddingHorizontal: 10, paddingVertical: 8 },
  contextMenuLabel: { color: palette.ink, fontSize: 14 },
  removeActions: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
  projectText: { textAlign: "left", color: "#d6daf0", fontSize: 13, flex: 1 },
  railFooter: { flexDirection: "row", alignItems: "center", paddingTop: 6, borderTopWidth: 1, borderTopColor: "#333a58" },
  askButton: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8, padding: 9, borderRadius: 7 },
  main: { flex: 1, minWidth: 0 },
  topbar: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 25, height: 59, borderBottomWidth: 1, borderBottomColor: palette.edge, backgroundColor: palette.paper },
  compactTopbar: { paddingHorizontal: 10, height: 54, gap: 9 },
  drawerToggle: { width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 10 },
  drawerTogglePressed: { backgroundColor: palette.accentSoft },
  breadcrumb: { color: palette.secondary, fontWeight: "600", fontSize: 13, flex: 1, paddingRight: 12 },
  boardHeader: { flexDirection: "row", alignItems: "flex-end", gap: 16, padding: 24, paddingBottom: 20 },
  compactBoardHeader: { padding: 14, paddingTop: 17, paddingBottom: 12, gap: 9 },
  title: { fontSize: 34, color: palette.ink, fontWeight: "700", letterSpacing: -1.2 },
  compactTitle: { fontSize: 26, letterSpacing: -0.5 },
  summary: { fontSize: 13, marginTop: 4, color: palette.secondary },
  searchRow: { flexDirection: "row", alignItems: "center", gap: 10, alignSelf: "center" },
  searchLabel: { color: palette.secondary, fontWeight: "600", fontSize: 13 },
  keyFilter: { alignSelf: "center", justifyContent: "center", height: 40, paddingHorizontal: 10,
    borderWidth: 1, borderColor: palette.edge, borderRadius: 8, backgroundColor: palette.paper },
  star: { position: "absolute", right: 0, top: 0, width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  cardOrigin: { color: palette.muted, fontSize: 12, paddingRight: 24 },
  searchBox: { justifyContent: "center" },
  compactFilters: { flexDirection: "row", gap: 8, paddingHorizontal: 13, marginBottom: 10 },
  clearSearch: { position: "absolute", right: 0, width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  searchIcon: { position: "absolute", left: 11 },
  searchInput: { width: 210, height: 40, paddingLeft: 36, paddingRight: 10, borderRadius: 8, borderWidth: 1,
    borderColor: palette.edge, backgroundColor: palette.paper, color: palette.ink, fontSize: 14 },
  columns: { flex: 1, flexDirection: "row", minHeight: 0, gap: 12, paddingHorizontal: 24, paddingBottom: 22 },
  denseColumns: { gap: 6, paddingHorizontal: 12, paddingBottom: 12 },
  compactColumns: { paddingHorizontal: 13, paddingBottom: 13 },
  tabs: { flexDirection: "row", gap: 4, paddingHorizontal: 13, marginBottom: 11 },
  tab: { flex: 1, minHeight: 43, justifyContent: "center", alignItems: "center", backgroundColor: palette.paper, borderRadius: 8 },
  tabLabel: { fontSize: 12, fontWeight: "700", color: palette.secondary },
  tabCount: { fontSize: 11, color: palette.muted },
  column: { backgroundColor: "#eef0f6", flex: 1, minWidth: 0, borderRadius: 12, borderWidth: 1, borderColor: "#e5e8f2" },
  columnHeader: { flexDirection: "row", marginHorizontal: 13, height: 50, alignItems: "center", gap: 8 },
  denseColumnHeader: { marginHorizontal: 6, gap: 4, height: 42 },
  columnTitle: { fontSize: 15, fontWeight: "700", color: palette.ink, flex: 1 },
  count: { borderRadius: 6, paddingHorizontal: 6, paddingVertical: 3, minWidth: 21, alignItems: "center" },
  countText: { fontSize: 12, fontWeight: "700" },
  columnBody: { gap: 8, paddingHorizontal: 9, paddingBottom: 12 },
  empty: { borderColor: "#d9dfec", borderStyle: "dashed", borderWidth: 1, borderRadius: 9, minHeight: 87, alignItems: "center", justifyContent: "center" },
  emptyText: { fontSize: 12, color: palette.muted },
  card: { backgroundColor: palette.paper, borderWidth: 1, borderColor: "#e0e5ef", borderRadius: 9, padding: 13, gap: 7 },
  cardScope: { color: palette.muted, fontSize: 12 },
  teamLine: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  teamBadge: { backgroundColor: palette.accentSoft, color: palette.accent, fontSize: 11, fontWeight: "700",
    lineHeight: 16, paddingHorizontal: 5, paddingVertical: 2, borderRadius: 5 },
  teamGoal: { flex: 1, color: palette.accent, fontSize: 12, lineHeight: 19, fontWeight: "600" },
  cardTitle: { color: palette.ink, fontWeight: "700", fontSize: 15, lineHeight: 20 },
  cardDescription: { color: palette.secondary, fontSize: 13, lineHeight: 19 },
  cardFooter: { flexDirection: "row", flexWrap: "wrap", gap: 4, alignItems: "center", justifyContent: "space-between", marginTop: 3 },
  providerTag: { maxWidth: "100%", backgroundColor: palette.accentSoft, color: palette.accent, paddingVertical: 4, paddingHorizontal: 7, borderRadius: 5, fontWeight: "600", fontSize: 11 },
  cardDate: { color: palette.muted, fontSize: 11 },
  cardAttention: { color: "#905219", fontSize: 11, fontWeight: "600" },
});
