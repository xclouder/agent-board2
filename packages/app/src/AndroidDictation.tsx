import { requireOptionalNativeModule } from "expo";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Keyboard, PermissionsAndroid, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import { ComposerIcon } from "./ComposerIcons";

type Phase = "starting" | "listening" | "finishing";
type SpeechEvent = { id: string } & (
  { kind: "starting" | "ready" | "finishing" | "cancelled" } | { kind: "meter"; level: number } |
  { kind: "partial" | "result"; text: string } | { kind: "error"; code: number } |
  { kind: "pcm"; pcm: string; level: number } | { kind: "captureEnded" | "captureError" }
);
interface NativeDictation {
  addListener(name: "dictation", fn: (event: SpeechEvent) => void): { remove(): void };
  start(id: string): Promise<boolean>;
  startCapture(id: string): Promise<boolean>;
  stop(id: string): Promise<void>;
  cancel(id: string): Promise<void>;
}

const native = Platform.OS === "android" ? requireOptionalNativeModule<NativeDictation>("AgentBoardAndroidDictation") : null;
let nextSession = 0;

interface HostRecording {
  client: BoardClient;
  pending: Promise<void>;
  queued: number;
}

export function useAndroidDictation(enabled: boolean, hostClient: BoardClient | undefined, hostEnabled: boolean,
  onText: (text: string) => void, onError: (error?: string) => void, projectId?: string) {
  const [phase, setPhase] = useState<Phase>();
  const [setupOpen, setSetupOpen] = useState(false);
  const [preview, setPreview] = useState("");
  const [level, setLevel] = useState(0);
  const [startedAt, setStartedAt] = useState(0);
  const [clock, setClock] = useState(0);
  const callbacks = useRef({ onText, onError });
  callbacks.current = { onText, onError };
  const session = useRef<string>(undefined);
  const hostRecording = useRef<HostRecording>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pendingStop = useRef(false);
  const partial = useRef("");

  function reset() {
    clearTimeout(timer.current);
    session.current = undefined;
    hostRecording.current = undefined;
    setPhase(undefined);
    setPreview("");
    setLevel(0);
  }

  function cancel() {
    const id = session.current;
    const host = hostRecording.current;
    reset();
    if (id) void native?.cancel(id).catch(() => {});
    if (id && host) void host.client.call("speech.record.cancel", { id }).catch(() => {});
  }

  function fail(id: string, error: unknown) {
    if (session.current !== id) return;
    cancel();
    callbacks.current.onError(error instanceof Error ? error.message : String(error));
  }

  function finishLater(id: string) {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (session.current !== id) return;
      cancel();
      if (partial.current) callbacks.current.onText(partial.current);
      else callbacks.current.onError("语音识别没有返回结果");
    }, 6000);
  }

  function waitForStart(id: string) {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (session.current !== id) return;
      cancel();
      callbacks.current.onError("语音识别未能启动");
    }, 8000);
  }

  function finish(id: string) {
    setPhase("finishing");
    if (!hostRecording.current) finishLater(id);
    void native?.stop(id).catch((error: unknown) => fail(id, error));
  }

  useEffect(() => {
    reset();
    if (!enabled || !native) return;
    const subscription = native.addListener("dictation", (event) => {
      if (event.id !== session.current) return;
      switch (event.kind) {
        case "starting": setPhase("starting"); waitForStart(event.id); break;
        case "ready":
          if (pendingStop.current) finish(event.id);
          else { clearTimeout(timer.current); setPhase("listening"); }
          break;
        case "meter": setLevel(event.level); break;
        case "pcm": {
          const host = hostRecording.current;
          if (!host) break;
          if (host.queued >= 32) { fail(event.id, "发送录音超时，请检查电脑连接后重试"); break; }
          host.queued++;
          setLevel(event.level);
          host.pending = host.pending.then(async () => {
            if (session.current !== event.id) return;
            const { preview } = await host.client.call("speech.record.append", { id: event.id, pcm: event.pcm });
            if (session.current === event.id) setPreview(preview);
          }).catch((error: unknown) => fail(event.id, error)).finally(() => { host.queued--; });
          break;
        }
        case "captureEnded": {
          const host = hostRecording.current;
          if (!host) break;
          clearTimeout(timer.current);
          setPhase("finishing");
          void host.pending.then(async () => {
            if (session.current !== event.id) return;
            const { text } = await host.client.call("speech.record.finish", { id: event.id });
            if (session.current !== event.id) return;
            reset();
            if (text.trim()) callbacks.current.onText(text.trim());
          }).catch((error: unknown) => fail(event.id, error));
          break;
        }
        case "captureError": fail(event.id, "无法从麦克风读取录音"); break;
        case "partial": partial.current = event.text.trim(); setPreview(partial.current); break;
        case "finishing": setPhase("finishing"); finishLater(event.id); break;
        case "result": {
          const text = event.text.trim() || partial.current;
          reset();
          if (text) callbacks.current.onText(text);
          break;
        }
        case "cancelled": cancel(); break;
        case "error": {
          const draft = partial.current;
          reset();
          if (draft && (event.code === 6 || event.code === 7)) callbacks.current.onText(draft);
          else if (event.code !== 6 && event.code !== 7) callbacks.current.onError("语音识别中断，请重试或检查系统语音设置");
          break;
        }
      }
    });
    return () => {
      subscription.remove();
      clearTimeout(timer.current);
      const id = session.current;
      const host = hostRecording.current;
      session.current = undefined;
      hostRecording.current = undefined;
      if (id) void native.cancel(id).catch(() => {});
      if (id && host) void host.client.call("speech.record.cancel", { id }).catch(() => {});
    };
  }, [enabled, hostClient, hostEnabled]);

  useEffect(() => {
    if (!phase) return;
    const elapsed = setInterval(() => setClock(Date.now()), 250);
    return () => clearInterval(elapsed);
  }, [phase]);

  async function start() {
    if (!enabled || session.current) return;
    if (!native) { onError("需要更新 Android 客户端才能使用语音输入"); return; }
    if (hostEnabled && !hostClient) { onError("电脑离线，请连接后再使用语音输入"); return; }
    const id = String(++nextSession);
    session.current = id;
    pendingStop.current = false;
    partial.current = "";
    onError(undefined);
    Keyboard.dismiss();
    const now = Date.now();
    setStartedAt(now);
    setClock(now);
    setPhase("starting");
    try {
      if (hostEnabled && hostClient) {
        hostRecording.current = { client: hostClient, pending: Promise.resolve(), queued: 0 };
        const { ready } = await hostClient.call("speech.record.start", { id, projectId });
        if (session.current !== id) { if (ready) void hostClient.call("speech.record.cancel", { id }).catch(() => {}); return; }
        if (!ready) { reset(); setSetupOpen(true); return; }
      }
      const permission = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
      if (session.current !== id) return;
      if (permission !== PermissionsAndroid.RESULTS.GRANTED) { fail(id, "允许麦克风权限后才能语音输入"); return; }
      const recordingStart = Date.now();
      setStartedAt(recordingStart);
      setClock(recordingStart);
      waitForStart(id);
      const started = hostEnabled ? await native.startCapture(id) : await native.start(id);
      if (session.current !== id) { void native.cancel(id).catch(() => {}); return; }
      if (!started) { fail(id, hostEnabled ? "无法启动麦克风" : "此设备没有可用的系统语音识别服务"); return; }
      if (hostEnabled) {
        clearTimeout(timer.current);
        if (pendingStop.current) finish(id);
        else setPhase("listening");
      }
    } catch (error) {
      fail(id, error);
    }
  }

  function stop() {
    const id = session.current;
    if (!id || phase === "finishing") return;
    if (!phase || phase === "starting") pendingStop.current = true;
    else finish(id);
  }

  return { phase, preview, level, seconds: Math.max(0, Math.floor((clock - startedAt) / 1000)), start, stop, cancel,
    setupOpen, openSetup: () => setSetupOpen(true), closeSetup: () => setSetupOpen(false) };
}

