import { useEffect, useRef, useState, type ReactNode } from "react";
import { Linking, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View, useWindowDimensions } from "react-native";
import type { ProviderApproval, ProviderConfig, ProviderInfo } from "@agentboard2/protocol";
import { desktopBridge } from "./connectionStorage";
import { Button, ErrorText, palette } from "./ui";
import type { Machine, useFleet } from "./useFleet";

export type SettingsClient = ReturnType<ReturnType<typeof useFleet>["clientFor"]>;
type Option = { id: string; label: string };

export function SettingMenu({ label, value, options, onSelect, disabled, align = "end", icon = false }: {
  label: string; value: string; options: Option[]; onSelect(id: string): void;
  disabled?: boolean; align?: "start" | "end"; icon?: boolean;
}) {
  const trigger = useRef<View>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number; w: number; h: number }>();
  const { width, height } = useWindowDimensions();
  const menuWidth = Math.min(icon ? 172 : 232, width - 24);
  const menuHeight = Math.min(360, options.length * 36 + 12);
  return <>
    <View ref={trigger} collapsable={false}>
      <Button kind={icon ? "ghost" : "secondary"} disabled={disabled} label={label} onPress={() =>
        trigger.current?.measureInWindow((x, y, w, h) => setAnchor({ x, y, w, h }))}>
        {value}{!icon && "  ▾"}
      </Button>
    </View>
    {anchor && <Modal transparent animationType="none" onRequestClose={() => setAnchor(undefined)}>
      <View style={{ flex: 1 }}>
        <Pressable accessibilityLabel="关闭菜单" onPress={() => setAnchor(undefined)} style={StyleSheet.absoluteFill} />
        <View accessibilityRole="menu" style={[ui.menu, {
          left: Math.max(12, Math.min(width - menuWidth - 12, anchor.x + (align === "end" ? anchor.w - menuWidth : 0))),
          top: anchor.y + anchor.h + menuHeight + 12 < height ? anchor.y + anchor.h + 4 : Math.max(12, anchor.y - menuHeight - 4),
          width: menuWidth,
        }]}>
          <ScrollView style={{ maxHeight: menuHeight - 10 }}>{options.map((option) => <Pressable accessibilityRole="menuitem" key={option.id}
            onPress={() => { setAnchor(undefined); onSelect(option.id); }} style={({ pressed }) => [ui.option, pressed && ui.selected]}>
            <Text style={ui.label}>{option.label}</Text>
          </Pressable>)}</ScrollView>
        </View>
      </View>
    </Modal>}
  </>;
}

export function SettingsGroup({ title, description, action, children }: {
  title: ReactNode; description?: string; action?: ReactNode; children: ReactNode;
}) {
  return <View style={ui.group}>
    <View style={ui.groupHeader}>
      <View style={{ flex: 1 }}>
        <Text accessibilityRole="header" style={ui.title}>{title}</Text>
        {description && <Text style={ui.hint}>{description}</Text>}
      </View>
      {action}
    </View>
    {children}
  </View>;
}

const permissionItems: Array<{ id: ProviderApproval; label: string }> = [
  { id: "manual", label: "询问我" }, { id: "automatic", label: "代我审批" },
  { id: "full-access", label: "完全访问" }, { id: "own", label: "各 Agent 自己的设置" },
];
const surfaces = [{ id: "chat", label: "Chat" }, { id: "cli", label: "CLI" }] as const;
const labelFor = (items: Option[], value: string) => items.find(({ id }) => id === value)?.label ?? value;
const providerOptions = [...permissionItems, { id: "inherit", label: "使用全局设置" }];

