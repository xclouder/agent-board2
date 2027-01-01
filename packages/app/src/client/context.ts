import { createContext, useContext } from "react";
import type { ClientGraph } from "./runtime";
import type { builtins } from "./features";

type Features = { [P in (typeof builtins)[number] as P["name"]]: P["services"] };
export const ClientContext = createContext<(ClientGraph & { reload(): void }) | null>(null);

export function useClient() {
  const graph = useContext(ClientContext);
  if (!graph) throw Error("客户端尚未启动");
  return graph;
}

export function useFeature<K extends keyof Features>(name: K): Features[K] {
  const value = useClient().ctx.get("ui:" + name);
  if (!value) throw Error("客户端插件未加载 " + name);
  return value;
}
