import type { Context, Plugin } from "@deepseek-ai/cordis";
import { requests, type Method, type Results, type Snapshot } from "@agentboard2/protocol";
import type { AccountHost } from "../account-host.js";
import type { Board } from "../board.js";
import type { ChatBrowserHost } from "../chat-browser-host.js";
import type { Diagnostics } from "../diagnostics.js";
import type { DictationCleanup } from "../dictation-cleanup.js";
import type { HostDictation } from "../host-dictation.js";
import type { PanelPlugins } from "../panel-plugins.js";
import type { Teams } from "../teams.js";

export interface Services {
  board: Board;
  teams: Teams;
  panels: PanelPlugins;
  dictation: HostDictation;
  cleanup: DictationCleanup;
  searches: WeakMap<AbortSignal, { id?: string; controller: AbortController }>;
  host: {
    browser?: ChatBrowserHost;
    account: AccountHost;
    diagnostics: Diagnostics;
    openWorkspace(input: Input<"workspace.open">): Promise<Results["workspace.open"]>;
  };
}

declare module "@deepseek-ai/cordis" {
  interface Context extends Services {}
  interface Events {
    "board/update"(snapshot: Snapshot): void;
  }
}

type Input<K extends Method> = ReturnType<(typeof requests)[K]["parse"]>;
type Methods = {
  [K in Method]?: (params: Input<K>, owner: string, signal: AbortSignal) => Results[K] | Promise<Results[K]>;
};
export type Handler = (params: unknown, owner: string, signal: AbortSignal) => unknown;

// Only these built-in groups participate in network RPC dispatch. Cordis removes the
// handlers with their owning fiber, including on a failed application startup.
export function rpcPlugin<K extends keyof Services>(
  name: string, inject: K[], create: (services: Pick<Services, K>) => Methods,
): Plugin.Object {
  return {
    name, inject,
    apply(ctx: Context) {
      for (const [method, handler] of Object.entries(create(ctx))) {
        const parse = requests[method as Method];
        ctx.provide("rpc:" + method, (input: unknown, owner: string, signal: AbortSignal) => {
          // Diagnostic uploads report their own validation error without echoing the report.
          const params = method === "diagnostics.upload" ? input : parse.parse(input);
          return (handler as Handler)(params, owner, signal);
        });
      }
    },
  };
}
