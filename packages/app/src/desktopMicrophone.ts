import { microphoneId, type DesktopMicrophone } from "./desktopDictationPreferences";

type EnumeratedMicrophone = Pick<MediaDeviceInfo, "deviceId" | "kind" | "label"> & Partial<Pick<MediaDeviceInfo, "groupId">>;
export function listMicrophones(devices: readonly EnumeratedMicrophone[]): DesktopMicrophone[] {
  const microphones = new Map<string, DesktopMicrophone>();
  const labels = new Map<string, number>();
  for (const device of devices) {
    if (device.kind !== "audioinput") continue;
    const id = microphoneId(device.deviceId);
    if (!id || microphones.has(id)) continue;
    const label = device.label.trim();
    if (label) labels.set(label.toLowerCase(), (labels.get(label.toLowerCase()) ?? 0) + 1);
    microphones.set(id, { deviceId: id, label, groupId: device.groupId || undefined });
  }
  return Array.from(microphones.values(), (device, index) => ({
    ...device, label: device.label || `麦克风 ${index + 1}`,
    uniqueLabel: !!device.label && labels.get(device.label.toLowerCase()) === 1,
  }));
}

export async function enumerateDesktopMicrophones(): Promise<DesktopMicrophone[] | undefined> {
  try {
    if (navigator.mediaDevices?.enumerateDevices) return listMicrophones(await navigator.mediaDevices.enumerateDevices());
  } catch {}
}

export function resolveDesktopMicrophone(preference: DesktopMicrophone | null, devices?: readonly DesktopMicrophone[]) {
  if (!preference) return { selected: null, missing: false };
  // A list with no IDs may mean that access has yet to be granted.
  if (!devices?.length) return { selected: preference, missing: false };
  const exact = devices.find(({ deviceId }) => deviceId === preference.deviceId);
  if (exact) return { selected: exact, missing: false };
  const wanted = preference.label.trim().toLowerCase();
  const byLabel = wanted ? devices.filter(({ label }) => label.trim().toLowerCase() === wanted) : [];
  if (preference.groupId) {
    const byGroup = byLabel.filter(({ groupId }) => groupId === preference.groupId);
    if (byGroup.length === 1) return { selected: byGroup[0], missing: false };
  }
  if (preference.uniqueLabel && byLabel.length === 1 && byLabel[0]?.uniqueLabel && (!preference.groupId || !byLabel[0].groupId)) {
    return { selected: byLabel[0], missing: false };
  }
  return { selected: null, missing: true };
}

export async function openDesktopMicrophone(preference: DesktopMicrophone | null, signal: AbortSignal) {
  const devices = preference ? await enumerateDesktopMicrophones() : undefined;
  const { selected, missing } = resolveDesktopMicrophone(preference, devices);
  const capture = async (device?: DesktopMicrophone | null) => {
    signal.throwIfAborted();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: {
      channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true,
      ...(device && { deviceId: { exact: device.deviceId } }),
    }, video: false });
    if (signal.aborted) {
      stream.getTracks().forEach((track) => track.stop());
      signal.throwIfAborted();
    }
    if (!stream.getAudioTracks().some((track) => track.readyState === "live")) {
      stream.getTracks().forEach((track) => track.stop());
      throw new DOMException("麦克风已断开", "NotFoundError");
    }
    return stream;
  };

  try {
    return { stream: await capture(selected), selected, fallback: missing };
  } catch (error) {
    // A preferred device may be unplugged between enumeration and capture.
    if (!selected || !(error instanceof DOMException) ||
        (error.name !== "NotFoundError" && error.name !== "OverconstrainedError")) throw error;
    return { stream: await capture(), selected: null, fallback: true };
  }
}

export function loadDesktopDictationWorklet(context: AudioContext) {
  return context.audioWorklet.addModule(new URL("/dictation-capture.js", window.location.href));
}