export function AndroidDictationButton({ phase, disabled, start, stop }: {
  phase?: Phase; disabled?: boolean; start(): void; stop(): void;
}) {
  const held = useRef(false);
  const finishing = phase === "finishing";
  return <Pressable accessibilityRole="button" accessibilityLabel={phase ? "停止录音" : "语音输入"}
    accessibilityState={{ busy: finishing, disabled }} disabled={disabled || finishing}
    onPress={() => { if (!held.current) { if (phase) stop(); else start(); } }}
    onPressIn={() => { held.current = false; }}
    onLongPress={() => { if (!phase) { held.current = true; start(); } }} delayLongPress={250}
    onPressOut={() => { if (held.current) stop(); }} style={styles.button}>
    {finishing ? <ActivityIndicator size="small" color="#555" /> : phase ? <View style={styles.stop} />
      : <ComposerIcon name="mic" size={19} color="#171717" />}
  </Pressable>;
}

export function AndroidDictationMeter({ phase, level, seconds, hostName }: {
  phase: Phase; level: number; seconds: number; hostName?: string;
}) {
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return <View style={styles.meter} accessible accessibilityLabel={phase === "listening" ? `正在录音，${seconds} 秒，${hostName ?? "使用 Android 语音识别"}`
    : phase === "starting" ? "正在启动" : hostName ? `正在 ${hostName} 上转写` : "正在转写"}>
    {phase === "listening" ? <>
      <View style={styles.wave} accessibilityElementsHidden>
        {Array.from({ length: 9 }, (_, index) => {
          const size = 2.8 + (4 - Math.abs(index - 4)) * 0.55;
          return <View key={index} style={[styles.dot, { width: size, height: size + level * (6 + (index * 7 % 10)) }]} />;
        })}
      </View>
      <Text style={styles.time}>{time}</Text>
      <ComposerIcon name={hostName ? "computer" : "phone"} size={14} color="#666" />
    </> : <Text style={styles.time}>{phase === "starting" ? "正在启动" : "正在转写"}</Text>}
  </View>;
}

const styles = StyleSheet.create({
  button: { width: 38, height: 38, borderRadius: 19, backgroundColor: "#f3f3f3", justifyContent: "center", alignItems: "center" },
  stop: { width: 14, height: 14, borderRadius: 2, backgroundColor: "#d71530" },
  meter: { flexDirection: "row", alignItems: "center", flex: 1, minWidth: 0, gap: 9, paddingHorizontal: 3 },
  wave: { alignItems: "center", flexDirection: "row", gap: 3 },
  dot: { borderRadius: 5, backgroundColor: "#d71530" },
  time: { color: "#555", fontSize: 13, fontWeight: "600", fontVariant: ["tabular-nums"] },
});
