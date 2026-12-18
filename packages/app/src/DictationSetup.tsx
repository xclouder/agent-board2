import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import type { DictationSetup } from "@agentboard2/protocol";
import { AndroidChatSheet } from "./AndroidChatSheet";
import { ComposerIcon } from "./ComposerIcons";
import { DesktopDictationShortcutSettings } from "./DesktopDictationShortcutSettings";
import { DesktopVoiceSettings } from "./DesktopVoiceSettings";
import { DictationCleanupSettingsSection } from "./DictationCleanupSettings";
import { DesktopDictationWords, type DictationProject } from "./DesktopDictationWords";
import { Dialog, ErrorText, palette } from "./ui";

const languageHint: Record<string, string> = {
  "parakeet-tdt-0.6b-v3-int8": "欧洲语言",
  "parakeet-unified-en-0.6b": "英语",
  "parakeet-tdt-0.6b-v2-int8": "英语",
  "whisper-tiny": "含中文",
  "whisper-large-v3-turbo": "含中文",
  "sense-voice-zh-en-ja-ko-yue": "普通话、粤语、英语、日语、韩语",
  "nemotron-3.5-asr-streaming-0.6b": "含中文",
};

export function DictationSetup({ client, scope, close }: { client?: BoardClient; scope?: DictationProject; close(): void }) {
  const settings = <DictationSettings client={client} scope={scope} afterSelect={close} />;
  return Platform.OS === "web"
    ? <Dialog title="设置语音输入" close={close} maxWidth={590}><ScrollView style={{ maxHeight: 460 }}>{settings}</ScrollView></Dialog>
    : <AndroidChatSheet title="设置语音输入" background="#f3f3f3" close={close}>
      <ScrollView style={styles.scroll}>{settings}</ScrollView>
    </AndroidChatSheet>;
}

