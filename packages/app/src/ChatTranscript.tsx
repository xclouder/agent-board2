import { Fragment, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, Image, Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { acceptedChatPlan, chatFindPattern, chatPlanDocumentText, isChatCompactionBoundary, isChatPlanDocument, isCompletedChatFileEdit, type ChatAttachment, type GitHubLinkRepository, type Message } from "@agentboard2/protocol";
import { AndroidChatCode, AndroidHighlightedCode } from "./AndroidChatCode";
import { AndroidChatImageThumbnail, AndroidChatImageViewer, type ChatImage } from "./AndroidChatImageViewer";
import { AndroidChatActionRows, AndroidChatSheet } from "./AndroidChatSheet";
import { approvalKindLabel } from "./chatApprovalLabels";
import { androidCodeStillGrowing, androidMarkdownCode, androidTableColumnWidths, readAndroidMarkdownTable } from "./androidChatMarkdown";
import { ComposerIcon, ComposerIconButton } from "./ComposerIcons";
import { ComposerPopover } from "./ComposerPopover";
import type { ReplyExportFormat } from "./connectionStorage";
import { ChatPlanSteps, workerStatus } from "./ChatWorkDock";
import { DesktopChatImageTile, DesktopSingleChatImage } from "./DesktopChatImageGallery";
import { ChatMediaContext, ChatMediaTile } from "./ChatMediaPreview";
import { chatMedia, type ChatMedia } from "./chatMedia";
import { DesktopChatMath } from "./DesktopChatMath";
import { DesktopChatMermaid } from "./DesktopChatMermaid";
import { attachedChatImage, chatMarkdown, desktopChatMarkdown, markdownChatImage, paragraphImages, type ChatMarkdownToken as Token } from "./chatImageEntries";
import { DesktopChatContext, isChatWebLink, openChatWebLink, type ChatContextAction } from "./DesktopChatContextMenu";
import { chatFileRequestPath, chatFileTargetHref, isMarkdownFile, markdownFileTarget, parseChatFileLink, type ChatFileTarget } from "./desktopChatFileLink";
import { DesktopChatToolOutput } from "./DesktopChatToolOutput";
import { desktopToolLine, toolOutcome } from "./desktopChatToolActivity";
import { useChatFileMatches } from "./desktopChatFileLookup";
import { githubReferencesInText } from "./desktopChatGitHubReferences";
import { chatPathReferences, confirmedChatPathReferences } from "./desktopChatPathReferences";
import { copyChatText } from "./chatWorkspaceClipboard";
import { markdownMathCloser } from "./markdownMathRules";
import { Button, Dialog, palette } from "./ui";
import { useChatReplyStream } from "./useChatReplyStream";
import { chatFindUnfoldEvent, ChatFindText } from "./desktopChatFind";

const desktopExportFormats = [["pdf", "file", "导出 PDF"], ["png", "photo", "导出图片（PNG）"], ["html", "globe", "导出 HTML"]] as const;

function copy(text: string) {
  void Clipboard.setStringAsync(text).catch(() => {});
}

function copyAndroidMessage(text: string) {
  void Clipboard.setStringAsync(text).catch(() => Alert.alert("复制失败", "Android 剪贴板未能保存这条消息。"));
}

const localDay = (at: Date, now: Date) => {
  if (at.toDateString() === now.toDateString()) return "今天";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  return at.toDateString() === yesterday.toDateString() ? "昨天" : at.toLocaleDateString("zh-CN");
};

type PathReferences = { byToken: ReturnType<typeof chatPathReferences>["byToken"]; verified: ReadonlySet<string> };

type MarkdownFileLinks = { path: string; open(target: ChatFileTarget): void };
type FileOpener = ((path: string) => void) | MarkdownFileLinks | undefined;

function fileLinkAction(openFile: FileOpener, href: string) {
  if (!openFile || !href) return;
  if (typeof openFile === "object") {
    const target = markdownFileTarget(openFile.path, href);
    return target && (() => openFile.open(target));
  }
  const target = parseChatFileLink(href);
  return target && (() => openFile(chatFileRequestPath(target)));
}

function inline(tokens: Token[], openFile: FileOpener, nativeFontSize?: number,
  renderImage?: (token: Token, index: number) => ReactNode, desktop?: boolean,
  activateLink?: NonNullable<React.ContextType<typeof DesktopChatContext>>["activateLink"], paths?: PathReferences,
  github?: GitHubLinkRepository, showMedia?: (media: ChatMedia) => void): ReactNode[] {
  let index = 0;
  function link(key: string | number, destination: string, label: ReactNode, imageLabel?: string) {
    const media = showMedia && chatMedia(destination, imageLabel, imageLabel !== undefined);
    const web = isChatWebLink(destination);
    const file = !web && fileLinkAction(openFile, destination);
    if (!web && !file && !media) return <Fragment key={key}>{label}</Fragment>;
    const direct = () => {
      if (media) showMedia?.(media);
      else if (file) file();
      else void openChatWebLink(destination).catch(() => {});
    };
    if (!desktop) return <Text key={key} style={styles.link} onPress={direct}>{label}</Text>;
    return <a key={key} role="link" tabIndex={0} data-chat-link={destination}
      aria-haspopup={media ? "dialog" : activateLink ? "menu" : undefined}
      style={{ color: palette.accent, textDecoration: "underline", cursor: "pointer", overflowWrap: "anywhere" }}
      onClick={(event) => {
        if (media && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          event.stopPropagation();
          direct();
        } else if (activateLink) activateLink(event, destination);
        else direct();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          if (activateLink && !media) activateLink(event, destination);
          else direct();
        }
      }}>{label}</a>;
  }
  function appendText(children: ReactNode[], text: string, key: number, offset: number, inLink: boolean) {
    if (!github || inLink) { children.push(text); return; }
    let cursor = 0;
    for (const match of githubReferencesInText(text, github)) {
      if (match.start > cursor) children.push(text.slice(cursor, match.start));
      children.push(link(`${key}/github/${offset + match.start}`, match.url, match.label));
      cursor = match.end;
    }
    if (cursor < text.length) children.push(text.slice(cursor));
  }
  function run(inLink = false): ReactNode[] {
    const children: ReactNode[] = [];
    while (index < tokens.length) {
      const token = tokens[index++];
      if (token.nesting === -1) break;
      const key = index;
      switch (token.type) {
        case "text": {
          const matches = !inLink && paths ? confirmedChatPathReferences(paths.byToken.get(token), paths.verified) : [];
          let cursor = 0;
          for (const match of matches) {
            if (match.start > cursor) appendText(children, token.content.slice(cursor, match.start), key, cursor, inLink);
            children.push(link(`${key}/${match.start}`, match.href, token.content.slice(match.start, match.end)));
            cursor = match.end;
          }
          if (cursor < token.content.length) appendText(children, token.content.slice(cursor), key, cursor, inLink);
          break;
        }
        case "softbreak":
        case "hardbreak": children.push("\n"); break;
        case "code_inline": {
          const path = !inLink && paths?.byToken.get(token)?.find((item) => paths.verified.has(item.path));
          const mediaPath = !inLink && !desktop && showMedia && chatMedia(token.content, undefined, false, true);
          const value = <Text style={[styles.code,
            nativeFontSize ? [styles.chatInlineCode, { fontSize: nativeFontSize * 0.88 }] : null,
            path && { color: palette.accent }]}>{token.content}</Text>;
          children.push(path ? link(key, path.href, value) : mediaPath ?
            <Text key={key} style={styles.link} onPress={() => showMedia?.(mediaPath)}>{value}</Text> :
            <Fragment key={key}>{value}</Fragment>);
          break;
        }
        case "strong_open": children.push(<Text key={key} style={styles.strong}>{run(inLink)}</Text>); break;
        case "em_open": children.push(<Text key={key} style={{ fontStyle: "italic" }}>{run(inLink)}</Text>); break;
        case "s_open": children.push(<Text key={key} style={{ textDecorationLine: "line-through" }}>{run(inLink)}</Text>); break;
        case "link_open": {
          const destination = String(token.attrGet("href") ?? "");
          children.push(link(key, destination, run(true)));
          break;
        }
        case "math_inline": {
          const source = token.markup + token.content + markdownMathCloser(token.markup);
          children.push(inLink ? source : <DesktopChatMath key={key} expression={token.content} source={source} fontSize={nativeFontSize} />);
          break;
        }
        case "image": {
          const preview = renderImage?.(token, key - 1);
          if (preview) { children.push(preview); break; }
          const src = String(token.attrGet("src") ?? "");
          children.push(link(key, src, `媒体 · ${token.content || src}`, token.content.trim()));
          break;
        }
        default:
          if (token.nesting === 1) children.push(<Fragment key={key}>{run(inLink)}</Fragment>);
      }
    }
    return children;
  }
  return run();
}

