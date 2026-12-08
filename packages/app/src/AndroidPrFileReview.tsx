import * as Clipboard from "expo-clipboard";
import { randomUUID } from "expo-crypto";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Keyboard, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import { pullRequestRangeIsCommentable, type WorkspaceBranchChange, type WorkspacePullRequest, type WorkspacePullRequestComment,
  type WorkspacePullRequestDiscussionUpdate, type WorkspacePullRequestFile, type WorkspacePullRequestFileViews } from "@agentboard2/protocol";
import { AndroidChatSheet } from "./AndroidChatSheet";
import { DiffLines, FilePicker } from "./AndroidDiffReview";
import { PrInlineComment } from "./AndroidPrDiscussion";
import type { NoteRange } from "./AndroidReviewNotes";
import { ComposerIcon, ComposerIconButton } from "./ComposerIcons";
import { ComposerPopover } from "./ComposerPopover";
import { Button, ErrorText } from "./ui";
import { diffAnchorFold, diffAnchorIndex, parseWorkspaceDiff, pullRequestDiffRows, type DiffAnchor, type DiffLine } from "./workspaceDiff";

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function usePrFileViews(client: BoardClient | undefined, taskId: string, branch: string | undefined, pull: WorkspacePullRequest | undefined, enabled: boolean, revision: number) {
  const [result, setResult] = useState<{ key: string; client: BoardClient; data?: WorkspacePullRequestFileViews; error?: string; loading?: boolean }>();
  const [writing, setWriting] = useState<{ client: BoardClient; key: string }>();
  const [writeError, setWriteError] = useState<string>();
  const request = useRef(0);
  const write = useRef<{ client: BoardClient; key: string } | undefined>(undefined);
  const key = enabled && pull ? JSON.stringify([taskId, pull.repository, pull.number, pull.headOid, pull.baseOid, revision]) : "";
  const current = result?.client === client && result?.key === key ? result : undefined;
  const scope = useRef({ client, key });
  scope.current = { client, key };
  const data = current?.data;
  const states = useMemo(() => new Map(data?.files.map(({ path, state }) => [path, state])), [data]);

  function load(cursor?: string) {
    if (!key || !client || !pull || write.current?.client === client && write.current.key === key) return;
    const generation = ++request.current;
    setResult({ client, key, data, loading: true });
    void client.call("chat.workspace.pr.fileViews", { taskId, target: pull, headOid: pull.headOid, baseOid: pull.baseOid, cursor }).then(
      (next) => {
        if (generation !== request.current) return;
        const files = cursor && data ? [...new Map([...data.files, ...next.files].map((row) => [row.path, row])).values()] : next.files;
        setResult({ client, key, data: { ...next, files } });
      },
      (error: unknown) => { if (generation === request.current) setResult({ client, key, data, error: message(error) }); },
    );
  }

  useEffect(() => {
    setWriteError(undefined);
    load();
    return () => { request.current++; };
  }, [client, key]);

  async function setViewed(path: string, viewed: boolean) {
    if (!key || !client || !pull || !branch || !states.has(path) || current?.loading || current?.error || write.current) return false;
    write.current = { client, key };
    setWriting(write.current);
    setWriteError(undefined);
    try {
      const updated = await client.call("chat.workspace.pr.fileViewed", { taskId, branch, target: pull, headOid: pull.headOid,
        baseOid: pull.baseOid, path, viewed });
      if (scope.current.client !== client || scope.current.key !== key) return false;
      setResult((old) => old?.client === client && old?.key === key && old.data ? { ...old,
        data: { ...old.data, files: old.data.files.map((row) => row.path === updated.path ? updated : row) } } : old);
      return true;
    } catch (error) {
      if (scope.current.client === client && scope.current.key === key) setWriteError(message(error));
      return false;
    } finally {
      write.current = undefined;
      setWriting(undefined);
    }
  }

  const count = data?.files.filter((row) => row.state === "viewed").length ?? 0;
  return { data, states, count, loading: current?.loading, error: current?.error,
    writing: writing?.key === key && writing.client === client, writeError, setViewed,
    reload: () => { setWriteError(undefined); load(); }, more: () => { if (data?.nextCursor) load(data.nextCursor); } };
}

const statuses: Record<string, string> = { added: "A", removed: "D", modified: "M", renamed: "R", copied: "C", changed: "T" };

const noFolds = new Set<number>();