function SurfaceTiles({ value, disabled, onSelect }: {
  value: "chat" | "cli"; disabled: boolean; onSelect(surface: "chat" | "cli"): void;
}) {
  const { width } = useWindowDimensions();
  return <View accessibilityRole="radiogroup" accessibilityLabel="默认打开方式"
    style={[ui.tiles, width < 850 && { flexDirection: "column" }]}>
    {surfaces.map(({ id }) => {
      const selected = value === id;
      const chat = id === "chat";
      const title = chat ? "Chat" : "终端";
      return <Pressable key={id} accessibilityRole="radio" accessibilityLabel={title}
        accessibilityState={{ checked: selected, disabled }} disabled={disabled}
        onPress={() => onSelect(id)} style={[ui.tile, selected && ui.tileSelected]}>
        <View accessible={false} importantForAccessibility="no-hide-descendants" style={ui.preview}>
          <View style={[ui.previewWindow, !chat && { backgroundColor: palette.dark }]}>
            <Text style={ui.previewTab}>Codex  ×   ＋</Text>
            <View style={ui.previewBody}>
              {chat ? <>
                <Text style={ui.previewBubble}>这个项目如何运行？</Text>
                <Text style={ui.previewText}>读取 README.md</Text>
                <Text style={ui.previewText}>先安装依赖，再运行开发命令。</Text>
              </> : <>
                <Text style={ui.previewTerminal}>$ codex</Text>
                <Text style={ui.previewTerminal}>› 这个项目如何运行？</Text>
                <Text style={ui.previewTerminal}>  Read README.md</Text>
              </>}
            </View>
            <Text style={[ui.previewInput, !chat && { color: palette.onDark, borderColor: palette.dark2 }]}>
              {chat ? "输入消息                                        ↑" : "›  输入指令"}
            </Text>
          </View>
        </View>
        <Text style={ui.label}>{selected ? "◉  " : "○  "}{title}</Text>
        <Text style={ui.hint}>{chat ? "支持富文本、可视化和图片。" : "使用每个 Agent 自己的 CLI。"}</Text>
      </Pressable>;
    })}
  </View>;
}

export function openProviderLink(url: string) {
  return desktopBridge ? desktopBridge.openExternal(url) : Linking.openURL(url);
}

