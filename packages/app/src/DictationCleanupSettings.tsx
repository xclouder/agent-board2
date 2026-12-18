import { useEffect, useState, type CSSProperties } from "react";
import { Switch, Text, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import type { DictationCleanupProvider, DictationCleanupSettings, Params, Results } from "@agentboard2/protocol";
import { cachedProviderModels, loadProviderModels } from "./providerModelsCache";
import { ComposerIcon, ProviderIcon } from "./ComposerIcons";
import { ComposerPopover } from "./ComposerPopover";
import { SettingsGroup } from "./ProviderSettings";
import { Button, Dialog, ErrorText, palette } from "./ui";

const defaultCorrection = "scratch that";

export function DictationCleanupSettingsSection({ client }: { client: BoardClient }) {
  const [settings, setSettings] = useState<DictationCleanupSettings>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ target: NonNullable<DictationCleanupSettings["target"]>; model?: string | null }>();
  const [modelLabels, setModelLabels] = useState<Record<string, string>>({});
  const [instructions, setInstructions] = useState("");
  const [cue, setCue] = useState(defaultCorrection);

  useEffect(() => {
    let mounted = true;
    setSettings(undefined);
    setError(undefined);
    setModelLabels({});
    void client.call("speech.cleanup.settings", {}).then((value) => {
      if (!mounted) return;
      setSettings(value);
      setInstructions(value.instructions ?? "");
      setCue(value.correctionWord ?? defaultCorrection);
    }, (reason: unknown) => { if (mounted) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { mounted = false; };
  }, [client]);

  async function configure(patch: Params<"speech.cleanup.configure">) {
    setBusy(true);
    setError(undefined);
    try {
      const value = await client.call("speech.cleanup.configure", {
        ...patch, expectedProviderId: patch.enabled === false ? undefined : settings?.providerId,
      });
      setSettings(value);
      if (patch.instructions !== undefined) setInstructions(value.instructions ?? "");
      if (patch.correctionWord !== undefined) setCue(value.correctionWord ?? defaultCorrection);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  async function pickProvider(id: DictationCleanupProvider, model?: string | null, label?: string) {
    if (!settings || busy) return;
    if (model && label) setModelLabels((current) => ({ ...current, [`${id}/${model}`]: label }));
    if (id === providerId) {
      if (model !== undefined) await configure({ model });
      return;
    }
    if (!settings.configured) { await configure({ providerId: id, model }); return; }
    setBusy(true);
    setError(undefined);
    try {
      const { target } = await client.call("speech.cleanup.settings", { providerId: id });
      if (target?.providerId !== id) throw new Error("无法确认此 Provider 的修订账号和服务地址");
      setPending({ target, model });
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  const target = settings?.target;
  const providerId = settings?.providerId ?? "codex";
  const providers = settings?.providers ?? (target ? [{ id: target.providerId, label: target.label }] : []);
  const model = settings?.model ?? "";
  const providerLabel = providers.find(({ id }) => id === providerId)?.label ?? target?.label;
  const hasEdits = !!settings && ((settings.instructions ?? "") !== instructions || (settings.correctionWord ?? defaultCorrection) !== cue);
  return <SettingsGroup title="AI 转写修订" description="回填前修正标点、数字和口头更正。录音在本机转写。">
    <div style={line}>
      <div style={description}>
        <span>启用 AI 修订</span>
        <small>{target ? `${target.label} · ${target.recipient}` : providerId === "antigravity"
          ? "请在 AI Provider 账号中为 Antigravity 配置 Gemini API Key。"
          : "请在本机设置中启用并登录可用的修订 Provider。"}</small>
      </div>
      <Switch accessibilityLabel="启用 AI 修订" value={!!(settings?.enabled || settings?.configured && !target)}
        disabled={!settings || busy || (!target && !settings.configured)}
        onValueChange={(enabled) => {
          if (enabled && !settings?.approved && target) setPending({ target });
          else void configure({ enabled });
        }} trackColor={{ true: palette.accent, false: palette.edge }} />
    </div>
    {(!!providers.length || settings?.enabled) && <div style={line}>
      <div style={description}><span>Agent 和模型</span><small>使用本机已登录的 Agent 修订听写文本。</small></div>
      <ComposerPopover label="选择修订模型" width={400} height={335} withinDialog preferBelow disabled={busy} hasPopup="dialog"
        triggerStyle={{ minWidth: 205, paddingHorizontal: 8, borderWidth: 1, borderColor: palette.edge }}
        trigger={<>
          {providerLabel && <ProviderIcon id={providerId} label={providerLabel} />}
          <Text numberOfLines={1} style={{ color: palette.ink, flex: 1, fontSize: 13 }}>
            {providerLabel ? `${modelLabels[`${providerId}/${model}`] ?? (model || "默认模型")} · ${providerLabel}` : "选择 Agent 和模型"}
          </Text>
          <ComposerIcon name="chevron" size={13} color={palette.muted} />
        </>}>
        {(close) => <CleanupModelMenu client={client} providers={providers} current={providerId} model={model}
          choose={(id, selected, label) => { close(false); void pickProvider(id, selected, label); }} />}
      </ComposerPopover>
    </div>}
    {settings?.enabled && target && <>
      <div style={line}>
        <label htmlFor="ab2-correction-word" style={description}>
          <span>口头更正词</span><small>说出这句话来撤回刚才说的内容。留空可关闭。</small>
        </label>
        <input id="ab2-correction-word" value={cue} maxLength={64} onChange={({ currentTarget }) => setCue(currentTarget.value)} style={control} />
      </div>
      <div style={{ ...description, gap: 7 }}>
        <label htmlFor="ab2-cleanup-instructions">修订指令</label>
        <textarea id="ab2-cleanup-instructions" value={instructions} maxLength={2000} rows={3}
          placeholder="修正标点和口头数字，保留措辞和语言。" onChange={({ currentTarget }) => setInstructions(currentTarget.value)}
          style={{ ...control, resize: "vertical", minHeight: 60, width: "100%", boxSizing: "border-box", font: "inherit" }} />
      </div>
      {hasEdits && <View style={{ alignItems: "flex-end" }}>
        <Button kind="primary" disabled={busy} onPress={() => void configure({ instructions, correctionWord: cue })}>保存修订设置</Button>
      </View>}
    </>}
    <ErrorText error={error} />
    {pending && <Dialog title={settings?.configured && pending.target.providerId !== providerId ? "切换 AI 修订 Provider？" : "开启 AI 转写修订？"}
      close={() => setPending(undefined)} maxWidth={470}>
      <Text style={{ color: palette.muted }}>开启后，每次听写结束都会先修订转写，再填入原输入框。</Text>
      <dl style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "6px 14px", fontSize: 13, margin: 0, color: palette.ink }}>
        <dt>会发送</dt><dd style={{ margin: 0 }}>当次转写文字、词汇提示和修订指令</dd>
        <dt>留在本机</dt><dd style={{ margin: 0 }}>录音和聊天历史</dd>
        <dt>发送至</dt><dd style={{ margin: 0, overflowWrap: "anywhere" }}>{pending.target.recipient}（由本机 {pending.target.label} 发送）</dd>
        <dt>等待</dt><dd style={{ margin: 0 }}>最多 10 秒，可以随时跳过并使用原转写</dd>
      </dl>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button onPress={() => setPending(undefined)}>取消</Button>
        <Button kind="primary" onPress={() => {
          setPending(undefined);
          void configure({ enabled: true, consent: pending.target.consent, providerId: pending.target.providerId, model: pending.model });
        }}>{settings?.configured && pending.target.providerId !== providerId ? "确认切换" : "确认开启"}</Button>
      </View>
    </Dialog>}
  </SettingsGroup>;
}

function CleanupModelMenu({ client, providers, current, model, choose }: {
  client: BoardClient;
  providers: DictationCleanupSettings["providers"];
  current: DictationCleanupProvider;
  model: string;
  choose(id: DictationCleanupProvider, model?: string | null, label?: string): void;
}) {
  const [active, setActive] = useState(providers.find(({ id }) => id === current)?.id ?? providers[0]?.id);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [models, setModels] = useState<Results["provider.models"] | undefined>(() =>
    active ? cachedProviderModels(client, active) : undefined);
  const [error, setError] = useState<string>();
  const [refresh, setRefresh] = useState(0);
  const provider = providers.find(({ id }) => id === active);
  useEffect(() => {
    if (!active) return;
    const force = refresh > 0;
    const cached = force ? undefined : cachedProviderModels(client, active);
    if (cached) {
      setModels(cached);
      setError(undefined);
      setLoading(false);
      return;
    }
    let mounted = true;
    setLoading(true);
    if (!force) setModels(undefined);
    setError(undefined);
    void loadProviderModels(client, active, { refresh: force }).then((result) => {
      if (mounted) setModels(result);
    }, (reason: unknown) => {
      if (mounted) setError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, [active, refresh, client]);
  if (!provider) return null;
  const foldedQuery = query.trim().toLowerCase();
  const choices = models?.choices.filter(({ id, label }) => `${label} ${id}`.toLowerCase().includes(foldedQuery)) ?? [];
  return <div role="dialog" aria-label="修订模型" style={{ display: "grid", color: palette.ink, fontSize: 13 }}>
    <div role="tablist" aria-label="修订 Provider" style={{ ...menuLine, justifyContent: "flex-start" }}>
      {providers.map(({ id, label }) => <button key={id} type="button" role="tab" aria-label={label} title={label} aria-selected={active === id}
        onClick={() => { if (id !== active) { setQuery(""); setRefresh(0); setModels(cachedProviderModels(client, id)); setActive(id); } }}
        style={{ ...menuButton, padding: "5px 7px", borderBottom: `2px solid ${active === id ? palette.accent : "transparent"}` }}>
        <ProviderIcon id={id} label={label} />
      </button>)}
    </div>
    <div style={menuLine}>
      <ComposerIcon name="search" size={14} color={palette.muted} />
      <input autoFocus aria-label={`搜索 ${provider.label} 模型`} placeholder={`搜索 ${provider.label} 模型…`} value={query}
        onChange={({ currentTarget }) => setQuery(currentTarget.value)}
        style={{ flex: 1, minWidth: 0, border: 0, outline: 0, padding: 6, color: palette.ink, background: palette.paper }} />
    </div>
    <div style={{ overflowY: "auto", maxHeight: 182, minHeight: 44 }}>
      {!foldedQuery && <button type="button" style={modelRow} onClick={() => choose(provider.id, null)}>
        Provider 默认模型{active === current && !model && <ComposerIcon name="check" size={13} color={palette.accent} />}
      </button>}
      {choices.map(({ id, label }) => <button key={id} type="button" style={modelRow} onClick={() => choose(provider.id, id, label)}>
        {label}{active === current && model === id && <ComposerIcon name="check" size={13} color={palette.accent} />}
      </button>)}
      {loading && <div style={menuLine}>正在检测模型</div>}
      {!loading && !!foldedQuery && !choices.length && <div style={menuLine}>没有匹配的模型</div>}
    </div>
    <ErrorText error={error} />
    <div style={{ ...menuLine, justifyContent: "flex-end", borderBottom: 0, borderTop: `1px solid ${palette.edge}` }}>
      <Button kind="ghost" disabled={loading} onPress={() => setRefresh((value) => value + 1)}>检测模型</Button>
      {active !== current && <Button onPress={() => choose(provider.id)}>{`切换到 ${provider.label}`}</Button>}
    </div>
  </div>;
}

const line: CSSProperties = { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", minHeight: 38,
  padding: "4px 0", borderBottom: `1px solid ${palette.edge}` };
const description: CSSProperties = { display: "flex", flexDirection: "column", flex: "1 1 155px", fontSize: 13, gap: 4, color: palette.ink };
const control: CSSProperties = { minHeight: 30, maxWidth: "100%", padding: "4px 8px", color: palette.ink,
  background: palette.paper, border: `1px solid ${palette.edge}`, borderRadius: 6 };
const menuLine: CSSProperties = { display: "flex", gap: 5, alignItems: "center", padding: "3px 7px", borderBottom: `1px solid ${palette.edge}` };
const menuButton: CSSProperties = { display: "inline-flex", alignItems: "center", justifyContent: "space-between",
  border: 0, cursor: "pointer", background: palette.paper, color: palette.ink };
const modelRow: CSSProperties = { ...menuButton, width: "100%", padding: "7px 9px", textAlign: "left" };
