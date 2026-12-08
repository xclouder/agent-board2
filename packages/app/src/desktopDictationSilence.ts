export type MeterSample = { rms: number; peak: number };
export type SpeechMeter = { level: number; noiseFloor: number; lastSpeechAt: number };

export function measureSpeech(meter: SpeechMeter, samples: readonly MeterSample[], at: number): SpeechMeter {
  let { noiseFloor, level, lastSpeechAt } = meter;
  for (const { rms, peak } of samples) {
    const raw = Math.min(1, Math.max(0, (rms - noiseFloor) / 0.16));
    level += (raw - level) * (raw > level ? 0.58 : 0.2);
    if (level >= 0.1 || peak >= 0.18) lastSpeechAt = at;
    // Brief or sustained speech must not raise the ambient floor used to detect it.
    else noiseFloor = Math.max(0.004, noiseFloor * 0.96 + Math.min(rms, noiseFloor * 2) * 0.04);
  }
  return { noiseFloor, level, lastSpeechAt };
}

export function watchDictationSilence(getLastSpeechAt: () => number, silenceMs: number, onSilence: () => void) {
  const started = performance.now();
  let timer: ReturnType<typeof setTimeout>;
  const check = () => {
    const remaining = Math.max(started, getLastSpeechAt()) + silenceMs - performance.now();
    if (remaining > 0) timer = setTimeout(check, remaining);
    else onSilence();
  };
  timer = setTimeout(check, silenceMs);
  return () => clearTimeout(timer);
}
