import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { Params, WorkspaceReview, WorkspaceReviewDraft, WorkspaceReviewNote } from "@agentboard2/protocol";
import { AndroidChatSheet } from "./AndroidChatSheet";
import { ComposerIcon } from "./ComposerIcons";
import { Button, ErrorText } from "./ui";
import type { DiffLine } from "./workspaceDiff";

export type NoteAnchor = Omit<WorkspaceReviewDraft, "body">;
export type NoteTarget = Params<"chat.workspace.review.send">["target"];
export type NoteRange = NonNullable<NoteAnchor["range"]>;

export function commentLabel(range: NoteRange) {
  return range.start === range.end ? `评论第 ${range.end} 行` : `评论第 ${range.start}–${range.end} 行`;
}

export function NoteEditor({ anchor, existing, excerpt, busy, error, cancel, save, remove }: {
  anchor: NoteAnchor; existing?: WorkspaceReviewNote; excerpt: DiffLine[]; busy: boolean; error?: string;
  cancel(): void; save(body: string, send: boolean): void; remove(): void;
}) {
  const [body, setBody] = useState(existing?.body ?? "");
  const inline = anchor.range && !existing;
  const title = existing ? "编辑批注" : anchor.range ? commentLabel(anchor.range) : "文件批注";
  return <AndroidChatSheet title={title} subtitle={anchor.path.split("/").at(-1)} cancelLabel="取消" close={cancel}
    confirm={{ label: inline ? "发送" : "保存", disabled: busy || !body.trim(), run: () => save(body, Boolean(inline)) }}>
    <View style={styles.editor}>
      {excerpt.length > 0 && <View style={styles.excerpt}>
        {excerpt.map((line) => <Text key={line.number} numberOfLines={1} style={styles.code}>{line.number} {line.kind === "added" ? "+" : " "} {line.text}</Text>)}
      </View>}
      <TextInput accessibilityLabel={anchor.range ? "这几行需要怎么改？" : "审阅批注"} autoFocus editable={!busy}
        placeholder={anchor.range ? "这几行需要怎么改？" : "审阅批注"} placeholderTextColor="#686868"
        multiline value={body} onChangeText={setBody} maxLength={3000} textAlignVertical="top" style={styles.input} />
      <ErrorText error={error} />
      {existing && <Button kind="ghost" disabled={busy} onPress={remove}><Text style={styles.remove}>删除批注</Text></Button>}
    </View>
  </AndroidChatSheet>;
}

export function ReviewNoteRow({ note, stale, open }: { note: WorkspaceReviewNote; stale: boolean; open(): void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={`编辑批注 ${note.body}`} onPress={open} style={styles.note}>
    <ComposerIcon name="comment" size={15} />
    <Text style={styles.noteText} numberOfLines={2}>{note.body}</Text>
    {stale ? <Text style={styles.meta}>差异已变化</Text> : note.delivery ? <Text style={styles.meta}>已发送</Text> : null}
  </Pressable>;
}

export function SendReviewNotes({ review, count, busy, error, copy, close, send }: {
  review?: WorkspaceReview; count: number; busy: boolean; error?: string;
  copy(): void; close(): void; send(target: NoteTarget): void;
}) {
  const preferred = review?.newProvider;
  return <AndroidChatSheet title="发送批注" subtitle={`${count} 条批注`} close={close} done>
    <ScrollView contentContainerStyle={styles.targets} keyboardShouldPersistTaps="handled">
      <ErrorText error={error} />
      {review?.sessions.map((session) => <Button kind="ghost" key={session.id} disabled={busy}
        onPress={() => send({ kind: "existing", taskId: session.id })}>{session.title}</Button>)}
      {preferred && <Button kind="ghost" disabled={busy} onPress={() => send({ kind: "new", providerId: preferred.id })}>
        新建 Agent 会话 · {preferred.label}
      </Button>}
      <Button kind="ghost" disabled={busy || count === 0} onPress={copy}>复制批注</Button>
    </ScrollView>
  </AndroidChatSheet>;
}

const styles = StyleSheet.create({
  editor: { paddingHorizontal: 16, paddingVertical: 10, gap: 10 },
  excerpt: { borderRadius: 9, padding: 8, backgroundColor: "#eef7ee", overflow: "hidden" },
  code: { color: "#245336", fontSize: 12, fontFamily: "monospace", lineHeight: 19 },
  input: { backgroundColor: "#f3f3f3", borderRadius: 12, minHeight: 94, maxHeight: 180, padding: 12, color: "#171717", fontSize: 15 },
  remove: { color: "#a22637" },
  note: { flexDirection: "row", alignItems: "center", minHeight: 40, gap: 8, backgroundColor: "#f3f4f6",
    marginHorizontal: 16, marginVertical: 4, borderRadius: 9, paddingHorizontal: 9, paddingVertical: 6 },
  noteText: { flex: 1, color: "#272727", fontSize: 13 },
  meta: { fontSize: 12, color: "#606060" },
  targets: { gap: 5, paddingHorizontal: 16, paddingBottom: 12 },
});
