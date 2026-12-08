export type DictationMode = "auto" | "hold" | "toggle";
export type DictationChord = {
  key: string;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
};
export const dictationModifiers = ["Control", "Alt", "Shift", "Meta"] as const;
export type DictationModifier = (typeof dictationModifiers)[number];
export type DictationBinding = DictationChord | { doubleTap: DictationModifier };

const apple = () => /Mac|iPhone|iPad/i.test(globalThis.navigator?.platform ?? "");
const modifierKeys = ["Control", "Meta", "Alt", "AltGraph", "Shift", "OS"];
const functionKey = /^F(?:[1-9]|1[0-9]|2[0-4])$/u;

export function defaultDictationBinding(): DictationChord {
  const meta = apple();
  return { key: "e", ctrl: !meta, meta, alt: false, shift: false };
}

function primaryKey(key: string) { return key.length === 1 ? key.toLowerCase() : key; }

export function composingDictationKey(event: KeyboardEvent) {
  return event.isComposing || event.keyCode === 229 || ["Dead", "Process", "Unidentified"].includes(event.key);
}

export function normalizeDictationBinding(input: unknown): DictationBinding | undefined {
  if (typeof input !== "object" || input === null) return;
  if ("doubleTap" in input) {
    const doubleTap = dictationModifiers.find((modifier) => modifier === input.doubleTap);
    return doubleTap ? { doubleTap } : undefined;
  }
  return normalizeChord(input as Partial<DictationChord>);
}

function normalizeChord({ key, ctrl, meta, alt, shift }: Partial<DictationChord>): DictationChord | undefined {
  if (typeof key !== "string" || typeof ctrl !== "boolean" || typeof meta !== "boolean" ||
      typeof alt !== "boolean" || typeof shift !== "boolean") return;
  if (!functionKey.test(key) && (!(ctrl || meta || alt) || !/^[\p{L}\p{N}]$/u.test(key) || key.length !== 1)) return;
  return { key: primaryKey(key), ctrl, meta, alt, shift };
}

export function bindingFromEvent(event: KeyboardEvent) {
  if (composingDictationKey(event) || modifierKeys.includes(event.key) || event.getModifierState("AltGraph")) return;
  return normalizeChord({
    key: event.key, ctrl: event.ctrlKey, meta: event.metaKey, alt: event.altKey, shift: event.shiftKey,
  });
}

export function matchesDictationBinding(event: KeyboardEvent, binding: DictationChord) {
  return primaryKey(event.key) === binding.key && event.ctrlKey === binding.ctrl && event.metaKey === binding.meta &&
    event.altKey === binding.alt && event.shiftKey === binding.shift && !event.getModifierState("AltGraph");
}

export function dictationBindingKeys(binding: DictationBinding | null, aria = false): string[] {
  if (!binding) return [];
  if ("doubleTap" in binding) {
    const key = binding.doubleTap === "Control" ? (aria ? "Control" : "Ctrl")
      : binding.doubleTap === "Meta" && !aria ? (apple() ? "⌘" : "Win") : binding.doubleTap;
    return [key, key];
  }
  return [
    ...(binding.ctrl ? [aria ? "Control" : "Ctrl"] : []),
    ...(binding.meta ? [aria ? "Meta" : apple() ? "⌘" : "Win"] : []),
    ...(binding.alt ? [aria ? "Alt" : apple() ? "⌥" : "Alt"] : []),
    ...(binding.shift ? ["Shift"] : []),
    binding.key.toUpperCase(),
  ];
}

export function dictationBindingLabel(binding: DictationBinding | null) {
  const keys = dictationBindingKeys(binding);
  return binding && "doubleTap" in binding ? `双击 ${keys[0]}` : keys.join("+");
}

export function reservedDictationBinding(binding: DictationBinding) {
  if ("doubleTap" in binding) return false;
  const { key, ctrl, meta, alt, shift } = binding;
  if (key === "F4" && alt) return true;
  if (ctrl && shift && key === "i" && !alt && !meta) return true;
  if (shift && (key === "d" && ctrl !== alt || key === "F11" && ctrl)) return true;
  if (alt && !ctrl && !meta && !shift && /^[1-9]$/u.test(key)) return true;
  if ((ctrl || meta) && key === "f") return true;
  return (ctrl || meta) && !shift && !alt && /^(?:[0-9]|[acrvwxzt])$/u.test(key);
}
