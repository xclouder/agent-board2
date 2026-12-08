import { Buffer } from "buffer";
import type { BoardClient } from "@agentboard2/client";
import { dictationVocabulary, type Project } from "@agentboard2/protocol";
import { desktopDictationPreferences, desktopDictationWords, setDesktopDictationPreferences, subscribeDictationPreferences } from "./desktopDictationPreferences";
import { measureSpeech, watchDictationSilence, type MeterSample, type SpeechMeter } from "./desktopDictationSilence";
import { loadDesktopDictationWorklet, openDesktopMicrophone } from "./desktopMicrophone";
import { startDictationCleanup } from "./desktopDictationCleanup";
import { composingDictationKey } from "./desktopDictationBinding";

type Phase = "starting" | "listening" | "finishing" | "cleaning";
export type RecordingView = {
  phase: Phase; owner: object; level: number; preview: string; startedAt: number; stoppedAt?: number;
  targetLabel: string; targetVisible: boolean;
};
type Recording = {
  id: string;
  client: BoardClient;
  view: RecordingView;
  pending: Promise<void>;
  queued: number;
  samples: number;
  stopRequested: boolean;
  meter: SpeechMeter;
  stopSilenceWatch?: () => void;
  skipCleanup?: () => void;
  keyboardHeld?: boolean;
  vocabulary: string[];
  stream?: MediaStream;
  context?: AudioContext;
  node?: AudioWorkletNode;
  source?: MediaStreamAudioSourceNode;
  timer?: ReturnType<typeof setTimeout>;
  listeners: AbortController;
  onText(text: string, signal: AbortSignal): void | Promise<void>;
  onError(error: string): void;
};

const listeners = new Set<() => void>();
let current: Recording | undefined;
let microphoneTestOwner: object | undefined;
let notice: string | undefined;
let noticeTimer: ReturnType<typeof setTimeout> | undefined;

