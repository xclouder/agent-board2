import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import type { BoardClient } from "@agentboard2/client";
import type { Project } from "@agentboard2/protocol";
import { DesktopMicrophoneTest } from "./DesktopMicrophoneTest";
import { setDesktopDictationPreferences, SILENCE_CHOICES, useDesktopDictationPreferences,
  type DesktopMicrophone } from "./desktopDictationPreferences";
import { enumerateDesktopMicrophones, openDesktopMicrophone, resolveDesktopMicrophone } from "./desktopMicrophone";
import { isDesktopMicrophoneBusy, subscribeDesktopDictation } from "./desktopSpeechSession";
import { Button, ErrorText, palette } from "./ui";

const silenceLabel = { off: "关闭", 30: "30 秒", 60: "1 分钟", 120: "2 分钟" };

export function DesktopVoiceSettings({ enabled, client, modelLabel, project }: {
  enabled: boolean; client?: BoardClient; modelLabel?: string; project?: Project;
}) {
  const { microphone, silenceSeconds } = useDesktopDictationPreferences();
  const [devices, setDevices] = useState<DesktopMicrophone[]>();
  const [authorizing, setAuthorizing] = useState(false);
  const [error, setError] = useState<string>();
  const audioBusy = useSyncExternalStore(subscribeDesktopDictation, isDesktopMicrophoneBusy);
  const access = useRef<AbortController>(undefined);
  const listRequest = useRef(0);
  const refresh = useCallback(async () => {
    const generation = ++listRequest.current;
    const next = await enumerateDesktopMicrophones();
    if (generation === listRequest.current) setDevices(next);
  }, []);

  useEffect(() => {
    void refresh();
    const media = navigator.mediaDevices;
    media?.addEventListener("devicechange", refresh);
    return () => {
      listRequest.current++;
      access.current?.abort();
      media?.removeEventListener("devicechange", refresh);
    };
  }, [refresh]);

  async function allowAccess() {
    if (access.current || isDesktopMicrophoneBusy() || !navigator.mediaDevices?.getUserMedia) return;
    const request = new AbortController();
    access.current = request;
    setAuthorizing(true);
    setError(undefined);
    try {
      const { stream } = await openDesktopMicrophone(null, request.signal);
      const stop = () => stream.getTracks().forEach((track) => track.stop());
      request.signal.addEventListener("abort", stop, { once: true });
      try { await refresh(); }
      finally {
        request.signal.removeEventListener("abort", stop);
        stop();
      }
    } catch (reason) {
      if (!request.signal.aborted) setError(reason instanceof DOMException && reason.name === "NotAllowedError"
        ? "麦克风权限未开启" : reason instanceof Error ? reason.message : "无法打开麦克风");
    } finally {
      if (access.current === request) access.current = undefined;
      if (!request.signal.aborted) setAuthorizing(false);
    }
  }

  const { selected, missing } = resolveDesktopMicrophone(microphone, devices);
  const selectedId = selected?.deviceId ?? microphone?.deviceId ?? "";
  const list = devices ?? [];
  const hasAccess = list.length > 0;
  const showStoredMicrophone = microphone && !list.some(({ deviceId }) => deviceId === selectedId);
  return <>
    <div style={row}>
      <div style={description}>
        <span>麦克风</span>
        <span style={{ ...hint, color: missing ? palette.danger : palette.muted }}>
          {missing ? `${microphone?.label || "所选麦克风"}未连接，暂时使用系统默认麦克风。` : "使用系统默认麦克风，或选择指定设备。"}
        </span>
        {!hasAccess && typeof navigator.mediaDevices?.getUserMedia === "function" && <div style={accessRow}>
          <span style={hint}>允许访问后可列出可用的输入设备。</span>
          <Button disabled={authorizing || audioBusy} onPress={() => void allowAccess()}>允许访问</Button>
        </div>}
        <ErrorText error={error} />
      </div>
      <select aria-label="麦克风" disabled={!enabled || authorizing} value={selectedId} style={select}
        onFocus={() => void refresh()} onPointerDown={() => void refresh()}
        onChange={(event) => {
          const id = event.currentTarget.value;
          if (!id) setDesktopDictationPreferences({ microphone: null });
          else {
            const found = list.find(({ deviceId }) => deviceId === id);
            if (found) setDesktopDictationPreferences({ microphone: found });
          }
        }}>
        <option value="">系统默认</option>
        {list.map(({ deviceId, label }) => <option key={deviceId} value={deviceId}>{label}</option>)}
        {showStoredMicrophone && <option value={microphone.deviceId} disabled={missing}>
          {microphone.label || microphone.deviceId}{missing ? "（未连接）" : ""}
        </option>}
      </select>
      <DesktopMicrophoneTest client={client} modelLabel={modelLabel} disabled={authorizing} project={project} />
    </div>
    <div style={row}>
      <div style={description}>
        <span>静音后停止录音</span>
        <span style={hint}>点击录音时，停止说话达到所选时长后自动结束。按住录音时，松开按钮即可结束。</span>
      </div>
      <select aria-label="静音后停止录音" value={silenceSeconds ?? "off"} style={select}
        onChange={(event) => {
          const value = event.currentTarget.value;
          const next = SILENCE_CHOICES.find((seconds) => String(seconds ?? "off") === value);
          if (next !== undefined) setDesktopDictationPreferences({ silenceSeconds: next });
        }}>
        {SILENCE_CHOICES.map((seconds) => <option key={seconds ?? "off"} value={seconds ?? "off"}>{silenceLabel[seconds ?? "off"]}</option>)}
      </select>
    </div>
  </>;
}

const row: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap",
  gap: 12, padding: "10px 0", borderBottom: `1px solid ${palette.edge}` };
const description: CSSProperties = { display: "flex", flexDirection: "column", gap: 4, flex: "1 1 180px", minWidth: 0,
  color: palette.ink, fontSize: 14 };
const hint: CSSProperties = { color: palette.muted, fontSize: 12 };
const accessRow: CSSProperties = { display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 };
const select: CSSProperties = { minHeight: 30, width: 180, maxWidth: "100%", padding: "3px 8px", color: palette.ink,
  background: palette.paper, border: `1px solid ${palette.edge}`, borderRadius: 6, fontSize: 13 };
