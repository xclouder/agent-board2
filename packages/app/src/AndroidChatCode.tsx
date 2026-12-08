import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { AndroidSyntaxText } from "./AndroidSyntaxText";
import { androidSyntaxLanguage, highlightAndroidCode } from "./androidCodeSyntax";
import { ComposerIcon } from "./ComposerIcons";
import { ChatFindText } from "./desktopChatFind";
import { copyDesktopChatCode } from "./chatWorkspaceClipboard";
import { palette } from "./ui";

export function AndroidHighlightedCode({ text, language }: { text: string; language?: string }) {
  const lines = useMemo(() => text.split("\n"), [text]);
  const colors = useMemo(() => highlightAndroidCode(lines, androidSyntaxLanguage(undefined, language)), [lines, language]);
  if (!colors.some(Boolean)) return text;
  return <>{lines.slice(0, colors.length).map((line, index) => <Fragment key={index}>
    {index === 0 ? "" : "\n"}<AndroidSyntaxText text={line} segments={colors[index]} />
  </Fragment>)}{lines.length > colors.length && `\n${lines.slice(colors.length).join("\n")}`}</>;
}

export function AndroidChatCode({ text, language, fontSize, streaming, wrapChoices, blockKey, desktop, clipboardFinalNewline }: {
  text: string; language?: string; fontSize: number; streaming: boolean; wrapChoices?: Set<string>; blockKey: string; desktop?: boolean;
  clipboardFinalNewline?: boolean;
}) {
  const [localWrapChoices] = useState(() => new Set<string>());
  const [, refreshWrap] = useState(0);
  const choices = wrapChoices ?? localWrapChoices;
  const wrapped = choices.has(blockKey);
  const [copied, setCopied] = useState<string>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const attempt = useRef(0);
  const numbers = useMemo(() => text ? Array.from({ length: text.split("\n").length }, (_, index) => index + 1).join("\n") : "", [text]);
  useEffect(() => () => { ++attempt.current; clearTimeout(timer.current); }, []);

  function toggleWrap() {
    if (choices.has(blockKey)) choices.delete(blockKey);
    else choices.add(blockKey);
    refreshWrap((revision) => revision + 1);
  }

  async function copy() {
    const current = ++attempt.current;
    clearTimeout(timer.current);
    setCopied(undefined);
    try {
      if (desktop) await copyDesktopChatCode(text + (clipboardFinalNewline ? "\n" : ""));
      else if (!await Clipboard.setStringAsync(text)) throw new Error("clipboard unavailable");
      if (attempt.current !== current) return;
      setCopied(text);
      timer.current = setTimeout(() => setCopied(undefined), 1500);
    } catch {
      if (attempt.current === current) {
        if (desktop) setCopied("");
        else Alert.alert("复制失败", "Android 剪贴板未能保存代码。");
      }
    }
  }

  const metrics = desktop ? { fontSize: fontSize * 0.9, lineHeight: fontSize * 1.45 }
    : { fontSize: fontSize * 13 / 17, lineHeight: fontSize * 20 / 17 };
  const source = <ChatFindText enabled={desktop}><Text selectable style={[styles.code, metrics, styles.source, wrapped && styles.wrapped]}>
    {streaming ? text : <AndroidHighlightedCode text={text} language={language} />}
  </Text></ChatFindText>;
  const code = desktop ? <span data-chat-code-source="" data-chat-code-final-newline={clipboardFinalNewline ? "" : undefined}
    style={{ display: "contents" }}>{source}</span> : source;
  const block = <View style={[styles.block, desktop && styles.desktopBlock]}>
    <View style={styles.header}>
      <Text numberOfLines={1} style={styles.language}>{language || "代码"}</Text>
      {!!text && <View style={styles.actions}>
        <Pressable accessibilityRole="button" accessibilityLabel={wrapped ? "关闭代码自动换行" : "代码自动换行"}
          accessibilityState={{ selected: wrapped }} style={[styles.button, desktop && styles.desktopButton, wrapped && styles.selected]} onPress={toggleWrap}>
          <ComposerIcon name="wrapText" size={16} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={copied === text ? "已复制代码" : copied === "" ? "复制失败，重新复制" : "复制代码"}
          style={[styles.button, desktop && styles.desktopButton]} onPress={() => void copy()}>
          <ComposerIcon name={copied === text ? "check" : "copy"} size={16} />
        </Pressable>
      </View>}
    </View>
    {wrapped ? code : <View style={styles.lines}>
      {!!numbers && <Text aria-hidden style={[styles.code, metrics, styles.gutter]}>{numbers}</Text>}
      <ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator={desktop === true} style={styles.scroll}>{code}</ScrollView>
    </View>}
  </View>;
  return desktop ? <div data-chat-code-block="" style={{ display: "contents" }}>{block}</div> : block;
}

const styles = StyleSheet.create({
  block: { borderWidth: StyleSheet.hairlineWidth, borderColor: "#d8d8d8", borderRadius: 16, backgroundColor: "#f8f8f8", overflow: "hidden" },
  desktopBlock: { borderRadius: 9, borderColor: palette.edge, backgroundColor: palette.canvas },
  desktopButton: { width: 28, height: 28, borderRadius: 5 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, minHeight: 32, paddingLeft: 12, paddingRight: 4 },
  language: { flexShrink: 1, color: "#6a6a6a", fontSize: 12 },
  actions: { flexDirection: "row", alignItems: "center", gap: 3 },
  button: { width: 40, height: 34, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  selected: { backgroundColor: "#e8e8e8" },
  code: { color: "#191919", fontFamily: "monospace", includeFontPadding: false },
  lines: { flexDirection: "row", paddingTop: 2, paddingBottom: 12 },
  scroll: { flex: 1, minWidth: 0 },
  gutter: { color: "#6b6b6b", textAlign: "right", paddingLeft: 7, paddingRight: 8 },
  source: { paddingRight: 12 },
  wrapped: { flexShrink: 1, paddingHorizontal: 12, paddingTop: 2, paddingBottom: 12 },
});
