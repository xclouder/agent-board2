import { useEffect, useState } from "react";
import { AppState, Platform, Switch, Text, View } from "react-native";
import { requireOptionalNativeModule } from "expo";
import { desktopBridge } from "./connectionStorage";
import { SettingsGroup } from "./ProviderSettings";
import { Button, ErrorText, palette } from "./ui";

type Volume = { enabled: boolean; background: boolean };
interface AndroidAsk {
  takeRequest(): Promise<boolean>;
  addListener(event: "openAsk", handler: () => void): { remove(): void };
  volume(value: boolean | null): Promise<Volume>;
  accessibility(): Promise<void>;
  addTile(): Promise<boolean>;
}
const native = Platform.OS === "android" ? requireOptionalNativeModule<AndroidAsk>("AgentBoardQuickAsk") : null;

export function useAndroidAsk(open: () => void) {
  useEffect(() => {
    if (!native) return;
    const bridge = native;
    let active = true;
    const receive = () => void bridge.takeRequest().then(request => {
      if (active && request) open();
    }).catch(console.warn);
    const subscription = bridge.addListener("openAsk", receive);
    receive();
    return () => { active = false; subscription.remove(); };
  }, [open]);
}

const shortcutSymbols: Record<string, string> = {
  Backquote: "`", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]",
  Backslash: "\\", Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/",
};

export function DesktopShortcutSettings({ title, description, defaultKey, shortcut }: {
  title: string;
  description: string;
  defaultKey: string;
  shortcut(value?: string): Promise<{ shortcut: string; registered: boolean }>;
}) {
  const [state, setState] = useState<{ shortcut: string; registered: boolean }>();
  const [error, setError] = useState<string>();
  const [recording, setRecording] = useState(false);
  async function update(value?: string) {
    setRecording(false);
    setError(undefined);
    try { setState(await shortcut(value)); }
    catch (reason) { setError(String(reason)); }
  }
  useEffect(() => { void update(); }, [shortcut]);
  useEffect(() => {
    if (!recording) return;
    function capture(event: KeyboardEvent) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === "Escape") { setRecording(false); return; }
      if (event.repeat || ["Control", "Shift", "Alt", "Meta"].includes(event.key)) return;
      const symbol = shortcutSymbols[event.code];
      const key = event.code.replace(/^(Key|Digit)/, "");
      if (!(event.ctrlKey || event.altKey || event.metaKey) || (!symbol && !/^(Space|[A-Z0-9]|F([1-9]|1[0-2]))$/.test(key))) {
        setError("请同时按下 Ctrl、Alt 或系统键与字母、数字、标点符号、空格或 F1–F12");
        return;
      }
      void update([event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift",
        event.metaKey && "Super", symbol ?? key].filter(Boolean).join("+"));
    }
    window.addEventListener("keydown", capture, true);
    return () => window.removeEventListener("keydown", capture, true);
  }, [recording]);
  return <SettingsGroup title={title} description={description}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
      <Text selectable>{state?.shortcut || "已关闭"}</Text>
      <Button onPress={() => { setRecording(!recording); setError(undefined); }}>{recording ? "请按组合键，点击取消" : "修改快捷键"}</Button>
      <Button onPress={() => void update(defaultKey)}>恢复默认</Button>
      {!!state?.shortcut && <Button kind="ghost" onPress={() => void update("")}>关闭快捷键</Button>}
    </View>
    <ErrorText error={error ?? (state?.shortcut && !state.registered ? "快捷键未注册，请更换组合" : undefined)} />
  </SettingsGroup>;
}

function AndroidTriggers({ bridge }: { bridge: AndroidAsk }) {
  const [volume, setVolume] = useState<Volume>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<string>();
  function failure(reason: unknown) { setError(String(reason)); }
  useEffect(() => {
    const refresh = () => void bridge.volume(null).then(setVolume, failure);
    refresh();
    const sub = AppState.addEventListener("change", state => { if (state === "active") refresh(); });
    return () => sub.remove();
  }, [bridge]);
  return <SettingsGroup title="快捷入口" description="从屏幕顶部下拉，在快捷设置面板中添加或移除「快速问答」。">
    <Button onPress={() => void bridge.addTile().then(added => setNotice(added ? "已添加快速问答" : "可下拉并编辑快捷设置，手动添加「快速问答」。"), failure)}>添加快捷设置磁贴</Button>
    {!!notice && <Text>{notice}</Text>}
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
      <Text style={{ color: palette.ink }} onPress={() => {
        if (volume) void bridge.volume(!volume.enabled).then(setVolume, failure);
      }}>双击音量下键</Text>
      <Switch accessibilityLabel="双击音量下键" disabled={!volume} value={!!volume?.enabled}
        onValueChange={value => void bridge.volume(value).then(setVolume, failure)} />
    </View>
    <Text style={{ color: palette.muted }}>在应用内连续按两次，音量仍会正常降低。</Text>
    {volume?.enabled && <>
      <Text style={{ color: palette.muted }}>后台唤起需在系统无障碍设置中开启「AgentBoard2 双击音量下键」。服务可接收按键事件，仅在本机判断音量键，不读取屏幕或保存、上传按键。锁屏时不唤起。</Text>
      <Button onPress={() => void bridge.accessibility().catch(failure)}>{volume.background ? "后台监听已开启 · 管理授权" : "设置后台监听"}</Button>
    </>}
    <ErrorText error={error} />
  </SettingsGroup>;
}

export function QuickAskTriggers() {
  return native ? <AndroidTriggers bridge={native} /> : desktopBridge?.askShortcut ? <DesktopShortcutSettings
    shortcut={desktopBridge.askShortcut} defaultKey="Ctrl+Shift+Space" title="全局快捷键"
    description="应用运行时，从任意窗口唤起置顶问答。Enter 提问，Shift + Enter 换行，Esc 隐藏。" /> : null;
}
