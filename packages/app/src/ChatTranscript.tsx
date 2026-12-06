import MarkdownIt from "markdown-it";
import { Fragment, useMemo, useState, type ReactNode } from "react";
import { Image, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import type { ChatAttachment, Message } from "@agentboard2/protocol";
import { desktopBridge } from "./connectionStorage";
import { Button, Dialog, palette } from "./ui";

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true });
type Token = ReturnType<typeof markdown.parse>[number];
const webUrl = (url: string) => /^https?:\/\//iu.test(url);
const openUrl = (url: string) => desktopBridge?.openExternal(url) ?? Linking.openURL(url);

function copy(text: string) {
  void Clipboard.setStringAsync(text).catch(() => {});
}

function inline(tokens: Token[], openFile: (path: string) => void): ReactNode[] {
  let index = 0;
  function run(): ReactNode[] {
    const children: ReactNode[] = [];
    while (index < tokens.length) {
      const token = tokens[index++];
      if (token.nesting === -1) break;
      const key = index;
      switch (token.type) {
        case "text": children.push(token.content); break;
        case "softbreak":
        case "hardbreak": children.push("\n"); break;
        case "code_inline": children.push(<Text key={key} style={styles.code}>{token.content}</Text>); break;
        case "strong_open": children.push(<Text key={key} style={styles.strong}>{run()}</Text>); break;
        case "em_open": children.push(<Text key={key} style={{ fontStyle: "italic" }}>{run()}</Text>); break;
        case "s_open": children.push(<Text key={key} style={{ textDecorationLine: "line-through" }}>{run()}</Text>); break;
        case "link_open": {
          const destination = String(token.attrGet("href") ?? "");
          children.push(<Text key={key} style={styles.link}
            onPress={() => webUrl(destination) ? void openUrl(destination) : openFile(destination)}>{run()}</Text>);
          break;
        }
        case "image": {
          const src = String(token.attrGet("src") ?? "");
          children.push(<Text key={key} style={styles.link}
            onPress={() => webUrl(src) ? void openUrl(src) : openFile(src)}>图像 · {token.content || src}</Text>);
          break;
        }
        default:
          if (token.nesting === 1) children.push(<Fragment key={key}>{run()}</Fragment>);
      }
    }
    return children;
  }
  return run();
}

export function ChatMarkdown({ text, openFile, fontSize = 14 }: { text: string; fontSize?: number; openFile(path: string): void }) {
  const tokens = useMemo(() => markdown.parse(text, {}), [text]);
  let index = 0;
  function blocks(): ReactNode[] {
    const nodes: ReactNode[] = [];
    let ordered: number | undefined;
    while (index < tokens.length) {
      const token = tokens[index++];
      if (token.nesting === -1) break;
      const key = index;
      switch (token.type) {
        case "inline":
          nodes.push(<Text key={key} selectable style={[styles.text, { fontSize, lineHeight: fontSize + 8 }]}>{inline(token.children ?? [], openFile)}</Text>);
          break;
        case "fence":
        case "code_block":
          nodes.push(<View key={key} style={styles.codeFrame}>
            <View style={styles.codeBar}><Text style={styles.subtle}>{token.info.trim().split(/\s/u)[0] || "代码"}</Text>
              <Button kind="ghost" onPress={() => copy(token.content)}>复制代码</Button>
            </View>
            <ScrollView horizontal><Text selectable style={styles.code}>{token.content.trimEnd()}</Text></ScrollView>
          </View>);
          break;
        case "hr": nodes.push(<View key={key} style={styles.rule} />); break;
        case "heading_open": nodes.push(<View key={key} accessibilityRole="header" style={styles.heading}>{blocks()}</View>); break;
        case "blockquote_open": nodes.push(<View key={key} style={styles.quote}>{blocks()}</View>); break;
        case "list_item_open":
          nodes.push(<View key={key} style={styles.listItem}><Text style={styles.subtle}>{ordered === undefined ? "•" : `${ordered++}.`}</Text>
            <View style={{ flex: 1, gap: 4 }}>{blocks()}</View></View>);
          break;
        case "ordered_list_open": {
          const old = ordered;
          ordered = Number(token.attrGet("start") ?? 1);
          nodes.push(<View key={key} style={{ gap: 4 }}>{blocks()}</View>);
          ordered = old;
          break;
        }
        case "table_open":
          nodes.push(<ScrollView key={key} horizontal><View style={styles.table}>{blocks()}</View></ScrollView>); break;
        case "tr_open":
          nodes.push(<View key={key} style={styles.tableRow}>{blocks()}</View>); break;
        case "th_open":
        case "td_open":
          nodes.push(<View key={key} style={styles.tableCell}>{blocks()}</View>); break;
        default:
          if (token.nesting === 1) nodes.push(<View key={key} style={{ gap: 4 }}>{blocks()}</View>);
      }
    }
    return nodes;
  }
  return <View style={{ gap: 7 }}>{blocks()}</View>;
}

