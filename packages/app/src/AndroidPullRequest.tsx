import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Keyboard, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import type { WorkspaceGitHubRepository, WorkspacePullRequest, WorkspacePullRequestCheck, WorkspacePullRequestComment,
  WorkspacePullRequestDiscussionUpdate, WorkspacePullRequestOverview, WorkspacePullRequestSection,
  WorkspacePullRequestTarget } from "@agentboard2/protocol";
import { AndroidChatSheet } from "./AndroidChatSheet";
import { AndroidPrDiscussion } from "./AndroidPrDiscussion";
import { AndroidPrFileReview, usePrFileViews } from "./AndroidPrFileReview";
import { ChatMarkdown } from "./ChatTranscript";
import { ComposerIcon, ComposerIconButton } from "./ComposerIcons";
import { Button, ErrorText } from "./ui";
import type { DiffAnchor } from "./workspaceDiff";

type Section = WorkspacePullRequestSection["kind"];
type RouteIdentity = { reviewIdentity?: string };
type ThreadRoute = { kind: "thread"; comment: WorkspacePullRequestComment; focusReply?: boolean; backToFile?: FileReviewRoute } & RouteIdentity;
type DiscussionRoute = ({ kind: "comments" } | ThreadRoute) & RouteIdentity;
type FileReviewRoute = { kind: "file"; path: string; anchor?: DiffAnchor; returnTo: ({ kind: "files" } | DiscussionRoute) & RouteIdentity } & RouteIdentity;
export type PullRequestRoute = ({ kind: "overview" | Section } | FileReviewRoute
  | { kind: "check"; check: WorkspacePullRequestCheck } | ThreadRoute) & RouteIdentity;

export function pullRequestTitle(route: PullRequestRoute) {
  switch (route.kind) {
    case "checks": return "检查";
    case "comments": return "评论";
    case "files": return "变更文件";
    case "file": return route.path.split("/").at(-1);
    case "check": return route.check.name;
    case "thread": return route.comment.path?.split("/").at(-1) ?? "评论";
    default: return;
  }
}

function mergeRows<T>(before: T[], after: T[], key: (row: T) => string): T[] {
  return [...new Map([...before, ...after].map((row) => [key(row), row])).values()];
}

function mergePage(before: WorkspacePullRequestSection | undefined, next: WorkspacePullRequestSection): WorkspacePullRequestSection {
  if (next.kind === "comments" && before?.kind === "comments") return { ...next, warning: before.warning || next.warning,
    canComment: next.canComment ?? before.canComment,
    comments: mergeRows(before.comments, next.comments, (row) => row.id).sort((a, b) => (a.date ?? "").localeCompare(b.date ?? "")) };
  if (next.kind === "checks" && before?.kind === "checks") return { ...next, warning: before.warning || next.warning, checks: mergeRows(before.checks, next.checks, (row) => row.id) };
  if (next.kind === "files" && before?.kind === "files") return { ...next, files: mergeRows(before.files, next.files, (row) => row.path) };
  return next;
}

