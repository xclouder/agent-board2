import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, statSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { dictationVocabulary, type DictationSetup, type Params } from "@agentboard2/protocol";
import type { TranscribeModel, Session } from "transcribe-cpp";
import { readJson, writeJson } from "./store.js";
import { removeFillerWords } from "./dictation/dictation-filler-words.js";
import { preloadDictationEnglishWords } from "./dictation/dictation-near-miss.js";
import { createDictationDictionary } from "./dictation/dictation-term-spelling.js";

const modelCatalog = [
  { id: "parakeet-tdt-0.6b-v3-int8", label: "Parakeet TDT v3", recommended: true,
    source: "parakeet-tdt-0.6b-v3-gguf/resolve/85ac09ea12fc4b1112fa76810059364bc6adc9de/parakeet-tdt-0.6b-v3-Q8_0.gguf",
    sizeBytes: 739_508_576, sha: "5859f77944efcd8eafa23a6350731960b2b55b2203df51f319665c807d802cc7" },
  { id: "parakeet-unified-en-0.6b", label: "Parakeet Unified EN",
    source: "parakeet-unified-en-0.6b-gguf/resolve/843b1b175ace04f5a89d379c79e2518c0d065b25/parakeet-unified-en-0.6b-Q8_0.gguf",
    sizeBytes: 731_357_568, sha: "4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795" },
  { id: "parakeet-tdt-0.6b-v2-int8", label: "Parakeet TDT v2",
    source: "parakeet-tdt-0.6b-v2-gguf/resolve/07cee0616125a08ef619729bb47f40ef747e4bc4/parakeet-tdt-0.6b-v2-Q8_0.gguf",
    sizeBytes: 729_574_912, sha: "f0d0e99cebb6d3b83f1f7069b82b5d3c2e39a54545b0da039cb4bafd9c4e5caa" },
  { id: "whisper-tiny", label: "Whisper Tiny",
    source: "whisper-tiny-gguf/resolve/6687f30c99641ee265df421e582354adbc8848fc/whisper-tiny-Q8_0.gguf",
    sizeBytes: 45_981_088, sha: "325b9c7997cd1eff81ef709d55766565e71be696130cc3a3d444713798706834" },
  { id: "whisper-large-v3-turbo", label: "Whisper Large v3 Turbo",
    source: "whisper-large-v3-turbo-gguf/resolve/5eaf945c7978e564bae5b28a5b1639dd93c2bfb1/whisper-large-v3-turbo-Q8_0.gguf",
    sizeBytes: 886_381_760, sha: "b2e30cc286bc9f3aba4db9099fc7403543497c05ce7100d0d83091ddfd25a183" },
  { id: "sense-voice-zh-en-ja-ko-yue", label: "SenseVoice",
    source: "SenseVoiceSmall-gguf/resolve/4a08b8e900b38a977e32eb08d5d0697d6e72ba04/SenseVoiceSmall-Q8_0.gguf",
    sizeBytes: 252_684_608, sha: "6c759ee4c9748c9b3f7a5a60ca74f0f7e685fb9d45d1378fce7cfd62f59adf29" },
  { id: "nemotron-3.5-asr-streaming-0.6b", label: "Nemotron 3.5",
    source: "nemotron-3.5-asr-streaming-0.6b-gguf/resolve/6d44e540bc31b0de1dbe174a3cea87f53a7f22fb/nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf",
    sizeBytes: 751_094_240, sha: "b94545b313b3223fda7b2857a52681da813935c2127643d1e9ff0c23d988089c" },
] as const;

