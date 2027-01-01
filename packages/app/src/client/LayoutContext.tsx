import AsyncStorage from "@react-native-async-storage/async-storage";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { layoutKey, parseLayout, preset, type Layout } from "./layout";

const base = preset();
const initial = { config: base, defaults: base, local: false, ready: false, project: undefined as string | undefined,
  save: async (_value: Layout, _local: boolean) => {}, error: "" };
export const LayoutContext = createContext(initial);
export const useLayout = () => useContext(LayoutContext);
export function useLayoutState(workspace: string, projectKey?: string, project?: string) {
  const globalKey = layoutKey(workspace);
  const key = layoutKey(workspace, projectKey);
  const [global, setGlobal] = useState(base);
  const [custom, setCustom] = useState<Layout>();
  const [ready, setReady] = useState("");
  const [error, setError] = useState("");
  const latest = useRef(key);
  latest.current = key;
  useEffect(() => {
    let active = true;
    setError("");
    const read = async (key: string) => {
      const raw = await AsyncStorage.getItem(key);
      return raw ? parseLayout(raw) : undefined;
    };
    void Promise.all([read(globalKey), key === globalKey ? undefined : read(key)]).then(([value, local]) => {
      if (active) { setGlobal(value ?? base); setCustom(local); }
    }).catch(e => {
      if (active) { setCustom(undefined); setError("读取布局失败，已使用默认布局。" + e.message); setGlobal(base); }
    }).finally(() => { if (active) setReady(key); });
    return () => { active = false; };
  }, [globalKey, key]);
  async function save(value: Layout, local: boolean) {
    if (key !== latest.current || ready !== key) throw Error("请等待当前项目布局加载完成");
    const raw = JSON.stringify(value);
    const checked = parseLayout(raw);
    if (local && key !== globalKey) {
      await AsyncStorage.setItem(key, raw);
      if (latest.current === key) setCustom(checked);
    } else {
      await AsyncStorage.setItem(globalKey, raw);
      if (key !== globalKey && custom) await AsyncStorage.removeItem(key);
      setGlobal(checked);
      if (latest.current === key) setCustom(undefined);
    }
    setError("");
  }
  return { defaults: global, config: ready === key && custom ? custom : global, ready: ready === key, local: ready === key && !!custom, project, save, error };
}