function usePrSection(client: BoardClient | undefined, taskId: string, pull: WorkspacePullRequest | undefined, kind: Section, enabled: boolean, revision: number) {
  const [result, setResult] = useState<{ client: BoardClient; key: string; page: number; snapshot?: WorkspacePullRequestSection; error?: string; loading?: boolean }>();
  const request = useRef(0);
  const key = pull ? JSON.stringify([taskId, pull.repository, pull.number, pull.headOid, pull.baseOid, revision]) : "";
  const current = result?.key === key && result.client === client ? result : undefined;
  function load(page: number) {
    if (!pull || !client) return;
    const generation = ++request.current;
    const target = { repository: pull.repository, number: pull.number };
    setResult({ client, key, page: current?.page ?? 0, snapshot: current?.snapshot, loading: true });
    void client.call("chat.workspace.pr.section", { taskId, target, section: kind, page, headOid: pull.headOid, baseOid: pull.baseOid }).then(
      (snapshot) => {
        if (generation === request.current) setResult({ client, key, page, snapshot: mergePage(page > 1 ? current?.snapshot : undefined, snapshot) });
      },
      (error: unknown) => {
        if (generation === request.current) setResult({ client, key, page: current?.page ?? 0, snapshot: current?.snapshot,
          error: error instanceof Error ? error.message : String(error) });
      },
    );
  }
  useEffect(() => () => { request.current++; }, [client, key, kind]);
  useEffect(() => {
    if (!enabled || !key || !client) return;
    if (!current?.snapshot && !current?.loading) load(1);
  }, [client, enabled, key, kind]);

  function updateDiscussion(update: WorkspacePullRequestDiscussionUpdate, rootId?: string) {
    request.current++;
    setResult((old) => {
      if (old?.key !== key || old?.client !== client || old.snapshot?.kind !== "comments") return old;
      let comments = old.snapshot.comments;
      if (update.thread) comments = comments.map((row) => row.thread?.id === update.thread?.id ? { ...row, thread: update.thread } : row);
      if (update.comment) comments = mergeRows(comments, [{ ...update.comment, replyTo: rootId }], (row) => row.id);
      return { ...old, loading: false, snapshot: { ...old.snapshot, comments } };
    });
  }

  return { result: current, more: () => load((current?.page ?? 0) + 1), retry: () => load(current?.snapshot ? (current.page + 1) : 1),
    refresh: () => load(1), updateDiscussion };
}

const states = { open: "打开", draft: "草稿", merged: "已合并", closed: "已关闭" };
const outcomes = { passed: "通过", failed: "失败", running: "进行中", skipped: "跳过", neutral: "中性", cancelled: "已取消" };

function githubNumberLink(target: WorkspacePullRequestTarget) {
  return `https://github.com/${target.repository.owner}/${target.repository.name}/pull/${target.number}`;
}

function parseTarget(value: string, repositories: WorkspaceGitHubRepository[], defaultRepository?: WorkspaceGitHubRepository): WorkspacePullRequestTarget | undefined {
  const raw = value.trim();
  const number = /^#?(\d{1,10})$/u.exec(raw)?.[1];
  if (number && defaultRepository && Number(number) > 0 && Number(number) <= 2_147_483_647) return { repository: defaultRepository, number: Number(number) };
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.hostname !== "github.com" || url.username || url.password || url.port) return;
    const pieces = /^\/([^/]+)\/([^/]+)\/pull\/(\d{1,10})\/?$/u.exec(url.pathname);
    if (!pieces) return;
    const repository = repositories.find((repo) => repo.owner.toLowerCase() === pieces[1].toLowerCase() && repo.name.toLowerCase() === pieces[2].toLowerCase());
    if (repository && Number(pieces[3]) > 0 && Number(pieces[3]) <= 2_147_483_647) return { repository, number: Number(pieces[3]) };
  } catch { /* The field will show a validation message. */ }
}

