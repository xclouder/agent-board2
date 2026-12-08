import { composingDictationKey, matchesDictationBinding, type DictationChord, type DictationMode } from "./desktopDictationBinding";
import { DictationDoubleTapDetector, dictationModifierFromEvent } from "./desktopDictationDoubleTap";
import { desktopDictationPreferences, subscribeDictationPreferences } from "./desktopDictationPreferences";
import { activeDesktopDictation, setDesktopDictationKeyboardHeld, stopDesktopDictation } from "./desktopSpeechSession";

const thresholdMs = 300;
const shortcutEditor = "[data-dictation-shortcut-editor]";
const paneSelector = "[data-desktop-chat-pane]";
const micSelector = "button[data-desktop-dictation-button]";
type Press = { id: string; owner: object; binding: DictationChord; mode: DictationMode; code: string; began: number };

function visible(element: Element) {
  return element.getClientRects().length > 0 && !element.closest("[aria-hidden='true'],[inert]");
}

function microphoneFor(focused: Element | null) {
  const editor = focused?.closest("[data-chat-queue-editor]");
  if (editor) return editor.querySelector<HTMLButtonElement>(micSelector);
  const pane = focused?.closest(paneSelector)
    ?? Array.from(document.querySelectorAll(`${paneSelector}[data-desktop-chat-pane="active"]`)).find(visible);
  if (!pane || !visible(pane)) return;
  return Array.from(pane.querySelectorAll<HTMLButtonElement>(micSelector)).find((button) =>
    !button.closest("[data-chat-queue-editor]") && visible(button));
}

function endsPress(event: KeyboardEvent, press: Press) {
  if (event.key === "Control") return press.binding.ctrl;
  if (event.key === "Meta" || event.key === "OS") return press.binding.meta;
  if (event.key === "Alt" || event.key === "AltGraph") return press.binding.alt;
  if (event.key === "Shift") return press.binding.shift;
  if (press.code && event.code && event.code !== "Unidentified") return event.code === press.code;
  return event.key.toLowerCase() === press.binding.key.toLowerCase();
}

export function registerDesktopDictationShortcut() {
  let press: Press | undefined;
  const taps = new DictationDoubleTapDetector();
  let { binding, mode } = desktopDictationPreferences();
  const unsubscribe = subscribeDictationPreferences(() => {
    const next = desktopDictationPreferences();
    if (binding !== next.binding || mode !== next.mode) taps.reset();
    ({ binding, mode } = next);
  });
  function release() {
    const previous = press;
    press = undefined;
    if (!previous || activeDesktopDictation()?.id !== previous.id) return;
    setDesktopDictationKeyboardHeld(previous.owner, false);
    const held = performance.now() - previous.began >= thresholdMs;
    if (previous.mode === "hold" || previous.mode === "auto" && held) stopDesktopDictation(previous.owner);
  }
  function down(event: KeyboardEvent) {
    if (event.defaultPrevented || composingDictationKey(event)) { taps.reset(); return; }
    const focused = event.target instanceof Element ? event.target : document.activeElement;
    const sourceSave = focused?.closest("[data-chat-source]") && (event.ctrlKey || event.metaKey) &&
      !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s";
    if (focused?.closest(shortcutEditor) || sourceSave) { taps.reset(); return; }
    const active = activeDesktopDictation();
    if (press && active?.id !== press.id) press = undefined;
    const shortcut = press?.binding ?? binding;
    if (!shortcut) return;
    const doubleTap = "doubleTap" in shortcut;
    if (doubleTap && (mode === "hold" || !dictationModifierFromEvent(event))) { taps.reset(); return; }
    if (!doubleTap && !matchesDictationBinding(event, shortcut)) return;

    const modalOpen = !!focused?.closest("[role='dialog']") ||
      Array.from(document.querySelectorAll("[role='dialog'][aria-modal='true']")).some(visible);
    const microphone = !active && !modalOpen ? microphoneFor(focused) : undefined;
    if (!active && (!microphone || microphone.disabled || !visible(microphone))) { taps.reset(); return; }
    if (doubleTap && taps.process(event, "down", event.timeStamp) !== shortcut.doubleTap) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (press || event.repeat) return;
    if (active) {
      if (mode !== "hold") stopDesktopDictation(active.owner);
      return;
    }

    const began = performance.now();
    microphone?.click();
    const started = activeDesktopDictation();
    if (started && mode !== "toggle" && !doubleTap) {
      press = { id: started.id, owner: started.owner, binding: shortcut, mode, code: event.code, began };
      setDesktopDictationKeyboardHeld(started.owner, true);
    }
  }
  function up(event: KeyboardEvent) {
    if (press && endsPress(event, press)) {
      if (activeDesktopDictation()?.id === press.id) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      release();
    }
    if (binding && "doubleTap" in binding && mode !== "hold") {
      const focused = event.target instanceof Element ? event.target : document.activeElement;
      if (event.defaultPrevented || focused?.closest(shortcutEditor)) taps.reset();
      else taps.process(event, "up", event.timeStamp);
    }
  }
  const resetTaps = () => taps.reset();
  const blur = () => { resetTaps(); release(); };
  const hide = () => { if (document.visibilityState === "hidden") blur(); };
  window.addEventListener("keydown", down, true);
  window.addEventListener("keyup", up, true);
  window.addEventListener("pointerdown", resetTaps, true);
  window.addEventListener("focusin", resetTaps, true);
  window.addEventListener("blur", blur);
  document.addEventListener("visibilitychange", hide);
  return () => {
    window.removeEventListener("keydown", down, true);
    window.removeEventListener("keyup", up, true);
    window.removeEventListener("pointerdown", resetTaps, true);
    window.removeEventListener("focusin", resetTaps, true);
    window.removeEventListener("blur", blur);
    document.removeEventListener("visibilitychange", hide);
    unsubscribe();
    release();
  };
}
