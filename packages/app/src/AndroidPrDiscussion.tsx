import * as Clipboard from "expo-clipboard";
import { randomUUID } from "expo-crypto";
import { useEffect, useRef, useState } from "react";
import { Keyboard, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import type { Params, WorkspacePullRequest, WorkspacePullRequestComment, WorkspacePullRequestDiscussionUpdate, WorkspacePullRequestOverview,
  WorkspacePullRequestSection } from "@agentboard2/protocol";
import { ChatMarkdown } from "./ChatTranscript";
import { ComposerIcon, ComposerIconButton } from "./ComposerIcons";
import { ComposerPopover } from "./ComposerPopover";
import { Button, ErrorText, Pending } from "./ui";
import { diffAnchorIndex, parseWorkspaceDiff } from "./workspaceDiff";

type Snapshot = Extract<WorkspacePullRequestSection, { kind: "comments" }>;
type Action = Params<"chat.workspace.pr.discussion">["action"];
type Filter = "unresolved" | "all";

export function AndroidPrDiscussion({ client, taskId, branch, pull, agent, actionsEnabled, result, loading, error, more, reload,
  visible: isVisible, selected, focusReply, onSelect, onOpenFile, back, backToFile, openChat, openUrl, onUpdate }: {
  client: BoardClient; taskId: string; branch?: string; pull: WorkspacePullRequest; agent: WorkspacePullRequestOverview["reviewAgent"];
  actionsEnabled: boolean; result?: Snapshot; loading?: boolean; error?: string; more(): void; reload(): void;
  visible: boolean; selected?: WorkspacePullRequestComment; focusReply?: boolean; onSelect(comment: WorkspacePullRequestComment, focus?: boolean): void;
  onOpenFile(comment: WorkspacePullRequestComment): void;
  back(): void; backToFile?: boolean; openChat(id: string): void; openUrl(url: string): void;
  onUpdate(update: WorkspacePullRequestDiscussionUpdate, rootId?: string): void;
}) {
  const [filter, setFilter] = useState<Filter>();
  const [hideBots, setHideBots] = useState(false);
  const [showResolved, setShowResolved] = useState(false);
  const [limit, setLimit] = useState(12);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [actionError, setActionError] = useState<string>();
  const [uncertainDrafts, setUncertainDrafts] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const operation = useRef(false);
  const mounted = useRef(false);
  const visibility = useRef(isVisible);
  visibility.current = isVisible;
  const askIds = useRef(new Map<string, string>());
  const rows = result?.comments ?? [];
  const ids = new Set(rows.map((comment) => comment.id));
  const roots = rows.filter((row) => !row.replyTo || !ids.has(row.replyTo));
  const unresolved = roots.filter((row) => row.thread?.resolved === false);
  const activeFilter = filter ?? (unresolved.length > 0 ? "unresolved" : "all");
  const visible = (row: WorkspacePullRequestComment) => !hideBots || !row.bot;
  const resolved = activeFilter === "all" ? roots.filter((row) => row.thread?.resolved && visible(row)) : [];
  const current = (activeFilter === "unresolved" ? unresolved : roots.filter((row) => !row.thread?.resolved))
    .filter(visible).sort((a, b) => Number(b.kind === "line") - Number(a.kind === "line"));
  const thread = selected && (rows.find((row) => row.id === selected.id) ?? selected);
  const location = useRef(thread?.id);
  location.current = thread?.id;
  const replies = thread ? rows.filter((row) => row.replyTo === thread.id) : [];
  const canPost = actionsEnabled && Boolean(branch) && (thread ? thread.thread?.canReply : result?.canComment &&
    (pull.state === "open" || pull.state === "draft"));
  const draftKey = thread?.id ?? "comment";
  const draft = drafts[draftKey] ?? "";
  const needsVerification = uncertainDrafts.has(draftKey);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function setDraft(value: string) {
    setDrafts((old) => ({ ...old, [draftKey]: value }));
  }

  async function run(action: () => Promise<void>) {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setActionError(undefined);
    try { await action(); }
    catch (failure) { setActionError(failure instanceof Error ? failure.message : String(failure)); }
    finally { operation.current = false; setBusy(false); }
  }

  function change(action: Action, rootId?: string) {
    if (!branch) return;
    void run(async () => {
      let updated: WorkspacePullRequestDiscussionUpdate;
      try { updated = await client.call("chat.workspace.pr.discussion", { taskId, branch, target: pull, action }); }
      catch (failure) {
        const reason = failure instanceof Error ? failure.message : String(failure);
        if (action.kind !== "resolve" && /连接 GitHub|request timed out|disconnect|connection.*closed|socket|HTTP|(?:50[0-9]|429)/iu.test(reason)) {
          setUncertainDrafts((old) => new Set(old).add(draftKey));
          throw new Error("发送结果未确认，请先刷新或到 GitHub 查到这条评论的状态，再决定是否重发。");
        }
        throw failure;
      }
      onUpdate(updated, rootId);
      if (action.kind !== "resolve") {
        setDrafts((old) => ({ ...old, [draftKey]: "" }));
        Keyboard.dismiss();
        if (!updated.comment) reload();
        if (action.kind === "comment") setFilter("all");
      }
    });
  }

  function ask(comment: WorkspacePullRequestComment) {
    const threadId = comment.thread?.id;
    if (!threadId || !branch) return;
    const requestId = askIds.current.get(threadId) ?? randomUUID();
    askIds.current.set(threadId, requestId);
    const startedAt = location.current;
    void run(async () => {
      const launched = await client.call("chat.workspace.pr.ask", { taskId, branch, target: pull, threadId, requestId });
      if (mounted.current && visibility.current && startedAt === location.current) {
        Keyboard.dismiss();
        openChat(launched.taskId);
      }
    });
  }

  function resolve(comment: WorkspacePullRequestComment) {
    if (!comment.thread) return;
    change({ kind: "resolve", threadId: comment.thread.id, resolved: !comment.thread.resolved }, comment.id);
  }

  function select(comment: WorkspacePullRequestComment, focus?: boolean) {
    setActionError(undefined);
    onSelect(comment, focus);
  }

  function row(comment: WorkspacePullRequestComment) {
    return <DiscussionRow key={comment.id} comment={comment} busy={busy} open={() => select(comment)}
      reply={actionsEnabled && comment.thread?.canReply ? () => select(comment, true) : undefined}
      resolve={actionsEnabled && allowsResolution(comment) ? () => resolve(comment) : undefined}
      ask={actionsEnabled && comment.bot && comment.thread && !comment.thread.resolved && agent ? () => ask(comment) : undefined}
      agent={agent?.label} openUrl={openUrl} onOpenFile={onOpenFile} />;
  }

  const subtitle = thread ? `${displayAuthor(thread)} · ${1 + replies.length} 条消息` : !result ? `#${pull.number}` :
    `#${pull.number} · ${activeFilter === "unresolved" ? `${unresolved.length} 条未解决` : `共 ${roots.length} 条`}${result.more ? "＋" : ""}`;
  return <View style={styles.fill}>
    <View style={styles.header}>
      <ComposerIconButton icon="back" label={thread ? backToFile ? "返回文件" : "返回评论" : "返回 Pull Request"} onPress={back} phone />
      <View style={styles.headerText} pointerEvents="none">
        <Text accessibilityRole="header" style={styles.title}>{thread?.thread ? "审阅讨论" : "评论"}</Text>
        <Text numberOfLines={1} style={styles.meta}>{subtitle}</Text>
      </View>
      {thread ? actionsEnabled && allowsResolution(thread) ? <Pressable accessibilityRole="button" disabled={busy} onPress={() => resolve(thread)} style={styles.headerAction}>
        <Text style={styles.action}>{thread.thread?.resolved ? "重新打开" : "解决"}</Text>
      </Pressable> : <View style={styles.headerSpacer} /> :
        <ComposerPopover label="筛选评论" width={250} height={136} triggerStyle={styles.filter} trigger={<ComposerIcon name="filter" size={19} color="#171717" />}>
          {(close) => <>
            <FilterRow label="未解决" count={unresolved.length} checked={activeFilter === "unresolved"} onPress={() => { setLimit(12); setFilter("unresolved"); close(); }} />
            <FilterRow label="全部" count={roots.length} checked={activeFilter === "all"} onPress={() => { setLimit(12); setFilter("all"); close(); }} />
            <View style={styles.menuSeparator} />
            <FilterRow label="隐藏机器人" icon="bot" checked={hideBots} onPress={() => { setHideBots(!hideBots); close(); }} />
          </>}
        </ComposerPopover>}
    </View>
    <ScrollView style={styles.fill} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl enabled={!busy} refreshing={Boolean(loading && result)} onRefresh={reload} />}>
      {!result && !error && !thread && <Pending />}
      {error && <View style={styles.notice}><ErrorText error={error} /><Button onPress={reload}>重新加载</Button></View>}
      {thread ? <>
        <ThreadCode comment={thread} onOpenFile={onOpenFile} />
        {[thread, ...replies].map((item) => <View key={item.id} style={styles.comment}>
          <Avatar comment={item} />
          <View style={styles.message}>
            <Author comment={item} />
            {item.body ? <ChatMarkdown text={commentMarkdown(item.body)} openFile={() => {}} /> : <Text style={styles.meta}>{item.reviewState}</Text>}
          </View>
        </View>)}
      </> : result && <>
        {current.slice(0, limit).map(row)}
        {current.length > limit && <Button kind="ghost" onPress={() => setLimit(limit + 12)}>显示更多</Button>}
        {resolved.length > 0 && <>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: showResolved }} onPress={() => setShowResolved((old) => !old)} style={styles.resolved}>
            <Text style={styles.action}>已解决 · {resolved.length}</Text><ComposerIcon name="chevron" />
          </Pressable>
          {showResolved && resolved.map(row)}
        </>}
        {!current.length && !resolved.length && <View style={styles.empty}>
          <ComposerIcon name="comment" size={27} />
          <Text style={styles.title}>{hideBots ? "没有匹配的评论" : activeFilter === "unresolved" ? "暂无未解决讨论" : "暂无评论"}</Text>
          {activeFilter === "unresolved" && roots.length > 0 && <Button kind="ghost" onPress={() => setFilter("all")}>查看全部评论</Button>}
        </View>}
      </>}
      {result?.warning && <Text style={styles.notice}>{result.warning}</Text>}
      {result?.more && <Button kind="ghost" disabled={loading || busy} onPress={more}>加载更多评论</Button>}
    </ScrollView>
    {(actionError || needsVerification) && <View style={styles.error}>
      <ErrorText error={actionError ?? "请确认 GitHub 上的发送结果后再重发。"} />
      {needsVerification && <View style={styles.actions}>
        <SmallAction label="刷新评论" disabled={loading} onPress={reload} />
        <SmallAction label="确认未发送，允许重发" disabled={loading} onPress={() => {
          setUncertainDrafts((old) => { const next = new Set(old); next.delete(draftKey); return next; });
          setActionError(undefined);
        }} />
      </View>}
    </View>}
    {canPost && <View style={styles.footer}>
      <View style={styles.composer}>
        <TextInput key={draftKey} accessibilityLabel={thread ? "回复讨论" : `评论 #${pull.number}`} value={draft} onChangeText={setDraft}
          autoFocus={Boolean(thread && focusReply)} placeholder={thread ? "回复讨论…" : `评论 #${pull.number}…`} placeholderTextColor="#666"
          editable={!busy} multiline maxLength={8000} style={styles.input} />
        <ComposerIconButton icon="send" label={thread ? "发送回复" : "发送评论"} phone primary={Boolean(draft.trim())} disabled={busy || loading || needsVerification || !draft.trim()}
          onPress={() => thread?.thread ? change({ kind: "reply", threadId: thread.thread.id, body: draft.trim() }, thread.id)
            : change({ kind: "comment", body: draft.trim() })} />
      </View>
    </View>}
  </View>;
}

