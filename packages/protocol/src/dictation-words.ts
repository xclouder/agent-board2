import { z } from "zod";

export const MAX_DICTATION_TERMS = 500;
export const MAX_DICTATION_TERM_LENGTH = 100;
const spelling = z.string().trim().min(1).max(MAX_DICTATION_TERM_LENGTH);
export const dictationTerm = z.object({ term: spelling, heardAs: spelling.optional() });
export type DictationTerm = z.infer<typeof dictationTerm> & { hint?: true };
export const dictationTermChange = z.discriminatedUnion("action", [
  z.object({ action: z.literal("add"), entry: dictationTerm }),
  z.object({ action: z.literal("remove"), term: spelling }),
]);
export type DictationTermChange = z.infer<typeof dictationTermChange>;

export function normalizeDictationTerms(value: unknown): DictationTerm[] {
  if (!Array.isArray(value)) return [];
  const terms: DictationTerm[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const term = typeof entry?.term === "string" ? entry.term.trim().slice(0, MAX_DICTATION_TERM_LENGTH) : "";
    const heardAs = typeof entry?.heardAs === "string" ? entry.heardAs.trim().slice(0, MAX_DICTATION_TERM_LENGTH) : "";
    const key = JSON.stringify([term, heardAs]);
    if (!term || seen.has(key)) continue;
    seen.add(key);
    terms.push({ term, ...(heardAs && { heardAs }) });
    if (terms.length === MAX_DICTATION_TERMS) break;
  }
  return terms;
}

export function changeDictationTerms(terms: readonly DictationTerm[], change: DictationTermChange): readonly DictationTerm[] {
  if (change.action === "remove") {
    return terms.some(({ term }) => term === change.term) ? terms.filter(({ term }) => term !== change.term) : terms;
  }
  const entry = change.entry;
  if (terms.some(({ term, heardAs }) => term === entry.term && (!entry.heardAs || heardAs === entry.heardAs))) return terms;
  if (terms.length >= MAX_DICTATION_TERMS) throw new Error(`词汇表最多保存 ${MAX_DICTATION_TERMS} 个条目`);
  return [...terms, entry];
}

export function dictationVocabulary(terms: readonly DictationTerm[]): string[] {
  return [...new Set(terms.map(({ term }) => term))];
}

export function dictationTermsFor(personal: readonly DictationTerm[], project?: {
  name: string;
  dictationTerms?: readonly DictationTerm[];
}, hint = true): DictationTerm[] {
  const name = hint ? project?.name.trim().slice(0, MAX_DICTATION_TERM_LENGTH) : undefined;
  return [...(project?.dictationTerms ?? []), ...personal, ...(name ? [{ term: name, hint: true as const }] : [])];
}
