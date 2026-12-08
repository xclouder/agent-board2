import type { BoardClient } from "@agentboard2/client";
import type { DictationCleanupResult } from "@agentboard2/protocol";

export function startDictationCleanup(client: BoardClient, text: string, vocabulary?: string[]) {
  const id = globalThis.crypto.randomUUID();
  const skipped = Promise.withResolvers<DictationCleanupResult>();
  let canceled = false;
  return {
    result: Promise.race([
      client.call("speech.cleanup.run", { id, text, vocabulary }).catch((): DictationCleanupResult => ({ status: "failed" })),
      skipped.promise,
    ]),
    skip() {
      if (canceled) return;
      canceled = true;
      skipped.resolve({ status: "canceled" });
      void client.call("speech.cleanup.cancel", { id }).catch(() => {});
    },
  };
}