type NativeChatMarkdown = { key: string; wrapChoices?: Set<string>; streaming?: boolean; desktop?: boolean; planDocument?: boolean; watchedReplies?: Set<string> };

export function ChatMarkdown({ text, openFile, fontSize = 14, nativeChat, imageMessageId, onTableLongPress }: {
  text: string; fontSize?: number; openFile: FileOpener; nativeChat?: NativeChatMarkdown; imageMessageId?: string;
  onTableLongPress?(): void;
}) {
  const context = useContext(DesktopChatContext);
  const mediaContext = useContext(ChatMediaContext);
  // Document links resolve from the file's folder, never from the surrounding chat.
  const chatContext = typeof openFile === "function" ? context : undefined;
  const showMedia = typeof openFile === "function" ? mediaContext : undefined;
  const lookup = nativeChat?.desktop ? chatContext?.fileLookup : undefined;
  const activateLink = chatContext?.activateLink;
  const github = nativeChat?.desktop ? chatContext?.githubReference : undefined;
  const chatMath = !!nativeChat;
  const tokens = useMemo(() => (nativeChat?.desktop ? desktopChatMarkdown : chatMarkdown)
    .parse(text, { chatMath, chatMathStreaming: nativeChat?.streaming }),
    [text, chatMath, nativeChat?.desktop, nativeChat?.streaming]);
  const pathReferences = useMemo(() => lookup && chatPathReferences(tokens, lookup.cwd, Boolean(nativeChat?.streaming)),
    [lookup, tokens, nativeChat?.streaming]);
  const verifiedPaths = useChatFileMatches(lookup, pathReferences?.paths, nativeChat?.streaming && !nativeChat.planDocument);
  const paths = pathReferences && { byToken: pathReferences.byToken, verified: verifiedPaths };
  const renderInlineImage = (blockIndex: number) => imageMessageId ? (token: Token, offset: number) => {
    const entry = markdownChatImage(token, imageMessageId, blockIndex, offset);
    return entry && <DesktopChatImageTile key={entry.id} entry={entry} inline />;
  } : undefined;
  let index = 0;
  let sourceLines: string[] | undefined;
  function blocks(firstNumber?: number, headingLevel?: number, quoted = false): ReactNode[] {
    const nodes: ReactNode[] = [];
    let ordered = firstNumber;
    const paragraphSize = fontSize + (headingLevel === 1 ? 4 : headingLevel === 2 ? 2 : 0);
    while (index < tokens.length) {
      const token = tokens[index++];
      if (token.nesting === -1) break;
      const key = index;
      switch (token.type) {
        case "math_block": {
          const complete = token.meta?.closed === true;
          const source = String(token.meta?.source ?? token.content);
          nodes.push(<DesktopChatMath key={key} source={source} expression={token.content} fontSize={paragraphSize} display complete={complete} />);
          break;
        }
        case "inline": {
          const children = token.children ?? [];
          const figure = imageMessageId && children.length === 1 ? markdownChatImage(children[0], imageMessageId, key - 1, 0) : undefined;
          const image = children.length === 1 && children[0].type === "image" ? children[0] : undefined;
          const link = children.length === 3 && children[0].type === "link_open" && children[1].type === "text" &&
            children[2].type === "link_close" ? children[0] : undefined;
          const media = showMedia && !figure && (image
            ? chatMedia(String(image.attrGet("src") ?? ""), image.content.trim(), true)
            : link ? chatMedia(String(link.attrGet("href") ?? ""), children[1].content) : undefined);
          if (figure) nodes.push(<DesktopChatImageTile key={figure.id} entry={figure} prose />);
          else if (media && showMedia) nodes.push(<ChatMediaTile key={key} media={media} open={showMedia} />);
          else nodes.push(<ChatFindText key={key} enabled={nativeChat?.desktop}><Text selectable style={[styles.text, { fontSize: paragraphSize, lineHeight: paragraphSize + 8 },
            nativeChat && (nativeChat.desktop ? styles.desktopProse : styles.chatText), headingLevel !== undefined && styles.chatHeadingText,
            quoted && (nativeChat?.desktop ? styles.desktopQuote : styles.chatQuoteText)]}>
            {inline(children, openFile, nativeChat && paragraphSize, renderInlineImage(key - 1), nativeChat?.desktop, activateLink, paths, github, showMedia)}
          </Text></ChatFindText>);
          if (showMedia && !figure && !media) {
            for (const [path, image] of paragraphImages(children, !!imageMessageId)) {
              nodes.push(<ChatMediaTile key={key + ":" + path} media={image} open={showMedia} />);
            }
          }
          break;
        }
        case "fence":
        case "code_block": {
          const language = token.info.trim().split(/\s/u)[0];
          if (nativeChat) {
            const blockKey = `${nativeChat.key}:${token.map?.[0] ?? key}`;
            if (language.toLowerCase() === "math") {
              const authored = token.map && (sourceLines ??= text.split(/\r?\n/u)).slice(...token.map);
              const closing = authored?.at(-1)?.trim().replace(/^(?:>\s*)+/u, "") ?? "";
              const complete = token.markup.length > 0 && closing.length >= token.markup.length &&
                [...closing].every((character) => character === token.markup[0]);
              const start = authored?.[0]?.indexOf(token.markup) ?? -1;
              const opener = authored && start >= 0 ? authored[0].slice(start) : token.markup + token.info;
              const source = `${opener}\n${token.content}${complete ? closing : ""}`;
              nodes.push(<DesktopChatMath key={blockKey} source={source} expression={token.content} fontSize={paragraphSize} display complete={complete} />);
              break;
            }
            const source = androidMarkdownCode(token.content);
            const code = <AndroidChatCode key={blockKey} blockKey={blockKey} wrapChoices={nativeChat.wrapChoices}
              fontSize={fontSize} text={source} language={language} desktop={nativeChat.desktop}
              clipboardFinalNewline={token.content.endsWith("\n")}
              streaming={!!nativeChat.streaming && !nativeChat.planDocument && androidCodeStillGrowing(tokens, index - 1)} />;
            nodes.push(nativeChat.desktop && language.toLowerCase() === "mermaid"
              ? <DesktopChatMermaid key={blockKey} source={source} streaming={nativeChat.streaming} fallback={code} /> : code);
            break;
          }
          nodes.push(<View key={key} style={styles.codeFrame}>
            <View style={styles.codeBar}><Text style={styles.subtle}>{language || "代码"}</Text>
              <Button kind="ghost" onPress={() => copy(token.content)}>复制代码</Button>
            </View>
            <ScrollView horizontal style={Platform.OS === "android" && styles.horizontalMarkdown}>
              <Text selectable style={styles.code}>{Platform.OS === "android"
                ? <AndroidHighlightedCode text={token.content.trimEnd()} language={language} />
                : token.content.trimEnd()}</Text>
            </ScrollView>
          </View>);
          break;
        }
        case "hr": nodes.push(<View key={key} style={styles.rule} />); break;
        case "heading_open": nodes.push(<View key={key} accessibilityRole="header" style={nativeChat ? styles.chatHeading : styles.heading}>
          {blocks(undefined, nativeChat ? Number(token.tag.slice(1)) : undefined, quoted)}
        </View>); break;
        case "blockquote_open": nodes.push(<View key={key} style={nativeChat ? styles.chatQuote : styles.quote}>
          {blocks(undefined, undefined, !!nativeChat)}
        </View>); break;
        case "list_item_open":
          nodes.push(<View key={key} style={styles.listItem}>
            <Text style={nativeChat ? [styles.chatListMarker, { fontSize, lineHeight: fontSize + 8 }] : styles.subtle}>
              {ordered === undefined ? "•" : `${ordered++}.`}
            </Text>
            <View style={styles.listBody}>{blocks(undefined, undefined, quoted)}</View></View>);
          break;
        case "ordered_list_open": {
          const start = Number(token.attrGet("start") ?? 1);
          nodes.push(<View key={key} style={{ gap: 4 }}>{blocks(start, undefined, quoted)}</View>);
          break;
        }
        case "table_open": {
          if (!nativeChat) {
            nodes.push(<ScrollView key={key} horizontal nestedScrollEnabled style={styles.tableViewport}>
              <View style={styles.table}>{blocks()}</View>
            </ScrollView>);
            break;
          }
          const { rows, end } = readAndroidMarkdownTable(tokens, index);
          index = end;
          const cellFont = fontSize * 15 / 17;
          const widths = androidTableColumnWidths(rows, cellFont);
          if (!widths.length) break;
          const tableWidth = widths.reduce((total, width) => total + width, 0) + 2 * StyleSheet.hairlineWidth;
          // Keep the touch responder inside the horizontal scroller. Otherwise the
          // message's outer Pressable intercepts drags when the keyboard is hidden.
          const Table = Platform.OS === "android" ? Pressable : View;
          nodes.push(<ScrollView key={key} horizontal nestedScrollEnabled showsHorizontalScrollIndicator
            keyboardShouldPersistTaps="handled" style={styles.tableViewport} contentContainerStyle={styles.chatTableContent}>
            <Table accessible={false} onLongPress={onTableLongPress}
              style={[styles.chatTable, { minWidth: tableWidth }, nativeChat.desktop && styles.desktopTable]}>
              {rows.map((row, rowIndex) => <View key={rowIndex} style={styles.tableRow}>
                {widths.map((width, column) => <ChatFindText key={column} enabled={nativeChat.desktop}><Text selectable style={[styles.chatCell,
                  rowIndex === 0 && styles.chatTableHeader, nativeChat.desktop && styles.desktopTableCell,
                  { width, fontSize: cellFont, lineHeight: cellFont + 6, textAlign: row[column]?.align ?? "left" }]}>
                  {inline(row[column]?.inline ?? [], openFile, cellFont, renderInlineImage(row[column]?.blockIndex ?? -1), nativeChat.desktop, activateLink, paths, github, showMedia)}
                </Text></ChatFindText>)}
              </View>)}
            </Table>
          </ScrollView>);
          break;
        }
        case "tr_open":
          nodes.push(<View key={key} style={styles.tableRow}>{blocks()}</View>); break;
        case "th_open":
        case "td_open":
          nodes.push(<View key={key} style={styles.tableCell}>{blocks()}</View>); break;
        default:
          if (token.nesting === 1) nodes.push(<View key={key} style={{ gap: 4 }}>{blocks(undefined, undefined, quoted)}</View>);
      }
    }
    return nodes;
  }
  return <View style={{ gap: nativeChat ? 12 : 7 }}>{blocks()}</View>;
}

