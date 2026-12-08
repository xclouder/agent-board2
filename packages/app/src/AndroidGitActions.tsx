import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { WorkspaceGitActions } from "@agentboard2/protocol";
import { ComposerIcon } from "./ComposerIcons";

export function gitSyncText(state?: WorkspaceGitActions) {
  if (!state?.destination) return state?.branch && state.head ? "未配置远端" : undefined;
  if (!state.destination.tracking) return "尚未发布";
  if (state.ahead && state.behind) return `领先 ${state.ahead}，落后 ${state.behind}`;
  if (state.ahead) return `${state.ahead} 个提交待推送`;
  if (state.behind) return `落后 ${state.behind} 个提交`;
  return "已同步";
}

export function AndroidGitActions({ state, hasStaged, hasUnstaged, conflict, pending, message, onChange,
  onStageAll, onCommit, onPush, onMore }: {
  state?: WorkspaceGitActions; hasStaged: boolean; hasUnstaged: boolean; conflict: boolean; pending: boolean;
  message: string; onChange(text: string): void; onStageAll(): void; onCommit(): void; onPush(): void; onMore(): void;
}) {
  const compose = hasStaged || hasUnstaged;
  const canPush = Boolean(state?.destination && !state.behind && (!state.destination.tracking || state.ahead));
  const purpose = hasStaged ? "commit" : hasUnstaged ? "stage" : "push";
  if (!compose && purpose !== "stage" && !canPush) return null;
  const label = purpose === "commit" ? `提交 ${state?.stagedCount || ""} 个文件` : purpose === "stage" ? "全部暂存"
    : state?.destination?.tracking ? `推送 ${state.ahead} 个提交` : "发布分支";
  const disabled = pending || conflict || (purpose === "commit" && (!state?.branch || !state.stagedTree || !message.trim()));
  const more = purpose === "commit" && state?.destination && !state.behind;
  const icon = purpose === "commit" ? "commit" : purpose === "stage" ? "plus" : "upload";
  return <View style={styles.footer}>
    {state?.blocked && <Text accessibilityRole="alert" style={styles.reason}>{state.blocked}</Text>}
    {purpose === "push" && state?.destination && <Text style={styles.destination}>{state.destination.remote}/{state.destination.branch}</Text>}
    <View style={compose && styles.composer}>
      {compose && <TextInput accessibilityLabel="提交信息" placeholder="提交信息" placeholderTextColor="#666"
        multiline autoCapitalize="sentences" maxLength={16_000}
        style={styles.message} editable={hasStaged && Boolean(state?.stagedTree) && !pending && !conflict}
        value={hasStaged ? message : ""} onChangeText={onChange} />}
      <View style={[styles.buttonRow, compose && styles.composerButtons]}>
        <Pressable accessibilityRole="button" accessibilityLabel={label} style={[styles.primary, compose && styles.composerButton, more && styles.mainSplit, disabled && styles.disabled]}
          accessibilityHint={purpose === "push" && state?.destination ? `推送到 ${state.destination.remote}/${state.destination.branch}` : undefined}
          accessibilityState={{ busy: pending, disabled }} disabled={disabled}
          onPress={purpose === "commit" ? onCommit : purpose === "stage" ? onStageAll : onPush}>
          {!compose && <ComposerIcon name={icon} color={disabled ? "#666" : "#fff"} size={17} />}
          <Text style={[styles.label, disabled && styles.disabledText]}>{label}</Text>
        </Pressable>
        {more && <Pressable accessibilityRole="button" accessibilityLabel="更多提交操作"
          onPress={onMore} disabled={disabled} style={[styles.primary, styles.split, disabled && styles.disabled]}>
          <ComposerIcon name="chevron" size={16} color={disabled ? "#666" : "#fff"} />
        </Pressable>}
      </View>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  footer: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12, gap: 8 },
  composer: { padding: 11, gap: 4, borderRadius: 24, borderWidth: StyleSheet.hairlineWidth, borderColor: "#dedede", backgroundColor: "#fff" },
  message: { color: "#171717", paddingHorizontal: 7, paddingBottom: 5, paddingTop: 3, minHeight: 36, maxHeight: 140, fontSize: 16 },
  reason: { color: "#805122", fontSize: 13 },
  destination: { color: "#606060", fontSize: 12, textAlign: "center" },
  buttonRow: { flexDirection: "row", gap: 1 },
  composerButtons: { alignSelf: "flex-end" },
  primary: { flex: 1, flexDirection: "row", gap: 7, justifyContent: "center", alignItems: "center", minHeight: 46,
    backgroundColor: "#171717", borderRadius: 23, paddingHorizontal: 10 },
  mainSplit: { borderTopRightRadius: 0, borderBottomRightRadius: 0 },
  composerButton: { flex: 0, minHeight: 38, paddingHorizontal: 14, borderRadius: 20 },
  split: { flex: 0, minHeight: 38, minWidth: 39, borderTopLeftRadius: 0, borderBottomLeftRadius: 0 },
  disabled: { backgroundColor: "#f3f3f3" },
  disabledText: { color: "#666" },
  label: { color: "#fff", fontSize: 15, fontWeight: "600" },
});