export function ProviderCatalog({ machine, client }: { machine: Machine; client(): SettingsClient }) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const access = useRef(client);
  access.current = client;
  const online = machine.status === "online";
  const snapshot = machine.snapshot;
  const supported = snapshot?.capabilities?.providerSettings === true;
  const enabled = online && supported;
  const providers = snapshot?.providers ?? [];
  const installed = providers.filter((item) => item.detection?.installed);
  const available = providers.filter((item) => !item.detection?.installed);
  const pending = !providers.some((item) => item.detection);
  const defaults = snapshot?.providerDefaults;
  const selected = snapshot?.defaultProvider ?? providers.find((item) => item.default)?.id ?? "auto";
  const defaultOptions = [
    { id: "auto", label: "自动" }, { id: "blank-terminal", label: "空白终端" },
    ...providers.filter((item) => (item.enabled && item.detection?.installed) || item.id === selected)
      .map(({ id, name }) => ({ id, label: name })),
  ];
  const detection = useRef(0);
  const refresh = async () => {
    if (!enabled) return;
    const request = ++detection.current;
    setWorking(true);
    setError(undefined);
    try { await access.current().call("provider.detect", {}); }
    catch (err) {
      if (detection.current === request) setError(err instanceof Error ? err.message : String(err));
    } finally { if (detection.current === request) setWorking(false); }
  };
  useEffect(() => {
    setWorking(false);
    setError(undefined);
    if (enabled) void refresh();
    return () => { detection.current++; };
  }, [enabled]);

  const report = (err: unknown) => setError(err instanceof Error ? err.message : String(err));
  const refreshButton = <Button kind="ghost" label="刷新已安装 Agent" disabled={!enabled || working}
    onPress={() => void refresh()}>{working ? "刷新中…" : "⟳ 刷新"}</Button>;
  const groupHeader = (title: string, count: string, action?: ReactNode) => <View style={ui.inventoryHeader}>
    <Text accessibilityRole="header" style={ui.title}>{title}</Text>
    <Text style={ui.badge}>{count}</Text>
    <View style={{ flex: 1 }} />
    {action}
  </View>;
  const rows = (items: ProviderInfo[]) => items.map((item) => <ProviderRow key={item.id} item={item}
    enabled={enabled} expanded={expanded[item.id] ?? false}
    toggle={() => setExpanded((previous) => ({ ...previous, [item.id]: !previous[item.id] }))}
    client={client} onRefresh={refresh} historyHome={defaults?.codexHistoryHome ?? ""} />);

  return <View style={ui.page}>
    {!online && <ErrorText error={machine.error ?? "正在连接 Agent 主机…"} />}
    {online && !supported && <ErrorText error="这台机器的 daemon 版本过旧。更新并重启 daemon 后会自动重新连接。" />}
    <SettingsGroup title="默认打开方式" description="选择在此机器上打开新 Agent 的方式。">
      <SurfaceTiles value={defaults?.surface ?? "chat"} disabled={!enabled}
        onSelect={(surface) => void client().call("provider.defaults", { surface }).catch(report)} />
    </SettingsGroup>
    <SettingsGroup title="新 Agent" description="所选主机上新 Agent 的默认设置。">
      <View style={ui.groupRow}>
        <Text style={ui.label}>默认 Agent</Text>
        <SettingMenu label="默认 Agent" value={labelFor(defaultOptions, selected)} disabled={!enabled}
          options={defaultOptions} onSelect={(id) => void client().call("provider.default", {
            providerId: id === "auto" ? undefined : id,
          }).catch(report)} />
      </View>
      <View style={ui.groupRow}>
        <View style={{ gap: 5 }}>
          <View style={ui.subtitle}>
            <Text style={ui.label}>权限</Text>
            <SettingMenu align="start" label="默认权限" value={defaults?.approval ? labelFor(permissionItems, defaults.approval) : "默认"}
              options={permissionItems} disabled={!enabled}
              onSelect={(approval) => void client().call("provider.defaults", { approval: approval as ProviderApproval }).catch(report)} />
          </View>
          <Text style={ui.hint}>设置所有 Agent 可在无需询问时执行的操作。下方可以单独设置某个 Agent。</Text>
        </View>
      </View>
      {defaults?.approval === "automatic" && <View style={ui.groupRow}>
        <Text style={ui.hint}>不支持代我审批的 Agent</Text>
        <SettingMenu label="其他 Agent 的权限" value={labelFor(permissionItems, defaults.fallbackApproval ?? "own")}
          options={permissionItems.filter(({ id }) => id === "full-access" || id === "own")} disabled={!enabled}
          onSelect={(value) => void client().call("provider.defaults", { fallbackApproval: value as "own" | "full-access" }).catch(report)} />
      </View>}
    </SettingsGroup>
    <View style={ui.inventory}>
      {[
        installed.length > 0 ? <View key="installed">{groupHeader("已安装", `${installed.length} 个已检测`, refreshButton)}</View> : null,
        ...rows(installed),
        available.length > 0 ? <View key="available">{groupHeader("可安装", `${available.length} 个 Agent`)}</View> : null,
        ...rows(available),
      ]}
      {!installed.length && !pending && !working && !error && <View style={ui.notice}>
        <Text style={ui.hint}>未检测到已安装的 Agent。</Text>{refreshButton}
      </View>}
      {pending && enabled && !error && <View style={ui.notice}>
        <Text style={ui.hint}>正在检测已安装的 Agent…</Text>{refreshButton}
      </View>}
    </View>
    {error && <View style={ui.notice}><ErrorText error={error} /><Button onPress={() => void refresh()}>重试</Button></View>}
  </View>;
}

function Segments({ label, value, disabled, onSelect }: {
  label: string; value: string; disabled?: boolean; onSelect(value: "chat" | "cli"): void;
}) {
  return <View style={ui.segments}>{surfaces.map(({ id, label: title }) => <Pressable key={id}
    accessibilityRole="button" accessibilityLabel={`${label} ${title}`} accessibilityState={{ selected: value === id }}
    disabled={disabled} onPress={() => onSelect(id)} style={[ui.segment, value === id && ui.selected]}>
    <Text style={[ui.label, value === id && { color: palette.accent }]}>{title}</Text>
  </Pressable>)}</View>;
}