export function DictationSettings({ client, scope, afterSelect }: { client?: BoardClient; scope?: DictationProject; afterSelect?(): void }) {
  const desktop = Platform.OS === "web";
  const [setup, setSetup] = useState<DictationSetup>();
  const [error, setError] = useState<string>();
  const [loadError, setLoadError] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const revision = useRef(0);
  const pending = setup?.models.some(({ status }) => status === "downloading");

  useEffect(() => {
    setSetup(undefined);
    setError(undefined);
    setLoadError(undefined);
    setBusy(undefined);
    return () => { revision.current++; };
  }, [client]);

  useEffect(() => {
    if (!client || busy) return;
    let mounted = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function poll() {
      if (!client) return;
      const request = revision.current;
      void client.call("speech.setup", {}).then((value) => {
        if (!mounted || revision.current !== request) return;
        setSetup(value);
        setLoadError(undefined);
        if (value.models.some(({ status }) => status === "downloading")) timer = setTimeout(poll, 1200);
      }, (reason: unknown) => {
        if (!mounted || revision.current !== request) return;
        setLoadError(reason instanceof Error ? reason.message : String(reason));
        timer = setTimeout(poll, 2000);
      });
    }
    poll();
    return () => { mounted = false; clearTimeout(timer); };
  }, [client, pending, busy]);

  async function change(id: string, action: () => Promise<DictationSetup>, complete = false) {
    if (busy) return;
    const request = ++revision.current;
    setBusy(id);
    setError(undefined);
    try {
      const value = await action();
      if (revision.current !== request) return;
      setSetup((current) => ({ ...value, cleanupSupported: value.cleanupSupported ?? current?.cleanupSupported }));
      if (complete) afterSelect?.();
    } catch (reason) {
      if (revision.current === request) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (revision.current === request) setBusy(undefined);
    }
  }

  return <View style={styles.content}>
      <Text style={styles.subtitle}>{desktop ? "通过此电脑上的模型转写语音。" : "下载或选择模型，即可在已连接的个人主机上启用语音输入。"}</Text>
      <ErrorText error={client ? error ?? loadError : desktop ? "本机 daemon 离线，转写暂不可用。" : "电脑离线，请连接后重试"} />
      {client && !setup && !loadError && <ActivityIndicator color="#555" />}
      {client && setup && (
        <View style={styles.setting}>
          <Text style={styles.modelName}>启用语音输入</Text>
          <Switch accessibilityLabel="启用语音输入" value={setup.enabled} disabled={Boolean(busy)}
            onValueChange={(enabled) => void change("enabled", () => client.call("speech.configure", { enabled }))} />
        </View>
      )}
      {desktop && <DesktopDictationShortcutSettings />}
      {desktop && <DesktopVoiceSettings enabled={setup?.enabled ?? true} client={client}
        project={scope?.project}
        modelLabel={setup?.enabled ? setup.models.find(({ id, status }) => id === setup.selectedModelId && status === "ready")?.label : undefined} />}
      {desktop && <DesktopDictationWords key={scope?.project.id ?? "personal"} scope={scope} />}
      {desktop && client && setup?.cleanupSupported && <DictationCleanupSettingsSection client={client} />}
      {client && setup && <>
        {setup.models.map((model) => {
          const selected = model.status === "ready" && setup.selectedModelId === model.id;
          return <View key={model.id} style={styles.model}>
            <View style={styles.info}>
              <Text style={styles.modelName}>{model.label}
                {model.id === "sense-voice-zh-en-ja-ko-yue" && <Text style={styles.recommended}>　中文推荐</Text>}
              </Text>
              <Text style={styles.meta}>{Math.round(model.sizeBytes / 1_000_000)} MB
                {languageHint[model.id] && " · " + languageHint[model.id]}
                {model.status === "downloading" && " · " + Math.round((model.progress ?? 0) * 100) + "%"}
              </Text>
              {model.error && <ErrorText error={model.error} />}
            </View>
            {model.status === "downloading" || busy === model.id ? <ActivityIndicator color="#555" />
              : selected && setup.enabled ? <View style={styles.action}>
                <ComposerIcon name="check" size={14} color="#14743c" /><Text style={styles.selected}>使用中</Text>
              </View> : <Pressable accessibilityRole="button"
                accessibilityLabel={(model.status === "ready" ? "使用 " : "下载 ") + model.label}
                disabled={Boolean(busy)} style={({ pressed }) => [styles.action, styles.pill, desktop && styles.desktopPill, pressed && styles.pressed]}
                onPress={() => {
                  if (model.status === "ready") void change(model.id, () => client.call("speech.configure", { modelId: model.id }), true);
                  else void change(model.id, () => client.call("speech.download", { modelId: model.id }));
                }}>
                {model.status !== "ready" && <ComposerIcon name="download" size={14} color="#545454" />}
                <Text style={styles.actionText}>{model.status === "ready" ? "使用" : model.status === "error" ? "重试" : "下载"}</Text>
              </Pressable>}
          </View>;
        })}
      </>}
  </View>;
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0 },
  content: { paddingHorizontal: 16, paddingBottom: 20 },
  subtitle: { textAlign: "center", color: "#555", fontSize: 13, lineHeight: 19, marginHorizontal: 20, marginVertical: 12 },
  setting: { minHeight: 54, flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    borderBottomWidth: StyleSheet.hairlineWidth, borderColor: "#d8d8d8", marginBottom: 9 },
  model: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 5 },
  info: { flex: 1, minWidth: 0, gap: 2 },
  modelName: { color: "#171717", fontSize: 14 },
  meta: { color: "#646464", fontSize: 12 },
  recommended: { color: "#14743c", fontSize: 11, fontWeight: "600" },
  action: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, minHeight: 30, paddingHorizontal: 12 },
  pill: { borderRadius: 18, backgroundColor: "#fff" },
  desktopPill: { backgroundColor: palette.canvas, borderWidth: 1, borderColor: palette.edge },
  pressed: { opacity: 0.65 },
  actionText: { color: "#505050", fontSize: 13, fontWeight: "600" },
  selected: { color: "#14743c", fontSize: 12, fontWeight: "600" },
});
