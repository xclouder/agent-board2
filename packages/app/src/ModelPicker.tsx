import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import type { AgentOption, ProviderApproval, ProviderInfo, Results } from "@agentboard2/protocol";
import { AndroidChatSheet } from "./AndroidChatSheet";
import { approvalIcons, ComposerIcon, ProviderIcon } from "./ComposerIcons";
import { ComposerPopover } from "./ComposerPopover";
import { cachedProviderModels, loadProviderModels, providerModelSignature } from "./providerModelsCache";
import { ErrorText, palette } from "./ui";

const isModel = ({ category, id }: AgentOption) => category === "model" || id === "model";

function fastOption(provider: ProviderInfo, options: AgentOption[]) {
  return provider.id === "codex" ? options.find(option => option.id === "speed" &&
    ["priority", "default"].every(value => option.choices.some(choice => choice.id === value))) : undefined;
}

function FastToggle({ option, disabled, select }: {
  option: AgentOption; disabled: boolean; select(value: string): void;
}) {
  const enabled = option.current === "priority";
  const phone = Platform.OS === "android";
  const button = <Pressable accessibilityRole="switch" accessibilityLabel="Fast 快速模式"
    aria-checked={enabled} accessibilityState={{ checked: enabled, disabled }} disabled={disabled}
    onPress={() => select(enabled ? "default" : "priority")}
    style={({ pressed }) => [phone ? styles.optionRow : styles.fastButton, enabled && !phone && styles.activePill,
      pressed && styles.fastPressed, disabled && styles.fastDisabled]}>
    {phone && <Text style={[styles.optionLabel, { flex: 1 }]}>Fast 快速模式</Text>}
    <ComposerIcon name="bolt" size={phone ? 21 : 17} color={enabled ? palette.accent : palette.muted} filled={enabled} />
  </Pressable>;
  return Platform.OS === "web"
    ? <span style={{ display: "flex" }} title={enabled ? "关闭 Fast 快速模式" : "开启 Fast 快速模式"}>{button}</span>
    : button;
}

function RefreshButton({ spinning, disabled, onPress }: {
  spinning: boolean; disabled: boolean; onPress(): void;
}) {
  const phone = Platform.OS === "android";
  const button = <Pressable accessibilityRole="button" accessibilityLabel="刷新模型列表"
    accessibilityState={{ disabled, busy: spinning }} disabled={disabled} hitSlop={phone ? 6 : 2}
    onPress={onPress}
    style={({ pressed }) => [styles.refreshButton, phone && styles.phoneRefreshButton, pressed && styles.hover,
      disabled && styles.fastDisabled]}>
    {spinning ? <ActivityIndicator size="small" color={palette.accent} />
      : <ComposerIcon name="refresh" size={phone ? 17 : 14} />}
  </Pressable>;
  return Platform.OS === "web"
    ? <span style={{ display: "flex" }} title={spinning ? "正在刷新模型…" : "刷新模型列表"}>{button}</span>
    : button;
}

interface PickerProps {
  provider: ProviderInfo;
  providers: ProviderInfo[];
  options: AgentOption[];
  selectedModel?: string;
  client: BoardClient | undefined;
  canList?: boolean;
  canSwitch?: boolean;
  disabled: boolean;
  onOpenChange?(open: boolean): void;
  approval?: {
    choices: Array<{ id: ProviderApproval | "default"; label: string; description?: string }>;
    current: ProviderApproval;
    select(id: ProviderApproval | "default"): Promise<void>;
  };
  select(option: string, value: string): Promise<void>;
  changeProvider(providerId: string, model?: string): Promise<void>;
}

export function ModelPicker(props: PickerProps) {
  const model = props.options.find(isModel);
  const selected = model?.current ?? props.selectedModel;
  const persistent = props.provider.id === "codex" && props.options.some(o => o.id === "effort" && o.current === "persistent");
  const label = (persistent ? "∞ " : "") + (model?.choices.find(({ id }) => id === selected)?.label ?? selected ?? "选择模型");
  const fastEnabled = fastOption(props.provider, props.options)?.current === "priority";
  if (Platform.OS === "android") return <AndroidModelPicker {...props} modelLabel={label} />;
  return <ComposerPopover label="选择模型" width={416} height={360} disabled={props.disabled}
    triggerStyle={styles.trigger} trigger={<>
      <ProviderIcon id={props.provider.id} label={props.provider.name} />
      {fastEnabled && <ComposerIcon name="bolt" size={14} color={palette.accent} filled />}
      <Text numberOfLines={1} style={styles.triggerLabel}>{label}</Text>
      <Text numberOfLines={1} style={styles.triggerProvider}>· {props.provider.name}</Text>
      <ComposerIcon name="chevron" size={13} />
    </>}>
    {(close) => <ModelMenu {...props} close={close} />}
  </ComposerPopover>;
}