function ProviderRow({ item, enabled, expanded, toggle, client, onRefresh, historyHome }: {
  item: ProviderInfo; enabled: boolean; expanded: boolean; toggle(): void;
  client(): SettingsClient; onRefresh(): Promise<void>; historyHome: string;
}) {
  const [error, setError] = useState<string>();
  const installed = item.detection?.installed === true;
  const label = item.name;
  const info = [item.command, ...(item.launchArgs ?? []), ...item.envKeys].join(" ");
  const permissions = providerOptions.filter(({ id }) => id !== "automatic" || item.automaticApproval);
  if (item.acceptEditsApproval) permissions.splice(2, 0, { id: "accept-edits", label: "接受编辑" });
  const update = (config: ProviderConfig) => {
    setError(undefined);
    void client().call("provider.set", { providerId: item.id, config }).catch((err) => setError(String(err)));
  };
  return <View style={ui.providerRow}>
    <View style={ui.providerHeader}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
        onPress={toggle} style={ui.providerIdentity}>
        <Text style={ui.agentIcon}>{label.slice(0, 1)}</Text>
        <View style={{ flex: 1 }}>
          <Text style={ui.label}>{label}</Text>
          <Text numberOfLines={1} style={ui.command}>{info}</Text>
        </View>
      </Pressable>
      <View style={ui.rowActions}>
        {installed && item.terminal && item.detection?.chat && <Segments label={label}
          value={item.surface ?? "chat"} disabled={!enabled || !item.enabled} onSelect={(surface) => update({ surface })} />}
        <Switch accessibilityLabel={`${label} 可用性`} value={item.enabled} disabled={!enabled}
          thumbColor={palette.paper} trackColor={{ true: palette.accent, false: palette.edge }}
          onValueChange={(value) => update({ enabled: value })} />
        {item.installUrl && <SettingMenu label={`${label} 操作`} value="···" icon
          options={[{ id: "site", label: installed ? "文档 ↗" : "安装 ↗" }]}
          onSelect={() => void openProviderLink(item.installUrl!).catch((err) => setError(String(err)))} />}
        <Button kind="ghost" label={`${expanded ? "隐藏" : "显示"} ${label} 详情`} onPress={toggle}>{expanded ? "⌄" : "›"}</Button>
      </View>
    </View>
    {expanded && <View style={ui.details}>
      <View style={ui.subtitle}>
        <Text style={ui.hint}>权限</Text>
        <SettingMenu align="start" label={`${label} 权限`} value={labelFor(providerOptions, item.approvalOverride ?? "inherit")}
          options={permissions} disabled={!enabled} onSelect={(approval) => update({
            approval: approval === "inherit" ? null : approval as ProviderApproval,
          })} />
      </View>
      <InlineField label="命令" value={item.defaultCommand === item.command ? "" : item.command}
        placeholder={item.defaultCommand ?? item.command} disabled={!enabled} onSave={async (command) => {
          await client().call("provider.set", { providerId: item.id, config: { command: command.trim() || null } });
          void onRefresh();
        }} />
      {installed ? <>
        <InlineField label="CLI 参数" value={(item.launchArgs ?? []).map(formatArgument).join(" ")} disabled={!enabled}
          placeholder="默认 CLI 参数" onSave={async (value) => {
            await client().call("provider.set", { providerId: item.id, config: { launchArgs: parseArguments(value) } });
          }} />
        {item.detection?.chat && <InlineField label="Chat 启动参数" disabled={!enabled}
          value={JSON.stringify(item.args) === JSON.stringify(item.defaultArgs) ? "" : item.args.map(formatArgument).join(" ")}
          placeholder={item.defaultArgs?.map(formatArgument).join(" ")} onSave={async (value) => {
            await client().call("provider.set", { providerId: item.id, config: { args: value.trim() ? parseArguments(value) : null } });
            void onRefresh();
          }} />}
        <EnvironmentSettings item={item} client={client} disabled={!enabled} />
        {item.id === "codex" && <InlineField label="导入 Codex 会话的目录" value={historyHome}
          disabled={!enabled} placeholder="~/.codex" onSave={async (value) => {
            await client().call("provider.defaults", { codexHistoryHome: value.trim() || null });
          }} />}
        <Text style={ui.hint}>可以覆盖此 Agent 的可执行文件路径、默认参数和环境变量。</Text>
      </> : <Text style={ui.hint}>如果 {label} 安装在 PATH 之外，请填写该主机上可执行文件的完整路径。</Text>}
    </View>}
    <ErrorText error={error} />
  </View>;
}

