import { afterEach, expect, it, vi } from "vitest";
import { listMicrophones, resolveDesktopMicrophone } from "./desktopMicrophone";
import { measureSpeech, watchDictationSilence } from "./desktopDictationSilence";

afterEach(() => vi.useRealTimers());

it("keeps unknown device enumeration distinct from an unplugged microphone", () => {
  const saved = { deviceId: "old-id", label: "Headset", groupId: "headset-group", uniqueLabel: true };
  const devices = listMicrophones([
    { kind: "audioinput", deviceId: "default", label: "Default - Headset" },
    { kind: "audioinput", deviceId: "", label: "" },
    { kind: "audioinput", deviceId: "new-id", label: "Headset", groupId: "headset-group" },
    { kind: "audioinput", deviceId: "communications", label: "Default communications" },
    { kind: "audiooutput", deviceId: "speaker", label: "Speaker" },
  ]);
  expect(devices).toEqual([{ deviceId: "new-id", label: "Headset", groupId: "headset-group", uniqueLabel: true }]);
  expect(resolveDesktopMicrophone(saved, [])).toEqual({ selected: saved, missing: false });
  expect(resolveDesktopMicrophone(saved, devices)).toEqual({ selected: devices[0], missing: false });
  expect(resolveDesktopMicrophone({ ...saved, uniqueLabel: false }, [
    { deviceId: "other", label: "Headset", groupId: "other-group", uniqueLabel: true },
  ]))
    .toEqual({ selected: null, missing: true });
});

it("uses speech and elapsed time to stop, and can cancel the silence timer", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  let meter = { level: 0, noiseFloor: 0.008, lastSpeechAt: 0 };
  const stop = vi.fn();
  watchDictationSilence(() => meter.lastSpeechAt, 30_000, stop);

  vi.advanceTimersByTime(25_000);
  meter = measureSpeech(meter, [{ rms: 0.006, peak: 0.016 }], performance.now());
  expect(meter.lastSpeechAt).toBe(0);
  meter = measureSpeech(meter, [{ rms: 0.07, peak: 0.31 }], performance.now());
  expect(meter.lastSpeechAt).toBe(25_000);

  vi.advanceTimersByTime(29_999);
  expect(stop).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(stop).toHaveBeenCalledTimes(1);
  const cancel = watchDictationSilence(() => meter.lastSpeechAt, 30_000, stop);
  cancel();
  vi.advanceTimersByTime(90_000);
  expect(stop).toHaveBeenCalledTimes(1);
});

it("keeps sustained quiet speech from becoming the ambient noise floor", () => {
  let meter = { level: 0, noiseFloor: 0.008, lastSpeechAt: 0 };
  const quiet = Array.from({ length: 4 }, () => ({ rms: 0.04, peak: 0.11 }));
  for (let now = 200; now <= 60_000; now += 200) meter = measureSpeech(meter, quiet, now);
  expect(meter.lastSpeechAt).toBe(60_000);
  expect(meter.noiseFloor).toBeLessThan(0.02);
});
