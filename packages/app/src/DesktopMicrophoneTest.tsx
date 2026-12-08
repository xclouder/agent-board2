import { Buffer } from "buffer";
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import type { BoardClient } from "@agentboard2/client";
import { dictationVocabulary, type DictationCleanupResult, type Params, type Project } from "@agentboard2/protocol";
import { startDictationCleanup } from "./desktopDictationCleanup";
import { desktopDictationPreferences, desktopDictationWords } from "./desktopDictationPreferences";
import { loadDesktopDictationWorklet, openDesktopMicrophone } from "./desktopMicrophone";
import { isDesktopMicrophoneBusy, releaseDesktopMicrophoneTest, reserveDesktopMicrophoneTest,
  subscribeDesktopDictation } from "./desktopSpeechSession";
import { measureSpeech, type MeterSample, type SpeechMeter } from "./desktopDictationSilence";
import { Button, ErrorText, palette } from "./ui";

const maxSeconds = 10;
type Run = {
  owner: object;
  abort: AbortController;
  stopCapture(): void;
  stop?(): void;
  audio?: string;
  processing: boolean;
  playing: boolean;
};
type Result = { waveform: string; heardSpeech: boolean; transcript?: string; cleanup?: boolean; vocabulary?: string[] };

function wav(frames: readonly ArrayBuffer[]): Blob {
  const bytes = frames.reduce((length, frame) => length + frame.byteLength, 0);
  const audio = new Uint8Array(44 + bytes);
  const header = new DataView(audio.buffer);
  audio.set([82, 73, 70, 70], 0);       // RIFF
  header.setUint32(4, 36 + bytes, true);
  audio.set([87, 65, 86, 69, 102, 109, 116, 32], 8); // WAVEfmt
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, 16000, true);
  header.setUint32(28, 32000, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  audio.set([100, 97, 116, 97], 36);     // data
  header.setUint32(40, bytes, true);
  let offset = 44;
  for (const frame of frames) {
    audio.set(new Uint8Array(frame), offset);
    offset += frame.byteLength;
  }
  return new Blob([audio], { type: "audio/wav" });
}

async function transcribeTest(client: BoardClient, frames: readonly ArrayBuffer[], words: Params<"speech.record.start">["words"], signal: AbortSignal) {
  const id = crypto.randomUUID();
  const cancel = () => void client.call("speech.record.cancel", { id }).catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const { ready } = await client.call("speech.record.start", { id, words });
    signal.throwIfAborted();
    if (!ready) return;
    for (const frame of frames) {
      signal.throwIfAborted();
      await client.call("speech.record.append", { id, pcm: Buffer.from(frame).toString("base64") });
    }
    signal.throwIfAborted();
    return await client.call("speech.record.finish", { id });
  } catch (error) {
    cancel();
    throw error;
  } finally { signal.removeEventListener("abort", cancel); }
}