function AndroidModelPicker(props: PickerProps & { modelLabel: string }) {
  const [page, setPage] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const adjustments = props.options.filter(({ id, choices }) => id !== "model" && id !== "interactionMode" && choices.length);
  const fast = fastOption(props.provider, adjustments);
  const option = adjustments.find(({ id }) => id === page);
  const close = () => { setPage(undefined); props.onOpenChange?.(false); };
  const home = () => { Keyboard.dismiss(); setPage("home"); };
  async function apply(action: () => Promise<void>, returnHome = false) {
    setSaving(true);
    setError(undefined);
    try { await action(); if (returnHome) home(); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setSaving(false); }
  }

  return <>
    <Pressable accessibilityRole="button" accessibilityLabel="对话设置" disabled={props.disabled}
      style={styles.phoneTrigger} onPress={() => { props.onOpenChange?.(true); Keyboard.dismiss(); setError(undefined); home(); }}>
      <ComposerIcon name={props.approval ? approvalIcons[props.approval.current] : "shield"} size={17}
        color={props.approval?.current === "full-access" ? "#b57a08" : undefined} />
      {fast?.current === "priority" && <ComposerIcon name="bolt" size={16} color={palette.accent} filled />}
      <Text numberOfLines={1} style={styles.phoneTriggerLabel}>{props.modelLabel}</Text>
      <ComposerIcon name="chevron" size={16} />
    </Pressable>
    {page && <AndroidChatSheet title={page === "model" ? "模型" : option?.label ?? props.provider.name}
      close={close} done back={page === "home" ? undefined : home}>
      {page === "model" ? <ModelMenu {...props} close={home} /> : <ScrollView style={styles.phoneOptions}
        contentContainerStyle={styles.phoneOptionsContent} keyboardShouldPersistTaps="handled">
        {option ? <View style={styles.optionGroup}>
          {option.choices.map(({ id, label }) => <PickerRow key={id} title={label} selected={id === option.current}
            disabled={saving} onPress={() => void apply(() => props.select(option.id, id), true)} />)}
        </View> : <>
          <View style={styles.optionGroup}>
            <PickerRow title="模型" label="选择模型" value={props.modelLabel} onPress={() => setPage("model")} />
            {adjustments.map((adjustment) => adjustment === fast
              ? <FastToggle key={fast.id} option={fast} disabled={saving}
                  select={value => void apply(() => props.select(fast.id, value))} />
              : <PickerRow key={adjustment.id} title={adjustment.label}
              value={adjustment.choices.find(({ id }) => id === adjustment.current)?.label ?? "默认"}
              onPress={() => setPage(adjustment.id)} />)}
          </View>
          {props.approval && <>
            <Text style={styles.optionSection}>权限</Text>
            <View style={styles.optionGroup}>{props.approval.choices.map(({ id, label, description }) =>
              <PickerRow key={id} title={label} description={description} selected={id === props.approval?.current}
                disabled={saving} icon={approvalIcons[id]} onPress={() => void apply(() => props.approval!.select(id))} />)}
            </View>
          </>}
        </>}
        <ErrorText error={error} />
      </ScrollView>}
    </AndroidChatSheet>}
  </>;
}

function PickerRow({ title, label, value, description, selected, disabled, icon, onPress }: {
  title: string; label?: string; value?: string; description?: string; selected?: boolean;
  disabled?: boolean; icon?: Parameters<typeof ComposerIcon>[0]["name"]; onPress(): void;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected, disabled }}
    disabled={disabled} style={({ pressed }) => [styles.optionRow, pressed && styles.hover]} onPress={onPress}>
    {icon && <ComposerIcon name={icon} size={17} />}
    <View style={{ flex: 1 }}>
      <Text style={styles.optionLabel}>{title}</Text>
      {description && <Text style={styles.optionDescription}>{description}</Text>}
    </View>
    {value && <Text numberOfLines={1} style={styles.optionValue}>{value}</Text>}
    {value ? <ComposerIcon name="chevron" size={15} /> : selected && <ComposerIcon name="check" size={18} />}
  </Pressable>;
}