function formatArgument(value: string) {
  return !value || /[\s"']/u.test(value) ? JSON.stringify(value) : value;
}

function parseArguments(input: string): string[] {
  const result: string[] = [];
  let value = "";
  let quote: string | undefined;
  let started = false;
  for (let i = 0; i < input.length; i++) {
    const char = input[i]!;
    const next = input[i + 1];
    if (char === "\\" && quote === '"' && (next === '"' || next === "\\")) {
      value += next; i++; started = true;
    } else if (char === quote) quote = undefined;
    else if (!quote && (char === '"' || char === "'")) { quote = char; started = true; }
    else if (!quote && /\s/u.test(char)) {
      if (started) result.push(value);
      value = ""; started = false;
    } else { value += char; started = true; }
  }
  if (quote) throw new Error("参数中的引号没有闭合");
  if (started) result.push(value);
  return result;
}

export function InlineField({ label, value, placeholder, disabled, secret, onSave, onRemove }: {
  label: string; value: string; placeholder?: string; disabled?: boolean; secret?: boolean;
  onSave(value: string): Promise<void>; onRemove?: () => Promise<unknown>;
}) {
  const [draft, setDraft] = useState(value);
  const [hasDraft, setHasDraft] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try { await work(); setHasDraft(false); setDraft(""); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  }
  const shown = hasDraft ? draft : value;
  const changed = secret ? hasDraft : shown !== value;
  return <View style={ui.field}>
    <Text style={ui.hint}>{label}</Text>
    <View style={ui.editLine}>
      <TextInput accessibilityLabel={label} autoCapitalize="none" autoCorrect={false} secureTextEntry={secret}
        style={ui.input} value={shown} placeholder={placeholder} placeholderTextColor={palette.muted}
        editable={!busy && !disabled} onChangeText={(text) => { setDraft(text); setHasDraft(true); }}
        onSubmitEditing={() => { if (!disabled && !busy && changed) void run(() => onSave(shown)); }} />
      <Button disabled={disabled || busy || !changed} onPress={() => void run(() => onSave(shown))}>保存</Button>
      {onRemove && <Button kind="ghost" disabled={disabled || busy} onPress={() => void run(onRemove)}>移除</Button>}
    </View>
    <ErrorText error={error} />
  </View>;
}

function EnvironmentSettings({ item, client, disabled }: { item: ProviderInfo; client(): SettingsClient; disabled: boolean }) {
  const [name, setName] = useState("");
  const key = name.trim();
  const write = (name: string, value?: string) => client().call("provider.environment", { providerId: item.id, name, value });
  return <View style={ui.field}>
    <Text style={ui.label}>环境变量</Text>
    {item.envKeys.map((key) => <InlineField key={key} label={key} value="" disabled={disabled} secret
      placeholder="已保存 · 输入以替换" onSave={async (value) => { await write(key, value); }} onRemove={() => write(key)} />)}
    <TextInput accessibilityLabel="新环境变量名称" autoCapitalize="characters" value={name} onChangeText={setName}
      editable={!disabled} style={ui.input} placeholder="新环境变量名称" placeholderTextColor={palette.muted} />
    {key && !item.envKeys.includes(key) && <InlineField key={key} label={key} value="" disabled={disabled} secret
      placeholder="值" onSave={async (value) => { await write(key, value); setName(""); }} />}
  </View>;
}

export const ui = StyleSheet.create({
  page: { gap: 20, paddingBottom: 18 },
  group: { borderWidth: 1, borderColor: palette.edge, borderRadius: 9, backgroundColor: palette.paper },
  groupHeader: { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingVertical: 10, gap: 8 },
  groupRow: { borderTopWidth: 1, borderColor: palette.edge, flexDirection: "row", alignItems: "center",
    justifyContent: "space-between", gap: 8, flexWrap: "wrap", paddingHorizontal: 12, paddingVertical: 7 },
  title: { color: palette.ink, fontSize: 14, fontWeight: "700" },
  label: { color: palette.ink, fontSize: 13, fontWeight: "600" },
  hint: { color: palette.secondary, fontSize: 12, lineHeight: 17 },
  tiles: { flexDirection: "row", gap: 14, paddingHorizontal: 12, paddingBottom: 12 },
  tile: { flex: 1, gap: 6, padding: 9, borderRadius: 10, borderWidth: 1, borderColor: palette.edge },
  tileSelected: { borderColor: palette.accent },
  preview: { height: 160, padding: 8, backgroundColor: palette.canvas, borderRadius: 7 },
  previewWindow: { flex: 1, borderWidth: 1, borderColor: palette.edge, backgroundColor: palette.paper, borderRadius: 6, overflow: "hidden" },
  previewTab: { padding: 5, color: palette.ink, backgroundColor: palette.accentSoft, fontSize: 10 },
  previewBody: { gap: 5, flex: 1, justifyContent: "center", paddingHorizontal: 8, paddingVertical: 5 },
  previewText: { color: palette.secondary, fontSize: 10 },
  previewBubble: { alignSelf: "flex-end", color: palette.ink, fontSize: 10, backgroundColor: palette.accentSoft, borderRadius: 6, padding: 5 },
  previewTerminal: { color: palette.onDark, fontSize: 10, fontFamily: desktopBridge ? "Consolas" : "monospace" },
  previewInput: { margin: 5, borderRadius: 5, borderWidth: 1, borderColor: palette.edge, color: palette.muted, fontSize: 10, padding: 5 },
  subtitle: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  inventory: { gap: 0 },
  inventoryHeader: { flexDirection: "row", alignItems: "center", gap: 8, padding: 9, marginTop: 8, backgroundColor: palette.canvas },
  badge: { color: palette.accent, backgroundColor: palette.accentSoft, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 12, fontSize: 11 },
  providerRow: { borderBottomWidth: 1, borderColor: palette.edge, paddingVertical: 4 },
  providerHeader: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4, minHeight: 48 },
  providerIdentity: { flexDirection: "row", alignItems: "center", flex: 1, gap: 9, minWidth: 125, padding: 5 },
  agentIcon: { width: 26, height: 26, textAlign: "center", lineHeight: 24, borderRadius: 5, borderWidth: 1,
    borderColor: palette.edge, backgroundColor: palette.canvas, color: palette.accent, fontWeight: "800", fontSize: 12 },
  command: { color: palette.muted, fontSize: 11, marginTop: 3, fontFamily: desktopBridge ? "Consolas" : "monospace" },
  rowActions: { marginLeft: "auto", flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4 },
  segments: { flexDirection: "row", padding: 2, borderRadius: 7, borderWidth: 1, borderColor: palette.edge, backgroundColor: palette.canvas },
  segment: { paddingHorizontal: 7, paddingVertical: 5, borderRadius: 5 },
  selected: { backgroundColor: palette.accentSoft },
  details: { gap: 8, paddingTop: 5, paddingBottom: 9, paddingLeft: 39, paddingRight: 9 },
  notice: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap",
    borderWidth: 1, borderStyle: "dashed", borderColor: palette.edge, borderRadius: 7, padding: 9 },
  field: { gap: 3 },
  editLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  input: { minHeight: 33, color: palette.ink, flex: 1, minWidth: 90, paddingHorizontal: 8,
    backgroundColor: palette.paper, borderColor: palette.edge, borderWidth: 1, borderRadius: 6 },
  menu: { position: "absolute", backgroundColor: palette.paper, borderColor: palette.edge, borderWidth: 1,
    borderRadius: 8, padding: 5, boxShadow: "0px 4px 18px #191c3126" },
  option: { minHeight: 36, paddingHorizontal: 8, justifyContent: "center", borderRadius: 5 },
});
