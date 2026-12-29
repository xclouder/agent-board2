import { useEffect, useRef, useState, type ReactNode } from "react";
import { Linking, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View, useWindowDimensions } from "react-native";
import type { ProviderApproval, ProviderConfig, ProviderInfo, Results } from "@agentboard2/protocol";
import { desktopBridge } from "./connectionStorage";
import { invalidateProviderModels, loadProviderModels } from "./providerModelsCache";
import { Button, ErrorText, palette } from "./ui";
import type { Machine, useFleet } from "./useFleet";

export type SettingsClient = ReturnType<ReturnType<typeof useFleet>["clientFor"]>;
type Option = { id: string; label: string; detail?: string };

export function SettingMenu({ label, value, options, onSelect, disabled, align = "end", icon = false, search }: {
  label: string; value: string; options: Option[]; onSelect(id: string): void;
  disabled?: boolean; align?: "start" | "end"; icon?: boolean;
  search?: { label: string; placeholder: string; empty: string };
}) {
  const trigger = useRef<View>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number; w: number; h: number }>();
  const [keyword, setKeyword] = useState("");
  const query = search && keyword.trim().toLowerCase();
  const matches = query ? options.filter(o => o.id && (
    o.label.toLowerCase().includes(query) || o.detail?.toLowerCase().includes(query)
  )) : options;
  function close() {
    setAnchor(undefined);
    setKeyword("");
  }
  function select(option: Option) {
    close();
    onSelect(option.id);
  }
  const { width, height } = useWindowDimensions();
  const menuWidth = Math.min(search ? 360 : icon ? 172 : 232, width - 24);
  const searchHeight = search ? 44 : 0;
  const below = anchor ? height - anchor.y - anchor.h - 16 : 0;
  const above = anchor ? anchor.y - 16 : 0;
  const desiredHeight = Math.min(360, options.length * (search ? 52 : 36) + searchHeight + 12);
  const openBelow = search ? below >= Math.min(200, desiredHeight) || below >= above : below + 4 > desiredHeight;
  const menuHeight = search ? Math.min(desiredHeight, Math.max(120, openBelow ? below : above)) : desiredHeight;
  return <>
    <View ref={trigger} collapsable={false}>
      <Button kind={icon ? "ghost" : "secondary"} disabled={disabled} label={label} onPress={() =>
        trigger.current?.measureInWindow((x, y, w, h) => setAnchor({ x, y, w, h }))}>
        {value}{!icon && "  ▾"}
      </Button>
    </View>
    {anchor && <Modal transparent animationType="none" onRequestClose={close}>
      <View style={{ flex: 1 }}>
        <Pressable accessibilityLabel="关闭菜单" onPress={close} style={StyleSheet.absoluteFill} />
        <View accessibilityRole="menu" style={[ui.menu, {
          left: Math.max(12, Math.min(width - menuWidth - 12, anchor.x + (align === "end" ? anchor.w - menuWidth : 0))),
          top: openBelow ? anchor.y + anchor.h + 4 : Math.max(12, anchor.y - menuHeight - 4),
          height: search && !openBelow ? menuHeight : undefined,
          width: menuWidth,
        }]}>
          {search && <TextInput autoFocus autoCapitalize="none" autoCorrect={false} accessibilityLabel={search.label}
            placeholder={search.placeholder} placeholderTextColor={palette.muted} value={keyword} onChangeText={setKeyword}
            submitBehavior="submit" onSubmitEditing={() => { if (query && matches.length === 1) select(matches[0]); }}
            style={ui.menuSearch} />}
          <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: menuHeight - searchHeight - 12 }}>
            {matches.map(option => <Pressable accessibilityRole="menuitem" key={option.id}
              onPress={() => select(option)}
              style={({ pressed }) => [ui.option, search && option.detail && ui.detailedOption, pressed && ui.selected]}>
              <Text style={ui.label} numberOfLines={search ? 1 : undefined}>{option.label}</Text>
              {search && option.detail && <Text style={ui.hint} numberOfLines={1} ellipsizeMode="middle">{option.detail}</Text>}
            </Pressable>)}
            {search && !matches.length && <View style={ui.option}><Text style={ui.hint}>{search.empty}</Text></View>}
          </ScrollView>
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
const labelFor = (items: Option[], value: string) => items.find(({ id }) => id === value)?.label ?? value;
const providerOptions = [...permissionItems, { id: "inherit", label: "使用全局设置" }];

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
  const savedDefault = snapshot?.defaultProvider ?? providers.find((item) => item.default)?.id;
  const selected = savedDefault && savedDefault !== "blank-terminal" ? savedDefault : "auto";
  const defaultOptions = [
    { id: "auto", label: "自动" },
    ...providers.filter((item) => (item.enabled && item.detection?.chat) || item.id === selected)
      .map(({ id, name }) => ({ id, label: name })),
  ];
  const detection = useRef(0);
  const refresh = async () => {
    if (!enabled) return;
    const request = ++detection.current;
    setWorking(true);
    setError(undefined);
    try {
      const targetClient = access.current();
      await targetClient.call("provider.detect", {});
      invalidateProviderModels(targetClient);
    }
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
    client={client} onRefresh={refresh} historyHome={defaults?.codexHistoryHome ?? ""}
    canDetectModels={snapshot?.capabilities?.providerModels === true} />);

  return <View style={ui.page}>
    {!online && <ErrorText error={machine.error ?? "正在连接 Agent 主机…"} />}
    {online && !supported && <ErrorText error="这台机器的 daemon 版本过旧。更新并重启 daemon 后会自动重新连接。" />}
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

