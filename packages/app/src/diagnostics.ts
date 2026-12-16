import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState, Platform } from "react-native";
import { File, Paths } from "expo-file-system";
import { requireOptionalNativeModule } from "expo";
import { diagnosticEvent, type DiagnosticEvent } from "@agentboard2/protocol";
import { forHost, hostIndex, jsFailure, parseLocalEvent, recentEvents, type LocalEvent } from "./diagnosticLog";

const storageKey = "agentboard2:diagnostics:1";
let rows: LocalEvent[] = [];
let clearedAt = 0;
let initialized = false;
let ready = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let writing = Promise.resolve();
let storageFailed = false;
const fatalFile = () => new File(Paths.document, "last-js-crash.json");

function flush() {
  if (!ready) return;
  clearTimeout(timer);
  timer = undefined;
  rows = recentEvents(rows, Date.now());
  writing = writing.then(async () => {
    try {
      await AsyncStorage.setItem(storageKey, JSON.stringify({ clearedAt, rows }));
      storageFailed = false;
    } catch { storageFailed = true; }
  });
}

export function recordDiagnostic(event: DiagnosticEvent, host?: number) {
  if (Platform.OS !== "android") return;
  const parsed = diagnosticEvent.safeParse(event);
  if (!parsed.success) return;
  rows.push({ host, event: parsed.data });
  if (rows.length > 1500) rows.shift();
  timer ??= setTimeout(flush, 4000);
}

export function diagnosticSnapshot(key?: string) {
  return { events: forHost(recentEvents(rows, Date.now()), key), ready, storageFailed };
}

export function clearDiagnostics() {
  rows = [];
  clearedAt = Date.now();
  try { if (fatalFile().exists) fatalFile().delete(); } catch { /* Cleared timestamps are ignored on load. */ }
  flush();
}

async function restore() {
  let previous: LocalEvent[] = [];
  try {
    const saved = JSON.parse(await AsyncStorage.getItem(storageKey) ?? "{}");
    if (Number.isSafeInteger(saved.clearedAt)) clearedAt = saved.clearedAt;
    if (Array.isArray(saved.rows)) previous = saved.rows.slice(-1500).flatMap(parseLocalEvent);
  } catch { storageFailed = true; }
  try {
    const file = fatalFile();
    if (file.exists) {
      const crash = diagnosticEvent.safeParse(JSON.parse(file.textSync()));
      if (crash.success && crash.data.at > clearedAt) previous.push({ event: crash.data });
      file.delete();
    }
  } catch { /* The app may have exited while writing the last crash. */ }
  try {
    const native = requireOptionalNativeModule<{ previousExits(): Promise<unknown[]> }>("AgentBoardAndroidDiagnostics");
    for (const item of await native?.previousExits() ?? []) {
      const exit = diagnosticEvent.safeParse(item);
      if (exit.success && exit.data.at > clearedAt &&
          !previous.some(row => row.event.kind === exit.data.kind && row.event.at === exit.data.at)) {
        previous.push({ event: exit.data });
      }
    }
  } catch { /* Exit history is optional on older devices. */ }
  rows = recentEvents([...previous, ...rows], Date.now());
  ready = true;
  flush();
}

export function initDiagnostics() {
  if (Platform.OS !== "android" || initialized) return;
  initialized = true;
  type ErrorHandler = (error: Error, fatal?: boolean) => void;
  const utils = (globalThis as typeof globalThis & { ErrorUtils?: {
    getGlobalHandler(): ErrorHandler; setGlobalHandler(handler: ErrorHandler): void;
  } }).ErrorUtils;
  const original = utils?.getGlobalHandler();
  if (utils && original) utils.setGlobalHandler((error, fatal) => {
    try {
      const event = jsFailure(fatal ? "jsFatal" : "jsError", error);
      if (fatal) fatalFile().write(JSON.stringify(event));
      else recordDiagnostic(event);
    } catch { /* Always pass the original error through. */ }
    original(error, fatal);
  });
  globalThis.addEventListener?.("unhandledrejection", event => recordDiagnostic(jsFailure("rejection", event.reason)));
  recordDiagnostic({ at: Date.now(), kind: "launch" });
  AppState.addEventListener("change", state => {
    recordDiagnostic({ at: Date.now(), kind: state === "active" ? "active" : "background" });
    flush();
  });
  setInterval(() => { if (rows.length) flush(); }, 15 * 60_000);
  void restore();
}

export function diagnosticRecorder(key: string) {
  if (Platform.OS !== "android") return undefined;
  const host = hostIndex(key);
  return (event: DiagnosticEvent) => recordDiagnostic(event, host);
}
