import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type TextInputProps } from "react-native";
import { resumeHistoryStep, type ResumeHistoryDepth } from "@agentboard2/protocol";
import { ComposerIcon, ProviderIcon } from "./ComposerIcons";
import { ComposerPopover } from "./ComposerPopover";
import { palette } from "./ui";

const scopes = [{ id: "workspace", label: "工作区" }, { id: "project", label: "项目" }, { id: "all", label: "全部" }] as const;
const groups = [{ id: "project", label: "项目" }, { id: "folder", label: "目录" }, { id: "agent", label: "Agent" }] as const;
const browserScopes = [{ id: "project", label: "当前项目" }, { id: "all", label: "全部项目" },
  { id: "cli", label: "CLI 会话" }, { id: "archived", label: "已归档" }] as const;
export type HistoryScope = ResumeScope | typeof browserScopes[number]["id"];
export type ResumeScope = typeof scopes[number]["id"];
export type ResumeGroup = typeof groups[number]["id"];
export type ResumeScanProgress = { checked: number; failed: number; total: number };
export type ResumeHostOption = { key: string | null; name: string; status?: "online" | "offline" | "connecting" };

export function ResumeMenu({ children, focusSelected = false, onBack }: {
  children: ReactNode; focusSelected?: boolean; onBack?(): void;
}) {
  const menu = useRef<View>(null);
  const back = useRef(onBack);
  back.current = onBack;
  useEffect(() => {
    if (Platform.OS !== "web" || !(menu.current instanceof HTMLElement)) return;
    const root = menu.current;
    function items() {
      return Array.from(root.querySelectorAll<HTMLElement>('[role="menuitem"], [role="checkbox"], [role="radio"]'))
        .filter((item) => !item.matches(':disabled, [aria-disabled="true"]'));
    }
    const frame = requestAnimationFrame(() => {
      const available = items();
      const selected = focusSelected ? available.find((item) =>
        item.matches('[aria-selected="true"], [role="radio"][aria-checked="true"]')) : undefined;
      (selected ?? available[0])?.focus();
    });
    function navigate(event: KeyboardEvent) {
      if (event.key === "ArrowLeft" && back.current) {
        event.preventDefault();
        back.current();
        return;
      }
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      const available = items();
      const index = available.findIndex((item) => item === document.activeElement);
      if (!available.length) return;
      event.preventDefault();
      if (index < 0) {
        (event.key === "ArrowDown" ? available[0] : available.at(-1))?.focus();
        return;
      }
      const next = Math.max(0, Math.min(available.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)));
      available[next]?.focus();
    }
    root.addEventListener("keydown", navigate);
    return () => { cancelAnimationFrame(frame); root.removeEventListener("keydown", navigate); };
  }, [focusSelected]);
  return <View ref={menu} accessibilityRole="menu" testID="resume-menu" style={styles.menu}>{children}</View>;
}

export function ResumeMenuRow({ children, label, note, onPress, disabled, checked, selected, radio }: {
  children?: ReactNode; label: string; note?: string; onPress(): void; disabled?: boolean; checked?: boolean; selected?: boolean; radio?: boolean;
}) {
  return <Pressable accessibilityRole={radio ? "radio" : checked === undefined ? "menuitem" : "checkbox"}
    accessibilityLabel={label} aria-checked={checked} accessibilityState={{ selected, disabled }} disabled={disabled}
    onPress={onPress} style={({ pressed }) => [styles.menuRow, (pressed || selected) && styles.selected, disabled && styles.disabled]}>
    {checked !== undefined && <View style={styles.check}>{checked && <ComposerIcon name="check" size={13} color={palette.accent} />}</View>}
    {children}
    <Text style={styles.menuText}>{label}</Text>
    {note && <Text style={styles.note}>{note}</Text>}
    {selected && <ComposerIcon name="check" size={13} color={palette.accent} />}
  </Pressable>;
}

const historyDepthOptions: readonly [ResumeHistoryDepth, string][] = [
  [resumeHistoryStep, "推荐"], [500, "可能较慢"], [1000, "最慢"], ["unlimited", "最慢"],
];
const historyDepthLabel = (depth: ResumeHistoryDepth) => depth === "unlimited" ? "无限制" : depth.toLocaleString("zh-CN");