export function subscribeDesktopDictation(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function desktopDictationState(owner: object) {
  return current?.view.owner === owner ? current.view : isDesktopMicrophoneBusy() ? "busy" : undefined;
}

export function hiddenDesktopDictation() {
  return current && !current.view.targetVisible ? current.view : undefined;
}

export function activeDesktopDictation() {
  return current && { id: current.id, ...current.view };
}

export function setDesktopDictationKeyboardHeld(owner: object, held: boolean) {
  if (current?.view.owner === owner) current.keyboardHeld = held;
}

export function desktopDictationNotice() {
  return notice;
}

export function isDesktopMicrophoneBusy() {
  return !!(current || microphoneTestOwner);
}

export function reserveDesktopMicrophoneTest(owner: object) {
  if (isDesktopMicrophoneBusy()) return false;
  microphoneTestOwner = owner;
  publish();
  return true;
}

export function releaseDesktopMicrophoneTest(owner: object) {
  if (microphoneTestOwner !== owner) return;
  microphoneTestOwner = undefined;
  publish();
}

function publishNotice(message: string) {
  clearTimeout(noticeTimer);
  notice = message;
  publish();
  noticeTimer = setTimeout(() => { notice = undefined; publish(); }, 4000);
}

export function setDesktopDictationVisibility(owner: object, targetVisible: boolean) {
  if (current?.view.owner === owner && current.view.targetVisible !== targetVisible) update(current, { targetVisible });
}

function publish() {
  for (const listener of listeners) listener();
}

function update(recording: Recording, change: Partial<RecordingView>) {
  if (current !== recording) return;
  recording.view = { ...recording.view, ...change };
  publish();
}

function releaseCapture(recording: Recording) {
  recording.stream?.getTracks().forEach((track) => track.stop());
  recording.source?.disconnect();
  if (recording.node) {
    recording.node.port.onmessage = null;
    recording.node.onprocessorerror = null;
    recording.node.disconnect();
  }
  if (recording.context?.state !== "closed") void recording.context?.close().catch(() => {});
  recording.stream = undefined;
  recording.source = undefined;
  recording.node = undefined;
  recording.context = undefined;
}

function clear(recording: Recording) {
  if (current !== recording) return;
  current = undefined;
  clearTimeout(recording.timer);
  recording.stopSilenceWatch?.();
  recording.listeners.abort();
  releaseCapture(recording);
  publish();
}

function cancel(recording: Recording) {
  clear(recording);
  void recording.client.call("speech.record.cancel", { id: recording.id }).catch(() => {});
}

function fail(recording: Recording, error: unknown) {
  if (current !== recording) return;
  cancel(recording);
  const message = error instanceof DOMException && error.name === "NotAllowedError" ? "允许麦克风权限后才能语音输入"
    : error instanceof DOMException && error.name === "NotFoundError" ? "没有找到可用的麦克风"
      : error instanceof Error ? error.message : String(error);
  recording.onError(message);
}

async function finish(recording: Recording) {
  if (!recording.node) return;
  clearTimeout(recording.timer);
  releaseCapture(recording);
  try {
    await recording.pending;
    if (current !== recording) return;
    if (!recording.samples) { cancel(recording); return; }
    const { text, cleanup } = await recording.client.call("speech.record.finish", { id: recording.id });
    if (current !== recording) return;
    let finalText = text.trim();
    if (finalText && cleanup && finalText.length <= 20_000) {
      const job = startDictationCleanup(recording.client, finalText, recording.vocabulary);
      recording.skipCleanup = job.skip;
      const signal = recording.listeners.signal;
      signal.addEventListener("abort", job.skip, { once: true });
      update(recording, { phase: "cleaning", preview: finalText });
      const result = await job.result;
      signal.removeEventListener("abort", job.skip);
      recording.skipCleanup = undefined;
      if (current !== recording) return;
      if (result.status === "cleaned") finalText = result.text;
      else if (result.status === "failed") publishNotice("AI 修订失败，已保留原转写");
      else if (result.status === "timed-out") publishNotice("AI 修订超时，已保留原转写");
      update(recording, { phase: "finishing", preview: finalText });
    }
    if (finalText) await recording.onText(finalText, recording.listeners.signal);
    clear(recording);
  } catch (error) { fail(recording, error); }
}

function append(recording: Recording, pcm: ArrayBuffer, levels: readonly MeterSample[]) {
  if (recording.queued >= 24) { fail(recording, "发送录音超时，请检查主机连接"); return; }
  recording.samples += pcm.byteLength / 2;
  recording.queued++;
  recording.meter = measureSpeech(recording.meter, levels, performance.now());
  update(recording, { level: recording.meter.level });
  recording.pending = recording.pending.then(async () => {
    if (current !== recording) return;
    const { preview } = await recording.client.call("speech.record.append", { id: recording.id, pcm: Buffer.from(pcm).toString("base64") });
    if (preview !== recording.view.preview) update(recording, { preview });
  }).catch((error: unknown) => fail(recording, error)).finally(() => { recording.queued--; });
}

export async function startDesktopDictation(owner: object, client: BoardClient, callbacks: {
  targetLabel: string;
  project?: Pick<Project, "name" | "dictationTerms">;
  onText(text: string, signal: AbortSignal): void | Promise<void>;
  onError(error: string): void;
  onSetup(): void;
}) {
  if (isDesktopMicrophoneBusy()) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext || !window.AudioWorkletNode) {
    callbacks.onError("此设备或浏览器无法使用麦克风录音");
    return;
  }
  const mode = desktopDictationPreferences().mode;
  const words = desktopDictationWords(callbacks.project);
  const recording: Recording = {
    id: globalThis.crypto.randomUUID(), client, view: {
      owner, phase: "starting", level: 0, preview: "", startedAt: 0, targetLabel: callbacks.targetLabel, targetVisible: true,
    },
    pending: Promise.resolve(), queued: 0, samples: 0, stopRequested: false, listeners: new AbortController(),
    vocabulary: dictationVocabulary(words.terms).slice(0, 200),
    meter: { level: 0, noiseFloor: 0.008, lastSpeechAt: 0 },
    onText: callbacks.onText, onError: callbacks.onError,
  };
  current = recording;
  publish();
  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || composingDictationKey(event) || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
        event.target instanceof Element && event.target.closest("[data-dictation-shortcut-editor]")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!skipDesktopDictationCleanup(owner)) cancelDesktopDictation(owner);
  }, { capture: true, signal: recording.listeners.signal });
  window.addEventListener("pagehide", () => cancelDesktopDictation(owner), { signal: recording.listeners.signal });
  try {
    // Resume the audio context from the click or hold gesture before requesting the host.
    const context = new AudioContext({ sampleRate: 16_000 });
    recording.context = context;
    if (context.sampleRate !== 16_000) throw new Error("无法以语音模型支持的采样率录音");
    const running = context.resume();
    void running.catch(() => {});
    const { ready } = await client.call("speech.record.start", { id: recording.id, words });
    if (current !== recording) {
      if (ready) void client.call("speech.record.cancel", { id: recording.id }).catch(() => {});
      return;
    }
    if (!ready) { clear(recording); callbacks.onSetup(); return; }
    if (recording.stopRequested) { cancel(recording); return; }
    const requested = desktopDictationPreferences().microphone;
    const { stream, selected, fallback } = await openDesktopMicrophone(requested, recording.listeners.signal);
    if (current !== recording) { stream.getTracks().forEach((track) => track.stop()); return; }
    recording.stream = stream;
    if (recording.stopRequested) { cancel(recording); return; }
    if (fallback) publishNotice("所选麦克风不可用，已使用系统默认麦克风");
    else if (requested && selected && (selected.deviceId !== requested.deviceId || selected.label !== requested.label ||
        selected.groupId !== requested.groupId || selected.uniqueLabel !== requested.uniqueLabel) &&
        desktopDictationPreferences().microphone === requested) {
      setDesktopDictationPreferences({ microphone: selected });
    }
    for (const track of stream.getAudioTracks()) track.addEventListener("ended", () => {
      if (current !== recording) return;
      if (recording.view.phase === "listening") stopDesktopDictation(owner);
      else if (recording.view.phase === "starting") fail(recording, "录音设备已断开，请重新开始录音");
    }, { once: true, signal: recording.listeners.signal });
    await Promise.all([running, loadDesktopDictationWorklet(context)]);
    if (current !== recording) return;
    if (recording.stopRequested) { cancel(recording); return; }
    if (!stream.getAudioTracks().some((track) => track.readyState === "live")) throw new Error("录音设备已断开，请重新开始录音");
    const node = new AudioWorkletNode(context, "agentboard-dictation", { channelCount: 1, channelCountMode: "explicit" });
    recording.node = node;
    node.port.onmessage = ({ data }: MessageEvent<{ pcm?: ArrayBuffer; levels?: MeterSample[]; done?: boolean }>) => {
      if (current !== recording) return;
      if (data.pcm) append(recording, data.pcm, data.levels ?? []);
      if (data.done) void finish(recording);
    };
    node.onprocessorerror = () => fail(recording, "无法从麦克风读取录音");
    recording.source = context.createMediaStreamSource(stream);
    recording.source.connect(node);
    node.connect(context.destination);
    recording.timer = setTimeout(() => stopDesktopDictation(owner), 179_000);
    update(recording, { phase: "listening", startedAt: Date.now() });
    if (mode !== "hold") followSilencePreference(recording);
  } catch (error) { fail(recording, error); }
}

