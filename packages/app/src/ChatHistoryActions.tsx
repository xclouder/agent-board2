import { useEffect, useState } from "react";
import { Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import type { ProviderInfo, Results, ResumeSessionSource, Task } from "@agentboard2/protocol";
import { loadProviderModels } from "./providerModelsCache";
import { ComposerIcon, ProviderIcon } from "./ComposerIcons";
import { ComposerPopover } from "./ComposerPopover";
import { ResumeMenu, ResumeMenuRow } from "./ResumeHistoryControls";
import { Button, Dialog, ErrorText, Pending, palette } from "./ui";

const contextChoices = [
  { id: "focused", label: "最新状态（推荐）" },
  { id: "complete", label: "完整记录" },
] as const;

function HandoffPicker({ label, value, icon, options, disabled, pick }: {
  label: string; value: string; icon?: { id: string; name: string };
  options: readonly { id: string; label: string; disabled?: boolean; icon?: boolean }[];
  disabled: boolean; pick(id: string): void;
}) {
  const { width } = useWindowDimensions();
  return <View style={styles.field}>
    <Text style={styles.label}>{label}</Text>
    <ComposerPopover label={label} triggerStyle={styles.select} withinDialog preferBelow align="start"
      width={Math.min(456, width - 48)} height={Math.min(260, options.length * 32 + 10)} disabled={disabled}
      trigger={<>
        {icon && <ProviderIcon id={icon.id} label={icon.name} size={15} />}
        <Text style={styles.selectLabel}>{value}</Text>
        <ComposerIcon name="chevron" size={14} />
      </>}>
      {(close) => <ResumeMenu focusSelected>
        <ScrollView style={styles.menu} keyboardShouldPersistTaps="handled">
          {options.map(({ id, label, disabled, icon }) => <ResumeMenuRow key={id}
            label={label} selected={value === label} disabled={disabled} onPress={() => { pick(id); close(); }}>
            {icon && <ProviderIcon id={id} label={label} size={15} />}
          </ResumeMenuRow>)}
        </ScrollView>
      </ResumeMenu>}
    </ComposerPopover>
  </View>;
}

export function HistoryHandoff({ client, session, title, sourceName, providers, canListModels, close, open }: {
  client?: BoardClient;
  session: ResumeSessionSource;
  title: string;
  sourceName: string;
  providers: ProviderInfo[];
  canListModels?: boolean;
  close(): void;
  open(task: Task): void;
}) {
  const [provider, setProvider] = useState("");
  const [context, setContext] = useState<"focused" | "complete">("focused");
  const [info, setInfo] = useState<Results["chat.resume.handoff.info"]>();
  const [catalog, setCatalog] = useState<{ provider: string; choices: Array<{ id: string; label: string }> }>();
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [modelError, setModelError] = useState<string>();
  const modelChoices = catalog?.provider === provider ? catalog.choices : [];
  const chosenProvider = providers.find(({ id }) => id === provider);
  const availability = info && (info.focused || info.complete);
  const dismiss = () => { if (!busy) close(); };

  useEffect(() => {
    if (!client) return;
    let live = true;
    setInfo(undefined);
    setError(undefined);
    void client.call("chat.resume.handoff.info", session).then((result) => {
      if (!live) return;
      setInfo(result);
      if (!result.focused && result.complete) setContext("complete");
    }, (err: Error) => { if (live) setError(err.message); });
    return () => { live = false; };
  }, [client, session]);

  useEffect(() => {
    if (!client || !canListModels || !provider) return;
    let live = true;
    setCatalog(undefined);
    void loadProviderModels(client, provider).then(({ choices }) => {
      if (live) setCatalog({ provider, choices });
    }, (err: Error) => { if (live) setModelError(err.message); });
    return () => { live = false; };
  }, [canListModels, client, provider]);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || document.querySelector('[data-testid="resume-menu"]')) return;
      event.preventDefault();
      event.stopPropagation();
      if (!busy) close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [busy, close]);

  async function launch() {
    if (!client || busy || !info?.[context] || !providers.some(({ id }) => id === provider)) return;
    setBusy(true);
    setError(undefined);
    try {
      const task = await client.call("chat.resume.handoff", { session, providerId: provider, model: model || undefined,
        context, title: title.trim().slice(0, 160) || "历史会话" });
      open(task);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  }

  return <Dialog title="交给其他代理" subtitle={`来自 ${sourceName} · ${title}`} close={dismiss} maxWidth={480}>
    <ScrollView style={styles.modalScroll} contentContainerStyle={styles.form}>
      <HandoffPicker label="代理" value={chosenProvider?.name ?? "选择智能体"} icon={chosenProvider}
        options={providers.map(({ id, name }) => ({ id, label: name, icon: true }))}
        disabled={!client || busy || !providers.length} pick={(id) => { setProvider(id); setModel(""); setModelError(undefined); }} />
      {modelChoices.length > 0 && <HandoffPicker label="模型" value={modelChoices.find(({ id }) => id === model)?.label ?? "默认模型"}
        options={[{ id: "", label: "默认模型" }, ...modelChoices]} disabled={busy} pick={setModel} />}
      {modelError && <Text style={styles.hint}>无法读取模型列表，将使用默认模型</Text>}
      <HandoffPicker label="上下文" value={contextChoices.find(({ id }) => id === context)!.label} disabled={busy || !availability}
        options={contextChoices.map((option) => ({ ...option, disabled: !info?.[option.id] }))}
        pick={(value) => setContext(value === "complete" ? "complete" : "focused")} />
      {context === "complete" && <Text style={styles.hint}>速度较慢，并会消耗更多套餐额度或 API 额度</Text>}
      {client && !info && !error && <Pending label="正在读取会话" />}
      {info && !availability && <Text style={styles.hint}>此会话还没有可交接的内容</Text>}
      <ErrorText error={client ? error : "该机器尚未连接"} />
    </ScrollView>
    <View style={styles.footer}>
      <Button disabled={busy} onPress={dismiss}>取消</Button>
      <Button kind="primary" disabled={!client || busy || !info?.[context] || !chosenProvider} onPress={() => void launch()}>
        {busy ? "正在启动…" : "开始会话"}
      </Button>
    </View>
  </Dialog>;
}

const styles = StyleSheet.create({
  modalScroll: { maxHeight: 430, flexGrow: 0, flexShrink: 1 },
  form: { gap: 9, paddingBottom: 3 },
  field: { gap: 6 },
  label: { color: palette.ink, fontSize: 13, fontWeight: "600" },
  hint: { color: palette.muted, fontSize: 12 },
  select: { minHeight: 34, paddingHorizontal: 9, borderWidth: 1, borderColor: palette.edge },
  selectLabel: { flex: 1, minWidth: 0, color: palette.ink, fontSize: 13 },
  menu: { maxHeight: 238, flexGrow: 0 },
  footer: { flexDirection: "row", justifyContent: "flex-end", gap: 7 },
});