export function ResumeHeaderActions({ host, hosts, selectHost, busy, canRefresh, refreshing, refresh, providers, selected, selectAgent, selectAll, group, setGroup,
  searching, reset, depth, setDepth, withinDialog = true }: {
  host: ResumeHostOption; hosts: readonly ResumeHostOption[]; selectHost(key: string | null): void;
  busy: boolean; canRefresh: boolean; refreshing: boolean; refresh(): void;
  providers: readonly { id: string; name: string }[];
  selected: ReadonlySet<string>; selectAgent(id: string): void; selectAll(all: boolean): void;
  group: ResumeGroup; setGroup(group: ResumeGroup): void; searching: boolean; reset(): void;
  depth: ResumeHistoryDepth; setDepth(depth: ResumeHistoryDepth): void;
  withinDialog?: boolean;
}) {
  const all = providers.every(({ id }) => selected.has(id));
  const any = providers.some(({ id }) => selected.has(id));
  const changes = Number(!all) + Number(group !== "project") + Number(depth !== resumeHistoryStep);
  return <>
    <ComposerPopover label={`会话历史主机：${host.name}`} width={196} height={Math.min(352, 33 + hosts.length * 29)}
      preferBelow withinDialog={withinDialog} disabled={busy} triggerStyle={styles.host}
      trigger={<><ComposerIcon name="computer" size={14} /><Text numberOfLines={1} style={styles.hostText}>{host.name}</Text></>}>
      {(close) => <ResumeMenu focusSelected>
        <ScrollView style={styles.hostMenu} keyboardShouldPersistTaps="handled">
          <Text style={styles.sectionHeading}>主机</Text>
          {hosts.map(({ key, name, status }) => <ResumeMenuRow key={key ?? ""} checked={key === host.key} radio
            label={status === "offline" ? `${name} · 离线` : status === "connecting" ? `${name} · 连接中` : name}
            onPress={() => { selectHost(key); close(); }} />)}
        </ScrollView>
      </ResumeMenu>}
    </ComposerPopover>
    <ComposerPopover label="会话历史查看选项" width={224} height={Math.min(420, 70 + providers.length * 28 + (searching ? 36 : 190))}
      preferBelow withinDialog={withinDialog} disabled={busy} triggerStyle={styles.iconButton}
      trigger={<><ComposerIcon name="filter" size={15} />{changes > 0 && <Text style={styles.badge}>{changes}</Text>}</>}>
      {(close) => <ResumeMenu>
        <ScrollView style={styles.menuScroll} keyboardShouldPersistTaps="handled">
          <View style={styles.menuHeader}>
            <Text style={styles.menuHeading}>Agent</Text>
            <Pressable accessibilityRole="menuitem" accessibilityState={{ disabled: all }} disabled={all} onPress={() => selectAll(true)}>
              <Text style={[styles.bulk, all && styles.disabled]}>全选</Text>
            </Pressable>
            <Pressable accessibilityRole="menuitem" accessibilityState={{ disabled: !any }} disabled={!any} onPress={() => selectAll(false)}>
              <Text style={[styles.bulk, !any && styles.disabled]}>清空</Text>
            </Pressable>
          </View>
          {providers.map(({ id, name }) => <ResumeMenuRow key={id} label={name} checked={selected.has(id)} onPress={() => selectAgent(id)}>
            <ProviderIcon id={id} label={name} size={14} />
          </ResumeMenuRow>)}
          {!searching && <View style={styles.menuSection}>
            <Text style={styles.sectionHeading}>分组</Text>
            {groups.map(({ id, label }) => <ResumeMenuRow key={id} label={label} checked={id === group} radio
              onPress={() => { setGroup(id); close(); }} />)}
          </View>}
          {!searching && <View style={styles.menuSection}>
            <ComposerPopover label={`历史记录数量：${historyDepthLabel(depth)}`} width={240} height={183}
              submenu withinDialog={withinDialog} triggerStyle={styles.menuRow}
              trigger={<><Text style={styles.menuText}>历史记录数量：{historyDepthLabel(depth)}</Text>
                <View style={styles.submenuChevron}><ComposerIcon name="chevron" size={13} /></View></>}>
              {(closeDepth) => <ResumeMenu focusSelected onBack={closeDepth}>
                <Text style={styles.depthHint}>加载更多记录可能会延长扫描时间，尤其是在远程主机上。无限制会扫描全部可用历史。</Text>
                {historyDepthOptions.map(([option, note]) => <ResumeMenuRow key={option} label={historyDepthLabel(option)}
                  note={note} checked={option === depth} radio onPress={() => { setDepth(option); close(); }} />)}
              </ResumeMenu>}
            </ComposerPopover>
          </View>}
          {changes > 0 && <View style={styles.menuSection}>
            <ResumeMenuRow label="重置视图" onPress={() => { reset(); close(); }} />
          </View>}
        </ScrollView>
      </ResumeMenu>}
    </ComposerPopover>
    <Pressable accessibilityRole="button" accessibilityLabel="刷新会话历史" aria-busy={refreshing}
      disabled={!canRefresh || busy || refreshing} onPress={refresh} style={({ pressed }) => [styles.iconButton, pressed && styles.selected]}>
      {refreshing ? <ActivityIndicator size={13} color={palette.accent} /> : <ComposerIcon name="refresh" size={15} />}
    </Pressable>
  </>;
}

