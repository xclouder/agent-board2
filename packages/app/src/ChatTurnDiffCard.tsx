import { useEffect, useState } from "react";
import * as Clipboard from "expo-clipboard";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { ChatDiffDialog } from "./ChatDiffDialog";
import { ChatDiffPatchBody } from "./ChatDiffPatchBody";
import { DesktopChatFilePatch } from "./DesktopChatFilePatch";
import { ComposerIcon } from "./ComposerIcons";
import { chatFileDisplayPath, type ChatDiffFile, type ChatDiffPatch, type ChatTurnDiff } from "./chatTurnDiff";
import { Button, palette, stageStyle } from "./ui";

const fileLimit = 20;
const operationLabels = { added: "新增", modified: "编辑", deleted: "删除", renamed: "重命名" };

export function ChatTurnDiffCard({ diff, cwd, expansion, openFile, hide, reveal, desktop }: {
  diff: ChatTurnDiff;
  cwd: string;
  expansion: Set<string>;
  openFile(path: string): void;
  hide?(): void;
  reveal?: boolean;
  desktop?: boolean;
}) {
  const [, refresh] = useState(0);
  const [review, setReview] = useState<ChatDiffFile>();
  const cardKey = `all:${diff.files[0]?.patches[0]?.key}`;
  const all = expansion.has(cardKey);
  const update = (key: string) => {
    if (expansion.has(key)) expansion.delete(key);
    else expansion.add(key);
    refresh((revision) => revision + 1);
  };
  return <View style={styles.card} accessibilityLabel="本轮文件变更">
    <View style={[styles.header, desktop && styles.desktopHeader]}>
      <Text style={styles.hint}>{diff.files.length} 个文件变更</Text>
      <LineCounts added={diff.added} removed={diff.removed} />
      {diff.partial && <Text style={styles.hint}>部分变更</Text>}
      {hide && <DiffIcon icon={desktop ? "eyeOff" : "close"} label="隐藏文件变更汇总" onPress={hide} end />}
    </View>
    {diff.files.slice(0, all ? diff.files.length : fileLimit).map((file, index) => {
      const key = file.patches[0].key;
      const initiallyOpen = reveal === true && index === 0;
      const expanded = initiallyOpen !== expansion.has(key);
      const display = chatFileDisplayPath(file.path, cwd);
      const separator = display.lastIndexOf("/") + 1;
      const name = display.slice(separator);
      const directory = display.slice(0, separator);
      const extension = name.lastIndexOf(".");
      const fileType = file.deleted ? "已删除" : extension > 0 && extension < name.length - 1 ? name.slice(extension + 1).toUpperCase() : "FILE";
      const label = <><ComposerIcon name="file" size={15} />
        <Text numberOfLines={1} style={[styles.name, desktop && styles.desktopName]}>{name}</Text>
        {desktop ? <Text numberOfLines={1} style={styles.desktopDirectory}>{directory}</Text>
          : !!separator && <Text numberOfLines={1} style={[styles.hint, { flexShrink: 2 }]}>{directory}</Text>}
        <LineCounts added={file.added} removed={file.removed} />
        {desktop ? <Text style={styles.hint}>· {fileType}</Text>
          : file.deleted && <Text style={styles.hint}>已删除</Text>}
      </>;
      return <View key={key}>
        <View style={styles.fileRow}>
          {desktop ? <Pressable accessibilityRole="button" accessibilityLabel={`打开差异 ${display}`} aria-haspopup="dialog"
            style={({ pressed }) => [styles.fileLink, styles.fileLabel, styles.desktopFileLink, pressed && styles.hover]}
            onPress={() => setReview(file)}>{label}</Pressable>
            : file.deleted ? <View style={[styles.fileLink, styles.fileLabel]}>{label}</View>
            : <Pressable accessibilityRole="link" accessibilityLabel={`打开文件 ${display}`}
              style={({ pressed }) => [styles.fileLink, styles.fileLabel, pressed && styles.hover]}
              onPress={() => openFile(file.path)}>{label}</Pressable>}
          <Pressable accessibilityRole="button" accessibilityLabel={`${desktop ? "内联差异" : "查看差异"} ${display}`}
            aria-expanded={expanded} style={({ pressed }) => [styles.chevron, pressed && styles.hover]}
            onPress={() => update(key)}>
            <Chevron open={!!expanded} />
          </Pressable>
        </View>
        {expanded && <View style={styles.patches}>
          {file.patches.map((patch) => desktop ? <DesktopChatFilePatch key={patch.key} patch={patch} cwd={cwd}
            openFile={openFile} open={!expansion.has(`patch:${patch.key}`)} setOpen={() => update(`patch:${patch.key}`)} />
            : <Patch key={patch.key} patch={patch} cwd={cwd}
              closed={expansion.has(`patch:${patch.key}`)} toggle={() => update(`patch:${patch.key}`)} />)}
        </View>}
      </View>;
    })}
    {!all && diff.files.length > fileLimit && <Button kind="ghost" onPress={() => update(cardKey)}>
      显示其余 {diff.files.length - fileLimit} 个文件
    </Button>}
    {review && <ChatDiffDialog file={review} cwd={cwd} close={() => setReview(undefined)} openFile={() => {
      setReview(undefined);
      openFile(review.path);
    }} />}
  </View>;
}

