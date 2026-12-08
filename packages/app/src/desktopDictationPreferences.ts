import { useSyncExternalStore } from "react";
import { dictationTermsFor, normalizeDictationTerms, type DictationTerm, type Params, type Project } from "@agentboard2/protocol";
import { defaultDictationBinding, normalizeDictationBinding, reservedDictationBinding, type DictationBinding, type DictationMode } from "./desktopDictationBinding";

export type DesktopMicrophone = { deviceId: string; label: string; groupId?: string; uniqueLabel?: boolean };
export const SILENCE_CHOICES = [null, 30, 60, 120] as const;
export type DictationSilenceSeconds = (typeof SILENCE_CHOICES)[number];
type Preferences = {
  mode: DictationMode;
  binding: DictationBinding | null;
  microphone: DesktopMicrophone | null;
  silenceSeconds: DictationSilenceSeconds;
  removeFillers: boolean;
  projectNameHint: boolean;
  terms: readonly DictationTerm[];
};

const storageKey = "agentboard2:desktop-voice-preferences";
const previousModeKey = "agentboard2:desktop-dictation-mode";
const listeners = new Set<() => void>();

export function microphoneId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  return !id || id === "default" || id === "communications" ? null : id;
}

function initialPreferences(): Preferences {
  const initial: Preferences = { mode: "auto", binding: defaultDictationBinding(),
    microphone: null, silenceSeconds: 60, removeFillers: true, projectNameHint: true, terms: [] };
  try {
    const storage = globalThis.localStorage;
    const legacy = storage?.getItem(previousModeKey);
    if (legacy === "hold" || legacy === "toggle") initial.mode = legacy;
    const saved = JSON.parse(storage?.getItem(storageKey) ?? "null");
    if (saved?.mode === "toggle" || saved?.mode === "hold" || saved?.mode === "auto") initial.mode = saved.mode;
    if (saved?.binding === null) initial.binding = null;
    else {
      const binding = normalizeDictationBinding(saved?.binding);
      if (binding && !reservedDictationBinding(binding)) initial.binding = binding;
    }
    if (SILENCE_CHOICES.some((seconds) => seconds === saved?.silenceSeconds)) initial.silenceSeconds = saved.silenceSeconds;
    if (typeof saved?.removeFillers === "boolean") initial.removeFillers = saved.removeFillers;
    if (typeof saved?.projectNameHint === "boolean") initial.projectNameHint = saved.projectNameHint;
    initial.terms = normalizeDictationTerms(saved?.terms);
    const id = microphoneId(saved?.microphone?.deviceId);
    if (id && typeof saved.microphone.label === "string") initial.microphone = {
      deviceId: id, label: saved.microphone.label,
      groupId: typeof saved.microphone.groupId === "string" && saved.microphone.groupId ? saved.microphone.groupId : undefined,
      uniqueLabel: saved.microphone.uniqueLabel === true,
    };
  } catch {}
  return initial;
}

let preferences = initialPreferences();

export function desktopDictationPreferences() {
  return preferences;
}

export function desktopDictationWords(project?: Pick<Project, "name" | "dictationTerms">): NonNullable<Params<"speech.record.start">["words"]> {
  const { removeFillers, terms, projectNameHint } = preferences;
  return { removeFillers, terms: dictationTermsFor(terms, project, projectNameHint) };
}

export function subscribeDictationPreferences(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function setDesktopDictationPreferences(change: Partial<Preferences>) {
  preferences = { ...preferences, ...change };
  try { globalThis.localStorage?.setItem(storageKey, JSON.stringify(preferences)); } catch {}
  for (const listener of listeners) listener();
}

export function useDesktopDictationPreferences() {
  return useSyncExternalStore(subscribeDictationPreferences, desktopDictationPreferences);
}