function followSilencePreference(recording: Recording) {
  let seconds: number | null | undefined;
  let unwatch: (() => void) | undefined;
  function refresh() {
    const next = desktopDictationPreferences().silenceSeconds;
    if (seconds === next) return;
    seconds = next;
    unwatch?.();
    unwatch = next === null ? undefined : watchDictationSilence(() => recording.keyboardHeld ? performance.now() : recording.meter.lastSpeechAt, next * 1000, () => {
      if (current === recording && stopDesktopDictation(recording.view.owner)) publishNotice(`静音达到 ${next} 秒，已停止录音`);
    });
  }
  const unsubscribe = subscribeDictationPreferences(refresh);
  recording.stopSilenceWatch = () => { unwatch?.(); unsubscribe(); };
  refresh();
}

export function stopDesktopDictation(owner: object) {
  const recording = current;
  if (!recording || recording.view.owner !== owner || recording.view.phase === "finishing" || recording.view.phase === "cleaning") return false;
  if (!recording.node) {
    recording.stopRequested = true;
    return true;
  }
  update(recording, { phase: "finishing", level: 0, stoppedAt: Date.now() });
  recording.stopSilenceWatch?.();
  recording.stopSilenceWatch = undefined;
  clearTimeout(recording.timer);
  // The worklet flushes its last partial block before acknowledging the stop.
  recording.node.port.postMessage("stop");
  recording.timer = setTimeout(() => { void finish(recording); }, 350);
  return true;
}

export function cancelDesktopDictation(owner: object) {
  if (current?.view.owner === owner) { cancel(current); return true; }
  return false;
}

export function skipDesktopDictationCleanup(owner: object) {
  if (current?.view.owner !== owner || !current.skipCleanup) return false;
  current.skipCleanup();
  return true;
}