function allowsResolution(comment: WorkspacePullRequestComment) {
  return comment.thread?.resolved ? comment.thread.canReopen : comment.thread?.canResolve;
}

function displayAuthor(comment: WorkspacePullRequestComment) {
  return comment.author.replace(/\[bot\]$/iu, "");
}

function commentMarkdown(body: string) {
  const imageLabel = (image: string) => image.match(/\balt=(?:"([^"]*)"|'([^']*)')/iu)?.slice(1).find(Boolean) ?? "";
  return body.replace(/<!--[\s\S]*?(?:-->|$)/gu, "")
    .replace(/<a\b[^>]*>\s*(<img\b[^>]*>)\s*<\/a>/giu, (_match, image: string) => imageLabel(image) + " ")
    .replace(/<\/?(?:details|summary)\b[^>]*>/giu, "\n").trim();
}

function preview(body: string) {
  return commentMarkdown(body).replace(/<[^>]*>/gu, "").replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/(?:^|\n)\s*#{1,6}\s+/gu, " ").replace(/[*`]+/gu, "").replace(/\s+/gu, " ").trim();
}

function relativeDate(value?: string) {
  if (!value) return;
  const elapsed = Math.max(0, Date.now() - new Date(value).valueOf());
  if (!Number.isFinite(elapsed)) return;
  const minutes = Math.floor(elapsed / 60_000);
  if (!minutes) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时前`;
  return `${Math.floor(minutes / 1440)} 天前`;
}

function Avatar({ comment }: { comment: WorkspacePullRequestComment }) {
  return <View style={[styles.avatar, comment.bot && styles.botAvatar]}>
    <Text style={[styles.avatarText, comment.bot && styles.botInitials]}>{displayAuthor(comment).slice(0, 2).toUpperCase()}</Text>
  </View>;
}

function Author({ comment }: { comment: WorkspacePullRequestComment }) {
  return <View style={styles.byline}><Text numberOfLines={1} style={styles.author}>{displayAuthor(comment)}</Text>
    <Text style={styles.meta}>{relativeDate(comment.date)}</Text></View>;
}

export function PrInlineComment({ comment, allowReply, open }: { comment: WorkspacePullRequestComment; allowReply: boolean; open(reply?: boolean): void }) {
  return <View style={[styles.comment, styles.inlineComment]}>
    <Avatar comment={comment} />
    <View style={styles.message}>
      <Author comment={comment} />
      <ChatMarkdown text={commentMarkdown(comment.body)} openFile={() => {}} />
      <View style={styles.inlineActions}>
        {allowReply && <SmallAction label="回复" onPress={() => open(true)} />}
        <SmallAction label="查看讨论" onPress={() => open()} />
      </View>
    </View>
  </View>;
}

function CommentPath({ comment, onOpenFile }: { comment: WorkspacePullRequestComment; onOpenFile?(comment: WorkspacePullRequestComment): void }) {
  const path = comment.path;
  const name = comment.path?.split("/").at(-1);
  const line = comment.line ?? comment.oldLine;
  if (!name || !path) return null;
  const label = `${name}${line ? `:${line}` : ""}`;
  const text = <Text numberOfLines={1} style={styles.meta}>{label}</Text>;
  return onOpenFile ? <Pressable accessibilityRole="button" accessibilityLabel={`打开文件 ${label}`} onPress={() => onOpenFile(comment)}
    hitSlop={5}>{text}</Pressable> : text;
}

function ThreadCode({ comment, onOpenFile }: { comment: WorkspacePullRequestComment; onOpenFile(comment: WorkspacePullRequestComment): void }) {
  const lines = parseWorkspaceDiff(comment.excerpt ?? "").lines;
  const number = comment.oldLine ?? comment.line;
  const side = comment.side ?? comment.thread?.side ?? "new";
  const line = number && lines[diffAnchorIndex(lines, number, side)];
  if (!comment.path && !line) return null;
  return <View style={styles.code}>
    <CommentPath comment={comment} onOpenFile={onOpenFile} />
    {line ? <ScrollView horizontal style={[styles.codeLine, line.kind === "added" && styles.added, line.kind === "removed" && styles.removed]}>
      <Text selectable style={styles.mono}>{number} {line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "} {line.text}</Text>
    </ScrollView> : comment.excerpt && <Text selectable style={styles.mono} numberOfLines={4}>{comment.excerpt}</Text>}
  </View>;
}

function DiscussionRow({ comment, busy, open, reply, resolve, ask, agent, openUrl, onOpenFile }: {
  comment: WorkspacePullRequestComment; busy: boolean; open(): void; reply?(): void; resolve?(): void; ask?(): void; agent?: string; openUrl(url: string): void;
  onOpenFile(comment: WorkspacePullRequestComment): void;
}) {
  return <View style={styles.comment}>
    <Avatar comment={comment} />
    <View style={styles.message}>
      <View style={styles.summary}>
        <View style={styles.message}>
          <Author comment={comment} />
          <CommentPath comment={comment} onOpenFile={onOpenFile} />
          <Pressable accessibilityRole="button" accessibilityLabel={`打开 ${displayAuthor(comment)} 的评论`} onPress={open}>
            <Text numberOfLines={3} style={styles.preview}>{preview(comment.body) || comment.reviewState || "查看讨论"}</Text>
          </Pressable>
        </View>
        <ComposerPopover label={`更多评论操作 ${displayAuthor(comment)}`} trigger={<ComposerIcon name="more" color="#343434" />} width={174} height={94}>
          {(close) => <>
            {comment.url && <FilterRow label="在 GitHub 打开" onPress={() => { close(); openUrl(comment.url!); }} />}
            <FilterRow label="复制评论" onPress={() => { close(); void Clipboard.setStringAsync(comment.body).catch(() => {}); }} />
          </>}
        </ComposerPopover>
      </View>
      {(reply || resolve || ask) && <View style={styles.actions}>
        {reply && <SmallAction label="回复" disabled={busy} onPress={reply} />}
        {resolve && <SmallAction label={comment.thread?.resolved ? "重新打开" : "解决"} disabled={busy} onPress={resolve} />}
        {ask && <SmallAction label={`交给 ${agent ?? "Agent"} 修复`} disabled={busy} onPress={ask} />}
      </View>}
    </View>
  </View>;
}

function SmallAction({ label, disabled, onPress }: { label: string; disabled?: boolean; onPress(): void }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.smallAction, pressed && styles.pressed]}>
    <Text style={[styles.action, disabled && styles.disabled]}>{label}</Text>
  </Pressable>;
}

function FilterRow({ label, count, checked, icon, onPress }: { label: string; count?: number; checked?: boolean;
  icon?: Parameters<typeof ComposerIcon>[0]["name"]; onPress(): void }) {
  return <Pressable accessibilityRole={checked === undefined ? "button" : "menuitem"} accessibilityState={checked === undefined ? undefined : { selected: checked }}
    accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [styles.filterRow, pressed && styles.pressed]}>
    <Text style={styles.filterLabel}>{label}</Text>
    {count !== undefined && <Text style={styles.meta}>{count}</Text>}
    {checked && <ComposerIcon name="check" size={15} />}
    {icon && <ComposerIcon name={icon} size={16} color="#343434" />}
  </Pressable>;
}

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0 },
  header: { flexDirection: "row", alignItems: "center", minHeight: 54, paddingHorizontal: 12, justifyContent: "space-between",
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "#e5e5e5" },
  headerText: { flex: 1, alignItems: "center", paddingHorizontal: 8 },
  headerAction: { minHeight: 38, justifyContent: "center", paddingHorizontal: 6 },
  headerSpacer: { width: 36 },
  filter: { borderRadius: 99, width: 36, height: 36, justifyContent: "center", backgroundColor: "#f2f2f2" },
  title: { color: "#171717", fontSize: 16, fontWeight: "600", textAlign: "center" },
  meta: { color: "#575757", fontSize: 12 },
  body: { flexGrow: 1, paddingHorizontal: 15, paddingVertical: 5 },
  comment: { flexDirection: "row", gap: 10, paddingTop: 8 },
  inlineComment: { paddingHorizontal: 15, paddingVertical: 10, backgroundColor: "#fff", borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth, borderColor: "#e5e5e5" },
  inlineActions: { flexDirection: "row", flexWrap: "wrap", gap: 13 },
  avatar: { width: 31, height: 31, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: "#dce8ef" },
  botAvatar: { backgroundColor: "#eaddf8" },
  avatarText: { color: "#255779", fontWeight: "700", fontSize: 10 },
  botInitials: { color: "#7043a2" },
  message: { flex: 1, minWidth: 0, gap: 3 },
  summary: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  byline: { flexDirection: "row", alignItems: "center", gap: 7 },
  author: { color: "#151515", fontSize: 14, fontWeight: "600", flexShrink: 1 },
  preview: { color: "#222", fontSize: 14, lineHeight: 20, paddingTop: 4 },
  actions: { gap: 13, flexDirection: "row", flexWrap: "wrap", borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "#dedede" },
  smallAction: { minHeight: 34, justifyContent: "center" },
  pressed: { backgroundColor: "#f1f1f1" },
  action: { color: "#202020", fontSize: 12, fontWeight: "600" },
  disabled: { color: "#666" },
  filterRow: { paddingHorizontal: 12, minHeight: 42, flexDirection: "row", alignItems: "center", gap: 8 },
  filterLabel: { flex: 1, color: "#202020", fontSize: 14 },
  menuSeparator: { height: 4, backgroundColor: "#f1f1f1" },
  resolved: { minHeight: 45, paddingHorizontal: 8, flexDirection: "row", alignItems: "center", gap: 8 },
  empty: { flex: 1, padding: 16, gap: 10, justifyContent: "center", alignItems: "center" },
  code: { gap: 12, marginTop: 5, marginBottom: 6 },
  codeLine: { borderRadius: 4, flexGrow: 0, backgroundColor: "#f1f3f5" },
  mono: { paddingVertical: 3, paddingHorizontal: 6, fontFamily: "monospace", fontSize: 12, color: "#333" },
  added: { backgroundColor: "#e0f7e5" },
  removed: { backgroundColor: "#fbe8eb" },
  notice: { color: "#606060", fontSize: 12, paddingVertical: 10 },
  error: { paddingHorizontal: 15 },
  footer: { paddingHorizontal: 15, paddingBottom: 8, paddingTop: 4 },
  composer: { minHeight: 44, flexDirection: "row", alignItems: "flex-end", paddingLeft: 12, paddingRight: 4, paddingVertical: 3,
    borderRadius: 24, borderWidth: StyleSheet.hairlineWidth, borderColor: "#d7d7d7" },
  input: { color: "#171717", flex: 1, maxHeight: 132, minHeight: 34, paddingVertical: 7, fontSize: 14 },
});