export function MarkdownDocument({ text, links }: { text: string; links?: MarkdownFileLinks }) {
  const key = useId();
  return <View testID="markdown-document">
    <ChatMarkdown text={text} openFile={links} fontSize={Platform.OS === "web" ? 15 : 16}
      nativeChat={{ key, desktop: Platform.OS === "web" }} />
  </View>;
}

export function MarkdownTabs({ source, select }: { source: boolean; select(source: boolean): void }) {
  return <View accessibilityRole="tablist" style={styles.previewTabs}>
    {["预览", "源码"].map((label, index) => {
      const selected = source === (index === 1);
      return <Pressable key={label} accessibilityRole="tab" accessibilityState={{ selected }}
        style={[styles.previewTab, selected && styles.activePreviewTab]} onPress={() => select(index === 1)}>
        <Text style={[styles.previewTabTitle, selected && { color: palette.accent }]}>{label}</Text>
      </Pressable>;
    })}
  </View>;
}

export function AttachmentPreview({ attachment, close, links, actions }: {
  attachment: ChatAttachment; close(): void; links?: MarkdownFileLinks; actions?: ReactNode;
}) {
  const [source, setSource] = useState<ChatAttachment>();
  const markdown = attachment.kind === "text" && isMarkdownFile(attachment.name);
  const tabs = markdown && <MarkdownTabs source={source === attachment} select={(raw) => setSource(raw ? attachment : undefined)} />;
  const document = markdown && source !== attachment && <MarkdownDocument text={attachment.text} links={links} />;
  if (attachment.kind === "image") return Platform.OS === "web"
    ? <DesktopSingleChatImage entry={attachedChatImage(attachment, "preview", 0)} close={close} />
    : <AndroidChatImageViewer image={attachment} close={close} actions={actions} />;
  if (Platform.OS === "android") {
    const text = attachment.kind === "text" ? attachment.text : attachment.path;
    return <AndroidChatSheet title={attachment.name} close={close} fullScreen>
      <View style={styles.attachmentActions}>
        {tabs}
        <Pressable accessibilityRole="button" onPress={() => copyAndroidMessage(text)} style={styles.attachmentCopy}>
          <ComposerIcon name="copy" size={15} /><Text style={styles.attachmentLabel}>复制</Text>
        </Pressable>
        {actions}
      </View>
      <ScrollView key={document ? "preview" : "source"} contentContainerStyle={styles.selectBody}>
        {document || <Text selectable style={styles.attachmentText}>{text}</Text>}
      </ScrollView>
    </AndroidChatSheet>;
  }
  return <Dialog title={attachment.name} close={close} maxWidth={760}>
    {tabs}
    <ScrollView key={document ? "preview" : "source"} style={{ maxHeight: markdown ? 520 : 360 }}>
      {document || <Text selectable style={styles.code}>{attachment.kind === "text" ? attachment.text : attachment.path}</Text>}
    </ScrollView>
  </Dialog>;
}