export function AndroidPrFileReview({ path, pull, files, paging, views, anchor, comments, allowReply, allowComment, openThread, choose, back, openUrl,
  reloadOverview, taskId, client, branch, updateComments, refreshComments, openChat }: {
  path: string; pull: WorkspacePullRequest; files: WorkspacePullRequestFile[];
  paging: { loading?: boolean; more: boolean; error?: string; loadMore(): void; retry(): void };
  views: ReturnType<typeof usePrFileViews>; anchor?: DiffAnchor; choose(path: string, renamed?: boolean): void;
  back(): void; openUrl(url: string): void; reloadOverview(): void;
  comments?: WorkspacePullRequestComment[]; allowReply: boolean; allowComment: boolean;
  openThread(comment: WorkspacePullRequestComment, reply?: boolean): void;
  taskId: string; client?: BoardClient; branch?: string; updateComments(update: WorkspacePullRequestDiscussionUpdate): void;
  refreshComments(): void; openChat(): void;
}) {
  const [sheet, setSheet] = useState<"files" | "complete" | "comment">();
  const [advancing, setAdvancing] = useState<{ path: string; mode: "next" | "unviewed" }>();
  const [copyError, setCopyError] = useState<string>();
  const [context, setContext] = useState<{ client: BoardClient; text?: string }>();
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(noFolds);
  const [selection, setSelection] = useState<NoteRange>();
  const [body, setBody] = useState("");
  const [destination, setDestination] = useState<"agent" | "github">("agent");
  const [postError, setPostError] = useState<string>();
  const [posting, setPosting] = useState(false);
  const [uncheckedPost, setUncheckedPost] = useState(false);
  const activePost = useRef(false);
  const agentMessage = useRef<{ key: string; id: string } | undefined>(undefined);
  const mounted = useRef(false);
  const activePath = useRef(path);
  activePath.current = path;
  const index = files.findIndex((item) => item.path === path);
  const file = files[index];
  const oldIndex = file || paging.more ? -1 : files.findIndex((item) => item.previousPath === path);
  const name = (file?.path ?? path).split("/").at(-1) ?? path;
  const fileState = file ? views.states.get(file.path) : undefined;
  const known = Boolean(views.data && !views.data.unavailable);
  const total = views.data?.total ?? pull.changedFiles;
  const viewed = fileState === "viewed";
  const needsOverview = /版本已变化|最新提交已变化|关联的 Pull Request 已变化/u.test(views.writeError ?? views.error ?? paging.error ?? "");
  const canMark = fileState !== undefined && !views.loading && !views.error && !views.writing && !needsOverview;
  const patch = useMemo(() => parseWorkspaceDiff(file?.patch ?? ""), [file?.patch]);
  const completePatch = file && !file.truncated && file.additions === patch.added && file.deletions === patch.removed;
  const contextRequest = Boolean(client && file?.page && file.patch && completePatch && file.status !== "removed");
  const contextReady = context?.client === client && context !== undefined;
  const source = completePatch && contextReady ? context?.text : undefined;
  const rows = useMemo(() => {
    const visible = pullRequestDiffRows(patch, source, expanded);
    const fold = anchor ? diffAnchorFold(visible, anchor) : undefined;
    if (fold !== undefined) return pullRequestDiffRows(patch, source, new Set([...expanded, fold]));
    return visible;
  }, [patch, source, expanded, anchor]);
  const syntaxRows = useMemo(() => {
    if (source === undefined || source.length > 24_000) return;
    const all = pullRequestDiffRows(patch, source, "all");
    if (all.length <= 500) return all;
  }, [patch, source]);
  const findingAnchor = anchor && contextRequest && !contextReady && diffAnchorIndex(rows, anchor.line, anchor.side) < 0;
  const commentAvailable = Boolean(client && allowComment && branch && file?.page && !file.truncated && file.patch &&
    (pull.state === "open" || pull.state === "draft") && selection && pullRequestRangeIsCommentable(file.patch, selection.start, selection.end));
  const lineTitle = selection && (selection.start === selection.end ? `第 ${selection.end} 行` : `第 ${selection.start}–${selection.end} 行`);
  const preview = selection ? rows.filter((line) => line.kind !== "removed" && line.number !== undefined &&
    line.number >= selection.start && line.number <= selection.end).slice(0, 6) : [];
  const discussionByLine = useMemo(() => {
    const rows = new Map<string, WorkspacePullRequestComment[]>();
    if (!file || !comments) return rows;
    for (const comment of comments) {
      if (comment.kind !== "line" || comment.replyTo || !comment.line || (comment.path !== file.path && comment.path !== file.previousPath)) continue;
      const key = `${comment.side ?? comment.thread?.side ?? "new"}:${comment.line}`;
      const group = rows.get(key);
      if (group) group.push(comment);
      else rows.set(key, [comment]);
    }
    return rows;
  }, [file?.path, file?.previousPath, comments]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!contextRequest || !client || !file?.page) return;
    let current = true;
    void client.call("chat.workspace.pr.fileContext", { taskId, target: pull, headOid: pull.headOid, baseOid: pull.baseOid,
      path: file.path, page: file.page }).then(({ text }) => {
      if (current) setContext({ client, text });
    }).catch(() => { if (current) setContext({ client }); });
    return () => { current = false; };
  }, [client, contextRequest, file?.path, file?.page, pull.headOid, pull.baseOid, taskId]);

  useEffect(() => {
    if (oldIndex >= 0) choose(files[oldIndex].path, true);
    else if (!file && paging.more && !paging.loading && !paging.error) paging.loadMore();
  }, [file, oldIndex, paging.more, paging.loading, paging.error]);

  useEffect(() => {
    if (!advancing) return;
    if (advancing.path !== file?.path) { setAdvancing(undefined); return; }
    if (advancing.mode === "unviewed" && views.states.get(advancing.path) !== "viewed") return;
    const next = advancing.mode === "next" ? files[index + 1] : files.slice(index + 1).find((item) => views.states.get(item.path) !== "viewed");
    if (advancing.mode === "unviewed" && next && !views.states.has(next.path) && views.data?.nextCursor && !views.error) {
      if (!views.loading) views.more();
      return;
    }
    if (next) { setAdvancing(undefined); choose(next.path); return; }
    if (paging.more && !paging.error) {
      if (!paging.loading) paging.loadMore();
      return;
    }
    setAdvancing(undefined);
    if (paging.error || advancing.mode === "next") return;
    const wrapped = files.slice(0, index).find((item) => views.states.get(item.path) !== "viewed");
    if (wrapped) choose(wrapped.path);
    else if (total > 0 && views.count === total) setSheet("complete");
  }, [advancing, file, index, files, views.states, views.count, views.data?.nextCursor, views.loading, views.error,
    total, paging.more, paging.loading, paging.error]);

  function move(direction: 1 | -1) {
    if (index < 0) return;
    const next = files[index + direction];
    if (next) choose(next.path);
    else if (direction === 1 && paging.more && !paging.loading) setAdvancing({ path: file.path, mode: "next" });
  }

  async function markAndAdvance() {
    if (file && await views.setViewed(file.path, true) && mounted.current && activePath.current === file.path) {
      setAdvancing({ path: file.path, mode: "unviewed" });
    }
  }

  async function sendComment() {
    const draft = body.trim();
    if (!client || !selection || !file || !draft || activePost.current) return;
    if (destination === "github" && (!commentAvailable || !file.page || !branch || uncheckedPost)) return;
    activePost.current = true;
    setPosting(true);
    setPostError(undefined);
    try {
      if (destination === "github" && file.page && branch) {
        const update = await client.call("chat.workspace.pr.lineComment", { taskId, branch, target: pull, headOid: pull.headOid, baseOid: pull.baseOid,
          path: file.path, page: file.page, startLine: selection.start, line: selection.end, body: draft });
        if (update.comment) updateComments(update);
        else refreshComments();
      } else {
        const lines = preview.map((row) => `    ${row.number} ${row.kind === "added" ? "+" : " "} ${row.text}`).join("\n");
        const text = `PR #${pull.number} · ${file.path}:${selection.start}${selection.end !== selection.start ? `-${selection.end}` : ""}\n\n${lines}\n\n${draft}`;
        if (agentMessage.current?.key !== text) agentMessage.current = { key: text, id: randomUUID() };
        await client.call("chat.send", { taskId, messageId: agentMessage.current.id, draft: { text } });
        if (mounted.current) openChat();
      }
      if (mounted.current) {
        Keyboard.dismiss();
        setBody("");
        setSelection(undefined);
        setSheet(undefined);
        agentMessage.current = undefined;
      }
    } catch (error) {
      if (!mounted.current) return;
      const reason = message(error);
      if (destination === "github" && /发送结果未确认|request timed out|disconnect|connection.*closed|socket/iu.test(reason)) {
        setUncheckedPost(true);
        setPostError("发送结果未确认，请在 GitHub 核实后再重试。");
      } else setPostError(reason);
    } finally {
      activePost.current = false;
      if (mounted.current) setPosting(false);
    }
  }

  const filesForPicker: WorkspaceBranchChange[] = files.map((item) => ({ path: item.path, previousPath: item.previousPath,
    status: statuses[item.status] ?? "M", added: item.additions, removed: item.deletions }));
  const canNext = index >= 0 && (index < files.length - 1 || paging.more);
  const busy = views.writing || Boolean(advancing);
  const primary = canMark && !viewed ? "标为已查看并继续" : "下一文件";

  function renderDiscussion(line: DiffLine) {
    const left = line.kind === "added" ? undefined : discussionByLine.get(`old:${line.oldNumber ?? line.number}`);
    const right = line.kind === "removed" ? undefined : discussionByLine.get(`new:${line.number}`);
    if (!left && !right) return null;
    return [...(left ?? []), ...(right ?? [])].map((comment) => <PrInlineComment key={comment.id} comment={comment}
      allowReply={allowReply && Boolean(comment.thread?.canReply)} open={(reply) => openThread(comment, reply)} />);
  }

  return <View style={styles.fill}>
    <View style={styles.header}>
      <ComposerIconButton icon="back" label="返回" onPress={back} phone />
      <Pressable accessibilityRole="button" accessibilityLabel={`${name}，跳转到其他文件`} style={styles.heading} onPress={() => setSheet("files")}>
        <View style={styles.titleRow}><Text numberOfLines={1} ellipsizeMode="middle" style={styles.title}>{name}</Text><ComposerIcon name="chevron" size={13} /></View>
        <Text numberOfLines={1} style={styles.meta}>{`PR #${pull.number}${index >= 0 ? ` · ${index + 1} / ${pull.changedFiles}` : ""}`}</Text>
      </Pressable>
      <ComposerPopover label="审阅操作" width={218} height={142} triggerStyle={styles.menuTrigger} trigger={<ComposerIcon name="more" color="#202020" size={19} />}>
        {(close) => <>
          {file?.patch && <Button kind="ghost" onPress={() => { close(); void Clipboard.setStringAsync(file.patch ?? "").catch(() => setCopyError("无法复制差异")); }}>复制差异</Button>}
          <Button kind="ghost" onPress={() => { close(); views.reload(); if (paging.error) paging.retry(); }}>刷新审阅状态</Button>
          <Button kind="ghost" onPress={() => { close(); openUrl(`https://github.com/${pull.repository.owner}/${pull.repository.name}/pull/${pull.number}/files`); }}>在 GitHub 查看变更</Button>
        </>}
      </ComposerPopover>
    </View>
    {file && <View style={styles.summary}>
      <View style={styles.stats}><Text style={styles.additions}>+{file.additions}</Text><Text style={styles.deletions}>−{file.deletions}</Text>
        {fileState === "changed" && <Text style={styles.meta}>查看后有新改动</Text>}
        <View style={styles.fill} />
        {fileState !== undefined && <Pressable accessibilityRole="checkbox" accessibilityLabel="已查看" accessibilityState={{ checked: viewed, disabled: !canMark || busy }}
          onPress={() => { void views.setViewed(file.path, !viewed); }} disabled={!canMark || busy} hitSlop={8}
          style={[styles.checkbox, viewed && styles.checked, (!canMark || busy) && styles.disabled]}>
          {viewed && <ComposerIcon name="check" size={15} color="#fff" />}
        </Pressable>}
      </View>
      {file.previousPath && <Text numberOfLines={1} style={styles.meta}>从 {file.previousPath} 重命名</Text>}
    </View>}
    <ErrorText error={views.writeError ?? copyError ?? views.error ?? paging.error} />
    {needsOverview && <Button kind="ghost" onPress={reloadOverview}>刷新 PR 概览</Button>}
    {views.data?.unavailable && <Text style={styles.notice}>{views.data.unavailable}</Text>}
    <View style={styles.fill}>
      {!file ? <View style={styles.center}>
        {paging.loading && <ActivityIndicator color="#555" />}
        <Text style={styles.meta}>{paging.loading || paging.more && !paging.error ? "正在加载文件" : paging.error ? "文件未能加载" : "此文件不在当前 PR 的变更中"}</Text>
        {paging.error && <Button onPress={paging.retry}>重试</Button>}
      </View> : findingAnchor ? <View style={styles.center}><ActivityIndicator color="#555" /><Text style={styles.meta}>正在定位评论行</Text></View>
        : rows.length ? <DiffLines key={file.path} lines={rows} truncated={Boolean(file.truncated || patch.truncated)}
        review anchor={anchor} path={file.path} syntaxRows={syntaxRows}
        renderDiscussion={renderDiscussion} selection={selection} onSelect={client ? setSelection : undefined}
        openFold={(start) => setExpanded((previous) => new Set([...previous, start]))} />
        : <View style={styles.center}><Text style={styles.meta}>此文件没有可显示的文本差异</Text></View>}
    </View>
    {file && lineTitle ? <View style={styles.footer}>
      <Pressable accessibilityRole="button" accessibilityLabel="取消选中" style={styles.arrow} onPress={() => setSelection(undefined)}>
        <ComposerIcon name="close" size={20} color="#171717" />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={`评论${lineTitle}`} style={styles.primary} onPress={() => {
        setDestination("agent"); setPostError(undefined); setSheet("comment");
      }}>
        <ComposerIcon name="comment" size={18} color="#fff" />
        <Text style={styles.primaryLabel}>评论{lineTitle}</Text>
      </Pressable>
    </View> : file && <View style={styles.footer}>
      <Arrow label="上一文件" disabled={busy || index <= 0} onPress={() => move(-1)} />
      <Pressable accessibilityRole="button" accessibilityLabel={primary} style={[styles.primary, (busy || (!canMark || viewed) && !canNext) && styles.disabled]}
        disabled={busy || (!canMark || viewed) && !canNext} onPress={() => { if (canMark && !viewed) void markAndAdvance(); else move(1); }}>
        {busy ? <ActivityIndicator color="#fff" /> : <View style={(!canMark || viewed) && styles.next}>
          <ComposerIcon name={canMark && !viewed ? "check" : "back"} color="#fff" size={18} />
        </View>}
        <Text style={styles.primaryLabel}>{primary}</Text>
      </Pressable>
      <Arrow label="下一文件" next disabled={busy || !canNext} onPress={() => move(1)} />
    </View>}
    {sheet === "files" && <FilePicker files={filesForPicker} current={index} viewedCount={views.count} viewable={known}
      subtitle={known ? `已查看 ${views.data?.nextCursor ? "至少 " : ""}${views.count} / ${total}` : `${pull.changedFiles} 个文件`}
      ready={!busy && !views.loading && !views.error && !needsOverview} canToggle={(item) => views.states.has(item.path)} reviewed={(item) => views.states.get(item.path) === "viewed"}
      more={paging.more ? { load: paging.error ? paging.retry : paging.loadMore, loading: paging.loading } : undefined}
      onChoose={(target) => { setSheet(undefined); setAdvancing(undefined); choose(files[target].path); }}
      onToggle={(item) => { void views.setViewed(item.path, views.states.get(item.path) !== "viewed"); }} onClose={() => setSheet(undefined)} />}
    {sheet === "complete" && <AndroidChatSheet title="全部文件已查看" subtitle={`${total} 个文件`} done close={() => setSheet(undefined)}>
      <View style={styles.complete}><Button kind="ghost" onPress={back}>返回</Button></View>
    </AndroidChatSheet>}
    {sheet === "comment" && lineTitle && <AndroidChatSheet title={lineTitle} subtitle={name} cancelLabel="取消" background="#f3f3f3"
      close={() => { if (!posting) setSheet(undefined); }}
      confirm={{ label: posting ? "发送中" : "发送", run: () => void sendComment(),
        disabled: posting || !body.trim() || destination === "github" && (!commentAvailable || uncheckedPost) }}>
      <View style={styles.composer}>
        <View style={styles.preview}>{preview.map((row) => <Text key={row.number} numberOfLines={1}
          style={[styles.previewLine, row.kind === "added" && styles.previewAdded]}>
          {row.number} {row.kind === "added" ? "+" : " "} {row.text}
        </Text>)}</View>
        <TextInput autoFocus multiline value={body} onChangeText={setBody} maxLength={8000} editable={!posting}
          accessibilityLabel="行评论内容" placeholder="这里需要怎么改？" style={styles.field} />
        <ErrorText error={postError} />
        {commentAvailable && <>
          <Text style={styles.destinationHeading}>发送到</Text>
          <View style={styles.destinations}>
            <Destination icon="bot" title="此工作区的 Agent" selected={destination === "agent"} disabled={posting} onPress={() => setDestination("agent")} />
            <View style={styles.destinationDivider} />
            <Destination icon="pullRequest" title={`GitHub · PR #${pull.number}`} selected={destination === "github"} disabled={posting} onPress={() => {
              setDestination("github");
              if (uncheckedPost) setPostError("发送结果未确认，请在 GitHub 核实后再重试。");
            }} />
          </View>
        </>}
        {uncheckedPost && destination === "github" && <Button kind="ghost" onPress={() => {
          setUncheckedPost(false); setPostError(undefined);
        }}>已核实，允许重试</Button>}
      </View>
    </AndroidChatSheet>}
  </View>;
}

