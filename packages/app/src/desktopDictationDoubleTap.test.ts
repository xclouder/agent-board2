import { expect, it } from "vitest";
import { DictationDoubleTapDetector } from "./desktopDictationDoubleTap";

const event = (key = "Shift", options: KeyboardEventInit = {}) => ({
  key,
  code: key === "Shift" ? "ShiftLeft" : "",
  getModifierState: (name: string) => name === "AltGraph" && options.modifierAltGraph === true,
  ...options,
}) as KeyboardEvent;

it.each([[300, "Shift"], [301, undefined]])("checks the second press %i ms after release", (gap, expected) => {
  const detector = new DictationDoubleTapDetector();
  expect(detector.process(event(), "down", 0)).toBeUndefined();
  expect(detector.process(event(), "up", 100)).toBeUndefined();
  expect(detector.process(event(), "down", 100 + gap)).toBe(expected);
});

it.each([
  event("Shift", { repeat: true }),
  event("Shift", { ctrlKey: true }),
  event("Shift", { modifierAltGraph: true }),
  event("Shift", { isComposing: true }),
  event("ArrowLeft"),
])("discards the first tap when another gesture intervenes", (interruption) => {
  const detector = new DictationDoubleTapDetector();
  detector.process(event(), "down", 0);
  detector.process(event(), "up", 20);
  expect(detector.process(interruption, "down", 40)).toBeUndefined();
  expect(detector.process(event(), "down", 70)).toBeUndefined();
});

it("uses both physical sides without pairing the wrong release", () => {
  const detector = new DictationDoubleTapDetector();
  const right = event("Shift", { code: "ShiftRight" });
  detector.process(event(), "down", 0);
  detector.process(right, "up", 20);
  expect(detector.process(event(), "down", 30)).toBeUndefined();
  detector.process(event(), "up", 40);
  expect(detector.process(right, "down", 70)).toBe("Shift");
  detector.process(right, "up", 80);
  expect(detector.process(right, "down", 100)).toBeUndefined();
});
