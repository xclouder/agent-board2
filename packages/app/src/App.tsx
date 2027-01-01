import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { KeyboardAvoidingView, Platform, Text } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { Slot } from "./client/Slot";
import { ClientContext } from "./client/context";
import { builtins } from "./client/features";
import { ClientRuntime } from "./client/runtime";
import { desktopBridge } from "./connectionStorage";
import { Button, palette } from "./ui";

function Root() {
  return <Slot name="root" value={{ quick: !!desktopBridge && window.location.hash === "#quick-ask" }} />;
}

export default function App() {
  const [runtime] = useState(() => new ClientRuntime());
  const [error, setError] = useState<string>();
  const graph = useSyncExternalStore(runtime.subscribe, runtime.snapshot);
  const reload = useCallback(() => {
    setError(undefined);
    void runtime.replace(builtins).catch(e => setError(String(e)));
  }, [runtime, builtins]);
  useEffect(() => { reload(); }, [reload]);
  useEffect(() => () => { void runtime.dispose(); }, [runtime]);
  return <SafeAreaProvider>
    <KeyboardAvoidingView behavior={Platform.OS === "android" ? "padding" : undefined} style={{ flex: 1 }}>
      {error && <>
        <Text selectable style={{ color: palette.ink, padding: 12 }}>客户端插件加载失败。{error}</Text>
        <Button onPress={reload}>重新加载客户端插件</Button>
      </>}
      {graph && <ClientContext.Provider value={{ ...graph, reload }}><Root /></ClientContext.Provider>}
    </KeyboardAvoidingView>
  </SafeAreaProvider>;
}