function Destination({ icon, title, selected, disabled, onPress }: {
  icon: "bot" | "pullRequest"; title: string; selected: boolean; disabled: boolean; onPress(): void;
}) {
  return <Pressable accessibilityRole="radio" accessibilityLabel={title} accessibilityState={{ selected, disabled }}
    disabled={disabled} onPress={onPress} style={styles.destination}>
    <ComposerIcon name={icon} color="#565656" size={17} />
    <Text style={styles.destinationLabel}>{title}</Text>
    {selected && <ComposerIcon name="check" color="#171717" size={17} />}
  </Pressable>;
}

function Arrow({ label, next, disabled, onPress }: { label: string; next?: boolean; disabled: boolean; onPress(): void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
    style={[styles.arrow, disabled && styles.disabled]}>
    <View style={next && styles.next}><ComposerIcon name="back" color="#171717" size={21} /></View>
  </Pressable>;
}

const border = { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: "#e5e5e5" };
const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0 },
  header: { flexDirection: "row", alignItems: "center", minHeight: 53, paddingHorizontal: 12, gap: 8, ...border },
  heading: { flex: 1, minWidth: 0, gap: 1, alignItems: "center", justifyContent: "center", minHeight: 44 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 4, maxWidth: "100%" },
  title: { color: "#171717", fontSize: 16, fontWeight: "600", flexShrink: 1 },
  meta: { color: "#575757", fontSize: 12 },
  menuTrigger: { width: 36, height: 36, borderRadius: 20, justifyContent: "center", backgroundColor: "#f2f2f2" },
  summary: { paddingHorizontal: 15, paddingVertical: 7, gap: 4, ...border },
  stats: { flexDirection: "row", alignItems: "center", minHeight: 22, gap: 7 },
  additions: { fontSize: 12, color: "#15753b", fontFamily: "monospace" },
  deletions: { fontSize: 12, color: "#a3283b", fontFamily: "monospace" },
  checkbox: { height: 20, width: 20, borderWidth: 1, borderColor: "#666", borderRadius: 4, alignItems: "center", justifyContent: "center" },
  checked: { backgroundColor: "#2464ac", borderColor: "#2464ac" },
  disabled: { opacity: 0.45 },
  center: { flex: 1, justifyContent: "center", alignItems: "center", padding: 14, gap: 10 },
  notice: { padding: 8, paddingHorizontal: 15, color: "#575757", fontSize: 12 },
  footer: { flexDirection: "row", alignItems: "center", paddingHorizontal: 15, paddingVertical: 8, gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth, borderColor: "#dedede" },
  arrow: { height: 48, width: 46, borderRadius: 12, backgroundColor: "#f2f2f2", alignItems: "center", justifyContent: "center" },
  next: { transform: [{ scaleX: -1 }] },
  primary: { flex: 1, minHeight: 48, borderRadius: 12, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, backgroundColor: "#181818" },
  primaryLabel: { color: "#fff", fontSize: 14, fontWeight: "600" },
  complete: { padding: 15 },
  composer: { gap: 11, padding: 15 },
  preview: { borderRadius: 10, overflow: "hidden", backgroundColor: "#f5f5f5" },
  previewLine: { paddingHorizontal: 8, paddingVertical: 2, fontSize: 12, color: "#242424", fontFamily: "monospace" },
  previewAdded: { backgroundColor: "#e7f5ec", color: "#15753b" },
  field: { minHeight: 96, maxHeight: 135, paddingHorizontal: 15, paddingVertical: 10, borderRadius: 16,
    backgroundColor: "#fff", color: "#181818", textAlignVertical: "top" },
  destinations: { backgroundColor: "#fff", borderRadius: 16, overflow: "hidden" },
  destinationHeading: { color: "#575757", fontSize: 12, fontWeight: "600", paddingLeft: 14, paddingTop: 4 },
  destinationDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: "#d6d6d6", marginLeft: 15 },
  destination: { minHeight: 47, flexDirection: "row", alignItems: "center", gap: 15, paddingHorizontal: 15 },
  destinationLabel: { color: "#181818", flex: 1, fontSize: 14 },
});