type Model = typeof modelCatalog[number];
type Settings = Pick<DictationSetup, "enabled" | "selectedModelId">;
type Download = { received: number; error?: string };
type Recording = {
  id: string;
  model: Model;
  audio: Buffer[];
  bytes: number;
  previewAt: number;
  preview: string;
  previewing: boolean;
  finished: boolean;
  abort: AbortController;
  vocabulary?: string[];
  words?: Params<"speech.record.start">["words"];
  correctionWord?: string;
  dispose(): void;
};
const rate = 16_000;
const bytesPerSecond = rate * 2;
const clipSeconds = 24;
const recordLimit = 180 * bytesPerSecond;
const englishModels = new Set(["parakeet-unified-en-0.6b", "parakeet-tdt-0.6b-v2-int8"]);
const scriptLanguages = [
  ["ja", /[\p{Script=Hiragana}\p{Script=Katakana}]/u],
  ["ko", /\p{Script=Hangul}/u],
  ["zh", /\p{Script=Han}/u],
] as const;

export const supportsHostDictation = [
  "darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-x64",
].includes(process.platform + "-" + process.arch);

async function cleanTranscript(text: string, languages: ReadonlySet<string>, recording: Recording) {
  const { words, model, correctionWord } = recording;
  if (!text || !words) return text;
  const fallback = englishModels.has(model.id) ? "en" : scriptLanguages.find(([, pattern]) => pattern.test(text))?.[0];
  const spoken = languages.size ? [...languages] : fallback ? [fallback] : undefined;
  if ((!spoken || spoken.includes("en")) && words.terms.some(({ hint }) => !hint)) await preloadDictationEnglishWords();
  const withoutFillers = words.removeFillers ? removeFillerWords(text, spoken, correctionWord) : text;
  return createDictationDictionary(words.terms, spoken)?.(withoutFillers) ?? withoutFillers;
}

export class HostDictation {
  private readonly root: string;
  private readonly config: string;
  private readonly recordings = new Map<string, Recording>();
  private readonly downloads = new Map<string, Download>();
  private readonly downloadTasks = new Set<Promise<void>>();
  private readonly shutdown = new AbortController();
  private decoding: Promise<unknown> = Promise.resolve();
  private pendingDecodes = 0;
  private loaded?: { id: string; model: TranscribeModel; session: Session };

  constructor(home: string) {
    this.root = join(home, "speech-models");
    this.config = join(home, "dictation.json");
  }

  get activeRecording() { return this.recordings.size > 0; }

  setup(): DictationSetup {
    const settings = readJson<Settings>(this.config, () => ({ enabled: false }));
    return { ...settings, models: modelCatalog.map((model) => {
      const { id, label, sizeBytes } = model;
      const download = this.downloads.get(id);
      const status = this.installed(model) ? "ready" : download?.error ? "error" : download ? "downloading" : "missing";
      return { id, label, sizeBytes, status, recommended: "recommended" in model ? model.recommended : undefined,
        progress: status === "downloading" && download ? download.received / sizeBytes : undefined,
        error: status === "error" ? download?.error : undefined };
    }) };
  }

  configure({ enabled, modelId }: Params<"speech.configure">): DictationSetup {
    const current = readJson<Settings>(this.config, () => ({ enabled: false }));
    if (modelId && !this.installed(this.model(modelId))) throw new Error("请先下载语音模型");
    const settings = { enabled: enabled ?? (modelId ? true : current.enabled), selectedModelId: modelId ?? current.selectedModelId };
    writeJson(this.config, settings);
    return this.setup();
  }

  download(modelId: string): DictationSetup {
    if (!supportsHostDictation) throw new Error("此电脑不支持本地语音模型");
    const model = this.model(modelId);
    const current = this.downloads.get(modelId);
    if (this.installed(model) || current && !current.error) return this.setup();
    if ([...this.downloads.values()].filter((download) => !download.error).length >= 2) {
      throw new Error("请等待当前语音模型下载完成");
    }
    const entry = { received: 0 };
    this.downloads.set(modelId, entry);
    const task = this.fetchModel(model, entry).then(
      () => { this.downloads.delete(modelId); },
      (error: unknown) => { this.downloads.set(modelId, { received: entry.received, error: error instanceof Error ? error.message : String(error) }); },
    ).finally(() => { this.downloadTasks.delete(task); });
    this.downloadTasks.add(task);
    return this.setup();
  }