export function ResumeScopeBar({ scope, select, disabled, browsing }: { scope: HistoryScope; select(scope: HistoryScope): void; disabled: boolean; browsing: boolean }) {
  return <View accessibilityLabel="会话历史范围" style={styles.scopeBar}>
    {(browsing ? browserScopes : scopes).map(({ id, label }) => <Pressable key={id} accessibilityRole="button" accessibilityState={{ selected: scope === id }}
      disabled={disabled} onPress={() => select(id)} style={[styles.scopeOption, scope === id && styles.scopeSelected]}>
      <Text style={[styles.scopeLabel, scope === id && styles.scopeLabelSelected]}>{label}</Text>
    </Pressable>)}
  </View>;
}

export function ResumeSearchField({ inputRef, query, onChange, onKeyPress, autoFocus = true }: {
  inputRef: RefObject<TextInput | null>; query: string; onChange(value: string): void; onKeyPress: TextInputProps["onKeyPress"];
  autoFocus?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  return <View style={[styles.search, focused && styles.searchFocused]}>
    <ComposerIcon name="search" size={14} />
    <TextInput ref={inputRef} accessibilityLabel="搜索会话" placeholder="搜索会话" placeholderTextColor={palette.muted}
      value={query} autoFocus={autoFocus && Platform.OS === "web"} selectTextOnFocus={Platform.OS === "web"} autoCapitalize="none" spellCheck={false}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      onChangeText={onChange} onKeyPress={onKeyPress} style={styles.searchInput} />
    {!!query && <Pressable accessibilityRole="button" accessibilityLabel="清空搜索" style={styles.iconButton}
      onPress={() => { onChange(""); inputRef.current?.focus(); }}>
      <ComposerIcon name="close" size={13} />
    </Pressable>}
  </View>;
}

export function ResumeScanStatus({ scanning, failed, finishedAt, agents }: {
  scanning: boolean; failed: boolean; finishedAt?: number;
  agents: readonly { id: string; name: string; progress?: ResumeScanProgress }[];
}) {
  const [expanded, setExpanded] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!finishedAt || scanning) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [finishedAt, scanning]);
  const minutesAgo = finishedAt ? Math.max(0, Math.floor((now - finishedAt) / 60_000)) : 0;
  const label = scanning ? "正在扫描会话历史" : failed ? "会话历史刷新遇到错误" : "历史记录已刷新";
  return <View style={styles.scan}>
    <Pressable accessibilityRole="button" accessibilityLabel={label} aria-expanded={expanded} aria-busy={scanning}
      onPress={() => setExpanded((current) => !current)} style={({ pressed }) => [styles.scanLine, pressed && styles.selected]}>
      {scanning ? <ActivityIndicator size={12} color={palette.muted} /> :
        <ComposerIcon name={failed ? "question" : "check"} size={13} />}
      <Text style={[styles.scanText, styles.scanLabel]} accessibilityLiveRegion="polite">{label}</Text>
      {!!finishedAt && !scanning && <Text style={styles.scanText}>{minutesAgo === 0 ? "刚刚" : minutesAgo < 60
        ? `${minutesAgo} 分钟前` : new Date(finishedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</Text>}
      <View style={expanded && styles.flipped}><ComposerIcon name="chevron" size={13} /></View>
    </Pressable>
    {expanded && <ScrollView style={styles.scanList} keyboardShouldPersistTaps="handled">
      {agents.map(({ id, name, progress }) => <View key={id} style={styles.scanAgent}>
        <View style={styles.scanLine}>
          <ProviderIcon id={id} label={name} size={14} />
          <Text style={[styles.menuText, styles.scanLabel]}>{name}</Text>
          <Text style={styles.scanText}>{progress
            ? `${progress.checked} / ${progress.total} 个工作区${progress.failed ? ` · ${progress.failed} 个失败` : ""}`
            : scanning ? "等待扫描" : "无扫描结果"}</Text>
          {!!progress?.total && progress.checked === progress.total && !progress.failed &&
            <ComposerIcon name="check" size={12} color={palette.accent} />}
        </View>
        {!!progress?.total && <View accessibilityRole="progressbar" accessibilityLabel={`${name} 扫描进度`}
          aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.checked} style={styles.scanTrack}>
          <View style={[styles.scanFill, { width: `${100 * progress.checked / progress.total}%` }]} />
        </View>}
      </View>)}
    </ScrollView>}
  </View>;
}

