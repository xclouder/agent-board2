import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { ActivityIndicator } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import type { Project } from "@agentboard2/protocol";
import { ComposerIcon } from "./ComposerIcons";
import { cancelDesktopDictation, desktopDictationNotice, desktopDictationState, hiddenDesktopDictation, setDesktopDictationVisibility, skipDesktopDictationCleanup,
  startDesktopDictation, stopDesktopDictation, subscribeDesktopDictation, type RecordingView } from "./desktopSpeechSession";
import { useDesktopDictationPreferences } from "./desktopDictationPreferences";
import { dictationBindingKeys, dictationBindingLabel } from "./desktopDictationBinding";
import { registerDesktopDictationShortcut } from "./desktopDictationShortcut";
import { palette } from "./ui";

export function useDesktopDictation({ enabled, blocked, client, targetId, targetLabel, project, visible, onStart, onText, onError, onSetup }: {
  enabled: boolean; blocked?: boolean; client?: BoardClient; targetId: string; targetLabel: string; visible: boolean;
  project?: Pick<Project, "name" | "dictationTerms">;
  onStart(): void; onText(text: string, signal: AbortSignal): void | Promise<void>; onError(error?: string): void; onSetup(): void;
}) {
  const owner = useRef({}).current;
  const callbacks = useRef({ onText, onError, onSetup });
  callbacks.current = { onText, onError, onSetup };
  const state = useSyncExternalStore(subscribeDesktopDictation, () => desktopDictationState(owner));
  useLayoutEffect(() => { setDesktopDictationVisibility(owner, visible); }, [owner, visible]);
  useEffect(() => () => { cancelDesktopDictation(owner); }, [owner, enabled, client, targetId]);
  function start() {
    if (!enabled || blocked || !visible || !client || desktopDictationState(owner)) return;
    onError(undefined);
    onStart();
    void startDesktopDictation(owner, client, {
      targetLabel, project,
      onText: (text, signal) => callbacks.current.onText(text, signal), onError: (error) => callbacks.current.onError(error),
      onSetup: () => callbacks.current.onSetup(),
    });
  }
  return {
    recording: state === "busy" ? undefined : state, disabled: !enabled || blocked || !client || state === "busy", start,
    stop: () => stopDesktopDictation(owner), cancel: () => cancelDesktopDictation(owner),
    skip: () => skipDesktopDictationCleanup(owner),
  };
}

type Dictation = ReturnType<typeof useDesktopDictation>;

