export function chatFindPattern(query: string) {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "giu");
}

type ChatFindLocation = { id: string; index: number; sourceId?: string };
export type ChatFindRow = ChatFindLocation & { count: number; ordinal?: number };
export type ChatFindHit = ChatFindLocation & { occurrence: number };
export type ChatFindPage = {
  total: number;
  before: number;
  covered: ChatFindRow[];
  hit?: ChatFindHit;
};
