import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useRef, useState } from "react";
import { Platform, ScrollView, Text, type TextInput, View } from "react-native";
import type { Params, Results } from "@agentboard2/protocol";
import { loadProviderModels } from "./providerModelsCache";
import { QuickAskTriggers } from "./QuickAskTriggers";
import { SettingMenu, SettingsGroup } from "./ProviderSettings";
import { Button, Dialog, ErrorText, Field, palette } from "./ui";
import type { useFleet } from "./useFleet";

type Fleet = ReturnType<typeof useFleet>;
type Target = Omit<Params<"quick.ask">, "question"> & { host: string };
const key = "agentboard2.quickAsk.v1";
const agents = [{ id: "codex", label: "Codex" }, { id: "antigravity", label: "Antigravity" }];
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

function useTarget() {
  const [target, setTarget] = useState<Target>();
  const [revision, refresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let active = true;
    void AsyncStorage.getItem(key).then(raw => {
      if (!active || !raw) return;
      const value = JSON.parse(raw);
      if (typeof value?.host === "string" && agents.some(agent => agent.id === value.providerId)
        && (value.model === undefined || typeof value.model === "string")) setTarget(value);
    }).catch(reason => { if (active) setError(message(reason)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [revision]);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const changed = (event: StorageEvent) => {
      if (event.key === key) refresh(value => value + 1);
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);
  return { target, setTarget, loading, error, setError };
}

function unavailable(machine?: Fleet["machines"][number]) {
  if (machine?.status !== "online") return "问答主机未连接，请连接主机或更改设置。";
  if (!machine.snapshot?.capabilities?.quickAsk) return "请更新该主机上的 AgentBoard2 以支持快速问答。";
}

export function QuickAskSettings({ fleet }: { fleet: Fleet }) {
  const { target, setTarget, loading, error, setError } = useTarget();
  const [status, setStatus] = useState<"saving" | "saved">();
  const [models, setModels] = useState<Results["provider.models"]["choices"]>([]);
  const [hint, setHint] = useState("");
  const host = target?.host ?? fleet.machines.find(m => m.status === "online")?.key ?? "";
  const machine = fleet.machines.find(m => m.key === host);
  const providerId = target?.providerId ?? "codex";
  const client = !loading && !unavailable(machine) ? fleet.connectedClient(host) : undefined;
  useEffect(() => {
    let active = true;
    setModels([]);
    setHint("");
    if (!client) return;
    setHint("正在检测模型…");
    void loadProviderModels(client, providerId).then(result => {
      if (!active) return;
      setModels(result.choices);
      setHint("");
    }).catch(reason => { if (active) setHint(message(reason)); });
    return () => { active = false; };
  }, [client, providerId]);

  function change(next: Target) {
    setTarget(next);
    setStatus(undefined);
    setError(undefined);
  }
  async function save() {
    setStatus("saving");
    setError(undefined);
    try {
      await AsyncStorage.setItem(key, JSON.stringify({ host, providerId, model: target?.model?.trim() || undefined }));
      setStatus("saved");
    } catch (reason) {
      setStatus(undefined);
      setError(message(reason));
    }
  }
  const busy = status === "saving";
  return <><QuickAskTriggers /><SettingsGroup title="问答主机和模型" description="设置保存在此设备上。提问使用主机当前的 Agent 账号，不附带项目内容。">
    {loading ? <Text>正在加载…</Text> : <View style={{ gap: 10 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <SettingMenu label="问答主机" value={machine?.name ?? "选择主机"} disabled={busy || !fleet.machines.length}
          options={fleet.machines.map(m => ({ id: m.key, label: m.name }))}
          onSelect={id => { if (id !== host) change({ host: id, providerId }); }} />
        <SettingMenu label="问答 Agent" value={agents.find(a => a.id === providerId)!.label} options={agents}
          disabled={busy} onSelect={id => { if (id !== providerId) change({ host, providerId: id as Target["providerId"] }); }} />
        {!!models.length && <SettingMenu label="选择问答模型" value="选择模型" options={models} disabled={busy}
          onSelect={model => change({ host, providerId, model })} />}
      </View>
      <Field label="模型 ID" placeholder="留空使用 Agent 默认模型" value={target?.model ?? ""}
        onChange={model => { if (!busy) change({ host, providerId, model }); }} />
      {providerId === "antigravity" && <Text style={{ color: palette.muted }}>Antigravity 需要在主机上配置 Gemini API Key。</Text>}
      {!!hint && <Text style={{ color: palette.muted }}>{hint}</Text>}
      <ErrorText error={error ?? unavailable(machine)} />
      <Button disabled={busy || !client || (target?.model?.trim().length ?? 0) > 256} onPress={save}>
        {busy ? "保存中…" : status === "saved" ? "已保存" : "保存问答设置"}
      </Button>
    </View>}
  </SettingsGroup></>;
}

export function QuickAskDialog({ fleet, close, configure, standalone }: { standalone?: boolean; fleet: Fleet; close(): void; configure(): void }) {
  const { target, loading, error, setError } = useTarget();
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const input = useRef<TextInput>(null);
  useEffect(() => {
    if (!standalone) return;
    const focus = () => input.current?.focus();
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [standalone]);
  const [busy, setBusy] = useState(false);
  const machine = fleet.machines.find(m => m.key === target?.host);
  const problem = target ? unavailable(machine) : "请先设置问答主机和模型。";
  async function ask() {
    if (busy || !target || problem || !question.trim()) return;
    setBusy(true);
    setAnswer("");
    setError(undefined);
    try {
      const { host, providerId, model } = target;
      setAnswer(await fleet.clientFor(host).call("quick.ask", { providerId, model, question: question.trim() }));
    } catch (reason) { setError(message(reason)); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (Platform.OS !== "web") return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Enter" && event.target instanceof HTMLTextAreaElement && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        if (!event.repeat && question.trim().length <= 20000) void ask();
      }
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });
  const settings = <Button kind="ghost" onPress={configure} disabled={busy}>问答设置</Button>;
  const content = (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 12 }}>
      {loading ? <Text>正在加载…</Text> : problem ? <Text>{problem}</Text> : <>
        <Text style={{ color: palette.muted }}>{machine?.name} · {target?.providerId} · {target?.model ?? "默认模型"}</Text>
        <Field inputRef={input} label="问题" value={question} multiline autoFocus placeholder="每次提问独立回答" onChange={value => {
          if (!busy) { setQuestion(value); setAnswer(""); setError(undefined); }
        }} />
        <Button kind="primary" disabled={busy || !question.trim() || question.trim().length > 20000} onPress={ask}>
          {busy ? "正在回答…" : standalone ? "提问  ↵" : "提问"}
        </Button>
        {!!answer && <Text selectable style={{ color: palette.ink, lineHeight: 23 }}>{answer}</Text>}
      </>}
      <ErrorText error={question.trim().length > 20000 ? "问题不能超过 20000 字符" : error} />
    </ScrollView>);
  if (standalone) return <View style={{ flex: 1, backgroundColor: palette.paper, padding: 20, gap: 12 }}>
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
      <Text style={{ fontSize: 18, color: palette.ink, fontWeight: "600" }}>快速问答</Text>
      {settings}
    </View>
    {content}
  </View>;
  return <Dialog title="快速问答" close={close} maxWidth={660} headerActions={settings}>{content}</Dialog>;
}