export function ChatMessage({ entry, highlighted, searchMatch, searchQuery, revealSearchMatch, findFileEdits, findRenderedDetails, quote, fork, forkDisabled, rewind, rewindDisabledReason, openFile, fontSize, phoneLayout, desktopTranscript,
  alignDesktopRow, desktopResponseFooter, exportReply, exporting, runningTool, waitingForPermission, nativeChat, renderFileEdits, renderPlan, openWorker, reducedMotion, insideToolRun, eventOpen, userMessageOpen, setDisclosureOpen }: {
  entry: Message; fontSize?: number; highlighted?: boolean; searchMatch?: boolean; searchQuery?: string; revealSearchMatch?: boolean; findFileEdits?: boolean; findRenderedDetails?: boolean; quote(text: string): void; fork?(): void; rewind?(): void; openFile(path: string): void;
  phoneLayout?: boolean;
  desktopTranscript?: boolean;
  alignDesktopRow?(element: HTMLElement, onlyIfAbove?: boolean): void;
  desktopResponseFooter?: "latest" | "previous";
  exportReply?(format: ReplyExportFormat): void;
  exporting?: boolean;
  reducedMotion?: boolean;
  runningTool?: boolean;
  insideToolRun?: boolean;
  eventOpen?: boolean;
  userMessageOpen?: boolean;
  setDisclosureOpen?(id: string, open: boolean): void;
  waitingForPermission?: boolean;
  forkDisabled?: boolean;
  rewindDisabledReason?: string;
  nativeChat?: NativeChatMarkdown;
  renderFileEdits?(entry: Message): ReactNode;
  renderPlan?(entry: Message): ReactNode;
  openWorker?(id: string): void;
}) {
  const [localExpanded, setLocalExpanded] = useState(false);
  const controlledEvent = eventOpen !== undefined;
  const expanded = eventOpen ?? localExpanded;
  const changeDisclosure = useCallback((open: boolean) => {
    if (setDisclosureOpen && controlledEvent) setDisclosureOpen(`tool:${entry.id}`, open);
    else setLocalExpanded(open);
  }, [setDisclosureOpen, controlledEvent, entry.id]);
  const [actions, setActions] = useState(false);
  const chatContext = useContext(DesktopChatContext);
  const openContext = chatContext?.open;
  const [selection, setSelection] = useState<string>();
  const [preview, setPreview] = useState<ChatAttachment>();
  const [localFull, setLocalFull] = useState(false);
  const shareUserDisclosure = userMessageOpen !== undefined;
  const full = userMessageOpen ?? localFull;
  const setFull = useCallback((open: boolean) => {
    if (shareUserDisclosure && setDisclosureOpen) setDisclosureOpen(`user:${entry.id}`, open);
    else setLocalFull(open);
  }, [shareUserDisclosure, setDisclosureOpen, entry.id]);
  const [proseHeight, setProseHeight] = useState(0);
  const [copied, setCopied] = useState(false);
  const rowId = useId();
  const foldId = useId();
  const desktopRow = useRef<HTMLDivElement>(null);
  const desktopFold = useRef<HTMLDivElement>(null);
  const refolding = useRef(false);
  const richTranscript = phoneLayout || desktopTranscript;
  const user = entry.role === "user";
  const mayFold = richTranscript && user && (entry.text.length > 600 || entry.text.split("\n").length > 8);
  const { text, revealing } = useChatReplyStream(entry.text, !!richTranscript && entry.role === "assistant" && !!entry.pending,
    !!phoneLayout, reducedMotion === true, nativeChat?.key ?? entry.id, nativeChat?.watchedReplies);
  const markdown = nativeChat && revealing ? { ...nativeChat, streaming: true } : nativeChat;
  const responseControls = !entry.pending && !revealing && !markdown?.streaming &&
    (alignDesktopRow ? desktopResponseFooter !== undefined : entry.role === "assistant");
  const canCopyDesktop = !entry.timeline && !entry.pending && !revealing && Boolean(entry.text);
  useEffect(() => { if (highlighted && entry.timeline) changeDisclosure(true); }, [highlighted, entry.timeline, changeDisclosure]);
  useEffect(() => {
    if (!searchMatch || desktopTranscript) return;
    if (entry.timeline) changeDisclosure(true);
    if (user) setFull(true);
  }, [searchMatch, entry.id, user, desktopTranscript, changeDisclosure, setFull]);
  useLayoutEffect(() => {
    const fold = desktopFold.current;
    if (!fold || full) return;
    const reveal = () => setFull(true);
    fold.addEventListener(chatFindUnfoldEvent, reveal);
    return () => fold.removeEventListener(chatFindUnfoldEvent, reveal);
  }, [desktopTranscript, mayFold, full, setFull]);
  useEffect(() => {
    if (!desktopTranscript || !highlighted) return;
    const frame = requestAnimationFrame(() => document.getElementById(rowId)?.scrollIntoView({ block: "nearest", inline: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [desktopTranscript, highlighted, rowId]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  useLayoutEffect(() => {
    if (!refolding.current || full) return;
    refolding.current = false;
    if (desktopRow.current) alignDesktopRow?.(desktopRow.current, true);
  }, [full, alignDesktopRow]);
  const copyReply = () => { void copyChatText(entry.text).then((copied) => { if (copied) setCopied(true); }).catch(() => {}); };
  const onQuote = () => {
    quote(entry.text);
    setActions(false);
  };
  const closeActions = () => { setActions(false); setSelection(undefined); };
  const openActions = () => {
    if (phoneLayout) Keyboard.dismiss();
    setActions(true);
  };
  const desktopMenu = (close: () => void) => <View style={styles.desktopMenu}>
    {!entry.timeline && <DesktopMessageButton icon="copy" label="复制消息" menu disabled={!entry.text || entry.pending}
      onPress={() => { copyReply(); close(); }} />}
    {!entry.timeline && <DesktopMessageButton icon="comment" label="引用到输入框" menu disabled={!entry.text || entry.pending}
      onPress={() => { onQuote(); close(); }} />}
    {fork && <DesktopMessageButton icon="branch" label="从这条回复创建分支" menu disabled={forkDisabled} onPress={() => { close(); fork(); }} />}
    {rewind && <DesktopMessageButton icon="rewind" label="回溯到此处" menu disabled={!!rewindDisabledReason}
      onPress={() => { close(); rewind(); }} />}
  </View>;
  function withDesktopContext(message: ReactNode) {
    if (!desktopTranscript || (!openContext && !alignDesktopRow)) return message;
    return <div ref={desktopRow} tabIndex={-1} data-chat-context-message="" data-chat-message-row={entry.timeline ? undefined : entry.role}
      data-chat-find-temporary={entry.timeline && revealSearchMatch ? "" : undefined}
      style={{ display: "flex", flexDirection: "column", minWidth: 0, outline: "none" }}
      onContextMenu={(event) => {
        const actions: ChatContextAction[] = [];
        if (canCopyDesktop) {
          actions.push({ label: "复制消息", icon: "copy", run: copyReply });
          if (alignDesktopRow) actions.push({ label: "引用到输入框", icon: "comment", run: onQuote });
        }
        if (fork && (!alignDesktopRow || responseControls)) {
          actions.push({ label: "从这条回复创建分支", icon: "fork", disabled: forkDisabled, run: fork });
        }
        if (exportReply && responseControls) {
          actions.push({ label: "导出问答", icon: "download", disabled: exporting, run: () => {},
            submenu: [desktopExportFormats.map(([format, icon, label]) => ({ icon, label, run: () => exportReply(format) }))] });
        }
        if (rewind) actions.push({ label: "回溯到此处", icon: "rewind", disabled: !!rewindDisabledReason, run: rewind });
        openContext?.(event, actions);
      }}>{message}</div>;
  }
  if (entry.timeline) {
    const row = entry.timeline;
    const compaction = row.kind === "compaction";
    if (compaction || row.kind === "context-clear") {
      if (compaction && !isChatCompactionBoundary(row)) return null;
      const shortCompaction = compaction && desktopTranscript;
      return withDesktopContext(<View role="separator" accessibilityLabel={row.title} testID={compaction ? "chat-compaction" : "chat-context-clear"}
        nativeID={desktopTranscript ? rowId : undefined} style={[styles.chatDivider, !shortCompaction && styles.wideDivider, highlighted && styles.marked]}>
        {shortCompaction ? <span aria-hidden style={{ width: 28, height: 1, background: `linear-gradient(to right, transparent, ${palette.edge})` }} />
          : <View aria-hidden style={styles.dividerRule} />}
        {shortCompaction && <ComposerIcon name="minimize" size={12} color={palette.muted} />}
        <Text style={styles.dividerText}><ChatFindText enabled={desktopTranscript}>{row.title}</ChatFindText></Text>
        {shortCompaction ? <span aria-hidden style={{ width: 28, height: 1, background: `linear-gradient(to left, transparent, ${palette.edge})` }} />
          : <View aria-hidden style={styles.dividerRule} />}
      </View>);
    }
    if (isChatPlanDocument(row)) {
      const document = chatPlanDocumentText(row);
      if (!document) return null;
      return withDesktopContext(<View testID="chat-plan-document" nativeID={desktopTranscript ? rowId : undefined}
        style={[styles.planDocument, highlighted && styles.marked]}>
        <Text accessibilityRole="header" style={styles.planDocumentTitle}>
          <ChatFindText enabled={desktopTranscript}>{row.title}</ChatFindText>
        </Text>
        <ChatMarkdown text={document} openFile={openFile} fontSize={fontSize}
          nativeChat={nativeChat && { ...nativeChat, streaming: runningTool === true, planDocument: true }}
          imageMessageId={desktopTranscript ? entry.id : undefined} />
      </View>);
    }
    if (insideToolRun && renderPlan && acceptedChatPlan(entry)) {
      return withDesktopContext(<View nativeID={rowId} style={highlighted ? styles.marked : undefined}>
        {renderPlan(entry)}
      </View>);
    }
    if (insideToolRun && isCompletedChatFileEdit(row)) {
      const showSource = searchQuery && chatFindPattern(searchQuery).test(row.title);
      return withDesktopContext(<View nativeID={rowId} style={highlighted ? styles.marked : undefined}>
        {renderFileEdits?.(entry)}
        {showSource && <Text style={styles.subtle}><ChatFindText enabled>{row.title}</ChatFindText></Text>}
        {row.text && (row.kind === "tool" ? <DesktopChatToolOutput text={row.text} failed={false} searchMatch={revealSearchMatch}
          totalBytes={row.toolOutputBytes} running={runningTool} />
          : <ChatMarkdown text={row.text} openFile={openFile} fontSize={fontSize} nativeChat={nativeChat} />)}
      </View>);
    }
    if (insideToolRun && (row.kind === "tool" || row.kind === "file")) {
      const { icon, label, title, tooltip, commandRow, command, commandDetail } = desktopToolLine(row, runningTool === true);
      const failed = toolOutcome(row) === "failed";
      const pendingFiles = row.kind === "file" && !failed ? row.fileChanges?.files : undefined;
      const pendingPath = pendingFiles?.[0]?.path;
      const visibleCommand = commandDetail ?? (command && searchQuery && chatFindPattern(searchQuery).test(command) ? command : undefined);
      const canExpand = Boolean(row.text || visibleCommand || runningTool || pendingFiles?.length);
      const path = row.toolActivity?.kind === "read" ? row.toolActivity.path
        : pendingFiles?.[0]?.kind !== "deleted" ? pendingPath : undefined;
      const file = path ? pendingPath ? { path } : parseChatFileLink(path, true) : undefined;
      const linkLabel = path && !(searchQuery && chatFindPattern(searchQuery).test(title)) ? path.split(/[/\\]/u).at(-1) : title;
      const fileHref = file ? chatFileTargetHref(file) : undefined;
      const indexedTitle = !pendingPath || findFileEdits;
      const searchableTitle = indexedTitle && (findRenderedDetails || !commandRow || !expanded || !visibleCommand);
      const exitStatus = row.exitCode !== undefined && <span style={{ flexShrink: 0, fontSize: 12, color: failed ? palette.danger : palette.muted }}>
        <ChatFindText enabled={findRenderedDetails}>{`退出码 ${row.exitCode}`}</ChatFindText>
      </span>;
      const chevron = canExpand && <span aria-hidden="true" style={{ display: "flex", flexShrink: 0,
        transform: expanded ? undefined : "rotate(-90deg)" }}><ComposerIcon name="chevron" size={14} /></span>;
      return withDesktopContext(<View nativeID={rowId} style={highlighted ? styles.marked : undefined}>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <button type="button" aria-expanded={canExpand ? expanded : undefined}
            aria-label={`${label} ${title}`} aria-description={commandRow && tooltip !== title ? tooltip : undefined}
            onClick={canExpand ? () => changeDisclosure(!expanded) : undefined}
            style={{ display: "flex", gap: 7, alignItems: "center", flex: fileHref ? undefined : 1, minWidth: 0, minHeight: 26, border: 0,
              background: "transparent", padding: 0, font: "inherit", fontSize: 13, textAlign: "left", color: palette.muted,
              cursor: canExpand ? "pointer" : "default" }}>
            <ComposerIcon name={icon} size={15} color={failed ? palette.danger : palette.muted} />
            {!commandRow && <span style={{ whiteSpace: "nowrap" }}><ChatFindText enabled={findRenderedDetails}>{label}</ChatFindText></span>}
            {!fileHref && <span title={tooltip} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: palette.ink }}>
              <ChatFindText enabled={searchableTitle}>{title}</ChatFindText>
            </span>}
            {!fileHref && (exitStatus || chevron) && <span style={{ display: "flex", alignItems: "center", flexShrink: 0,
              gap: 6, marginInlineStart: "auto" }}>{exitStatus}{chevron}</span>}
          </button>
          {fileHref && <a role="link" tabIndex={0} aria-label={title} data-chat-link={fileHref} title={title}
            style={{ cursor: "pointer", color: palette.accent, fontSize: 13, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
            onClick={(event) => chatContext ? chatContext.activateLink(event, fileHref) : openFile(title)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              event.stopPropagation();
              if (chatContext) chatContext.activateLink(event, fileHref);
              else openFile(title);
            }}><ChatFindText enabled={indexedTitle}>{linkLabel}</ChatFindText></a>}
          {fileHref && <>
            <div aria-hidden="true" style={{ flex: 1 }} />
            {exitStatus}
            {canExpand && <button type="button" aria-label={expanded ? "折叠工具输出" : "展开工具输出"} aria-expanded={expanded}
              tabIndex={-1} onClick={() => changeDisclosure(!expanded)} style={{
                background: "transparent", border: 0, padding: 0, display: "flex", cursor: "pointer",
              }}>{chevron}</button>}
          </>}
        </div>
        {expanded && visibleCommand && <DesktopChatToolOutput text={visibleCommand} failed={false} command />}
        {searchMatch && !indexedTitle && <Text style={styles.subtle}><ChatFindText enabled>{row.title}</ChatFindText></Text>}
        {expanded && row.text && (row.kind === "file" && !findFileEdits
          ? <ChatMarkdown text={row.text} openFile={openFile} fontSize={fontSize} nativeChat={nativeChat} />
          : <DesktopChatToolOutput text={row.text} failed={failed} searchMatch={revealSearchMatch}
            totalBytes={row.toolOutputBytes} running={runningTool} />)}
        {expanded && !row.text && pendingFiles?.length ? <div aria-label="计划变更的文件"
          style={{ margin: "3px 0 6px 22px", fontSize: 12, color: palette.muted }}>
          {pendingFiles.map(({ path }, index) => <div key={index}>{path}</div>)}
        </div> : null}
      </View>);
    }
    if (row.worker && openWorker) return withDesktopContext(<Pressable accessibilityRole="button" nativeID={desktopTranscript ? rowId : undefined}
      style={[styles.event, styles.desktopEvent, highlighted && styles.marked]} onPress={() => openWorker(row.worker!.id)}>
      <View style={styles.phoneCommand}>
        <ComposerIcon name="bot" size={15} /><ChatFindText enabled={desktopTranscript}><Text style={styles.phoneCommandLabel}>{row.worker.name}</Text></ChatFindText>
        <Text style={styles.subtle}>{workerStatus(row.worker)}</Text>
      </View>
    </Pressable>);
    const fileEdits = expanded && row.fileChanges && renderFileEdits?.(entry);
    const commandLabel = waitingForPermission ? "等待审批"
      : desktopTranscript && /failed|error/iu.test(row.status ?? "") ? "命令执行失败"
      : desktopTranscript && /interrupt|cancel|abort|stopped/iu.test(row.status ?? "") ? "命令已中断"
      : runningTool ? "正在运行 1 个命令" : "运行了 1 个命令";
    if (richTranscript && row.kind === "input") return withDesktopContext(<View nativeID={desktopTranscript ? rowId : undefined} style={[styles.inputReply, highlighted && styles.marked]}>
      <Pressable style={styles.inputReplyRow} accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => changeDisclosure(!expanded)}>
        <ComposerIcon name={row.status === "question" ? "question" : "shield"} size={14} />
        <Text numberOfLines={1} style={[styles.subtle, styles.inputAnswer]}>
          {row.status === "question" ? "你已回答 · " : "审批结果 · "}<Text style={styles.phoneCommandLabel}>{row.text}</Text>
        </Text>
        <View style={{ transform: [{ rotate: expanded ? "0deg" : "-90deg" }] }}><ComposerIcon name="chevron" size={14} /></View>
        <Text style={styles.subtle}>{new Date(entry.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</Text>
      </Pressable>
      {expanded && <View style={{ gap: 4 }}>
        <Text selectable style={styles.inputDetails}><ChatFindText enabled={desktopTranscript}>{row.title}</ChatFindText>
          {"\n"}<ChatFindText enabled={desktopTranscript}>{row.text}</ChatFindText></Text>
        {row.approvalDecision?.kind && <Text selectable style={styles.inputDetails}>{approvalKindLabel[row.approvalDecision.kind]}</Text>}
        {row.approval?.cwd && <Text selectable style={styles.subtle}>工作目录 {row.approval.cwd}</Text>}
        {row.approval?.reason && row.approval.reason !== row.title && <Text selectable style={styles.subtle}>{row.approval.reason}</Text>}
        {row.approval?.detail && row.approval.detail !== row.title && <Text selectable style={[styles.inputDetails, styles.code]}>{row.approval.detail}</Text>}
      </View>}
    </View>);
    return withDesktopContext(<View nativeID={desktopTranscript ? rowId : undefined} style={[styles.event, phoneLayout && styles.phoneEvent,
      desktopTranscript && styles.desktopEvent, highlighted && styles.marked]}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => changeDisclosure(!expanded)}
        style={richTranscript && row.toolType === "command" && styles.phoneCommand}>
        {richTranscript && row.toolType === "command" ? <>
          <ComposerIcon name="command" size={16} />
          <Text style={styles.phoneCommandLabel}>{commandLabel}{desktopTranscript && row.exitCode !== undefined ? ` · 退出码 ${row.exitCode}` : ""}</Text>
          <ChatFindText enabled={desktopTranscript}><Text style={[styles.subtle, { flex: 1 }]} numberOfLines={1}>{row.title}</Text></ChatFindText>
          <View style={{ transform: [{ rotate: expanded ? "0deg" : "-90deg" }] }}><ComposerIcon name="chevron" size={14} /></View>
        </> : <Text style={styles.subtle}>{expanded ? "▾" : "▸"} <ChatFindText enabled={desktopTranscript}>{row.title}</ChatFindText> {row.status ? ` · ${row.status}` : ""}</Text>}
      </Pressable>
      {expanded && <>
        {fileEdits || row.paths?.map((path) => <Pressable key={path} accessibilityRole="button" onPress={() => openFile(path)}>
          <ChatFindText enabled={desktopTranscript}><Text style={styles.link}>{path}</Text></ChatFindText></Pressable>)}
        {row.plan && (!desktopTranscript || acceptedChatPlan(entry)) ? <ChatPlanSteps plan={row.plan} searchable={desktopTranscript} /> : row.text ? desktopTranscript && row.toolType === "command" ? <AndroidChatCode text={row.text} language="命令输出" desktop
          fontSize={fontSize ?? 14} streaming={runningTool === true} blockKey={`${nativeChat?.key ?? entry.id}:output`}
          wrapChoices={nativeChat?.wrapChoices} /> : <ChatMarkdown text={row.text} openFile={openFile} fontSize={fontSize} nativeChat={nativeChat} /> :
          !fileEdits && !row.paths?.length && <Text style={styles.subtle}>暂无详细输出</Text>}
      </>}
    </View>);
  }
  const images = entry.attachments?.filter((attachment): attachment is ChatImage => attachment.kind === "image") ?? [];
  const foldedHeight = ((fontSize ?? (desktopTranscript ? 14 : 17)) + 8) * 8;
  const folds = mayFold && (desktopTranscript ? proseHeight > foldedHeight : proseHeight >= foldedHeight - 1);
  const timestamp = new Date(entry.at);
  const time = timestamp.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const messageActions = <>
    <Button onPress={() => { copy(entry.text); setActions(false); }}>复制消息</Button>
    <Button onPress={onQuote}>引用到输入框</Button>
    {fork && <Button onPress={() => { setActions(false); fork(); }}>从这里分叉</Button>}
    {rewind && <Button onPress={() => { setActions(false); rewind(); }}>回退到这条消息</Button>}
  </>;
  const longPress = desktopTranscript || entry.pending || revealing ? undefined : openActions;
  const prose = <ChatMarkdown text={text} openFile={openFile} fontSize={fontSize} nativeChat={markdown} onTableLongPress={longPress}
    imageMessageId={desktopTranscript && !revealing ? entry.id : undefined} />;
  const foldedProse = mayFold && <View style={!full && { maxHeight: foldedHeight }}>
    <View onLayout={({ nativeEvent }) => setProseHeight(nativeEvent.layout.height)}>{prose}</View>
  </View>;
  const MessageBody = desktopTranscript ? View : Pressable;
  const message = <><MessageBody nativeID={desktopTranscript ? rowId : undefined} onLongPress={longPress} accessibilityRole="summary"
    style={[styles.message, phoneLayout && styles.phoneMessage, phoneLayout && !user && styles.phoneReply,
      desktopTranscript && styles.desktopMessage, user && (phoneLayout ? styles.phoneUser : desktopTranscript ? styles.desktopUser : styles.user),
      highlighted && styles.marked]}>
    {!richTranscript && <View style={styles.meta}>
      <Text style={[styles.subtle, { flex: 1 }]}>{entry.role === "user" ? "你" : entry.role === "assistant" ? "Agent" : "系统"}
        {` · ${time}`}</Text>
      {!entry.pending && <Pressable accessibilityRole="button" accessibilityLabel="消息操作" onPress={() => setActions(true)}>
        <Text style={styles.subtle}>···</Text>
      </Pressable>}
    </View>}
    {phoneLayout && !!images.length && <View style={styles.imageAttachments}>
      {images.map((image, index) => <AndroidChatImageThumbnail key={index} image={image} open={() => setPreview(image)} />)}
    </View>}
    {desktopTranscript && !!images.length && <View style={styles.desktopImageAttachments}>
      {entry.attachments?.map((attachment, index) => attachment.kind === "image" &&
        <DesktopChatImageTile key={index} entry={attachedChatImage(attachment, entry.id, index)} />)}
    </View>}
    {mayFold ? <>
      {desktopTranscript ? <div ref={desktopFold} id={foldId} data-testid={full ? undefined : "chat-find-fold"}
        data-chat-user-folded={folds && !full ? "" : undefined}
        style={!full ? { overflow: "hidden", maskImage: folds ? "linear-gradient(to bottom, black calc(100% - 28px), transparent)" : undefined } : undefined}
        onBlur={(event) => {
          if (document.hasFocus() && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.scrollTop = 0;
        }}>{foldedProse}</div>
        : <View style={!full && styles.userFoldClip}>{foldedProse}</View>}
      {folds && <Pressable accessibilityRole="button" accessibilityState={{ expanded: full }} style={styles.userFoldToggle}
        aria-controls={desktopTranscript ? foldId : undefined}
        hitSlop={8} onPress={() => { refolding.current = full; setFull(!full); }}>
        <Text style={styles.userFoldText}>{full ? "收起" : "显示完整消息"}</Text>
      </Pressable>}
    </> : (!richTranscript || !!text) && (desktopTranscript && entry.role === "assistant"
      ? <div data-chat-quote-source="" data-chat-turn={entry.nativeTurnId} style={{ display: "contents" }}>{prose}</div> : prose)}
    {entry.attachments?.filter((attachment) => !richTranscript || attachment.kind !== "image").map((attachment, index) => <Pressable key={index} accessibilityRole="button"
      accessibilityLabel={attachment.name} onPress={() => richTranscript && attachment.kind === "reference" ? openFile(attachment.path) : setPreview(attachment)}>
      {attachment.kind === "image"
        ? <Image accessibilityLabel={attachment.name} source={{ uri: `data:${attachment.mimeType};base64,${attachment.data}` }}
          style={{ width: 120, height: 90 }} resizeMode="contain" />
        : <Text style={styles.link}>📎 {attachment.name}</Text>}
    </Pressable>)}
    {preview && <AttachmentPreview attachment={preview} close={() => setPreview(undefined)} />}
    {phoneLayout && !user && !revealing && entry.role === "assistant" && <View style={styles.phoneReplyActions}>
      <ComposerIconButton icon="copy" label="复制消息" disabled={!entry.text} onPress={() => copyAndroidMessage(entry.text)} />
      <ComposerIconButton icon="more" label="消息操作" onPress={openActions} />
    </View>}
    {desktopTranscript && !alignDesktopRow && responseControls && <View style={styles.desktopReplyActions}>
      <DesktopMessageButton icon={copied ? "check" : "copy"} label={copied ? "已复制消息" : "复制消息"} onPress={copyReply} disabled={!entry.text} />
      <ComposerPopover label="消息操作" align="start" width={212} height={120} triggerStyle={styles.messageButton}
        trigger={<ComposerIcon name="more" size={15} />}>{desktopMenu}</ComposerPopover>
      <Text style={styles.desktopTime}>{time}</Text>
    </View>}
    {actions && (phoneLayout ? <AndroidChatSheet title={selection === undefined ? "消息" : "选择文本"}
      subtitle={selection === undefined ? `${localDay(timestamp, new Date())} ${time}` : undefined}
      background="#f3f3f3" fullScreen={selection !== undefined} close={closeActions}>
      {selection === undefined ? <ScrollView><AndroidChatActionRows actions={[
        { icon: "copy", label: "复制消息", disabled: !entry.text, run: () => { closeActions(); copyAndroidMessage(entry.text); } },
        { icon: "selectText", label: "选择文本", disabled: !entry.text, run: () => setSelection(entry.text) },
        ...(exportReply && responseControls ? [
          { icon: "photo" as const, label: "导出图片（PNG）", disabled: exporting, run: () => { closeActions(); exportReply("png"); } },
          { icon: "globe" as const, label: "导出 HTML", disabled: exporting, run: () => { closeActions(); exportReply("html"); } },
        ] : []),
        ...(fork ? [{ icon: "branch" as const, label: "从这条回复创建分支", disabled: forkDisabled, run: () => { closeActions(); fork(); } }] : []),
      ]} /></ScrollView> : <ScrollView contentContainerStyle={styles.selectBody}><Text selectable style={styles.selectText}>{selection}</Text></ScrollView>}
    </AndroidChatSheet> : <Dialog title="消息操作" close={() => setActions(false)}>{messageActions}</Dialog>)}
  </MessageBody>
    {phoneLayout && user && rewind && <View style={styles.phoneRewind}>
      <ComposerIconButton icon="rewind" label="回退到这条消息" onPress={rewind} />
    </View>}
    {desktopTranscript && !alignDesktopRow && user && !entry.pending && <View style={styles.desktopRewind}>
      {rewind && <DesktopMessageButton icon="rewind" label="回溯到此处" disabledReason={rewindDisabledReason} onPress={rewind} />}
      <ComposerPopover label="用户消息操作" width={212} height={120} triggerStyle={styles.messageButton}
        trigger={<ComposerIcon name="more" size={15} />}>{desktopMenu}</ComposerPopover>
    </View>}
    {alignDesktopRow && responseControls && <div data-chat-message-actions={desktopResponseFooter === "latest" ? "visible" : "hover"}
      style={desktopMessageActions}>
      {canCopyDesktop && <DesktopMessageButton icon={copied ? "check" : "copy"} label={copied ? "已复制消息" : "复制消息"} onPress={copyReply} />}
      {fork && <DesktopMessageButton icon="fork" label="从这条回复创建分支" disabled={forkDisabled} onPress={fork} />}
      {exportReply && <ComposerPopover label="导出问答" hoverTip="导出问答" align="start" width={188} height={142}
        disabled={exporting} restoreFocus triggerStyle={styles.messageButton} trigger={<ComposerIcon name="download" size={15} />}>
        {(close) => <View style={styles.desktopMenu}>
          <Text style={styles.exportHint}>仅含提问、关键分析和结论</Text>
          {desktopExportFormats
            .map(([format, icon, label]) => <DesktopMessageButton key={format} menu icon={icon} label={label}
              onPress={() => { close(); exportReply(format); }} />)}
        </View>}
      </ComposerPopover>}
      <DesktopMessageButton icon="send" label="滚动到这条回复开头" onPress={() => { if (desktopRow.current) alignDesktopRow(desktopRow.current); }} />
      <DesktopMessageTime value={timestamp} />
    </div>}
    {alignDesktopRow && user && <div data-chat-message-actions={entry.pending ? "visible" : "hover"}
      style={{ ...desktopMessageActions, alignSelf: "flex-end" }}>
      {canCopyDesktop && <DesktopMessageButton icon={copied ? "check" : "copy"} label={copied ? "已复制消息" : "复制消息"} onPress={copyReply} />}
      {entry.pending ? <Text style={styles.desktopTime}>发送中…</Text> : <DesktopMessageTime value={timestamp} focusable />}
      {rewind && !entry.pending && <DesktopMessageButton icon="rewind" label="回溯到此处" disabledReason={rewindDisabledReason} onPress={rewind} />}
    </div>}
  </>;
  return withDesktopContext(message);
}

const messageTime = new Intl.DateTimeFormat("zh-CN", { hour: "numeric", minute: "2-digit" });
const messageDayTime = new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const messageYearTime = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const fullMessageTime = new Intl.DateTimeFormat("zh-CN", { dateStyle: "full", timeStyle: "long" });
const desktopMessageActions = { display: "flex", alignItems: "center", minHeight: 25, gap: 3, marginTop: 3, width: "fit-content",
  userSelect: "none" as const, transition: "opacity 120ms" };

function DesktopMessageTime({ value, focusable }: { value: Date; focusable?: boolean }) {
  if (Number.isNaN(value.getTime())) return null;
  const now = new Date();
  const day = localDay(value, now);
  const full = fullMessageTime.format(value);
  return <span data-chat-message-time="" style={{ position: "relative", display: "inline-flex" }}>
    <time dateTime={value.toISOString()} aria-label={full} tabIndex={focusable ? 0 : undefined}
      style={{ color: palette.muted, fontSize: 12, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", borderRadius: 3 }}>
      {day === "今天" ? messageTime.format(value) : day === "昨天" ? `昨天 ${messageTime.format(value)}` :
        (now.getFullYear() === value.getFullYear() ? messageDayTime : messageYearTime).format(value)}
    </time>
    <span data-chat-time-tooltip="" aria-hidden="true" style={{ position: "absolute", bottom: "calc(100% + 6px)", zIndex: 2,
      ...(focusable ? { right: 0 } : { left: 0 }), whiteSpace: "nowrap", fontSize: 12, borderRadius: 5, padding: "4px 7px",
      background: palette.dark2, color: palette.paper, pointerEvents: "none" }}>{full}</span>
  </span>;
}

function DesktopMessageButton({ icon, label, menu, disabled, disabledReason, onPress }: {
  icon: "check" | "copy" | "comment" | "branch" | "fork" | "rewind" | "send" | "file" | "photo" | "globe"; label: string; menu?: boolean;
  disabled?: boolean; disabledReason?: string; onPress(): void;
}) {
  const hintId = useId();
  if (Platform.OS === "web" && icon === "rewind" && !menu) return <button type="button" aria-label={label}
    aria-disabled={disabledReason ? true : undefined} aria-describedby={disabledReason ? hintId : undefined}
    title={disabledReason ? undefined : label} onClick={disabledReason ? undefined : onPress} data-chat-rewind-action="" style={{
      position: "relative", display: "grid", placeItems: "center", width: 27, height: 27, padding: 0,
      border: 0, borderRadius: 6, cursor: disabledReason ? "default" : "pointer",
    }}>
    <span style={{ display: "flex", opacity: disabledReason ? 0.45 : 1 }}><ComposerIcon name={icon} size={15} /></span>
    {disabledReason && <span id={hintId} data-chat-rewind-hint="" role="tooltip" style={{
      position: "absolute", right: 0, bottom: "calc(100% + 4px)", zIndex: 2, whiteSpace: "nowrap", fontSize: 12,
      borderRadius: 5, padding: "4px 7px", pointerEvents: "none", background: palette.dark2, color: palette.paper,
    }}>{disabledReason}</span>}
  </button>;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
    style={(state) => [menu ? styles.desktopMenuRow : styles.messageButton,
      (state.pressed || ("hovered" in state && state.hovered === true)) && styles.messageHover, disabled && styles.messageDisabled]}>
    {Platform.OS === "web" && !menu ? <span title={label} style={{ display: "flex" }}><ComposerIcon name={icon} size={15} /></span>
      : <ComposerIcon name={icon} size={15} />}
    {menu && <Text style={styles.desktopMenuText}>{label}</Text>}
  </Pressable>;
}

const styles = StyleSheet.create({
  chatDivider: { minHeight: 26, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  wideDivider: { minHeight: 32, gap: 12 },
  dividerRule: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: palette.edge },
  dividerText: { color: palette.muted, fontSize: 12 },
  planDocument: { borderColor: palette.edge, borderWidth: 1, borderRadius: 13, paddingHorizontal: 16,
    paddingVertical: 14, gap: 13, minWidth: 0, backgroundColor: palette.paper },
  planDocumentTitle: { color: palette.ink, fontWeight: "600", fontSize: 14 },
  inputReply: { paddingVertical: 3, gap: 6 },
  inputReplyRow: { minHeight: 33, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 6 },
  inputAnswer: { flex: 1, minWidth: 0 },
  inputDetails: { fontSize: 13, color: "#555", paddingLeft: 30, paddingRight: 6, paddingBottom: 6 },
  desktopProse: { color: palette.ink },
  desktopQuote: { color: palette.secondary },
  desktopTable: { borderRadius: 9, borderColor: palette.edge, backgroundColor: palette.canvas },
  desktopTableCell: { borderColor: palette.edge, color: palette.ink },
  desktopMessage: { paddingHorizontal: 0, paddingVertical: 0, gap: 11, minWidth: 0 },
  desktopUser: { alignSelf: "flex-end", maxWidth: "88%", backgroundColor: palette.canvas,
    borderRadius: 13, borderColor: palette.edge, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, paddingVertical: 9 },
  desktopReplyActions: { flexDirection: "row", alignItems: "center", gap: 5, marginLeft: -4 },
  desktopTime: { color: palette.muted, fontSize: 12, marginLeft: 2, userSelect: "none" },
  desktopRewind: { alignSelf: "flex-end", flexDirection: "row", marginTop: 2 },
  desktopEvent: { borderColor: palette.edge, backgroundColor: palette.canvas },
  desktopMenu: { padding: 4 },
  exportHint: { fontSize: 12, color: palette.muted, paddingHorizontal: 8, paddingVertical: 6 },
  desktopMenuRow: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 32, paddingHorizontal: 8, borderRadius: 5 },
  desktopMenuText: { fontSize: 13, color: palette.ink },
  messageButton: { width: 27, height: 27, minHeight: 27, alignItems: "center", justifyContent: "center", borderRadius: 6 },
  messageHover: { backgroundColor: palette.canvas },
  messageDisabled: { opacity: 0.45 },
  text: { color: palette.ink, fontSize: 14, lineHeight: 22 },
  strong: { fontWeight: "700" },
  chatText: { color: "#1a1a1a" },
  chatInlineCode: { color: "#1a1a1a", backgroundColor: "#ebebeb" },
  chatHeading: { marginTop: 4 },
  chatHeadingText: { fontWeight: "600" },
  chatListMarker: { color: "#666", minWidth: 18, textAlign: "right" },
  chatQuote: { borderLeftWidth: 2, borderColor: "#dedede", backgroundColor: "#f8f8f8", borderTopRightRadius: 16,
    borderBottomRightRadius: 16, paddingHorizontal: 12, paddingVertical: 8, gap: 7 },
  chatQuoteText: { color: "#555" },
  tableViewport: { flexGrow: 0, minWidth: 0, width: "100%" },
  chatTableContent: { flexGrow: 1 },
  chatTable: { flexGrow: 1, borderWidth: StyleSheet.hairlineWidth, borderColor: "#d8d8d8", borderRadius: 16,
    backgroundColor: "#f8f8f8", overflow: "hidden" },
  chatCell: { flexGrow: 1, flexShrink: 0, color: "#1a1a1a", paddingHorizontal: 8, paddingVertical: 5,
    borderRightWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: "#ddd" },
  chatTableHeader: { fontWeight: "600" },
  link: { color: palette.accent, textDecorationLine: "underline" },
  code: { color: palette.ink, fontFamily: Platform.OS === "android" ? "monospace" : "Consolas", fontSize: 12 },
  codeFrame: { gap: 5, padding: 8, borderRadius: 7, backgroundColor: palette.canvas },
  horizontalMarkdown: { flexGrow: 0 },
  codeBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  subtle: { color: palette.secondary, fontSize: 12 },
  quote: { borderLeftWidth: 2, borderColor: palette.accent, paddingLeft: 9, gap: 4 },
  heading: { marginTop: 5, borderBottomWidth: 1, borderColor: palette.edge },
  rule: { height: 1, backgroundColor: palette.edge },
  listItem: { flexDirection: "row", gap: 8 },
  // Android measures right-aligned bubbles from their children. A zero flex
  // basis leaves only the marker and any preceding paragraph to size the bubble.
  listBody: Platform.OS === "android"
    ? { flexGrow: 1, flexShrink: 1, minWidth: 0, gap: 4 }
    : { flex: 1, gap: 4 },
  table: { borderWidth: 1, borderColor: palette.edge },
  tableRow: { flexDirection: "row" },
  tableCell: { width: 120, padding: 6, borderBottomWidth: 1, borderRightWidth: 1, borderColor: palette.edge },
  message: { gap: 7, paddingHorizontal: 10, paddingVertical: 7, flexShrink: 1 },
  user: { alignSelf: "flex-end", borderRadius: 11, backgroundColor: palette.accentSoft, maxWidth: "94%" },
  phoneMessage: { paddingHorizontal: 0, paddingVertical: 8, gap: 6 },
  phoneReply: { marginRight: 11 },
  phoneUser: { alignSelf: "flex-end", borderRadius: 16, borderWidth: 1, borderColor: "rgba(10,10,10,0.07)",
    backgroundColor: "#f5f5f5", maxWidth: "88%", paddingHorizontal: 12 },
  phoneReplyActions: { flexDirection: "row", marginLeft: -8, marginTop: 6 },
  phoneRewind: { alignSelf: "flex-end", marginTop: -8 },
  userFoldClip: { overflow: "hidden" },
  userFoldToggle: { alignSelf: "flex-end", paddingTop: 4 },
  userFoldText: { color: "#333", fontSize: 13, fontWeight: "600" },
  selectBody: { padding: 16 },
  selectText: { color: "#171717", fontSize: 14, lineHeight: 22 },
  imageAttachments: { gap: 8, flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start" },
  desktopImageAttachments: { gap: 6, flexDirection: "row", flexWrap: "wrap", alignSelf: "flex-start", maxWidth: "100%" },
  previewTabs: { flexDirection: "row", gap: 2, padding: 3, borderRadius: 18, backgroundColor: "#eee", alignSelf: "center" },
  previewTab: { minHeight: Platform.OS === "web" ? 24 : 31, paddingHorizontal: 14, alignItems: "center", justifyContent: "center", borderRadius: 15 },
  activePreviewTab: { backgroundColor: "#fff" },
  previewTabTitle: { color: "#494949", fontSize: 13, fontWeight: "600" },
  attachmentActions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, paddingHorizontal: 14, paddingTop: 7 },
  attachmentCopy: { paddingHorizontal: 12, minHeight: 37, flexDirection: "row", alignItems: "center", gap: 5, backgroundColor: "#f3f3f3", borderRadius: 19 },
  attachmentLabel: { color: "#353535", fontWeight: "600", fontSize: 13 },
  attachmentText: { color: "#171717", fontFamily: "monospace", fontSize: 13, lineHeight: 20 },
  meta: { flexDirection: "row", alignItems: "center", gap: 9 },
  event: { padding: 8, borderWidth: 1, borderColor: palette.edge, borderRadius: 7, gap: 5 },
  phoneEvent: { minHeight: 32, borderWidth: 0, paddingHorizontal: 0 },
  phoneCommand: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 5, minHeight: 35 },
  phoneCommandLabel: { color: "#202020", fontSize: 13 },
  marked: { backgroundColor: palette.accentSoft },
});