export function DesktopMicrophoneTest({ client, modelLabel, project, disabled = false }: {
  client?: BoardClient; modelLabel?: string; project?: Project; disabled?: boolean;
}) {
  const busy = useSyncExternalStore(subscribeDesktopDictation, isDesktopMicrophoneBusy);
  const [phase, setPhase] = useState<"starting" | "recording" | "finishing">();
  const [level, setLevel] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [result, setResult] = useState<Result>();
  const [cleanupResult, setCleanupResult] = useState<DictationCleanupResult | "working">();
  const [playback, setPlayback] = useState({ seconds: 0, duration: 0, playing: false });
  const [error, setError] = useState<string>();
  const [usedDefault, setUsedDefault] = useState(false);
  const run = useRef<Run>(undefined);
  const player = useRef<HTMLAudioElement>(null);

  function release() {
    const current = run.current;
    if (!current) return;
    run.current = undefined;
    current.abort.abort();
    player.current?.pause();
    current.stopCapture();
    if (current.audio) URL.revokeObjectURL(current.audio);
    releaseDesktopMicrophoneTest(current.owner);
  }

  useEffect(() => release, []);

  function releaseIfIdle(current: Run) {
    if (!current.playing && !current.processing) releaseDesktopMicrophoneTest(current.owner);
  }

  async function start() {
    if (busy || disabled) return;
    release();
    const owner = {};
    if (!reserveDesktopMicrophoneTest(owner)) return;
    const abort = new AbortController();
    let context: AudioContext | undefined;
    let stream: MediaStream | undefined;
    let node: AudioWorkletNode | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let clock: ReturnType<typeof setInterval> | undefined;
    const current: Run = { owner, abort, processing: true, playing: false, stopCapture() {
      clearTimeout(timeout);
      clearInterval(clock);
      stream?.getTracks().forEach((track) => track.stop());
      if (node) {
        node.port.onmessage = null;
        node.onprocessorerror = null;
        node.disconnect();
        node = undefined;
      }
      if (context && context.state !== "closed") void context.close().catch(() => {});
      context = undefined;
    } };
    run.current = current;
    const frames: ArrayBuffer[] = [];
    const words = desktopDictationWords(project);
    let meter: SpeechMeter = { level: 0, noiseFloor: 0.008, lastSpeechAt: 0 };
    let heardSpeech = false;
    setResult(undefined);
    setCleanupResult(undefined);
    setPlayback({ seconds: 0, duration: 0, playing: false });
    setError(undefined);
    setUsedDefault(false);
    setPhase("starting");
    setSeconds(0);
    setLevel(0);

    function reportError(reason: unknown) {
      if (abort.signal.aborted) return;
      release();
      setPhase(undefined);
      setError(reason instanceof Error ? reason.message : String(reason));
    }

    async function finish() {
      if (!node || abort.signal.aborted) return;
      current.stopCapture();
      let audio: string | undefined;
      if (frames.length) {
        audio = URL.createObjectURL(wav(frames));
        current.audio = audio;
        current.playing = true;
        setResult({ waveform: audio, heardSpeech });
      }
      try {
        if (audio && client && modelLabel) {
          const speech = await transcribeTest(client, frames, words, abort.signal);
          if (!abort.signal.aborted) setResult({ waveform: audio, heardSpeech, transcript: speech?.text,
            cleanup: speech?.cleanup, vocabulary: dictationVocabulary(words.terms).slice(0, 200) });
        }
      } catch (reason) {
        if (!abort.signal.aborted) setError(reason instanceof Error ? reason.message : "模型无法转写测试录音");
      } finally {
        if (!abort.signal.aborted) {
          setPhase(undefined);
          // Replay remains available locally after the recording and transcription finish.
          current.processing = false;
          releaseIfIdle(current);
        }
      }
    }

    try {
      context = new AudioContext({ sampleRate: 16000 });
      if (context.sampleRate !== 16000) throw new Error("无法以语音模型支持的采样率录音");
      const running = context.resume();
      void running.catch(() => {});
      const capture = await openDesktopMicrophone(desktopDictationPreferences().microphone, abort.signal);
      stream = capture.stream;
      if (abort.signal.aborted) { current.stopCapture(); return; }
      setUsedDefault(capture.fallback);
      await Promise.all([running, loadDesktopDictationWorklet(context)]);
      if (abort.signal.aborted) return;
      if (!stream.getAudioTracks().some((track) => track.readyState === "live")) throw new Error("麦克风已断开");
      node = new AudioWorkletNode(context, "agentboard-dictation", { channelCount: 1, channelCountMode: "explicit" });
      node.onprocessorerror = () => reportError("无法读取麦克风录音");
      node.port.onmessage = ({ data }: MessageEvent<{ pcm?: ArrayBuffer; levels?: MeterSample[]; done?: boolean }>) => {
        if (abort.signal.aborted) return;
        if (data.pcm) {
          frames.push(data.pcm);
          meter = measureSpeech(meter, data.levels ?? [], performance.now());
          heardSpeech ||= meter.lastSpeechAt > 0;
          setLevel(meter.level);
        }
        if (data.done) void finish();
      };
      context.createMediaStreamSource(stream).connect(node);
      node.connect(context.destination);

      const startedAt = performance.now();
      current.stop = () => {
        if (!node || abort.signal.aborted) return;
        current.stop = undefined;
        clearTimeout(timeout);
        clearInterval(clock);
        setPhase("finishing");
        node.port.postMessage("stop");
        timeout = setTimeout(() => void finish(), 350);
      };
      for (const track of stream.getAudioTracks()) track.addEventListener("ended", () => current.stop?.(), { once: true, signal: abort.signal });
      clock = setInterval(() => setSeconds(Math.floor((performance.now() - startedAt) / 1000)), 250);
      timeout = setTimeout(current.stop, maxSeconds * 1000);
      setPhase("recording");
    } catch (reason) { reportError(reason); }
  }

  const playbackStopped = () => {
    const current = run.current;
    if (!current) return;
    current.playing = false;
    setPlayback((progress) => ({ ...progress, playing: false }));
    releaseIfIdle(current);
  };
  const play = () => {
    const audio = player.current;
    if (!audio) return;
    audio.currentTime = 0;
    void audio.play().catch(playbackStopped);
  };

  async function tryCleanup() {
    const current = run.current;
    const text = result?.transcript?.trim();
    if (!client || !current || !text || cleanupResult === "working") return;
    const { signal } = current.abort;
    const job = startDictationCleanup(client, text, result?.vocabulary);
    setCleanupResult("working");
    signal.addEventListener("abort", job.skip, { once: true });
    const output = await job.result;
    signal.removeEventListener("abort", job.skip);
    if (run.current === current && !signal.aborted) setCleanupResult(output);
  }

  return <div style={{ display: "contents" }}>
    <Button disabled={busy || disabled} onPress={() => void start()}>{result ? "重新测试" : "测试麦克风"}</Button>
    <ErrorText error={error} />
    {usedDefault && <span style={testRow}>本次测试使用系统默认麦克风。</span>}
    {phase === "starting" && <span role="status" style={testRow}>正在启动麦克风</span>}
    {phase === "recording" && <div style={testRow}>
      <span>正在录音 0:{String(seconds).padStart(2, "0")} / 0:10</span>
      <meter aria-label="麦克风音量" value={level} min={0} max={1} />
      <Button kind="ghost" onPress={() => run.current?.stop?.()}>停止测试录音</Button>
    </div>}
    {phase === "finishing" && <span role="status" style={testRow}>{modelLabel ? `${modelLabel} 正在转写测试录音` : "正在准备回放"}</span>}
    {result && <div style={resultStyle}>
      <span>{result.heardSpeech ? "音量正常" : "音量较低"}</span>
      <audio key={result.waveform} ref={player} src={result.waveform} aria-label="麦克风测试回放" style={{ display: "none" }}
        onLoadedMetadata={(event) => {
          setPlayback({ seconds: 0, duration: event.currentTarget.duration || 0, playing: false });
          if (run.current?.playing) play();
        }} onEnded={playbackStopped} onPause={playbackStopped} onError={playbackStopped}
        onTimeUpdate={(event) => {
          const seconds = event.currentTarget.currentTime;
          setPlayback((progress) => ({ ...progress, seconds }));
        }}
        onPlay={(event) => {
          const current = run.current;
          if (!current) return;
          if (!current.playing && !current.processing && !reserveDesktopMicrophoneTest(current.owner)) event.currentTarget.pause();
          else {
            current.playing = true;
            setPlayback((progress) => ({ ...progress, playing: true }));
          }
        }} />
      <div style={testRow}>
        {playback.playing ? <>
          <span>正在回放 {Math.floor(playback.seconds)} 秒</span>
          <progress aria-label="回放进度" value={playback.seconds} max={playback.duration || 1} style={{ minWidth: 90, flex: 1 }} />
          <Button kind="ghost" onPress={() => player.current?.pause()}>跳过回放</Button>
        </> : <Button kind="ghost" disabled={busy && !run.current?.processing} onPress={play}>再听一次</Button>}
      </div>
      {result.transcript !== undefined && <span data-microphone-test-transcript>
        {result.transcript || "未识别到文字"}
      </span>}
      {client && result.cleanup && !!result.transcript?.trim() && (!cleanupResult || cleanupResult === "working") &&
        <Button kind="ghost" disabled={cleanupResult === "working"} onPress={() => void tryCleanup()}>
          {cleanupResult === "working" ? "正在试用修订" : "试用修订"}
        </Button>}
      {cleanupResult && cleanupResult !== "working" && <div role="status" style={{ ...resultStyle, background: palette.paper }}>
        {cleanupResult.status === "cleaned" ? <><small>修订后</small><span>{cleanupResult.text}</span></>
          : <span>{cleanupResult.status === "timed-out" ? "修订超时" : cleanupResult.status === "off" ? "AI 修订已关闭"
            : "修订失败"}，已保留原转写。</span>}
      </div>}
    </div>}
  </div>;
}

const testRow: CSSProperties = { display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10, flexBasis: "100%", fontSize: 13 };
const resultStyle: CSSProperties = { display: "flex", flexDirection: "column", gap: 6, padding: 8, maxWidth: "100%", flexBasis: "100%",
  background: palette.canvas, border: `1px solid ${palette.edge}`, borderRadius: 6 };