  start(owner: string, id: string, peer: AbortSignal, words?: Params<"speech.record.start">["words"], correctionWord?: string) {
    if (!supportsHostDictation) throw new Error("此电脑不支持本地语音模型");
    const setup = readJson<Settings>(this.config, () => ({ enabled: false }));
    const model = setup.enabled && modelCatalog.find(({ id }) => id === setup.selectedModelId);
    if (!model || !this.installed(model)) return { ready: false };
    peer.throwIfAborted();
    if (this.recordings.get(owner)?.id === id) return { ready: true };
    if (this.recordings.size >= 3 && !this.recordings.has(owner)) throw new Error("电脑正在处理其他录音");
    this.cancel(owner);
    const abort = new AbortController();
    const expire = () => { this.cancel(owner, id); };
    const timer = setTimeout(expire, 300_000);
    timer.unref();
    peer.addEventListener("abort", expire, { once: true });
    if (words?.terms.some(({ hint }) => !hint)) void preloadDictationEnglishWords();
    this.recordings.set(owner, {
      id, model, audio: [], bytes: 0, preview: "", previewAt: 0, previewing: false, finished: false, abort,
      vocabulary: words && dictationVocabulary(words.terms), words, correctionWord,
      dispose: () => { clearTimeout(timer); peer.removeEventListener("abort", expire); abort.abort(); },
    });
    return { ready: true };
  }

  append(owner: string, { id, pcm }: Params<"speech.record.append">) {
    const recording = this.active(owner, id);
    const bytes = Buffer.from(pcm, "base64");
    if (recording.finished || !bytes.length || bytes.length % 2 !== 0 || bytes.toString("base64") !== pcm) {
      throw new Error("录音数据格式无效");
    }
    if (recording.bytes + bytes.length > recordLimit || recording.audio.length >= 1500) {
      this.cancel(owner, id);
      throw new Error("本次录音已达到 3 分钟上限");
    }
    recording.audio.push(bytes);
    recording.bytes += bytes.length;
    if (this.pendingDecodes === 0 && !recording.previewing && recording.bytes <= clipSeconds * bytesPerSecond &&
        recording.bytes - recording.previewAt >= 4 * bytesPerSecond) {
      recording.previewAt = recording.bytes;
      recording.previewing = true;
      const input = Buffer.concat(recording.audio, recording.bytes);
      void this.decode(recording, input).then((text) => { recording.preview = text; })
        .catch(() => {}).finally(() => { recording.previewing = false; });
    }
    return { preview: recording.preview };
  }

  async finish(owner: string, id: string) {
    const recording = this.active(owner, id);
    if (recording.finished) throw new Error("录音正在转写");
    recording.finished = true;
    try {
      const text = await this.decode(recording, Buffer.concat(recording.audio, recording.bytes));
      recording.abort.signal.throwIfAborted();
      return { text };
    } finally {
      this.cancel(owner, id);
    }
  }

  cancel(owner: string, id?: string): boolean {
    const recording = this.recordings.get(owner);
    if (!recording || id && recording.id !== id) return false;
    this.recordings.delete(owner);
    recording.dispose();
    recording.audio.length = 0;
    return true;
  }

  close() {
    this.shutdown.abort();
    for (const owner of this.recordings.keys()) this.cancel(owner);
    return Promise.all([this.decoding, ...this.downloadTasks]).finally(() => {
      this.loaded?.session.dispose();
      this.loaded?.model.dispose();
      this.loaded = undefined;
    });
  }

  private model(id: string): Model {
    const model = modelCatalog.find((entry) => entry.id === id);
    if (!model) throw new Error("未知的语音模型");
    return model;
  }

  private path(model: Model) { return join(this.root, model.id + ".gguf"); }

  private installed(model: Model) {
    const info = statSync(this.path(model), { throwIfNoEntry: false });
    return Boolean(info?.isFile() && info.size === model.sizeBytes);
  }

