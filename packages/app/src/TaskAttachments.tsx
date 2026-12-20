import { useEffect, useState, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import type { ChatAttachment, Task } from "@agentboard2/protocol";
import { ChatDraftImageThumbnail } from "./AndroidChatImageViewer";
import { AttachmentPreview } from "./ChatTranscript";
import { ComposerIcon } from "./ComposerIcons";
import { browserAttachments, chooseAttachments, pasteAndroidFiles } from "./chatDrafts";
import { Button, ErrorText, palette } from "./ui";

export function useTaskAttachments(client?: BoardClient, task?: Task) {
  const [changes, setChanges] = useState<ChatAttachment[]>();
  const [saved, setSaved] = useState<ChatAttachment[]>();
  const [failure, setFailure] = useState<string>();
  const [retry, setRetry] = useState(0);
  const id = task?.draftAttachmentCount ? task.id : undefined;
  const revision = id && task?.updatedAt;
  useEffect(() => {
    if (!id || !client || changes) return;
    let ignore = false;
    setSaved(undefined);
    setFailure(undefined);
    void client.call("task.get", { taskId: id }).then(
      result => { if (!ignore) setSaved(result.draftAttachments ?? []); },
      error => { if (!ignore) setFailure(error.message); },
    );
    return () => { ignore = true; };
  }, [client, id, revision, retry, changes]);
  const items = changes ?? (id ? saved : []);
  return { items: items ?? [], changes, setChanges, pending: items === undefined, failure, retry: () => setRetry(n => n + 1) };
}

export function TaskAttachments({ files, edit, disabled }: {
  files: ReturnType<typeof useTaskAttachments>;
  edit?(items: ChatAttachment[]): void;
  disabled?: boolean;
}) {
  const [preview, setPreview] = useState<ChatAttachment>();
  const { items, pending, failure } = files;
  const blocked = disabled || pending;
  if (!edit && !items.length && !pending) return null;

  return <>
    {failure ? <View style={styles.row}>
      <ErrorText error={failure} />
      <Button onPress={files.retry}>重试</Button>
    </View> : pending && <Text style={styles.hint}>正在加载附件预览…</Text>}
    {!!items.length && <View style={styles.row}>{items.map((item, index) => {
      const remove = edit && !blocked ? () => { edit(items.filter((_, i) => i !== index)); } : undefined;
      const open = () => setPreview(item);
      const key = index + "/" + item.name;
      return item.kind === "image"
        ? <ChatDraftImageThumbnail key={key} image={item} open={open} remove={remove} />
        : <View key={key} style={styles.file}>
          <Pressable accessibilityRole="button" accessibilityLabel={"预览附件 " + item.name} onPress={open} style={styles.name}>
            <ComposerIcon name="file" size={15} />
            <Text numberOfLines={1} style={styles.text}>{item.name}</Text>
          </Pressable>
          {remove && <Pressable accessibilityRole="button" accessibilityLabel={"移除附件 " + item.name} onPress={remove} style={styles.remove}>
            <ComposerIcon name="close" size={14} />
          </Pressable>}
        </View>;
    })}</View>}
    {preview && <AttachmentPreview attachment={preview} close={() => setPreview(undefined)} />}
  </>;
}

export function TaskInput({ children, add, disabled, remaining, error }: {
  children: ReactNode;
  add(read: () => Promise<ChatAttachment[]>): void;
  disabled: boolean;
  remaining: number;
  error?: string;
}) {
  const input = Platform.OS === "web" ? <div
    onPaste={event => {
      const files = Array.from(event.clipboardData.files);
      if (!files.length) return;
      event.preventDefault();
      if (!disabled) add(() => browserAttachments(files, remaining + 1));
    }}
    onDragOver={event => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
    onDrop={event => {
      const files = Array.from(event.dataTransfer.files);
      if (!files.length) return;
      event.preventDefault();
      if (!disabled) add(() => browserAttachments(files, remaining + 1));
    }}>{children}</div> : children;
  return <>
    {input}
    <View style={styles.row}>
      <Button kind="ghost" disabled={disabled || !remaining} onPress={() => add(() => chooseAttachments(remaining))}>＋ 添加附件</Button>
      {Platform.OS === "android" && <Button kind="ghost" disabled={disabled || !remaining}
        onPress={() => add(() => pasteAndroidFiles(remaining))}>粘贴附件</Button>}
      <Text style={styles.hint}>{Platform.OS === "web" ? "可粘贴或拖入图片、文本文件" : "图片、文本文件"} · {3 - remaining}/3</Text>
    </View>
    <ErrorText error={error} />
  </>;
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  hint: { fontSize: 12, color: palette.muted, flexShrink: 1 },
  file: { maxWidth: "100%", flexDirection: "row", alignItems: "center", backgroundColor: palette.canvas, borderRadius: 8 },
  name: { flexDirection: "row", alignItems: "center", gap: 6, padding: 9, flexShrink: 1 },
  text: { fontSize: 13, color: palette.ink, flexShrink: 1 },
  remove: { padding: 9 },
});
