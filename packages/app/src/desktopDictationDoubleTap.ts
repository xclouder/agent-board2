import { composingDictationKey, type DictationModifier } from "./desktopDictationBinding";

const windowMs = 300;
const codeModifiers: Record<string, DictationModifier> = {
  ControlLeft: "Control", ControlRight: "Control",
  AltLeft: "Alt", AltRight: "Alt",
  ShiftLeft: "Shift", ShiftRight: "Shift",
  MetaLeft: "Meta", MetaRight: "Meta",
};
const keyModifiers: Record<string, DictationModifier> = {
  Control: "Control", Alt: "Alt", Shift: "Shift", Meta: "Meta", OS: "Meta",
};
type Tap = { modifier: DictationModifier; code: string; deadline?: number };

export function dictationModifierFromEvent(event: KeyboardEvent) {
  if (Object.hasOwn(codeModifiers, event.code)) return codeModifiers[event.code];
  if (Object.hasOwn(keyModifiers, event.key)) return keyModifiers[event.key];
}

export class DictationDoubleTapDetector {
  private tap?: Tap;

  reset() { this.tap = undefined; }

  process(event: KeyboardEvent, edge: "down" | "up", now: number): DictationModifier | undefined {
    const modifier = dictationModifierFromEvent(event);
    if (!modifier || event.getModifierState("AltGraph") || composingDictationKey(event) ||
        (event.ctrlKey && modifier !== "Control") || (event.altKey && modifier !== "Alt") ||
        (event.shiftKey && modifier !== "Shift") || (event.metaKey && modifier !== "Meta") || event.repeat) {
      this.reset();
      return;
    }

    const previous = this.tap;
    if (edge === "up") {
      if (previous && previous.deadline === undefined && previous.modifier === modifier &&
          (!previous.code || !event.code || previous.code === event.code)) previous.deadline = now + windowMs;
      else this.reset();
      return;
    }
    if (previous?.deadline !== undefined && previous.modifier === modifier && now <= previous.deadline) {
      this.reset();
      return modifier;
    }
    this.tap = { modifier, code: event.code };
  }
}