  private async fetchModel(model: Model, entry: Download) {
    await mkdir(this.root, { recursive: true });
    const path = this.path(model);
    const temp = path + "." + randomUUID() + ".tmp";
    const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(30 * 60_000)]);
    try {
      const response = await fetch("https://huggingface.co/handy-computer/" + model.source + "?download=true", { signal });
      if (!response.ok || !response.body) throw new Error("语音模型下载失败 (" + response.status + ")");
      const hash = createHash("sha256");
      const verify = new Transform({
        transform(bytes: Buffer, _encoding, done) {
          entry.received += bytes.length;
          if (entry.received > model.sizeBytes) { done(new Error("语音模型文件大小不匹配")); return; }
          hash.update(bytes);
          done(null, bytes);
        },
      });
      await pipeline(Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>), verify, createWriteStream(temp, { flags: "wx" }), { signal });
      if (entry.received !== model.sizeBytes || hash.digest("hex") !== model.sha) throw new Error("语音模型校验失败");
      signal.throwIfAborted();
      await rename(temp, path);
    } finally {
      await rm(temp, { force: true });
    }
  }

  private active(owner: string, id: string) {
    const recording = this.recordings.get(owner);
    if (!recording || recording.id !== id) throw new Error("录音已结束，请重新开始");
    return recording;
  }

  private decode(recording: Recording, bytes: Buffer): Promise<string> {
    if (this.pendingDecodes >= 6) return Promise.reject(new Error("电脑正在转写其他录音，请稍后重试"));
    this.pendingDecodes++;
    const signal = recording.abort.signal;
    let audioBytes = bytes;
    const releaseQueuedAudio = () => { audioBytes = Buffer.alloc(0); };
    signal.addEventListener("abort", releaseQueuedAudio, { once: true });
    const job = this.decoding.then(async () => {
      signal.throwIfAborted();
      const bytes = audioBytes;
      const parts: string[] = [];
      const languages = new Set<string>();
      const append = (result: { text: string; language: string } | undefined) => {
        if (!result?.text.trim()) return;
        parts.push(result.text.trim());
        const language = result.language.trim().toLowerCase().split(/[-_]/u)[0];
        if (/^[a-z]{2,3}$/u.test(language)) languages.add(language);
      };
      const clipBytes = clipSeconds * bytesPerSecond;
      for (let offset = 0; offset < bytes.length; offset += clipBytes) {
        const end = Math.min(offset + clipBytes, bytes.length);
        const audio = new Float32Array((end - offset) / 2);
        let strongest = 0;
        for (let i = 0; i < audio.length; i++) {
          const value = bytes.readInt16LE(offset + i * 2) / 32768;
          audio[i] = value;
          strongest = Math.max(strongest, Math.abs(value));
        }
        if (strongest < 0.007) continue;
        const engine = await import("transcribe-cpp");
        if (this.loaded?.id !== recording.model.id) {
          this.loaded?.session.dispose();
          this.loaded?.model.dispose();
          this.loaded = undefined;
          const model = await engine.TranscribeModel.load(this.path(recording.model));
          try {
            this.loaded = { id: recording.model.id, model, session: model.createSession({ nThreads: Math.min(8, availableParallelism()) }) };
          } catch (error) { model.dispose(); throw error; }
        }
        signal.throwIfAborted();
        try {
          const { vocabulary } = recording;
          const prompt = vocabulary?.length && this.loaded.model.supports("context_prompt") ? `${vocabulary.toReversed().join(", ")}.` : undefined;
          const result = await this.loaded.session.run(audio, { timestamps: "none", signal, prompt });
          append(result);
        } catch (error) {
          if (!(error instanceof engine.OutputTruncated)) throw error;
          append(error.partialResult);
        }
      }
      return cleanTranscript(parts.join(" "), languages, recording);
    }).finally(() => {
      signal.removeEventListener("abort", releaseQueuedAudio);
      this.pendingDecodes--;
    });
    this.decoding = job.catch(() => {});
    return job;
  }
}
