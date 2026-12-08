export type DictationAnchor = { start: number; end: number; text: string };

const unspacedScript = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\u30fb\u30fc\uff00-\uff9f\uffe0-\uffef]$/u;
const noSpaceBefore = /^[,.;:!?%。，、！？；：）)\]}”’»]$/u;
const noSpaceAfter = /^[([{（《「『“‘«„]$/u;

function joins(left: string, right: string) {
  if (!left || !right || /\s$/u.test(left) || /^\s/u.test(right)) return true;
  const last = Array.from(left.slice(-2)).at(-1) ?? "";
  const first = Array.from(right.slice(0, 2))[0] ?? "";
  return unspacedScript.test(last) || unspacedScript.test(first) || noSpaceBefore.test(first) || noSpaceAfter.test(last);
}

export function insertDictationText(draft: string, spoken: string, anchor: DictationAnchor | undefined) {
  const current = anchor?.text === draft ? anchor : undefined;
  const start = Math.min(current?.start ?? draft.length, draft.length);
  const end = Math.max(start, Math.min(current?.end ?? draft.length, draft.length));
  const before = draft.slice(0, start);
  const after = draft.slice(end);
  const insideOpeningQuote = /(^|[\s([{])["'`]$/u.test(before.slice(-2));
  const insideClosingQuote = /^["'`]([^\p{L}\p{N}]|$)/u.test(after) && /["'`]/u.test(before);
  const added = `${insideOpeningQuote || joins(before, spoken) ? "" : " "}${spoken}`;
  return { text: before + added + (insideClosingQuote || joins(spoken, after) ? "" : " ") + after, caret: before.length + added.length };
}