export function AndroidPullRequest({ client, taskId, route: requestedRoute, navigate: changeRoute, showMenu, menuClosed, refresh, discussions, fileReview, lineReview, back, openChat }: {
  client?: BoardClient; taskId: string; route: PullRequestRoute; navigate(route: PullRequestRoute): void;
  showMenu: boolean; menuClosed(): void; refresh: number; discussions: boolean; fileReview: boolean; lineReview: boolean; back(): void; openChat(id: string): void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [overview, setOverview] = useState<{ client: BoardClient; key: string; data?: WorkspacePullRequestOverview; error?: string }>();
  const [expanded, setExpanded] = useState(false);
  const [descriptionHeight, setDescriptionHeight] = useState(0);
  const [sheet, setSheet] = useState<"link" | "reviewers">();
  const [linkInput, setLinkInput] = useState("");
  const [linkBusy, setLinkBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const writing = useRef(false);
  const key = JSON.stringify([taskId, refresh, attempt]);
  const current = overview?.client === client && overview?.key === key ? overview : undefined;
  const data = current?.data;
  const pull = data?.pullRequest;
  const reviewIdentity = pull && JSON.stringify([pull.repository.owner.toLowerCase(), pull.repository.name.toLowerCase(), pull.number, pull.headOid, pull.baseOid]);
  const stale = Boolean(requestedRoute.reviewIdentity && reviewIdentity && requestedRoute.reviewIdentity !== reviewIdentity);
  const route: PullRequestRoute = stale ? { kind: "overview" } : requestedRoute;
  const navigate = (next: PullRequestRoute) => changeRoute(next.kind === "overview" ? next : { ...next, reviewIdentity });
  useEffect(() => { if (stale) changeRoute({ kind: "overview" }); }, [stale, changeRoute]);
  const checks = usePrSection(client, taskId, pull, "checks", route.kind === "overview" || route.kind === "checks" || route.kind === "check", refresh + attempt);
  const comments = usePrSection(client, taskId, pull, "comments", Boolean(pull), refresh + attempt);
  const files = usePrSection(client, taskId, pull, "files", route.kind === "files" || route.kind === "file", refresh + attempt);
  const fileSnapshot = files.result?.snapshot?.kind === "files" ? files.result.snapshot : undefined;
  const views = usePrFileViews(client, taskId, data?.branch, pull, fileReview, refresh + attempt);
  useEffect(() => {
    if (views.data?.nextCursor && !views.loading && !views.writing && !views.error && fileSnapshot?.files.some(({ path }) => !views.states.has(path))) {
      views.more();
    }
  }, [fileSnapshot, views.data?.nextCursor, views.states, views.loading, views.writing, views.error]);
  const checkSnapshot = checks.result?.snapshot?.kind === "checks" ? checks.result.snapshot : undefined;
  const commentSnapshot = comments.result?.snapshot?.kind === "comments" ? comments.result.snapshot : undefined;
  const unresolved = commentSnapshot?.comments.filter((row) => row.thread?.resolved === false).length;
  const related = route.kind === "file" ? route.returnTo : route;
  const discussion: DiscussionRoute | undefined = related.kind === "thread" ? related : related.kind === "comments" ?
    { kind: "comments", reviewIdentity: related.reviewIdentity } : undefined;

  useEffect(() => {
    if (!client) return;
    let live = true;
    setExpanded(false);
    setDescriptionHeight(0);
    void client.call("chat.workspace.pr.get", { taskId }).then(
      (data) => { if (live) setOverview({ client, key, data }); },
      (error: unknown) => { if (live) setOverview({ client, key, error: error instanceof Error ? error.message : String(error) }); },
    );
    return () => { live = false; };
  }, [client, taskId, key]);

  function reload() {
    menuClosed();
    setActionError(undefined);
    navigate({ kind: "overview" });
    setAttempt((value) => value + 1);
  }

  function openLink() {
    menuClosed();
    setActionError(undefined);
    setLinkInput("");
    setSheet("link");
  }

  async function setLink(target: WorkspacePullRequestTarget | null) {
    if (!client || !data?.branch || writing.current) return;
    writing.current = true;
    setLinkBusy(true);
    setActionError(undefined);
    try {
      await client.call("chat.workspace.pr.link", { taskId, target, expected: data.linked ?? null, branch: data.branch });
      Keyboard.dismiss();
      setSheet(undefined);
      reload();
    } catch (error) { setActionError(error instanceof Error ? error.message : String(error)); }
    finally { writing.current = false; setLinkBusy(false); }
  }

  function submitLink() {
    const target = parseTarget(linkInput, data?.repositories ?? [], data?.defaultRepository);
    if (!target) { setActionError("请输入属于当前工作区的 GitHub Pull Request 链接或编号"); return; }
    void setLink(target);
  }

  function openUrl(url: string) {
    void Linking.openURL(url).catch(() => setActionError("无法打开这个链接"));
  }

  const content = !client ? <Message title="机器离线" />
    : !current ? <Message loading title="正在加载 Pull Request" />
    : current.error ? <Message title="无法读取 Pull Request" body={current.error}><Button onPress={reload}>重试</Button></Message>
    : !pull ? <Message title={data?.linked ? `已关联的 PR #${data.linked.number} 暂不可用` : "暂无 Pull Request"}
      body={data?.unavailable ?? (data?.branch && `${data.branch} 没有关联打开的 PR。`)}>
      {!data?.unavailable && <PrRow title="关联 Pull Request" icon="link" onPress={openLink} />}
    </Message>
    : route.kind === "overview" ? <ScrollView style={styles.fill} contentContainerStyle={styles.body}>
      <View style={styles.metaRow}>
        <View style={[styles.badge, pull.state === "merged" && styles.merged, pull.state === "closed" && styles.closed]}>
          <ComposerIcon name="pullRequest" size={13} color={pull.state === "merged" ? "#7342b2" : pull.state === "closed" ? "#a82b3a" : "#227145"} />
          <Text style={styles.badgeText}>{states[pull.state]}</Text>
        </View>
        <Text style={styles.meta}>#{pull.number}</Text>
        <Text numberOfLines={1} style={[styles.meta, styles.fill]}>{[pull.author, shortDate(pull.updatedAt)].filter(Boolean).join(" · ")}</Text>
      </View>
      <Text accessibilityRole="header" style={styles.title}>{pull.title}</Text>
      <Text numberOfLines={1} ellipsizeMode="middle" style={styles.branch}>{pull.head} → {pull.base}</Text>
      <View style={styles.group}>
        <PrRow title={checkSnapshot && !checks.result?.error ? checkSummary(checkSnapshot.checks) : "检查"} icon="check"
          subtitle={checks.result?.error ? "检查未能加载" : checkSnapshot ? (checkSnapshot.more || checkSnapshot.warning) && "部分检查" || undefined : "正在加载检查"}
          onPress={() => navigate({ kind: "checks" })} />
        <PrRow title={unresolved ? `${unresolved} 条未解决讨论${commentSnapshot?.more ? "＋" : ""}` : "评论"} icon="comment"
          subtitle={`${pull.comments} 条评论 · ${pull.lineComments} 条行评论`}
          onPress={() => navigate({ kind: "comments" })} />
        <PrRow title="评审" icon="at" subtitle={pull.reviewers.length ? pull.reviewers.join("，") : "暂无待评审人员"}
          onPress={() => setSheet("reviewers")} />
        <PrRow title={`${pull.changedFiles} 个变更文件`} icon="file"
          subtitle={views.data && !views.data.unavailable ? `已查看 ${views.data.nextCursor ? "至少 " : ""}${views.count} / ${views.data.total} · ${pull.lineComments} 条行评论` : undefined}
          trailing={<LineStats additions={pull.additions} deletions={pull.deletions} />} onPress={() => navigate({ kind: "files" })} />
      </View>
      <Text style={styles.label}>描述</Text>
      {pull.body ? <>
        <View style={!expanded && styles.description}><View onLayout={(event) => setDescriptionHeight(event.nativeEvent.layout.height)}>
          <ChatMarkdown text={pull.body} openFile={() => {}} />
        </View></View>
        {descriptionHeight > 88 && <Pressable accessibilityRole="button" onPress={() => setExpanded((old) => !old)}>
          <Text style={styles.textAction}>{expanded ? "收起" : "展开"}</Text>
        </Pressable>}
      </> : <Text style={styles.meta}>暂无描述</Text>}
    </ScrollView>
    : route.kind === "file" ? <AndroidPrFileReview key={JSON.stringify([reviewIdentity, route.path])} path={route.path} pull={pull}
      files={fileSnapshot?.files ?? []} views={views} anchor={route.anchor} back={back} openUrl={openUrl} reloadOverview={reload}
      taskId={taskId} client={lineReview ? client : undefined} branch={data?.branch}
      comments={commentSnapshot?.comments} allowReply={discussions} allowComment={Boolean(discussions && commentSnapshot?.canComment)}
      updateComments={comments.updateDiscussion} refreshComments={comments.refresh} openChat={() => openChat(taskId)}
      openThread={(comment, focusReply) => navigate({ kind: "thread", comment, focusReply, backToFile: { ...route, anchor: commentAnchor(comment) } })}
      choose={(path, renamed) => navigate({ ...route, path, anchor: renamed ? route.anchor : undefined })}
      paging={{ more: Boolean(fileSnapshot?.more && (files.result?.page ?? 0) < 100),
        loading: files.result?.loading || !fileSnapshot && !files.result?.error, error: files.result?.error, loadMore: files.more, retry: files.retry }} />
    : route.kind === "check" ? <ScrollView style={styles.fill} contentContainerStyle={styles.body}>
      <Text accessibilityRole="header" style={styles.title}>{route.check.name}</Text>
      <Text style={styles.meta}>{outcomes[route.check.outcome]}</Text>
      {route.check.detail && <ChatMarkdown text={route.check.detail} openFile={() => {}} />}
      {route.check.url && <Button onPress={() => openUrl(route.check.url!)}>查看检查详情</Button>}
    </ScrollView>
    : route.kind === "comments" || route.kind === "thread" ? null
    : <PrList read={route.kind === "checks" ? checks : files}
      navigate={navigate} fileViews={views.states} />;

  return <View style={styles.fill}>
    {client && !pull && (discussion || route.kind === "file") && <View style={styles.fallbackBack}>
      <ComposerIconButton icon="back" label="返回 Pull Request" phone onPress={back} />
    </View>}
    {!showMenu && !sheet && <ErrorText error={actionError} />}
    {content}
    {client && pull && discussion && <View style={route.kind === "file" ? styles.hidden : styles.fill}>
      <AndroidPrDiscussion client={client} taskId={taskId} pull={pull} branch={data?.branch} agent={data?.reviewAgent}
        actionsEnabled={discussions} result={commentSnapshot} loading={comments.result?.loading} error={comments.result?.error}
        more={comments.more} reload={comments.refresh} visible={route.kind !== "file"} selected={discussion.kind === "thread" ? discussion.comment : undefined}
        focusReply={route.kind === "thread" && route.focusReply} onSelect={(comment, focusReply) => navigate({ kind: "thread", comment, focusReply })}
        onOpenFile={(comment) => {
          const path = comment.path;
          if (!path) return;
          Keyboard.dismiss();
          const anchor = commentAnchor(comment);
          if (discussion.kind === "thread" && discussion.backToFile?.path === path) navigate({ ...discussion.backToFile, anchor });
          else navigate({ kind: "file", path, anchor, returnTo: discussion.kind === "thread" ? { ...discussion, focusReply: false } : discussion });
        }} back={back} backToFile={discussion.kind === "thread" && Boolean(discussion.backToFile)} openChat={openChat} openUrl={openUrl}
        onUpdate={comments.updateDiscussion} />
    </View>}
    {showMenu && <AndroidChatSheet title="Pull Request 操作" close={menuClosed} done>
      <View style={styles.actions}>
        <Button kind="ghost" onPress={reload}>刷新</Button>
        {pull && <Button kind="ghost" onPress={() => { menuClosed(); openUrl(githubNumberLink(pull)); }}>在 GitHub 打开</Button>}
        {data?.branch && data.repositories.length > 0 && <Button kind="ghost" onPress={openLink}>关联 Pull Request</Button>}
        {data?.linked && <Button kind="ghost" disabled={linkBusy} onPress={() => { void setLink(null); }}>解除关联</Button>}
        <ErrorText error={actionError} />
      </View>
    </AndroidChatSheet>}
    {sheet === "link" && <AndroidChatSheet title="关联 Pull Request" cancelLabel="取消" close={() => { if (!linkBusy) setSheet(undefined); }}
      confirm={{ label: "关联", disabled: !linkInput.trim() || linkBusy, run: submitLink }}>
      <View style={styles.actions}>
        <TextInput accessibilityLabel="Pull Request 链接或编号" placeholder="Pull Request 链接或编号" placeholderTextColor="#666"
          value={linkInput} onChangeText={setLinkInput} style={styles.input} autoCapitalize="none" autoCorrect={false} autoFocus />
        {data?.defaultRepository && <Text style={styles.meta}>仅输入编号时使用 {data.defaultRepository.owner}/{data.defaultRepository.name}</Text>}
        <ErrorText error={actionError} />
      </View>
    </AndroidChatSheet>}
    {sheet === "reviewers" && <AndroidChatSheet title="评审人员" close={() => setSheet(undefined)} done>
      <View style={styles.actions}>{pull?.reviewers.length ? pull.reviewers.map((user) => <Text key={user} style={styles.rowTitle}>{user}</Text>)
        : <Text style={styles.meta}>暂无待评审人员</Text>}</View>
    </AndroidChatSheet>}
  </View>;
}

function commentAnchor(comment: WorkspacePullRequestComment): DiffAnchor | undefined {
  if (comment.kind === "line" && comment.line && Number.isSafeInteger(comment.line) && comment.line > 0) {
    return { line: comment.line, side: comment.side ?? comment.thread?.side ?? "new" };
  }
}

function shortDate(value?: string) {
  if (!value) return;
  const date = new Date(value);
  if (!Number.isNaN(date.valueOf())) return date.toLocaleDateString("zh-CN");
}

function checkSummary(checks: WorkspacePullRequestCheck[]) {
  if (!checks.length) return "暂无检查";
  const counts = { failed: 0, running: 0, passed: 0, cancelled: 0, neutral: 0 };
  for (const { outcome } of checks) counts[outcome === "skipped" ? "passed" : outcome]++;
  return (Object.keys(counts) as Array<keyof typeof counts>).filter((outcome) => counts[outcome])
    .map((outcome) => `${counts[outcome]} 项${outcomes[outcome]}`).join(" · ");
}

function CheckList({ checks, navigate }: { checks: WorkspacePullRequestCheck[]; navigate(route: PullRequestRoute): void }) {
  const [showPassed, setShowPassed] = useState(false);
  const passed = checks.filter(({ outcome }) => outcome === "passed" || outcome === "skipped");
  const groups = [
    { title: "失败", rows: checks.filter(({ outcome }) => outcome === "failed" || outcome === "cancelled") },
    { title: "进行中", rows: checks.filter(({ outcome }) => outcome === "running") },
    { title: "通过", rows: passed },
    { title: "其他", rows: checks.filter(({ outcome }) => outcome === "neutral") },
  ];
  return <>
    <Text style={styles.meta}>{checkSummary(checks)}</Text>
    {groups.filter(({ rows }) => rows.length).map(({ title, rows }) => <View key={title} style={styles.checkGroup}>
      <Text style={styles.label}>{title}</Text>
      <View style={styles.group}>
        {rows === passed && <PrRow title={`${rows.length} 项通过`} icon="check" expanded={showPassed}
          subtitle={!showPassed ? rows.map(({ name }) => name).join("，") : undefined} onPress={() => setShowPassed((open) => !open)} />}
        {(rows !== passed || showPassed) && rows.map((check) => <PrRow key={check.id} icon={check.outcome === "failed" ? "close" : "check"}
          title={check.name} subtitle={outcomes[check.outcome]} onPress={() => navigate({ kind: "check", check })} />)}
      </View>
    </View>)}
  </>;
}

function PrList({ read, navigate, fileViews }: {
  read: ReturnType<typeof usePrSection>; navigate(route: PullRequestRoute): void; fileViews: ReturnType<typeof usePrFileViews>["states"];
}) {
  const result = read.result;
  const contents = result?.snapshot;
  if (!contents) return result?.error ? <Message title="加载失败" body={result.error}><Button onPress={read.retry}>重试</Button></Message>
    : <Message title="正在加载" loading />;
  return <ScrollView style={styles.fill} contentContainerStyle={styles.body}>
    {contents.kind === "checks" && <CheckList checks={contents.checks} navigate={navigate} />}
    {contents.kind !== "checks" && <View style={styles.group}>
      {contents.kind === "files" && contents.files.map((file) => <PrRow key={file.path} icon={fileViews.get(file.path) === "viewed" ? "check" : "file"} title={file.path}
        subtitle={file.previousPath ? `${file.previousPath} → ${file.path}` : fileViews.get(file.path) === "changed" ? "查看后有新改动" : undefined}
        trailing={<LineStats additions={file.additions} deletions={file.deletions} />}
        onPress={() => navigate({ kind: "file", path: file.path, returnTo: { kind: "files" } })} />)}
    </View>}
    {contents.kind === "files" && !contents.files.length && <Text style={styles.empty}>暂无文件变更</Text>}
    <SectionFooter read={read} />
  </ScrollView>;
}

function SectionFooter({ read }: { read: ReturnType<typeof usePrSection> }) {
  const result = read.result;
  const contents = result?.snapshot;
  return <>
    {contents && "warning" in contents && contents.warning && <Text style={styles.meta}>{contents.warning}</Text>}
    <ErrorText error={result?.error} />
    {result && contents?.more && <Button disabled={result.loading || result.page >= 100} onPress={read.more}>{result.loading ? "正在加载" : "加载更多"}</Button>}
  </>;
}

function LineStats({ additions, deletions }: { additions: number; deletions: number }) {
  return <Text style={styles.meta}><Text style={styles.additions}>+{additions}</Text> <Text style={styles.deletions}>−{deletions}</Text></Text>;
}

function PrRow({ title, subtitle, icon, trailing, expanded, onPress }: {
  title: string; subtitle?: string; icon: Parameters<typeof ComposerIcon>[0]["name"]; trailing?: ReactNode; expanded?: boolean; onPress(): void;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={expanded === undefined ? undefined : { expanded }} onPress={onPress}
    style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
    <ComposerIcon name={icon} size={19} />
    <View style={styles.fill}>
      <Text numberOfLines={2} style={styles.rowTitle}>{title}</Text>
      {subtitle && <Text numberOfLines={2} style={styles.meta}>{subtitle}</Text>}
    </View>
    {trailing}
    <View style={expanded === undefined ? styles.forward : expanded ? styles.up : undefined}><ComposerIcon name="chevron" size={15} /></View>
  </Pressable>;
}

function Message({ title, body, children, loading }: { title: string; body?: string; children?: ReactNode; loading?: boolean }) {
  return <View style={styles.state}>
    <View style={styles.stateIcon}>{loading ? <ActivityIndicator color="#545454" /> : <ComposerIcon name="pullRequest" size={24} />}</View>
    <Text style={styles.stateTitle}>{title}</Text>
    {body && <Text style={[styles.meta, styles.center]}>{body}</Text>}
    {children && <View style={styles.stateAction}>{children}</View>}
  </View>;
}

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0 },
  hidden: { display: "none" },
  fallbackBack: { paddingTop: 4, paddingLeft: 12, alignItems: "flex-start" },
  body: { padding: 16, gap: 12 },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  meta: { fontSize: 12, color: "#606060" },
  badge: { borderWidth: StyleSheet.hairlineWidth, borderColor: "#85b69a", borderRadius: 12, flexDirection: "row",
    paddingHorizontal: 6, paddingVertical: 3, alignItems: "center", gap: 4 },
  merged: { borderColor: "#a781c8" },
  closed: { borderColor: "#c28288" },
  badgeText: { fontSize: 12, color: "#343434", fontWeight: "600" },
  title: { color: "#171717", fontSize: 21, fontWeight: "700", lineHeight: 26 },
  branch: { fontFamily: "monospace", color: "#5d5d5d", fontSize: 12, paddingBottom: 4 },
  group: { borderRadius: 14, backgroundColor: "#f5f5f5", overflow: "hidden" },
  checkGroup: { gap: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 13, paddingVertical: 8, minHeight: 46,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "#dedede" },
  rowTitle: { color: "#171717", fontSize: 15, fontWeight: "500" },
  forward: { transform: [{ rotate: "-90deg" }] },
  up: { transform: [{ rotate: "180deg" }] },
  pressed: { backgroundColor: "#e9e9e9" },
  additions: { color: "#14723a" },
  deletions: { color: "#a22637" },
  label: { color: "#555", fontSize: 13, fontWeight: "600", paddingTop: 4 },
  description: { maxHeight: 88, overflow: "hidden" },
  textAction: { color: "#245b9a", fontSize: 13, fontWeight: "600" },
  state: { flex: 1, padding: 18, alignItems: "center", justifyContent: "center", gap: 9 },
  stateIcon: { width: 52, height: 52, borderRadius: 26, alignItems: "center", justifyContent: "center", backgroundColor: "#f2f2f2" },
  stateTitle: { textAlign: "center", fontSize: 17, fontWeight: "600", color: "#171717" },
  stateAction: { alignSelf: "stretch", maxWidth: 420, width: "100%", marginTop: 10, overflow: "hidden", borderRadius: 12 },
  center: { textAlign: "center" },
  empty: { color: "#606060", alignSelf: "center", padding: 15 },
  actions: { padding: 12, gap: 7 },
  input: { minHeight: 44, paddingHorizontal: 12, borderRadius: 12, backgroundColor: "#f2f2f2", color: "#171717", fontSize: 15 },
});