export function DesktopDictationButton({ dictation, label = "语音输入" }: { dictation: Dictation; label?: string }) {
  const { mode, binding } = useDesktopDictationPreferences();
  const held = useRef(false);
  const recording = dictation.recording;
  const title = recording ? "停止录音" : mode === "hold" ? "按住录音" : label;
  const hold = mode === "hold";
  const disabled = recording ? recording.phase === "finishing" || recording.phase === "cleaning" : dictation.disabled;
  const shortcut = hold && binding && "doubleTap" in binding ? "" : dictationBindingLabel(binding);
  function endHold() {
    if (!held.current) return;
    held.current = false;
    dictation.stop();
  }
  return <button type="button" aria-label={recording ? "停止录音" : label}
    title={shortcut ? `${title} (${shortcut})` : title}
    aria-keyshortcuts={binding && !("doubleTap" in binding) ? dictationBindingKeys(binding, true).join("+") : undefined}
    data-desktop-dictation-button disabled={disabled}
    style={{ ...button, height: 32, minWidth: 32, color: recording ? palette.accent : palette.muted, opacity: disabled ? 0.45 : 1 }}
    onPointerDown={(event) => {
      if (disabled || !hold || recording || event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      held.current = true;
      dictation.start();
    }}
    onPointerUp={endHold} onPointerCancel={endHold} onLostPointerCapture={endHold}
    onClick={(event) => {
      if (hold && event.detail !== 0) return;
      if (recording) dictation.stop();
      else dictation.start();
    }}>
    <ComposerIcon name={recording ? "stopFilled" : "mic"} size={16} />
  </button>;
}

const peaks = [0.34, 0.62, 0.5, 0.77, 1, 0.72, 0.54, 0.83, 0.54, 0.35, 0.51];

export function DesktopDictationStatus({ dictation, aboveComposer = false }: { dictation: Dictation; aboveComposer?: boolean }) {
  return <DictationIndicator state={dictation.recording} stop={dictation.stop} cancel={dictation.cancel} skip={dictation.skip}
    anchorStyle={aboveComposer ? composerIndicator : undefined} />;
}

export function BackgroundDictationStatus() {
  useEffect(registerDesktopDictationShortcut, []);
  const state = useSyncExternalStore(subscribeDesktopDictation, hiddenDesktopDictation);
  const notice = useSyncExternalStore(subscribeDesktopDictation, desktopDictationNotice);
  return <>
    {state && <div style={{ display: "flex", justifyContent: "center", padding: "4px 8px" }}>
      <DictationIndicator state={state} cancel={() => cancelDesktopDictation(state.owner)}
        stop={() => stopDesktopDictation(state.owner)} skip={() => skipDesktopDictationCleanup(state.owner)} background />
    </div>}
    {notice && <div role="status" style={noticeStyle}>{notice}</div>}
  </>;
}

function DictationIndicator({ state, stop, cancel, skip, background = false, anchorStyle }: {
  state?: RecordingView; stop(): void; cancel(): void; skip(): void; background?: boolean; anchorStyle?: CSSProperties;
}) {
  const [clock, setClock] = useState(Date.now);
  const listening = state?.phase === "listening";
  useEffect(() => {
    if (!listening) return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), 250);
    return () => clearInterval(timer);
  }, [listening]);
  if (!state) return null;
  const elapsed = Math.max(0, Math.floor(((state.stoppedAt ?? clock) - state.startedAt) / 1000));
  const time = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`;
  const cleaning = state.phase === "cleaning";
  const finishing = state.phase === "finishing" || cleaning;
  const label = listening ? "正在录音" : state.phase === "starting" ? "正在启动麦克风" : cleaning ? "正在 AI 修订" : "正在转写";
  const description = background ? `${label} · ${state.targetLabel}` : label;
  return <div role="status" aria-label={description} data-desktop-dictation={state.phase}
    style={anchorStyle ? { ...indicator, ...anchorStyle } : indicator}>
    <button type="button" aria-label={cleaning ? "跳过 AI 修订" : "取消录音"} title={cleaning ? "跳过修订，保留原转写 (Esc)" : "取消录音 (Esc)"}
      style={button} onClick={cleaning ? skip : cancel}>
      <ComposerIcon name="close" size={13} />
    </button>
    {(listening || finishing) && <div aria-hidden="true" style={wave}>
      {peaks.map((peak, index) => <span key={index} style={{
        background: listening ? palette.accent : palette.muted, borderRadius: 3, width: 2, height: 3 + 17 * peak * state.level,
      }} />)}
    </div>}
    <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
      {cleaning ? description : state.preview || description}
    </span>
    {(listening || finishing) && <span aria-hidden="true" style={{ fontVariantNumeric: "tabular-nums" }}>{time}</span>}
    {finishing ? <div aria-hidden="true" style={spinner}><ActivityIndicator color={palette.muted} size={14} /></div>
      : <button type="button" aria-label={background ? "停止录音" : "结束录音并转写"}
      title="结束录音并转写" style={confirmButton} onClick={stop}>
      <ComposerIcon name="check" size={14} color="#fff" />
    </button>}
  </div>;
}

const button: CSSProperties = { display: "inline-flex", alignItems: "center", justifyContent: "center", border: 0,
  borderRadius: 6, background: "transparent", color: "inherit", padding: 3, cursor: "pointer", flexShrink: 0 };
const confirmButton: CSSProperties = { ...button, width: 24, height: 24, borderRadius: "50%", background: palette.accent, color: "#fff" };
const spinner: CSSProperties = { display: "grid", placeItems: "center", flexShrink: 0, width: 24, height: 24,
  borderRadius: "50%", background: palette.canvas };
const indicator: CSSProperties = { alignSelf: "center", display: "flex", alignItems: "center", gap: 8, minHeight: 36,
  width: 440, maxWidth: "100%", margin: "0 auto 4px", border: `1px solid ${palette.edge}`, borderRadius: 18,
  padding: "3px 5px 3px 8px", boxSizing: "border-box", boxShadow: "0px 5px 16px #161a3526",
  background: palette.paper, color: palette.ink, fontSize: 12 };
const composerIndicator: CSSProperties = { position: "absolute", bottom: "100%", left: 0, right: 0,
  maxWidth: "calc(100% - 12px)", marginBottom: 16, zIndex: 1 };
const wave: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 2, height: 21, flexShrink: 0 };
const noticeStyle: CSSProperties = { position: "fixed", right: 14, top: 44, zIndex: 30, pointerEvents: "none", maxWidth: "90%",
  border: `1px solid ${palette.edge}`, borderRadius: 8, boxShadow: "0px 5px 16px #161a3526",
  padding: "8px 11px", background: palette.paper, color: palette.ink, fontSize: 13 };
