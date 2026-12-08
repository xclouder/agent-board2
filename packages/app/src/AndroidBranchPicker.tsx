import { useEffect, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import type { WorkspaceLocalBranches } from "@agentboard2/protocol";
import { AndroidChatSheet } from "./AndroidChatSheet";
import { ComposerIcon } from "./ComposerIcons";
import { Button, ErrorText } from "./ui";

export function AndroidBranchPicker({ client, taskId, close, choose }: {
  client?: BoardClient; taskId: string; close(): void;
  choose(branch: WorkspaceLocalBranches["branches"][number], current: WorkspaceLocalBranches["current"]): void;
}) {
  const [query, setQuery] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ client: BoardClient; attempt: number; data?: WorkspaceLocalBranches; error?: string }>();
  const result = loaded && loaded.client === client && loaded.attempt === attempt ? loaded : undefined;
  const data = result?.data;
  const needle = query.trim().toLowerCase();
  const visible = data?.branches.filter(({ name }) => name.toLowerCase().includes(needle)) ?? [];
  const selectedIndex = visible.findIndex(({ name }) => name === data?.current.branch);
  if (selectedIndex > 0) visible.unshift(...visible.splice(selectedIndex, 1));
  const { height } = useWindowDimensions();
  useEffect(() => {
    if (!client) return;
    let live = true;
    void client.call("chat.workspace.branches", { taskId }).then(
      (data) => { if (live) setLoaded({ client, attempt, data }); },
      (error: unknown) => { if (live) setLoaded({ client, attempt, error: error instanceof Error ? error.message : String(error) }); },
    );
    return () => { live = false; };
  }, [client, taskId, attempt]);

  return <AndroidChatSheet title="切换分支" close={close} background="#f2f2f2">
    <View style={styles.search}>
      <ComposerIcon name="search" size={18} />
      <TextInput style={styles.input} accessibilityLabel="搜索分支" placeholder="搜索分支" placeholderTextColor="#686868"
        value={query} onChangeText={setQuery} autoCapitalize="none" autoCorrect={false} />
      {query !== "" && <Pressable accessibilityRole="button" accessibilityLabel="清除分支搜索" hitSlop={8} onPress={() => setQuery("")}>
        <ComposerIcon name="close" size={17} />
      </Pressable>}
    </View>
    <View style={styles.content}>
      {!client ? <Text style={styles.message}>机器离线</Text>
        : !result ? <ActivityIndicator style={styles.loading} color="#171717" accessibilityLabel="正在加载分支" />
        : result.error ? <><ErrorText error={result.error} /><Button kind="ghost" onPress={() => setAttempt((value) => value + 1)}>重新加载</Button></>
        : data && <>
          {data.blocked && <Text style={styles.message}>{data.blocked}</Text>}
          {visible.length === 0 ? <Text style={styles.message}>{needle ? "没有匹配的分支" : "暂无本地分支"}</Text>
            : <FlatList keyboardShouldPersistTaps="handled" style={[styles.group, { height: Math.min(height * 0.47, visible.length * 48) }]}
              data={visible} keyExtractor={({ name }) => name}
              ItemSeparatorComponent={() => <View style={styles.separator} />}
              renderItem={({ item: branch }) => {
                const selected = branch.name === data.current.branch;
                return <Pressable accessibilityRole="button" accessibilityLabel={branch.name} accessibilityState={{ selected }}
                  disabled={Boolean(data.blocked && !selected)} onPress={() => selected ? close() : choose(branch, data.current)}
                  style={({ pressed }) => [styles.branch, data.blocked && !selected && styles.disabled, pressed && styles.pressed]}>
                  <Text numberOfLines={1} ellipsizeMode="middle" style={styles.name}>{branch.name}</Text>
                  {selected && <ComposerIcon name="check" size={18} color="#171717" />}
                </Pressable>;
              }} />}
        </>}
    </View>
  </AndroidChatSheet>;
}

const styles = StyleSheet.create({
  search: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, marginHorizontal: 16, paddingHorizontal: 11, marginVertical: 9,
    backgroundColor: "#e3e3e3", borderRadius: 14 },
  input: { flex: 1, fontSize: 15, color: "#171717", paddingVertical: 8 },
  content: { marginHorizontal: 16, paddingBottom: 5 },
  loading: { padding: 15 },
  message: { paddingVertical: 11, color: "#585858", textAlign: "center", fontSize: 13 },
  group: { borderRadius: 16, overflow: "hidden", backgroundColor: "#fff" },
  separator: { marginLeft: 16, height: StyleSheet.hairlineWidth, backgroundColor: "#d8d8d8" },
  branch: { flexDirection: "row", minHeight: 48, alignItems: "center", paddingHorizontal: 16, gap: 8 },
  name: { flex: 1, minWidth: 0, color: "#171717", fontSize: 15 },
  disabled: { opacity: 0.48 },
  pressed: { backgroundColor: "#e7e7e7" },
});
