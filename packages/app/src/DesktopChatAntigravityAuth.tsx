import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import type { AntigravityChatAccount, AntigravityChatAuth } from "@agentboard2/protocol";
import { ComposerIcon } from "./ComposerIcons";
import { ComposerPopover } from "./ComposerPopover";
import { invalidateProviderModels } from "./providerModelsCache";
import { AntigravityAuth, antigravityMethods } from "./SettingsPanel";
import { Dialog, ErrorText, palette } from "./ui";

type Method = AntigravityChatAuth["method"];

export function DesktopChatAntigravityAuth({ client }: { client?: BoardClient }) {
  const [status, setStatus] = useState<AntigravityChatAccount>();
  const [settings, setSettings] = useState<{ method?: Method }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const revision = useRef(0);
  const inFlight = useRef(false);

  useEffect(() => {
    if (!client || settings) return;
    let live = true;
    const refresh = () => {
      if (inFlight.current) return;
      const request = ++revision.current;
      void client.call("provider.antigravity.auth", {}).then((next) => {
        if (live && request === revision.current) setStatus(next);
      }).catch(() => {});
    };
    refresh();
    const timer = setInterval(refresh, 10000);
    return () => { live = false; clearInterval(timer); };
  }, [client, settings]);

  async function choose(method: Method, close: () => void) {
    if (!client || inFlight.current || !status || status.auth.method === method) return;
    if (method === "oauth-business" || method === "agent-platform" || method === "gemini-api-key" && !status.savedKey && !status.environmentKey) {
      close();
      setSettings({ method });
      return;
    }
    inFlight.current = true;
    revision.current++;
    setBusy(true);
    setError(undefined);
    try {
      setStatus(await client.call("provider.antigravity.configure", { auth: { method } }));
      invalidateProviderModels(client, "antigravity");
      close();
    }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { inFlight.current = false; setBusy(false); }
  }

  if (!status) return null;
  const method = status.auth.method;
  const label = antigravityMethods.find(({ id }) => id === method)?.label ?? method;
  const display = method === "agent-platform" && "gcpProject" in status.auth && status.auth.gcpProject ? `${label} · ${status.auth.gcpProject}` : label;
  return <>
    <ComposerPopover label={`Antigravity 主机登录方式 ${display}`} width={290} height={210} restoreFocus
      triggerStyle={{ minHeight: 22, maxHeight: 22, paddingHorizontal: 4 }} disabled={!client}
      trigger={<><ComposerIcon name={method === "gemini-api-key" ? "shield" : "computer"} size={12} />
        <Text numberOfLines={1} style={{ color: palette.secondary, fontSize: 11, flexShrink: 1 }}>{display}</Text>
        <ComposerIcon name="chevron" size={11} /></>}>
      {(close) => <View style={{ padding: 5, gap: 2 }}>
        <Text style={{ color: palette.secondary, fontSize: 11, paddingHorizontal: 7, paddingVertical: 4 }}>Antigravity 主机登录方式</Text>
        {antigravityMethods.map(({ id, label }) => <Pressable key={id} accessibilityRole="radio" accessibilityLabel={label}
          accessibilityState={{ checked: id === method, disabled: busy }} disabled={busy}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 7, minHeight: 29,
            borderRadius: 4, backgroundColor: pressed ? palette.accentSoft : undefined })} onPress={() => void choose(id, close)}>
          <Text style={{ color: palette.ink, flex: 1, fontSize: 12 }}>{label}</Text>
          {id === method ? <ComposerIcon name="check" size={13} /> : id === "gemini-api-key" && (status.savedKey || status.environmentKey)
            ? <Text style={{ color: palette.secondary, fontSize: 11 }}>已检测到</Text> : null}
        </Pressable>)}
        <Pressable accessibilityRole="button" accessibilityLabel="登录设置" onPress={() => { close(); setSettings({}); }}
          style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 7, height: 30, borderTopWidth: 1, borderColor: palette.edge }}>
          <ComposerIcon name="settings" size={13} /><Text style={{ color: palette.ink, fontSize: 12 }}>登录设置…</Text>
        </Pressable>
        <ErrorText error={error} />
      </View>}
    </ComposerPopover>
    {settings && client && <Dialog title="Antigravity 登录设置" close={() => setSettings(undefined)} maxWidth={525}>
      <ScrollView keyboardShouldPersistTaps="handled">
        <AntigravityAuth client={() => client} online initialMethod={settings.method} />
      </ScrollView>
    </Dialog>}
  </>;
}