function ProviderRow({ item, enabled, expanded, toggle, client, onRefresh, historyHome, canDetectModels }: {
  item: ProviderInfo; enabled: boolean; expanded: boolean; toggle(): void;
  client(): SettingsClient; onRefresh(): Promise<void>; historyHome: string; canDetectModels: boolean;
}) {
  const [error, setError] = useState<string>();
  const installed = item.detection?.installed === true;
  const label = item.name;
  const info = [item.command, ...item.envKeys].join(" ");
  const permissions = providerOptions.filter(({ id }) => id !== "automatic" || item.automaticApproval);
  if (item.acceptEditsApproval) permissions.splice(2, 0, { id: "accept-edits", label: "接受编辑" });
  const update = (config: ProviderConfig) => {
    setError(undefined);
    const targetClient = client();
    void targetClient.call("provider.set", { providerId: item.id, config })
      .then(() => invalidateProviderModels(targetClient, item.id))
      .catch((err) => setError(String(err)));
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
          const targetClient = client();
          await targetClient.call("provider.set", { providerId: item.id, config: { command: command.trim() || null } });
          invalidateProviderModels(targetClient, item.id);
          void onRefresh();
        }} />
      {installed ? <>
        <ProviderModels providerId={item.id} name={label} client={client} enabled={enabled} supported={canDetectModels} />
        {item.detection?.chat && <InlineField label="Chat 启动参数" disabled={!enabled}
          value={JSON.stringify(item.args) === JSON.stringify(item.defaultArgs) ? "" : item.args.map(formatArgument).join(" ")}
          placeholder={item.defaultArgs?.map(formatArgument).join(" ")} onSave={async (value) => {
            const targetClient = client();
            await targetClient.call("provider.set", { providerId: item.id, config: { args: value.trim() ? parseArguments(value) : null } });
            invalidateProviderModels(targetClient, item.id);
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

function ProviderModels({ providerId, name, client, enabled, supported }: {
  providerId: string; name: string; client(): SettingsClient; enabled: boolean; supported: boolean;
}) {
  const [models, setModels] = useState<Results["provider.models"]>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  async function detect() {
    setPending(true);
    setError(undefined);
    setModels(undefined);
    try { setModels(await loadProviderModels(client(), providerId, { refresh: true })); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setPending(false); }
  }

  return <View style={ui.field}>
    <View style={ui.subtitle}>
      <Text style={ui.label}>可用模型</Text>
      <Button label={`检测 ${name} 的可用模型`} disabled={!enabled || !supported || pending}
        onPress={() => void detect()}>{pending ? "正在检测…" : models ? "重新检测" : "检测可用模型"}</Button>
    </View>
    {!supported && enabled && <Text style={ui.hint}>此主机需要更新 daemon 才能检测模型。</Text>}
    <ErrorText error={error} />
    {models && (models.choices.length ? <View style={ui.modelList}>
      {models.choices.map(({ id, label }) => <Text key={id} style={ui.hint}>
        {label}{label === id ? "" : ` · ${id}`}{id === models.current ? "（当前）" : ""}
      </Text>)}
    </View> : <Text style={ui.hint}>该 Provider 未返回可用模型列表。</Text>)}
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
  const write = async (name: string, value?: string) => {
    const targetClient = client();
    const updated = await targetClient.call("provider.environment", { providerId: item.id, name, value });
    invalidateProviderModels(targetClient, item.id);
    return updated;
  };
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
  selected: { backgroundColor: palette.accentSoft },
  details: { gap: 8, paddingTop: 5, paddingBottom: 9, paddingLeft: 39, paddingRight: 9 },
  notice: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap",
    borderWidth: 1, borderStyle: "dashed", borderColor: palette.edge, borderRadius: 7, padding: 9 },
  field: { gap: 3 },
  modelList: { gap: 4, padding: 8, backgroundColor: palette.canvas, borderRadius: 6 },
  editLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  input: { minHeight: 33, color: palette.ink, flex: 1, minWidth: 90, paddingHorizontal: 8,
    backgroundColor: palette.paper, borderColor: palette.edge, borderWidth: 1, borderRadius: 6 },
  menu: { position: "absolute", backgroundColor: palette.paper, borderColor: palette.edge, borderWidth: 1,
    borderRadius: 8, padding: 5, boxShadow: "0px 4px 18px #191c3126" },
  option: { minHeight: 36, paddingHorizontal: 8, justifyContent: "center", borderRadius: 5 },
  detailedOption: { minHeight: 52, gap: 3 },
  menuSearch: { height: 36, margin: 4, borderRadius: 6, borderWidth: 1, borderColor: palette.edge,
    paddingHorizontal: 9, color: palette.ink, fontSize: 13, outlineColor: palette.accent },
});