const styles = StyleSheet.create({
  host: { gap: 3, minHeight: 26, maxWidth: 109, flexShrink: 1, paddingHorizontal: 4 },
  hostText: { flexShrink: 1, fontSize: 11, color: palette.muted },
  hostMenu: { maxHeight: 318, flexGrow: 0, flexShrink: 1 },
  iconButton: { width: 26, minHeight: 26, alignItems: "center", justifyContent: "center", borderRadius: 5 },
  selected: { backgroundColor: palette.accentSoft },
  badge: { position: "absolute", top: -2, right: -2, minWidth: 13, paddingHorizontal: 2, borderRadius: 7,
    backgroundColor: palette.accent, color: palette.paper, fontSize: 9, lineHeight: 13, textAlign: "center" },
  menu: { padding: 4, minHeight: 0, flexShrink: 1 },
  menuScroll: { maxHeight: 390, flexGrow: 0, flexShrink: 1 },
  menuHeader: { flexDirection: "row", alignItems: "center", gap: 11, paddingHorizontal: 7, paddingVertical: 5 },
  menuHeading: { flex: 1, fontSize: 11, fontWeight: "600", color: palette.muted },
  bulk: { fontSize: 11, color: palette.accent, paddingVertical: 3 },
  disabled: { opacity: 0.4 },
  menuRow: { minHeight: 29, borderRadius: 5, flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 7 },
  check: { width: 14, alignItems: "center" },
  menuText: { flex: 1, fontSize: 12, color: palette.ink },
  menuSection: { borderTopWidth: 1, borderTopColor: palette.edge, marginTop: 3, paddingTop: 3 },
  sectionHeading: { paddingHorizontal: 7, paddingTop: 3, paddingBottom: 2, fontSize: 11, fontWeight: "600", color: palette.muted },
  note: { fontSize: 11, color: palette.muted },
  depthHint: { color: palette.muted, fontSize: 11, lineHeight: 15, paddingHorizontal: 7, paddingVertical: 5,
    borderBottomWidth: 1, borderBottomColor: palette.edge },
  submenuChevron: { transform: [{ rotate: "-90deg" }] },
  scopeBar: { flexDirection: "row", backgroundColor: palette.canvas, borderRadius: 6, borderWidth: 1, borderColor: palette.edge },
  scopeOption: { flex: 1, height: 29, alignItems: "center", justifyContent: "center", borderRadius: 5, borderWidth: 1, borderColor: "transparent" },
  scopeSelected: { backgroundColor: palette.accentSoft, borderColor: "#c8c5ff" },
  scopeLabel: { fontSize: 12, color: palette.ink },
  scopeLabelSelected: { color: palette.accent, fontWeight: "600" },
  search: { height: 34, flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 6,
    borderWidth: 1, borderColor: palette.edge, backgroundColor: palette.canvas, paddingHorizontal: 7 },
  searchFocused: { borderColor: palette.accent },
  searchInput: { flex: 1, minWidth: 0, paddingVertical: 5, fontSize: 13, color: palette.ink,
    ...(Platform.OS === "web" && { outlineWidth: 0 }) },
  scan: { borderTopWidth: 1, borderColor: palette.edge },
  scanLine: { minHeight: 28, flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 8 },
  scanText: { fontSize: 11, color: palette.muted },
  scanLabel: { flex: 1, minWidth: 0 },
  scanList: { maxHeight: 119, flexGrow: 0, backgroundColor: palette.canvas, borderRadius: 5 },
  scanAgent: { paddingBottom: 5 },
  scanTrack: { height: 3, marginLeft: 29, marginRight: 8, borderRadius: 2, backgroundColor: palette.edge, overflow: "hidden" },
  scanFill: { height: 3, backgroundColor: palette.accent },
  flipped: { transform: [{ rotate: "180deg" }] },
});
