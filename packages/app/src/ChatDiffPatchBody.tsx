import { useState } from "react";
import { Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import type { ChatDiffPatch } from "./chatTurnDiff";
import { ChatFindText } from "./desktopChatFind";
import { Button, palette, stageStyle } from "./ui";

const patchPageSize = 200;
const mono = Platform.OS === "web" ? "Consolas, monospace" : "monospace";

export function ChatDiffPatchBody({ patch, name, open, desktop, searchable, searchMatch }: {
  patch: ChatDiffPatch; name: string; open: boolean; desktop?: boolean; searchable?: boolean; searchMatch?: boolean;
}) {
  const [lineLimit, setLineLimit] = useState(patchPageSize);
  if (!open) return null;
  const { diff } = patch;
  const lastLine = diff.hunks.reduce((maximum, hunk) =>
    Math.max(maximum, hunk.start + hunk.count - 1, hunk.oldStart + hunk.oldCount - 1), 1);
  const desktopGutterWidth = Math.max(20, String(lastLine).length * 8 + 8);
  return <>{diff.lines.length > 0 && <ScrollView nestedScrollEnabled style={[styles.codePanel, desktop && styles.desktopPanel]} tabIndex={Platform.OS === "web" ? 0 : undefined}
      accessibilityLabel={`差异内容 ${name}`}>
      {diff.lines.slice(0, searchMatch ? diff.lines.length : lineLimit).map((line, index) => {
        if (line.kind === "separator") return <Text key={index} selectable={!desktop}
          accessibilityLabel={desktop ? "未显示的行" : undefined} style={[styles.hunk, desktop && styles.gap]}>{desktop ? "⋯" : line.text}</Text>;
        const changed = line.kind === "added" ? styles.addLine : line.kind === "removed" ? styles.removeLine : undefined;
        return <View key={index} style={[styles.codeRow, changed]}>
          <Text aria-hidden style={[styles.number, desktop && { width: desktopGutterWidth, paddingRight: 4 },
            desktop && (line.kind === "added" ? styles.addGutter : line.kind === "removed" ? styles.removeGutter : undefined)]}>{line.number}</Text>
          <Text aria-hidden style={[styles.sign, desktop && styles.desktopSign]}>{line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}</Text>
          <Text selectable style={styles.line}><ChatFindText enabled={searchable}>{line.text || "\u00a0"}</ChatFindText></Text>
        </View>;
      })}
      {!searchMatch && diff.lines.length > lineLimit && <Button kind="ghost" onPress={() => setLineLimit((current) => current + patchPageSize)}>
        显示更多差异行
      </Button>}
    </ScrollView>}
    {!diff.lines.length && (patch.edit.patch || patch.edit.partial) && <Text selectable style={styles.raw}>
      {diff.binary ? "二进制文件变更" : patch.edit.patch ? <ChatFindText enabled={searchable}>{patch.edit.patch}</ChatFindText> : "部分差异未显示"}</Text>}
    {(patch.edit.partial || diff.truncated || diff.incomplete) && <Text style={styles.hint}>差异内容已截断</Text>}</>;
}

const styles = StyleSheet.create({
  codePanel: { maxHeight: 260, marginLeft: 16, borderWidth: 1, borderColor: palette.edge, borderRadius: 6, backgroundColor: palette.canvas },
  desktopPanel: { maxHeight: 288, marginLeft: 23, marginTop: 3, marginBottom: 4 },
  gap: { textAlign: "center", borderTopWidth: 1, borderBottomWidth: 1, borderColor: palette.edge },
  hint: { color: palette.muted, fontSize: 12 },
  codeRow: { flexDirection: "row", alignItems: "flex-start" },
  line: { flex: 1, minWidth: 0, color: palette.ink, paddingRight: 8, fontFamily: mono, fontSize: 12, lineHeight: 19 },
  number: { width: 45, paddingRight: 8, textAlign: "right", color: palette.muted, fontFamily: mono, fontSize: 11, lineHeight: 19 },
  desktopSign: { width: 10, textAlign: "center" },
  sign: { width: 16, color: palette.muted, fontFamily: mono, fontSize: 12, lineHeight: 19 },
  hunk: { color: palette.muted, paddingHorizontal: 10, fontFamily: mono, fontSize: 11, lineHeight: 19 },
  raw: { color: palette.ink, padding: 7, fontFamily: mono, fontSize: 12 },
  addGutter: { backgroundColor: `${stageStyle.done.color}24` },
  removeGutter: { backgroundColor: `${palette.danger}24` },
  addLine: { backgroundColor: stageStyle.done.soft },
  removeLine: { backgroundColor: palette.errorBg },
});
