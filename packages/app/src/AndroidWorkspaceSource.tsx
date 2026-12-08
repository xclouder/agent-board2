import { useMemo, useRef } from "react";
import { Animated, FlatList, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import type { WorkspaceSearchHit } from "@agentboard2/protocol";
import { androidSyntaxLanguage, highlightAndroidCode } from "./androidCodeSyntax";
import { AndroidSyntaxText } from "./AndroidSyntaxText";

export const editorText = (text: string) => text.replace(/\r\n?/gu, "\n");

export function WorkspaceMatchText({ hit, line }: { hit: WorkspaceSearchHit; line?: string }) {
  const source = line ?? hit.text;
  const start = line === undefined ? hit.snippetStart ?? 0 : 0;
  const column = hit.column - start;
  return <>{start > 0 && "…"}{source.slice(0, column)}<Text style={styles.match}>
    {source.slice(column, column + hit.length)}
  </Text>{source.slice(column + hit.length)}</>;
}

const lineHeight = 20;
export const codeColumns = (text: string) => text.replace(/[\u3000-\u9fff\uff00-\uffef]/gu, "XX").replaceAll("\t", "    ").length;

export function AndroidWorkspaceSource({ path, text, hit }: { path: string; text: string; hit?: WorkspaceSearchHit }) {
  const lines = useMemo(() => editorText(text).split("\n"), [text]);
  const syntax = useMemo(() => highlightAndroidCode(lines, androidSyntaxLanguage(path)), [lines, path]);
  const viewport = useWindowDimensions();
  const initialScrollIndex = hit ? Math.max(0, Math.min(lines.length, hit.line) - 8) : undefined;
  const gutter = Math.max(34, String(lines.length).length * 8 + 16);
  const width = useMemo(() => Math.max(viewport.width, gutter + 20 + 8 * lines.reduce((max, line) => Math.max(max, codeColumns(line)), 0)),
    [gutter, lines, viewport.width]);
  const horizontal = useRef<ScrollView>(null);
  const offset = useRef(new Animated.Value(0)).current;
  const revealed = useRef(false);

  return <Animated.ScrollView horizontal ref={horizontal} style={styles.horizontal} contentContainerStyle={styles.horizontalContent}
    scrollEventThrottle={16} onScroll={Animated.event([{ nativeEvent: { contentOffset: { x: offset } } }], { useNativeDriver: true })}
    onContentSizeChange={() => {
      if (!hit || revealed.current) return;
      revealed.current = true;
      const target = codeColumns(lines[hit.line - 1]?.slice(0, hit.column) ?? "") * 8;
      if (target + gutter > viewport.width - 35) horizontal.current?.scrollTo({ x: Math.max(0, target - 36), animated: false });
    }}>
    <FlatList style={{ width }} data={lines} keyExtractor={(_, index) => String(index)}
      initialScrollIndex={initialScrollIndex} initialNumToRender={24}
      getItemLayout={(_, index) => ({ length: lineHeight, offset: index * lineHeight, index })}
      renderItem={({ item, index }) => {
        const highlighted = hit?.line === index + 1;
        return <View style={[styles.row, highlighted && styles.highlight]}>
          <Animated.View style={[styles.gutter, highlighted && styles.highlight, { width: gutter, transform: [{ translateX: offset }] }]}>
            <Text style={styles.number}>{index + 1}</Text>
          </Animated.View>
          <Text style={[styles.code, { marginLeft: gutter }]} numberOfLines={1} selectable>
            {highlighted && item.slice(hit.snippetStart ?? 0).startsWith(hit.text)
              ? <WorkspaceMatchText hit={hit} line={item} /> : <AndroidSyntaxText text={item} segments={syntax[index]} expandTabs />}
          </Text>
        </View>;
      }} />
  </Animated.ScrollView>;
}

const styles = StyleSheet.create({
  horizontal: { flex: 1 },
  horizontalContent: { flexGrow: 1 },
  row: { height: lineHeight, flexDirection: "row", alignItems: "center" },
  gutter: { position: "absolute", left: 0, top: 0, bottom: 0, zIndex: 1, justifyContent: "center", backgroundColor: "#fff" },
  highlight: { backgroundColor: "#fff3d5" },
  number: { color: "#757575", fontSize: 12, fontFamily: "monospace", textAlign: "right", paddingRight: 9 },
  code: { flex: 1, color: "#202020", fontFamily: "monospace", fontSize: 13, includeFontPadding: false, paddingRight: 16 },
  match: { fontWeight: "700", color: "#171717" },
});
