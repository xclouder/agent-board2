import { expect, test } from "vitest";
import { insertDictationText } from "./dictationText";

test("dictation replaces the selected draft text and computes its new caret", () => {
  const text = "Say old now";
  expect(insertDictationText(text, "new", { start: 4, end: 7, text })).toEqual({ text: "Say new now", caret: 7 });
});

test("dictation joins Chinese punctuation and preserves an updated draft", () => {
  expect(insertDictationText("你好。", "世界", { start: 2, end: 2, text: "你好。" }))
    .toEqual({ text: "你好世界。", caret: 4 });
  expect(insertDictationText("updated", "draft", { start: 0, end: 3, text: "old" }))
    .toEqual({ text: "updated draft", caret: 13 });
});