function Chevron({ open }: { open: boolean }) {
  return <View style={{ transform: [{ rotate: open ? "0deg" : "-90deg" }] }}><ComposerIcon name="chevron" size={14} /></View>;
}

function DiffIcon({ icon, label, onPress, end }: { icon: "close" | "check" | "copy" | "eyeOff"; label: string; onPress(): void; end?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
    style={({ pressed }) => [styles.chevron, end && { marginLeft: "auto" }, pressed && styles.hover]}>
    <ComposerIcon name={icon} size={14} />
  </Pressable>;
}

function LineCounts({ added, removed }: { added: number; removed: number }) {
  return <View style={styles.counts}>
    {added > 0 && <Text style={styles.added}>+{added}</Text>}
    {removed > 0 && <Text style={styles.removed}>−{removed}</Text>}
  </View>;
}

function Patch({ patch, cwd, closed, toggle }: { patch: ChatDiffPatch; cwd: string; closed: boolean; toggle(): void }) {
  const { edit, diff } = patch;
  const name = chatFileDisplayPath(edit.path, cwd);
  const summary = `${operationLabels[edit.kind]} ${edit.previousPath ? chatFileDisplayPath(edit.previousPath, cwd) + " → " : ""}${name}`;
  const [copied, setCopied] = useState(false);
  const rawPatch = edit.patch;
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return <View>
    <View style={styles.fileRow}>
      <Pressable accessibilityRole="button" disabled={!edit.patch && !edit.partial} accessibilityLabel={summary}
        accessibilityState={{ expanded: !closed }} onPress={toggle} style={styles.fileLabel}>
        <Chevron open={!closed} /><Text numberOfLines={1} style={styles.name}>{summary}</Text>
        <LineCounts added={diff.added} removed={diff.removed} />
      </Pressable>
      {rawPatch && <DiffIcon icon={copied ? "check" : "copy"} label={copied ? "已复制" : "复制差异"}
        onPress={() => { void Clipboard.setStringAsync(rawPatch).then(setCopied).catch(() => {}); }} />}
    </View>
    <ChatDiffPatchBody patch={patch} name={name} open={!closed} />
  </View>;
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderColor: palette.edge, borderRadius: 9, padding: 6, marginTop: 7, gap: 2, minWidth: 0 },
  header: { flexDirection: "row", alignItems: "center", paddingLeft: 5, gap: 8, minHeight: 26 },
  desktopHeader: { minHeight: 23 },
  hint: { color: palette.muted, fontSize: 12 },
  counts: { flexDirection: "row", gap: 5 },
  added: { color: stageStyle.done.color, fontSize: 12, fontVariant: ["tabular-nums"] },
  removed: { color: palette.danger, fontSize: 12, fontVariant: ["tabular-nums"] },
  fileRow: { flexDirection: "row", alignItems: "center", gap: 2 },
  fileLabel: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 },
  fileLink: { paddingHorizontal: 6, minHeight: 30, borderRadius: 5 },
  desktopFileLink: { minHeight: 26, gap: 5 },
  desktopName: { fontFamily: "Consolas, monospace", fontSize: 12 },
  desktopDirectory: { flex: 1, minWidth: 0, color: palette.muted, textAlign: "right", fontFamily: "Consolas, monospace", fontSize: 12 },
  name: { color: palette.ink, fontWeight: "500", fontSize: 13, flexShrink: 1 },
  hover: { backgroundColor: palette.canvas },
  chevron: { width: 30, height: 28, borderRadius: 5, alignItems: "center", justifyContent: "center" },
  patches: { paddingLeft: 12, gap: 6, paddingVertical: 3 },
});