export function AttachmentPreview({ attachment, close }: { attachment: ChatAttachment; close(): void }) {
  return <Dialog title={attachment.name} close={close} maxWidth={760}>
    {attachment.kind === "image"
      ? <Image accessibilityLabel={attachment.name} source={{ uri: `data:${attachment.mimeType};base64,${attachment.data}` }}
        resizeMode="contain" style={{ width: "100%", height: 310 }} />
      : <ScrollView style={{ maxHeight: 360 }}>
        <Text selectable style={styles.code}>{attachment.kind === "text" ? attachment.text : attachment.path}</Text>
      </ScrollView>}
  </Dialog>;
}

export function ChatMessage({ entry, highlighted, quote, fork, rewind, openFile, fontSize }: {
  entry: Message; fontSize?: number; highlighted?: boolean; quote(text: string): void; fork?(): void; rewind?(): void; openFile(path: string): void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [actions, setActions] = useState(false);
  const [preview, setPreview] = useState<ChatAttachment>();
  const onQuote = () => {
    const selection = Platform.OS === "web" ? window.getSelection()?.toString().trim() : undefined;
    quote(selection || entry.text);
    setActions(false);
  };
  if (entry.timeline) {
    const row = entry.timeline;
    return <View style={[styles.event, highlighted && styles.marked]}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)}>
        <Text style={styles.subtle}>{expanded ? "▾" : "▸"} {row.title} {row.status ? ` · ${row.status}` : ""}</Text>
      </Pressable>
      {expanded && <>
        {row.paths?.map((path) => <Pressable key={path} accessibilityRole="button" onPress={() => openFile(path)}>
          <Text style={styles.link}>{path}</Text></Pressable>)}
        {row.text ? <ChatMarkdown text={row.text} openFile={openFile} /> :
          !row.paths?.length && <Text style={styles.subtle}>暂无详细输出</Text>}
      </>}
    </View>;
  }
  return <Pressable onLongPress={() => setActions(true)} accessibilityRole="summary"
    style={[styles.message, entry.role === "user" && styles.user, highlighted && styles.marked]}>
    <View style={styles.meta}>
      <Text style={[styles.subtle, { flex: 1 }]}>{entry.role === "user" ? "你" : entry.role === "assistant" ? "Agent" : "系统"}
        {` · ${new Date(entry.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`}</Text>
      {!entry.pending && <Pressable accessibilityRole="button" accessibilityLabel="消息操作" onPress={() => setActions(true)}>
        <Text style={styles.subtle}>···</Text>
      </Pressable>}
    </View>
    <ChatMarkdown text={entry.text} openFile={openFile} fontSize={fontSize} />
    {entry.attachments?.map((attachment, index) => <Pressable key={index} accessibilityRole="button"
      accessibilityLabel={attachment.name} onPress={() => setPreview(attachment)}>
      {attachment.kind === "image"
        ? <Image accessibilityLabel={attachment.name} source={{ uri: `data:${attachment.mimeType};base64,${attachment.data}` }}
          style={{ width: 160, height: 104 }} resizeMode="contain" />
        : <Text style={styles.link}>📎 {attachment.name}</Text>}
    </Pressable>)}
    {preview && <AttachmentPreview attachment={preview} close={() => setPreview(undefined)} />}
    {actions && <Dialog title="消息操作" close={() => setActions(false)}>
      <Button onPress={() => { copy(entry.text); setActions(false); }}>复制消息</Button>
      <Button onPress={onQuote}>引用到输入框</Button>
      {fork && <Button onPress={() => { setActions(false); fork(); }}>从这里分叉</Button>}
      {rewind && <Button onPress={() => { setActions(false); rewind(); }}>回退到这条消息</Button>}
    </Dialog>}
  </Pressable>;
}

const styles = StyleSheet.create({
  text: { color: palette.ink, fontSize: 14, lineHeight: 22 },
  strong: { fontWeight: "700" },
  link: { color: palette.accent, textDecorationLine: "underline" },
  code: { color: palette.ink, fontFamily: Platform.OS === "android" ? "monospace" : "Consolas", fontSize: 12 },
  codeFrame: { gap: 5, padding: 8, borderRadius: 7, backgroundColor: palette.canvas },
  codeBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  subtle: { color: palette.secondary, fontSize: 12 },
  quote: { borderLeftWidth: 2, borderColor: palette.accent, paddingLeft: 9, gap: 4 },
  heading: { marginTop: 5, borderBottomWidth: 1, borderColor: palette.edge },
  rule: { height: 1, backgroundColor: palette.edge },
  listItem: { flexDirection: "row", gap: 8 },
  table: { borderWidth: 1, borderColor: palette.edge },
  tableRow: { flexDirection: "row" },
  tableCell: { width: 120, padding: 6, borderBottomWidth: 1, borderRightWidth: 1, borderColor: palette.edge },
  message: { gap: 7, paddingHorizontal: 10, paddingVertical: 7, flexShrink: 1 },
  user: { alignSelf: "flex-end", borderRadius: 11, backgroundColor: palette.accentSoft, maxWidth: "94%" },
  meta: { flexDirection: "row", alignItems: "center", gap: 9 },
  event: { padding: 8, borderWidth: 1, borderColor: palette.edge, borderRadius: 7, gap: 5 },
  marked: { backgroundColor: palette.accentSoft },
});