function ModelMenu({ provider, providers, options, selectedModel, client, canList, canSwitch, select, changeProvider, close }: PickerProps & {
  close(): void;
}) {
  const available = providers.filter((item) => item.id === provider.id || (canSwitch && item.enabled && item.detection?.chat !== false));
  const [browsing, setBrowsing] = useState(provider.id);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [choice, setChoice] = useState<string>();
  const target = available.find(({ id }) => id === browsing) ?? provider;
  const targetSignature = providerModelSignature(target);
  const currentProvider = target.id === provider.id;
  const model = currentProvider ? options.find(isModel) : undefined;
  const [catalog, setCatalog] = useState<Results["provider.models"] | undefined>(() =>
    model?.choices.length || !canList ? undefined : cachedProviderModels(client, target.id, targetSignature));
  const [preferCatalogFor, setPreferCatalogFor] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [catalogError, setCatalogError] = useState<string>();
  const requestId = useRef(0);

  useEffect(() => () => { requestId.current++; }, []);

  useEffect(() => {
    const seq = ++requestId.current;
    if (model?.choices.length || !canList || !client) {
      setLoading(false);
      return;
    }
    const cached = cachedProviderModels(client, target.id, targetSignature);
    if (cached) {
      setCatalog(cached);
      setCatalogError(undefined);
      setLoading(false);
      return;
    }
    setCatalog(undefined);
    setCatalogError(undefined);
    setLoading(true);
    void loadProviderModels(client, target.id, { signature: targetSignature }).then(
      (result) => { if (requestId.current === seq) setCatalog(result); },
      (err: unknown) => { if (requestId.current === seq) setCatalogError(err instanceof Error ? err.message : String(err)); },
    ).finally(() => { if (requestId.current === seq) setLoading(false); });
  }, [target.id, targetSignature, client, canList, model?.choices.length]);

  const models = preferCatalogFor === target.id && catalog ? catalog : model?.choices.length ? model : catalog;
  const chosen = currentProvider ? model?.current ?? selectedModel ?? catalog?.current : choice ?? catalog?.current;
  const term = search.trim().toLowerCase();
  const matches = models?.choices.filter(({ id, label }) => !term || id.toLowerCase().includes(term) || label.toLowerCase().includes(term)) ?? [];
  const visible = term || expanded ? matches : matches.slice(0, 4);
  const adjustments = currentProvider && Platform.OS !== "android" ? options.filter((option) => !isModel(option) && option.choices.length) : [];
  const fast = fastOption(target, adjustments);
  const effort = adjustments.find(option => option.id === "effort");
  const searchLabel = `搜索 ${target.name} 模型`;

  function refreshModels() {
    if (!canList || !client || loading || saving) return;
    const seq = ++requestId.current;
    const providerId = target.id;
    setCatalogError(undefined);
    setError(undefined);
    setLoading(true);
    void loadProviderModels(client, providerId, { refresh: true, signature: targetSignature }).then(
      (result) => {
        if (requestId.current !== seq) return;
        setCatalog(result);
        setPreferCatalogFor(providerId);
      },
      (err: unknown) => {
        if (requestId.current !== seq) return;
        setCatalogError(err instanceof Error ? err.message : String(err));
      },
    ).finally(() => { if (requestId.current === seq) setLoading(false); });
  }

  async function apply(action: () => Promise<void>, dismiss: boolean) {
    setSaving(true);
    setError(undefined);
    try {
      await action();
      if (dismiss) close();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally { setSaving(false); }
  }

  return <>
    <ScrollView horizontal accessibilityRole="tablist" style={styles.tabs} contentContainerStyle={styles.tabContent}
      showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">
      {available.map((item) => <Pressable key={item.id} accessibilityRole="tab" accessibilityLabel={item.name}
        accessibilityState={{ selected: item.id === target.id }} disabled={saving}
        style={({ pressed }) => [styles.tab, pressed && styles.hover, item.id === target.id && styles.activeTab]}
        onPress={() => {
          if (item.id === target.id) return;
          const nextIsCurrent = item.id === provider.id;
          const nextModel = nextIsCurrent ? options.find(isModel) : undefined;
          const nextCached = nextModel?.choices.length || !canList ? undefined
            : cachedProviderModels(client, item.id, providerModelSignature(item));
          setBrowsing(item.id);
          setSearch("");
          setExpanded(false);
          setChoice(undefined);
          setPreferCatalogFor(undefined);
          setCatalog(nextCached);
          setCatalogError(undefined);
          setError(undefined);
          setLoading(Boolean(canList && client && !nextModel?.choices.length && !nextCached));
        }}>
        <ProviderIcon id={item.id} label={item.name} size={17} />
      </Pressable>)}
    </ScrollView>
    <View style={styles.search}>
      <ComposerIcon name="search" size={16} />
      <TextInput accessibilityLabel={searchLabel} placeholder={`${searchLabel}…`} placeholderTextColor={palette.muted}
        autoFocus={Platform.OS === "web"} autoCorrect={false} autoCapitalize="none" value={search} onChangeText={setSearch} style={[styles.searchField, Platform.OS === "web" && { outlineWidth: 0 }]} />
      {canList && client && <RefreshButton spinning={loading && Boolean(models?.choices.length)} disabled={saving || loading} onPress={refreshModels} />}
    </View>
    <ScrollView style={styles.list} contentContainerStyle={styles.listInner} keyboardShouldPersistTaps="handled">
      {visible.map(({ id, label }) => <Pressable key={id} accessibilityRole="menuitem" accessibilityLabel={label}
        accessibilityState={{ selected: id === chosen }} disabled={saving}
        style={({ pressed }) => [styles.row, id === chosen && styles.selected, pressed && styles.hover]}
        onPress={() => {
          if (!currentProvider) setChoice(id);
          else if (id === chosen && model?.current) close();
          else void apply(() => select(model?.id ?? "model", id), true);
        }}>
        <Text style={styles.label}>{label}</Text>
        {id === chosen && <ComposerIcon name="check" size={15} />}
      </Pressable>)}
      {!term && !expanded && matches.length > 4 && <Pressable accessibilityRole="button" style={styles.row}
        onPress={() => setExpanded(true)}>
        <Text style={styles.label}>更多模型 ({matches.length - 4})</Text>
        <ComposerIcon name="chevron" size={15} />
      </Pressable>}
      {!visible.length && (loading && !models?.choices.length ? <ActivityIndicator size="small" color={palette.accent} style={styles.empty} />
        : <Text style={styles.empty}>{term ? "没有匹配的模型" : catalogError ?? "此 Provider 暂未返回可选模型"}</Text>)}
    </ScrollView>
    {adjustments.length > 0 && <ScrollView style={styles.adjustments} keyboardShouldPersistTaps="handled">
      {adjustments.filter(option => option !== fast || !effort).map((option) => <View key={option.id} accessibilityLabel={option.label} style={styles.adjustment}>
        {fast && option === (effort ?? fast) && <FastToggle option={fast} disabled={saving}
          select={value => void apply(() => select(fast.id, value), false)} />}
        {option !== fast && option.choices.map(({ id, label }) => <Pressable key={id} accessibilityRole="button"
          accessibilityLabel={`${option.label} ${label}`} accessibilityState={{ selected: id === option.current }} disabled={saving}
          style={({ pressed }) => [styles.pill, id === option.current && styles.activePill, pressed && styles.hover]}
          onPress={() => { if (id !== option.current) void apply(() => select(option.id, id), false); }}>
          <Text style={[styles.pillText, id === option.current && styles.activePillText]}>{label}</Text>
        </Pressable>)}
      </View>)}
    </ScrollView>}
    {(error || (visible.length > 0 && catalogError)) && <View style={styles.error}><ErrorText error={error ?? catalogError} /></View>}
    {!currentProvider && <View style={styles.footer}>
      <Pressable accessibilityRole="button" disabled={saving || loading} style={[styles.switch, (saving || loading) && { opacity: 0.5 }]}
        onPress={() => void apply(() => changeProvider(target.id, chosen), true)}>
        <Text style={styles.switchText}>切换到 {target.name}</Text>
      </Pressable>
    </View>}
  </>;
}

const styles = StyleSheet.create({
  trigger: { paddingHorizontal: 7, maxWidth: 280 },
  phoneTrigger: { paddingHorizontal: 13, minHeight: 38, minWidth: 0, flexShrink: 1, flexDirection: "row", alignItems: "center",
    gap: 6, borderRadius: 19, backgroundColor: "#f3f3f3" },
  phoneTriggerLabel: { color: "#171717", flexShrink: 1, fontSize: 14, fontWeight: "600" },
  phoneOptions: { flexGrow: 0, flexShrink: 1 },
  phoneOptionsContent: { padding: 16, gap: 8 },
  optionGroup: { borderRadius: 14, overflow: "hidden", backgroundColor: "#f4f4f4" },
  optionSection: { color: palette.secondary, fontSize: 13, fontWeight: "600", marginTop: 7, marginLeft: 12 },
  optionRow: { minHeight: 49, flexDirection: "row", alignItems: "center", gap: 9, paddingVertical: 10, paddingHorizontal: 15,
    borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.edge },
  optionLabel: { color: palette.ink, fontSize: 16 },
  optionDescription: { color: palette.secondary, fontSize: 13, marginTop: 3 },
  optionValue: { color: palette.secondary, fontSize: 13, maxWidth: "55%" },
  triggerLabel: { color: palette.ink, fontSize: 13, fontWeight: "600", flexShrink: 1 },
  triggerProvider: { color: palette.muted, fontSize: 12, flexShrink: 2 },
  tabs: { flexGrow: 0, flexShrink: 0, borderBottomWidth: 1, borderColor: palette.edge },
  tabContent: { paddingHorizontal: 6, gap: 1 },
  tab: { width: Platform.OS === "android" ? 42 : 35, height: Platform.OS === "android" ? 44 : 35,
    alignItems: "center", justifyContent: "center", borderBottomWidth: 2, borderColor: "transparent" },
  activeTab: { borderColor: palette.accent },
  hover: { backgroundColor: palette.canvas },
  search: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 11, borderBottomWidth: 1, borderColor: palette.edge },
  searchField: { flex: 1, minHeight: 36, paddingVertical: 0, paddingHorizontal: 0, fontSize: 13, color: palette.ink,
    ...Platform.select({ web: { outlineColor: palette.accent, outlineOffset: -2 } }) },
  refreshButton: { width: 26, height: 26, borderRadius: 6, alignItems: "center", justifyContent: "center" },
  phoneRefreshButton: { width: 32, height: 32, borderRadius: 8 },
  list: { minHeight: 58, maxHeight: 222, flexGrow: 0, flexShrink: 1 },
  listInner: { padding: 4, gap: 2 },
  row: { minHeight: Platform.OS === "android" ? 44 : 29, paddingHorizontal: 8, paddingVertical: 4, flexDirection: "row", borderRadius: 6,
    alignItems: "center", justifyContent: "space-between", gap: 6 },
  selected: { backgroundColor: palette.accentSoft },
  label: { fontSize: 13, color: palette.ink, fontWeight: "600", flexShrink: 1 },
  empty: { color: palette.muted, fontSize: 12, padding: 9 },
  adjustments: { maxHeight: 92, flexGrow: 0, flexShrink: 0, borderTopWidth: 1, borderColor: palette.edge },
  adjustment: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", paddingHorizontal: 7, paddingVertical: 4, gap: 2 },
  fastButton: { width: 28, height: 28, marginRight: 4, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  fastPressed: { backgroundColor: palette.edge },
  fastDisabled: { opacity: 0.5 },
  pill: { borderRadius: 5, paddingHorizontal: 5, paddingVertical: 4 },
  pillText: { fontSize: 12, color: palette.muted },
  activePill: { backgroundColor: palette.accentSoft },
  activePillText: { color: palette.accent, fontWeight: "700" },
  footer: { flexDirection: "row", justifyContent: "flex-end", padding: 7, borderTopWidth: 1, borderColor: palette.edge },
  switch: { backgroundColor: "#26823a", paddingVertical: 5, paddingHorizontal: 9, borderRadius: 7 },
  switchText: { color: "#fff", fontSize: 12, fontWeight: "700" },
  error: { padding: 4 },
});
