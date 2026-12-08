import * as Clipboard from "expo-clipboard";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Image, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { BoardClient } from "@agentboard2/client";
import type { ChatAttachment, Results, WorkspaceBranchChange, WorkspaceBranchComparison, WorkspaceChange, WorkspaceCommit, WorkspaceEntry, WorkspaceGitActions, WorkspaceLocalBranches, WorkspaceSearchHit, WorkspaceText } from "@agentboard2/protocol";
import { AndroidChatSheet } from "./AndroidChatSheet";
import { AndroidBranchPicker } from "./AndroidBranchPicker";
import { AndroidDiffReview, type DiffReviewScope } from "./AndroidDiffReview";
import { AndroidGitActions, gitSyncText } from "./AndroidGitActions";
import { AndroidPullRequest, pullRequestTitle, type PullRequestRoute } from "./AndroidPullRequest";
import { AndroidWorkspaceSource, editorText, WorkspaceMatchText } from "./AndroidWorkspaceSource";
import { ChatMarkdown } from "./ChatTranscript";
import { ComposerIcon, ComposerIconButton } from "./ComposerIcons";
import { Button, ErrorText, Field, Pending, palette } from "./ui";

export type WorkspacePanelKind = "files" | "git";
type ListPage = { kind: "files"; folder: string } | { kind: "git" };
type Page = ListPage | { kind: "history" } | { kind: "review"; scope: DiffReviewScope; files: WorkspaceBranchChange[]; path: string } |
  { kind: "preview"; path: string; parent: ListPage; staged?: boolean; hit?: WorkspaceSearchHit };
type Content = Results["chat.workspace.entries"] | Results["chat.workspace.status"] | Results["chat.workspace.diff"] | WorkspaceCommit[] | WorkspaceText | ChatAttachment;
type SearchResult = Results["chat.workspace.search"];
type FileDraft = { text: string; base: WorkspaceText; conflict?: WorkspaceText };
let searchSequence = 0;
const unmerged = ({ index, worktree }: WorkspaceChange) => /^(?:DD|AU|UD|UA|DU|AA|UU)$/u.test(index + worktree);

export function AndroidWorkspacePanel({ kind, machineKey, projectId, projectName, taskId, cwd, client, writable, documents, gitWorkflow, branchCompare,
  branchSwitch, reviewEnabled, pullRequests, pullRequestDiscussions, pullRequestFiles, pullRequestLines, close, openChat }: {
  kind: WorkspacePanelKind; machineKey: string; projectId: string; projectName: string; taskId: string; cwd: string;
  client?: BoardClient; writable: boolean; documents: boolean;
  gitWorkflow: boolean; branchCompare: boolean; branchSwitch: boolean; reviewEnabled: boolean; pullRequests: boolean; pullRequestDiscussions: boolean;
  pullRequestFiles: boolean; pullRequestLines: boolean;
  close(): void; openChat(taskId: string): void;
}) {
  const [page, setPage] = useState<Page>(() => kind === "files" ? { kind, folder: "" } : { kind });
  const [refresh, setRefresh] = useState(0);
  const [current, setCurrent] = useState<{ page: Page; refresh: number; content?: Content; error?: string }>();
  const [actionSheet, setActionSheet] = useState<"files" | "git" | "commit">();
  const [branchPicker, setBranchPicker] = useState(false);
  const [gitTab, setGitTab] = useState<"changes" | "pullRequest">("changes");
  const [prRoute, setPrRoute] = useState<PullRequestRoute>({ kind: "overview" });
  const [prMenu, setPrMenu] = useState(false);
  const [switchingBranch, setSwitchingBranch] = useState<string>();
  const [gitActions, setGitActions] = useState<{ client: BoardClient; refresh: number; data?: WorkspaceGitActions; error?: string }>();
  const [branchResult, setBranchResult] = useState<{ client: BoardClient; refresh: number; data?: WorkspaceBranchComparison | null; error?: string }>();
  const [commitDrafts, setCommitDrafts] = useState(() => new Map<string, string>());
  const [gitNotice, setGitNotice] = useState<string>();
  const [createKind, setCreateKind] = useState<WorkspaceEntry["kind"]>();
  const [name, setName] = useState("");
  const [editError, setEditError] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [search, setSearch] = useState("");
  const [searchResult, setSearchResult] = useState<{ query: string; refresh: number; client: BoardClient; result?: SearchResult; error?: string }>();
  const [fileDraft, setFileDraft] = useState<FileDraft>();
  const [editorSelection, setEditorSelection] = useState<{ start: number; end: number }>();
  const draftRef = useRef(fileDraft);
  draftRef.current = fileDraft;
  const [confirmation, setConfirmation] = useState<"discard" | "reload" | "overwrite">();
  const [fileActions, setFileActions] = useState(false);
  const [previewMode, setPreviewMode] = useState<{ page: Page; source: boolean }>();
  const changing = useRef(false);
  const clientRef = useRef(client);
  clientRef.current = client;
  const connected = Boolean(client);
  const showPr = page.kind === "git" && pullRequests && gitTab === "pullRequest";
  const prDetailTitle = showPr ? pullRequestTitle(prRoute) : undefined;
  const result = current?.page === page && current.refresh === refresh ? current : undefined;
  const content = result?.content;
  const workflowResult = gitActions && gitActions.refresh === refresh && gitActions.client === client ? gitActions : undefined;
  const workflow = workflowResult?.data;
  const activeBranchResult = branchResult?.refresh === refresh && branchResult.client === client ? branchResult : undefined;
  const branchChanges = activeBranchResult?.data;
  const document = content && "revision" in content ? content : undefined;
  const isMarkdown = Boolean(document && page.kind === "preview" && /\.(?:md|markdown)$/iu.test(page.path));
  const showSource = !isMarkdown || (previewMode?.page === page ? previewMode.source : page.kind === "preview" && Boolean(page.hit));
  const dirty = Boolean(fileDraft && fileDraft.text !== editorText(fileDraft.base.text));
  const query = page.kind === "files" ? search.trim() : "";
  const matches = searchResult?.query === query && searchResult.refresh === refresh && searchResult.client === client ? searchResult : undefined;

  useEffect(() => {
    const rpc = clientRef.current;
    if (!connected || !rpc || page.kind === "review") return;
    let live = true;
    const request = page.kind === "files" ? rpc.call("chat.workspace.entries", { taskId, folder: page.folder })
      : page.kind === "git" ? rpc.call("chat.workspace.status", { taskId })
      : page.kind === "history" ? rpc.call("chat.workspace.history", { taskId })
      : page.staged === undefined ? rpc.call(documents ? "chat.workspace.open" : "chat.file", { taskId, path: page.path })
      : rpc.call("chat.workspace.diff", { taskId, path: page.path, staged: page.staged });
    void request.then(
      (content) => { if (live) setCurrent({ page, refresh, content }); },
      (error: unknown) => { if (live) setCurrent({ page, refresh, error: error instanceof Error ? error.message : String(error) }); },
    );
    return () => { live = false; };
  }, [connected, documents, page, refresh, taskId]);

  useEffect(() => {
    if (page.kind !== "git" || !gitWorkflow || !client) return;
    let live = true;
    void client.call("chat.workspace.gitActions", { taskId }).then(
      (data) => { if (live) setGitActions({ client, refresh, data }); },
      (error: unknown) => { if (live) setGitActions({ client, refresh, error: error instanceof Error ? error.message : String(error) }); },
    );
    return () => { live = false; };
  }, [client, page.kind, gitWorkflow, refresh, taskId]);

  useEffect(() => {
    if (page.kind !== "git" || !branchCompare || !client) return;
    let live = true;
    void client.call("chat.workspace.branchCompare", { taskId }).then(
      (data) => { if (live) setBranchResult({ client, refresh, data }); },
      (error: unknown) => { if (live) setBranchResult({ client, refresh, error: error instanceof Error ? error.message : String(error) }); },
    );
    return () => { live = false; };
  }, [client, page.kind, branchCompare, refresh, taskId]);

  useEffect(() => {
    if (!client || !query) { setSearchResult(undefined); return; }
    let live = true;
    let running = false;
    const searchId = String(++searchSequence);
    const timer = setTimeout(() => {
      running = documents;
      const request = documents ? client.call("chat.workspace.search", { taskId, searchId, query })
        : client.call("project.files", { projectId, taskId, query }).then((paths) => ({ paths, files: [], truncated: false }));
      void request.then(
        (result) => { if (live) setSearchResult({ query, refresh, client, result }); },
        (error: unknown) => { if (live) setSearchResult({ query, refresh, client, error: error instanceof Error ? error.message : String(error) }); },
      ).finally(() => { running = false; });
    }, 150);
    return () => {
      live = false;
      clearTimeout(timer);
      if (running) void client.call("chat.workspace.search.cancel", { searchId }).catch(() => {});
    };
  }, [client, documents, projectId, query, refresh, taskId]);

  function leavePage() {
    setFileDraft(undefined);
    setEditError(undefined);
    if (page.kind === "preview") setPage(page.parent);
    else if (page.kind === "history" || page.kind === "review") setPage({ kind: "git" });
    else if (page.kind === "files" && page.folder) setPage({ kind: "files", folder: page.folder.split("/").slice(0, -1).join("/") });
    else close();
  }

  function back() {
    if (editing) return;
    if (showPr && prRoute.kind !== "overview") {
      if (prRoute.kind === "file") setPrRoute(prRoute.returnTo);
      else if (prRoute.kind === "thread") setPrRoute(prRoute.backToFile ?? { kind: "comments" });
      else setPrRoute({ kind: prRoute.kind === "check" ? "checks" : "overview" });
      return;
    }
    if (dirty) { Keyboard.dismiss(); setConfirmation("discard"); }
    else leavePage();
  }

  function openMatch(path: string, hit?: WorkspaceSearchHit) {
    if (page.kind !== "files") return;
    Keyboard.dismiss();
    setPage({ kind: "preview", path, parent: page, hit });
  }

  function openDocumentLink(destination: string) {
    if (page.kind !== "preview") return;
    try {
      const path = decodeURIComponent(destination.split(/[?#]/u, 1)[0]);
      if (!path || /^[a-z][a-z+.-]*:|^[/\\]/iu.test(path)) return;
      setPage({ kind: "preview", parent: page.parent, path: [...page.path.split("/").slice(0, -1), path].join("/") });
    } catch { /* Ignore invalid document links. */ }
  }

  function startEditing(file: WorkspaceText) {
    setEditError(undefined);
    const text = editorText(file.text);
    if (page.kind === "preview" && page.hit) {
      const lines = text.split("\n");
      const row = Math.min(page.hit.line - 1, lines.length - 1);
      const index = lines.slice(0, row).reduce((sum, line) => sum + line.length + 1, 0)
        + Math.min(page.hit.column, lines[row].length);
      setEditorSelection({ start: index, end: index });
    } else setEditorSelection(undefined);
    setFileDraft({ text, base: file });
  }

  const title = page.kind === "files" ? "文件" : page.kind === "git" ? "源代码管理" : page.kind === "history" ? "提交记录" : page.path.split("/").at(-1);
  const gitStatus = page.kind === "git" && content && "changes" in content ? content : undefined;
  const draftBranch = gitStatus?.branch ?? "";
  const commitMessage = commitDrafts.get(draftBranch) ?? "";
  const setCommitMessage = (value: string) => setCommitDrafts((drafts) => new Map(drafts).set(draftBranch, value));
  const hasStaged = Boolean(workflow?.stagedCount || gitStatus?.changes.some((row) => !unmerged(row) && row.index !== " " && row.index !== "?"));
  const hasUnstaged = Boolean(gitStatus?.changes.some((row) => !unmerged(row) && row.worktree !== " "));
  const conflict = Boolean(gitStatus?.changes.some(unmerged));
  const subtitle = page.kind === "files" ? page.folder || projectName : page.kind === "git" ? gitStatus?.branch || projectName
    : page.kind === "history" ? workflow?.branch || projectName
    : page.kind === "preview" ? page.staged === undefined ? page.path : page.staged ? "暂存的更改" : "更改" : "";

  async function edit(work: (rpc: BoardClient) => Promise<void>) {
    const rpc = clientRef.current;
    if (!rpc || changing.current || !writable) return;
    changing.current = true;
    setEditing(true);
    setEditError(undefined);
    try { await work(rpc); }
    catch (error) { setEditError(error instanceof Error ? error.message : String(error)); }
    finally { changing.current = false; setEditing(false); }
  }

  function save(overwrite = false) {
    if (page.kind !== "preview" || !fileDraft || !dirty) return;
    const submitted = fileDraft;
    const revision = (overwrite ? submitted.conflict ?? submitted.base : submitted.base).revision;
    void edit(async (rpc) => {
      const result = await rpc.call("chat.workspace.save", { taskId, path: page.path, revision, text: submitted.text });
      if (result.outcome === "conflict") {
        setFileDraft((draft) => draft && { ...draft, conflict: result.file });
        return;
      }
      setCurrent({ page, refresh, content: result.file });
      setFileDraft((draft) => draft && draft.text !== submitted.text ? { text: draft.text, base: result.file } : undefined);
      if (submitted.text === draftRef.current?.text) Keyboard.dismiss();
    });
  }

  function confirmFileAction() {
    const action = confirmation;
    setConfirmation(undefined);
    if (action === "discard") leavePage();
    else if (action === "reload" && fileDraft?.conflict && page.kind === "preview") {
      void edit(async (rpc) => {
        const base = await rpc.call("chat.workspace.open", { taskId, path: page.path });
        if (base.kind !== "text") throw new Error("文件已变更为非文本内容");
        setFileDraft({ text: editorText(base.text), base });
        setCurrent({ page, refresh, content: base });
      });
    } else if (action === "overwrite") save(true);
  }

  function stage(staged: boolean, path?: string) {
    if (page.kind !== "git") return;
    setActionSheet(undefined);
    void edit(async (rpc) => {
      try { await rpc.call("chat.workspace.stage", { taskId, action: staged ? "stage" : "unstage", path }); }
      finally { setRefresh((value) => value + 1); }
    });
  }

  function openBranchPicker() {
    if (page.kind !== "git" || !connected || editing || !writable || !branchSwitch) return;
    Keyboard.dismiss();
    setActionSheet(undefined);
    setEditError(undefined);
    setBranchPicker(true);
  }

  function switchBranch(target: WorkspaceLocalBranches["branches"][number], current: WorkspaceLocalBranches["current"]) {
    if (page.kind !== "git" || !connected || changing.current || !writable) return;
    Keyboard.dismiss();
    setBranchPicker(false);
    setGitNotice(undefined);
    setSwitchingBranch(target.name);
    void edit(async (rpc) => {
      try {
        const result = await rpc.call("chat.workspace.switchBranch", { taskId, branch: target.name, targetHead: target.head, current });
        setGitNotice(result.warning);
      } finally {
        setSwitchingBranch(undefined);
        setRefresh((value) => value + 1);
      }
    });
  }

  async function pushRevision(rpc: BoardClient, state: WorkspaceGitActions) {
    if (!state.branch || !state.head || !state.destination) return;
    const pushed = await rpc.call("chat.workspace.push", { taskId, branch: state.branch, head: state.head, destination: state.destination.token });
    if (!pushed.tracking) setGitNotice("分支已推送，请在电脑上设置上游分支");
  }

  function push() {
    if (!workflow?.destination) return;
    setActionSheet(undefined);
    setGitNotice(undefined);
    Keyboard.dismiss();
    void edit(async (rpc) => {
      try { await pushRevision(rpc, workflow); }
      finally { setRefresh((value) => value + 1); }
    });
  }

  function commit(pushAfter = false) {
    if (!workflow?.branch || !workflow.stagedTree || !commitMessage.trim()) return;
    const { branch, head, stagedTree, destination } = workflow;
    setActionSheet(undefined);
    setGitNotice(undefined);
    Keyboard.dismiss();
    void edit(async (rpc) => {
      try {
        const created = await rpc.call("chat.workspace.commit", { taskId, branch, head, tree: stagedTree, message: commitMessage });
        setCommitMessage("");
        if (pushAfter && destination) {
          try { await pushRevision(rpc, { ...workflow, head: created.id }); }
          catch (error) { throw new Error(`提交已保存。${error instanceof Error ? error.message : String(error)}`); }
        }
      } finally { setRefresh((value) => value + 1); }
    });
  }

  function create() {
    if (page.kind !== "files" || !createKind) return;
    void edit(async (rpc) => {
      const entry = await rpc.call("chat.workspace.createEntry", { taskId, folder: page.folder, name, kind: createKind });
      setCreateKind(undefined);
      setSearch("");
      setPage(entry.kind === "directory" ? { kind: "files", folder: entry.path } : { kind: "preview", path: entry.path, parent: page });
    });
  }

  function changeRows(changes: WorkspaceChange[], staged: boolean) {
    if (page.kind !== "git") return null;
    const visible = changes.filter((row) => !unmerged(row) && (staged ? row.index !== " " && row.index !== "?" : row.worktree !== " "));
    if (!visible.length) return null;
    const files = visible.map((row) => ({ path: row.path, status: staged ? row.index : row.worktree,
      previousPath: staged ? row.previousPath : undefined }));
    return <View style={styles.section}>
      <View style={styles.sectionHeading}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>{staged ? "暂存的更改" : "更改"} {visible.length}</Text>
        {gitWorkflow && writable && <Pressable accessibilityRole="button" disabled={!connected || editing}
          onPress={() => stage(!staged)} style={styles.stageSectionAction}>
          <Text style={styles.stageSectionLabel}>{staged ? "全部取消暂存" : "全部暂存"}</Text>
        </Pressable>}
      </View>
      <View style={!gitWorkflow && styles.group}>{visible.map((row) => {
        const title = row.path.split("/").at(-1) ?? row.path;
        return <View key={row.path} style={styles.changeRow}>
          <WorkspaceRow title={title} flat subtitle={row.previousPath ? `${row.previousPath} → ${row.path}` : row.path.includes("/") ? row.path : undefined}
            statusLeading={gitWorkflow}
            status={staged ? row.index : row.worktree} onPress={() => setPage({ kind: "review", path: row.path, files,
              scope: staged ? { kind: "staged", tree: workflow?.stagedTree } : { kind: "unstaged" } })} />
          {writable && <ComposerIconButton icon={staged ? "minus" : "plus"} phone disabled={!connected || editing}
            label={`${staged ? "取消暂存" : "暂存"} ${title}`} onPress={() => stage(!staged, row.path)} />}
        </View>;
      })}</View>
    </View>;
  }

  return <Modal animationType="slide" statusBarTranslucent navigationBarTranslucent
    onRequestClose={() => { if (Keyboard.isVisible()) Keyboard.dismiss(); else back(); }}>
    <SafeAreaView style={styles.screen}>
      {page.kind === "review" ? <AndroidDiffReview client={client} taskId={taskId} documents={documents} writable={writable}
        reviewKey={`agentboard2:diff-viewed:${JSON.stringify([machineKey, projectId, cwd])}`}
        scope={page.scope} initialFiles={page.files} initialPath={page.path} onBack={back}
        reviewEnabled={reviewEnabled} onOpenChat={openChat}
        onChange={() => setRefresh((value) => value + 1)} /> : <KeyboardAvoidingView style={styles.layout} behavior="padding">
        {!(client && showPr && (prRoute.kind === "comments" || prRoute.kind === "thread" || prRoute.kind === "file")) && <View style={[styles.header, page.kind === "files" && styles.filesHeader, page.kind === "preview" && styles.previewHeader]}>
          <ComposerIconButton icon="back" label="返回" phone onPress={back} />
          <View pointerEvents="none" style={[styles.heading, page.kind === "preview" && styles.previewHeading]}>
            <Text accessibilityRole="header" numberOfLines={1} style={styles.title}>{prDetailTitle ?? title}</Text>
            <Text numberOfLines={1} style={styles.subtitle}>{subtitle}</Text>
          </View>
          {page.kind === "preview" && page.staged === undefined && documents ? <View style={styles.fileHeaderActions}>
            {fileDraft ? <ComposerIconButton icon="save" label="保存文件" phone
              disabled={!connected || editing || !dirty || Boolean(fileDraft.conflict)} onPress={() => save()} />
              : document && writable && <ComposerIconButton icon="pencil" label="编辑文件" phone disabled={!connected}
                onPress={() => startEditing(document)} />}
            <ComposerIconButton icon="more" label="更多文件操作" phone onPress={() => { Keyboard.dismiss(); setFileActions(true); }} />
          </View> : page.kind === "files" && writable
            ? <ComposerIconButton icon="plus" label="添加" phone disabled={!connected || editing}
              onPress={() => { Keyboard.dismiss(); setActionSheet("files"); }} />
            : showPr ? <ComposerIconButton icon="more" label="更多 Pull Request 操作" phone disabled={!connected} onPress={() => setPrMenu(true)} />
            : page.kind === "git" && writable
              ? <ComposerIconButton icon="more" label="更多源代码管理操作" phone disabled={!connected || editing} onPress={() => setActionSheet("git")} />
              : <ComposerIconButton icon="refresh" label="刷新工作区" phone disabled={!connected} onPress={() => setRefresh((value) => value + 1)} />}
        </View>}
        {page.kind === "git" && pullRequests && !prDetailTitle && <View style={styles.gitTabs}>
          {(["changes", "pullRequest"] as const).map((tab) => <Pressable key={tab} accessibilityRole="tab"
            accessibilityState={{ selected: gitTab === tab }} disabled={editing} style={[styles.gitTab, gitTab === tab && styles.gitTabActive]}
            onPress={() => { Keyboard.dismiss(); setPrRoute({ kind: "overview" }); setGitTab(tab); }}>
            <Text style={[styles.gitTabText, gitTab === tab && styles.gitTabTextActive]}>{tab === "changes" ? "改动" : "Pull Request"}</Text>
          </Pressable>)}
        </View>}
        {showPr ? <AndroidPullRequest client={client} taskId={taskId} route={prRoute} navigate={setPrRoute}
          showMenu={prMenu} menuClosed={() => setPrMenu(false)} refresh={refresh} discussions={pullRequestDiscussions} fileReview={pullRequestFiles}
          lineReview={pullRequestLines} back={back} openChat={openChat} /> : <>
        {isMarkdown && !fileDraft && <View style={styles.previewTabs}>
          {[{ source: false, label: "预览" }, { source: true, label: "源码" }].map(({ source, label }) => (
            <Pressable key={label} accessibilityRole="tab" accessibilityState={{ selected: source === showSource }}
              style={[styles.previewTab, source === showSource && styles.activePreviewTab]}
              onPress={() => setPreviewMode({ page, source })}>
              <Text style={styles.previewTabTitle}>{label}</Text>
            </Pressable>
          ))}
        </View>}
        {page.kind === "preview" && fileDraft ? <View style={styles.editorPane}>
          <ErrorText error={editError || (!connected ? "机器离线，重新连接后可以保存" : undefined)} />
          {fileDraft.conflict && <View style={styles.conflict}>
            <Text style={styles.conflictLabel}>文件已在电脑上更改</Text>
            <Button disabled={!connected || editing} onPress={() => setConfirmation("reload")}>重新加载</Button>
            <Button disabled={!connected || editing} kind="dark" onPress={() => setConfirmation("overwrite")}>覆盖</Button>
          </View>}
          <TextInput multiline accessibilityLabel={`${title} 编辑器`} value={fileDraft.text} textAlignVertical="top"
            autoCorrect={false} autoCapitalize="none" spellCheck={false} style={styles.editorInput}
            selection={editorSelection} onSelectionChange={() => setEditorSelection(undefined)}
            onChangeText={(text) => setFileDraft((draft) => draft && { ...draft, text })} />
        </View> : page.kind === "preview" && document ? showSource
          ? <AndroidWorkspaceSource key={page.path} path={page.path} text={document.text} hit={page.hit} />
          : <ScrollView style={styles.layout} contentContainerStyle={styles.body}>
            <ChatMarkdown text={document.text} openFile={openDocumentLink} />
          </ScrollView>
          : <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={page.kind === "files" ? styles.filesBody : styles.body}>
          {!connected ? <Text style={styles.empty}>机器离线</Text>
            : query ? !matches ? <Pending /> : <ErrorText error={matches.error} />
            : !result ? <Pending /> : <ErrorText error={result.error} />}
          {!createKind && <ErrorText error={editError} />}
          {page.kind === "files" && query && connected && matches?.result && <>
            {!matches.result.paths.length && !matches.result.files.length && <Text style={styles.empty}>没有匹配的文件</Text>}
            {matches.result.paths.map((path) => <WorkspaceRow key={path} title={path.split("/").at(-1) ?? path} plain
              subtitle={path.includes("/") ? path.split("/").slice(0, -1).join("/") : undefined} onPress={() => openMatch(path)} />)}
            {matches.result.files.length > 0 && <Text accessibilityRole="header" style={styles.searchSection}>文件内容</Text>}
            {matches.result.files.map(({ path, hits }) => {
              const name = path.split("/").at(-1) ?? path;
              return <View key={path}>
                <WorkspaceRow title={name} plain subtitle={path.includes("/") ? path.split("/").slice(0, -1).join("/") : undefined}
                  onPress={() => openMatch(path, hits[0])} />
                {hits.map((hit) => <Pressable key={hit.line} accessibilityRole="button" accessibilityLabel={`打开 ${name} 第 ${hit.line} 行`}
                  style={({ pressed }) => [styles.hitRow, pressed && styles.pressed]} onPress={() => openMatch(path, hit)}>
                  <Text style={[styles.hitText, styles.hitNumber]}>{hit.line}</Text>
                  <Text numberOfLines={1} style={[styles.hitText, styles.hitSnippet]}><WorkspaceMatchText hit={hit} /></Text>
                </Pressable>)}
              </View>;
            })}
            {matches.result.truncated && <Text style={styles.empty}>结果过多，请缩小搜索词范围</Text>}
          </>}
          {page.kind === "files" && !query && content && !Array.isArray(content) && "entries" in content && <>
            {!content.entries.length && <Text style={styles.empty}>这个目录是空的</Text>}
            {content.entries.map(({ name, path, kind }) => <WorkspaceRow key={path} title={name} plain
              folder={kind === "directory"} onPress={() => setPage(kind === "directory" ? { kind: "files", folder: path }
                : { kind: "preview", path, parent: page })} />)}
            {content.truncated && <Text style={styles.subtitle}>仅显示前 300 项</Text>}
          </>}
          {page.kind === "git" && content && "changes" in content && <>
            <View style={styles.branch}>
              {branchSwitch && writable ? <Pressable accessibilityRole="button" accessibilityLabel={`从 ${content.branch} 切换分支`}
                disabled={!connected || editing} style={({ pressed }) => [styles.branchButton, pressed && styles.pressed]} onPress={openBranchPicker}>
                <ComposerIcon name="branch" size={18} />
                <Text style={[styles.rowTitle, styles.branchName]} numberOfLines={1}>{content.branch}</Text>
                <ComposerIcon name="chevron" size={14} />
              </Pressable> : <View style={styles.branchButton}><ComposerIcon name="branch" size={18} />
                <Text style={[styles.rowTitle, styles.branchName]} numberOfLines={1}>{content.branch}</Text></View>}
              {gitSyncText(workflow) && <Text style={[styles.sync, styles.branchStatus]}>{gitSyncText(workflow)}</Text>}
            </View>
            {switchingBranch && <Text accessibilityLiveRegion="polite" style={styles.sync}>正在切换到 {switchingBranch}</Text>}
            {gitWorkflow && <>
              <WorkspaceRow title="提交记录" plain icon="commit" disabled={editing} onPress={() => { Keyboard.dismiss(); setPage({ kind: "history" }); }} />
              <ErrorText error={workflowResult?.error} />
              {workflow?.remoteIssue && <Text style={styles.sync}>{workflow.remoteIssue}</Text>}
              {gitNotice && <Text style={styles.sync}>{gitNotice}</Text>}
            </>}
            {content.changes.some(unmerged) && <View style={styles.section}>
              <Text accessibilityRole="header" style={styles.sectionTitle}>合并冲突</Text>
              <View style={styles.group}>{content.changes.filter(unmerged).map(({ path }) => <WorkspaceRow key={path} title={path}
                status="U" onPress={() => setPage({ kind: "preview", path, parent: page, staged: false })} />)}</View>
            </View>}
            {changeRows(content.changes, true)}
            {changeRows(content.changes, false)}
            {branchChanges && branchChanges.total > 0 && <View style={styles.branchChanges}>
              <View style={styles.sectionHeading}>
                <Text accessibilityRole="header" style={styles.branchTitle}>本分支改动 {branchChanges.total}</Text>
                <Text style={styles.sectionMeta}>对比 {branchChanges.base.replace(/^origin\//u, "")}</Text>
              </View>
              {branchChanges.files.map(({ path, previousPath, status, added, removed }) => {
                const parts = path.split("/");
                const name = parts.pop() ?? path;
                return <WorkspaceRow key={path} title={name} statusLeading status={status}
                  subtitle={previousPath ? `${previousPath} → ${path}` : parts.join("/") || undefined}
                  trailing={<View style={styles.diffCounts}>
                    {added ? <Text style={styles.addedCount}>+{added}</Text> : null}
                    {removed ? <Text style={styles.removedCount}>−{removed}</Text> : null}
                  </View>}
                  onPress={() => setPage({ kind: "review", path, files: branchChanges.files, scope: { kind: "branch",
                    comparison: { mergeBase: branchChanges.mergeBase, head: branchChanges.head } } })} />;
              })}
              {branchChanges.total > branchChanges.files.length && <Text style={styles.subtitle}>仅显示前 300 个分支文件</Text>}
            </View>}
            {branchCompare && !activeBranchResult && <Pending />}
            <ErrorText error={activeBranchResult?.error} />
            {!content.changes.length && !branchChanges?.total && (!branchCompare || activeBranchResult?.data !== undefined) &&
              <Text style={styles.empty}>工作区没有更改</Text>}
            {content.truncated && <Text style={styles.subtitle}>仅显示前 300 个文件</Text>}
          </>}
          {page.kind === "history" && Array.isArray(content) && <>
            {!content.length && <Text style={styles.empty}>暂无提交</Text>}
            {content.map((commit) => <View key={commit.id} style={styles.commitRow}>
              <ComposerIcon name="commit" size={18} />
              <View style={styles.rowText}>
                <Text style={styles.rowTitle}>{commit.subject}</Text>
                <Text style={styles.subtitle}>{commit.author} · {commit.id.slice(0, 8)} · {commit.date.slice(0, 10)}</Text>
              </View>
            </View>)}
          </>}
          {page.kind === "preview" && content && "kind" in content && content.kind === "image" &&
            <Image style={styles.image} resizeMode="contain" accessibilityLabel={content.name}
              source={{ uri: `data:${content.mimeType};base64,${content.data}` }} />}
          {page.kind === "preview" && content && "text" in content && <>
            <ScrollView horizontal><Text selectable style={styles.code}>{"kind" in content ? content.text : content.text ?
              content.text.split("\n").map((line, lineNumber, lines) => <Text key={lineNumber}
                style={line.startsWith("+") && !line.startsWith("+++") ? styles.inserted : line.startsWith("-") && !line.startsWith("---") ? styles.removed : undefined}>
                {line}{lineNumber < lines.length - 1 && "\n"}
              </Text>) : "此文件没有可显示的文本差异"}</Text></ScrollView>
            {"truncated" in content && content.truncated && <Text style={styles.subtitle}>差异已截断</Text>}
          </>}
        </ScrollView>}
        {page.kind === "files" && connected && <View style={styles.searchFooter}>
          <View style={styles.searchBar}>
            <ComposerIcon name="search" size={20} color="#646464" />
            <TextInput accessibilityLabel="搜索文件" placeholder="搜索文件" placeholderTextColor="#646464" value={search}
              onChangeText={setSearch} onSubmitEditing={Keyboard.dismiss} autoCapitalize="none" autoCorrect={false}
              maxLength={180} returnKeyType="search" style={styles.searchInput} />
          </View>
          {search.length > 0 && <Pressable accessibilityRole="button" accessibilityLabel="清除搜索" style={styles.clearSearch}
            onPress={() => { setSearch(""); Keyboard.dismiss(); }}><ComposerIcon name="close" size={19} color="#171717" /></Pressable>}
        </View>}
        {writable && gitStatus && gitWorkflow && <AndroidGitActions state={workflow} hasStaged={hasStaged} hasUnstaged={hasUnstaged}
          conflict={conflict} pending={!connected || editing || (hasStaged && !workflowResult)} message={commitMessage} onChange={setCommitMessage}
          onStageAll={() => stage(true)} onCommit={() => commit()} onPush={push}
          onMore={() => { Keyboard.dismiss(); setActionSheet("commit"); }} />}
        {writable && gitStatus && !gitWorkflow && (hasUnstaged || hasStaged) && <View style={styles.bottom}>
          <Pressable accessibilityRole="button" disabled={!connected || editing} style={styles.primary} onPress={() => stage(Boolean(hasUnstaged))}>
            <Text style={styles.primaryLabel}>{hasUnstaged ? "全部暂存" : "全部取消暂存"}</Text>
          </Pressable>
        </View>}
        </>}
      </KeyboardAvoidingView>}
      {actionSheet && <AndroidChatSheet title={actionSheet === "files" ? "添加到工作区" : actionSheet === "commit" ? "提交方式" : "源代码管理"}
        close={() => setActionSheet(undefined)}>
        <View style={styles.sheetActions}>
          {actionSheet === "files" ? <>
            {(["file", "directory"] as const).map((kind) => <Button key={kind} kind="ghost" onPress={() => {
              setActionSheet(undefined); setName(""); setEditError(undefined); setCreateKind(kind);
            }}>{kind === "file" ? "新建文件" : "新建文件夹"}</Button>)}
          </> : actionSheet === "commit" ? <>
            {workflow?.destination && <Text style={styles.sync}>推送目标 {workflow.destination.remote}/{workflow.destination.branch}</Text>}
            <Button kind="ghost" onPress={() => commit()}>提交</Button>
            <Button kind="ghost" onPress={() => commit(true)}>提交并推送</Button>
          </> : <>
            {branchSwitch && <Button kind="ghost" disabled={!connected || editing} onPress={openBranchPicker}>切换分支</Button>}
            {hasUnstaged && <Button kind="ghost" onPress={() => stage(true)}>全部暂存</Button>}
            {hasStaged && <Button kind="ghost" onPress={() => stage(false)}>全部取消暂存</Button>}
            {workflow?.destination && !workflow.behind && (!workflow.destination.tracking || workflow.ahead > 0) &&
              <Button kind="ghost" onPress={push}>{workflow.destination.tracking ? "推送" : "发布分支"}</Button>}
            <Button kind="ghost" onPress={() => { setActionSheet(undefined); setRefresh((value) => value + 1); }}>刷新工作区</Button>
          </>}
        </View>
      </AndroidChatSheet>}
      {branchPicker && <AndroidBranchPicker client={client} taskId={taskId} close={() => setBranchPicker(false)} choose={switchBranch} />}
      {createKind && <AndroidChatSheet title={createKind === "file" ? "新建文件" : "新建文件夹"}
        close={() => { if (!editing) setCreateKind(undefined); }}>
        <View style={[styles.sheetActions, { gap: 12 }]}>
          <Field label="名称" value={name} onChange={setName} />
          <ErrorText error={editError} />
          <Button kind="primary" disabled={!name.trim() || editing} onPress={create}>创建</Button>
        </View>
      </AndroidChatSheet>}
      {fileActions && page.kind === "preview" && <AndroidChatSheet title="文件操作" close={() => setFileActions(false)}>
        <View style={styles.sheetActions}>
          {(fileDraft || document) && <Button kind="ghost" onPress={() => {
            void Clipboard.setStringAsync(fileDraft?.text ?? document?.text ?? ""); setFileActions(false);
          }}>复制文件内容</Button>}
          <Button kind="ghost" onPress={() => { void Clipboard.setStringAsync(page.path); setFileActions(false); }}>复制路径</Button>
        </View>
      </AndroidChatSheet>}
      {confirmation && <AndroidChatSheet title={confirmation === "discard" ? "放弃修改？" : confirmation === "reload" ? "放弃草稿并重新加载？" : "覆盖电脑上的更改？"}
        close={() => setConfirmation(undefined)}>
        <View style={styles.sheetActions}>
          <Button kind="dark" onPress={confirmFileAction}>{confirmation === "overwrite" ? "确认覆盖" : "放弃修改"}</Button>
          <Button kind="ghost" onPress={() => setConfirmation(undefined)}>继续编辑</Button>
        </View>
      </AndroidChatSheet>}
    </SafeAreaView>
  </Modal>;
}

function WorkspaceRow({ title, subtitle, folder, status, flat, plain, icon, disabled, statusLeading, trailing, onPress }: {
  title: string; subtitle?: string; folder?: boolean; status?: ReactNode; trailing?: ReactNode; flat?: boolean; plain?: boolean;
  icon?: "commit"; disabled?: boolean; statusLeading?: boolean; onPress(): void;
}) {
  return <Pressable accessibilityRole="button" onPress={onPress} disabled={disabled}
    style={({ pressed }) => [styles.row, flat && styles.flat, plain && styles.plain, pressed && styles.pressed]}>
    {statusLeading ? <Text style={[styles.status, styles.leadingStatus, status === "A" && styles.inserted, status === "D" && styles.removed]}>
      {status === "?" ? "U" : status}
    </Text> : <ComposerIcon name={icon ?? (folder ? "folder" : "file")} size={19} />}
    <View style={styles.rowText}>
      <Text numberOfLines={1} style={styles.rowTitle}>{title}</Text>
      {subtitle && <Text numberOfLines={1} style={styles.subtitle}>{subtitle}</Text>}
    </View>
    {status && !statusLeading && <Text style={styles.status}>{status}</Text>}
    {trailing}
    {!statusLeading && <View style={styles.forward}><ComposerIcon name="chevron" size={15} /></View>}
  </Pressable>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: palette.paper },
  layout: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", height: 52, gap: 10, paddingHorizontal: 12 },
  filesHeader: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "#e4e4e4" },
  previewHeader: { justifyContent: "space-between" },
  heading: { flex: 1, alignItems: "center", minWidth: 0 },
  previewHeading: { position: "absolute", left: 91, right: 91, top: 0, bottom: 0, justifyContent: "center" },
  fileHeaderActions: { flexDirection: "row", gap: 5 },
  previewTabs: { flexDirection: "row", gap: 2, padding: 3, marginHorizontal: 16, marginVertical: 6, borderRadius: 18, backgroundColor: "#eee" },
  previewTab: { minHeight: 31, flex: 1, alignItems: "center", justifyContent: "center", borderRadius: 15 },
  activePreviewTab: { backgroundColor: "#fff" },
  gitTabs: { flexDirection: "row", marginHorizontal: 16, marginVertical: 8, padding: 3, borderRadius: 14, backgroundColor: "#f6f6f6" },
  gitTab: { flex: 1, minHeight: 35, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  gitTabActive: { backgroundColor: "#eee" },
  gitTabText: { fontSize: 14, color: "#555", fontWeight: "600" },
  gitTabTextActive: { color: "#171717" },
  previewTabTitle: { color: "#171717", fontSize: 13, fontWeight: "600" },
  title: { color: "#171717", fontSize: 17, fontWeight: "600" },
  subtitle: { color: "#575757", fontSize: 12 },
  body: { padding: 16, gap: 14 },
  filesBody: { paddingVertical: 8 },
  searchSection: { marginTop: 7, marginHorizontal: 16, paddingVertical: 7, fontWeight: "600", color: "#555", fontSize: 12 },
  hitRow: { minHeight: 41, alignItems: "center", flexDirection: "row", paddingLeft: 51, paddingRight: 15, gap: 8 },
  hitText: { fontFamily: "monospace", color: "#575757", fontSize: 12 },
  hitNumber: { minWidth: 22 },
  hitSnippet: { flex: 1 },
  editorPane: { flex: 1, paddingHorizontal: 14, paddingTop: 5 },
  editorInput: { flex: 1, color: "#202020", fontFamily: "monospace", lineHeight: 20, fontSize: 13, paddingHorizontal: 0, paddingTop: 8 },
  conflict: { flexDirection: "row", alignItems: "center", gap: 6, padding: 7, borderRadius: 12, backgroundColor: "#fff4da" },
  conflictLabel: { flex: 1, minWidth: 0, color: "#854e10", fontSize: 13 },
  section: { gap: 7 },
  sectionHeading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sectionTitle: { fontSize: 13, fontWeight: "600", color: "#555", marginLeft: 11 },
  stageSectionAction: { paddingVertical: 8, paddingHorizontal: 5 },
  stageSectionLabel: { color: "#171717", fontSize: 13, fontWeight: "600" },
  group: { borderRadius: 16, overflow: "hidden", backgroundColor: "#f4f4f4" },
  row: { flexDirection: "row", gap: 10, alignItems: "center", paddingHorizontal: 13, paddingVertical: 8, minHeight: 46,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "#e4e4e4" },
  rowText: { flex: 1, gap: 2 },
  flat: { flex: 1, borderBottomWidth: 0, paddingRight: 6 },
  plain: { minHeight: 48, borderBottomWidth: 0, paddingHorizontal: 19, gap: 14 },
  changeRow: { flexDirection: "row", alignItems: "center", paddingRight: 6,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "#e4e4e4" },
  rowTitle: { color: "#171717", fontSize: 16 },
  pressed: { backgroundColor: "#e9e9e9" },
  forward: { transform: [{ rotate: "-90deg" }] },
  branch: { flexDirection: "row", alignItems: "center", gap: 8 },
  branchButton: { flexDirection: "row", alignItems: "center", flexShrink: 1, minWidth: 0, gap: 7, minHeight: 32, borderRadius: 8 },
  branchName: { flexShrink: 1 },
  sync: { fontSize: 12, color: "#585858", marginLeft: 3 },
  branchStatus: { marginLeft: "auto", flexShrink: 1, textAlign: "right" },
  branchChanges: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: "#dedede", paddingTop: 13, gap: 6 },
  branchTitle: { fontSize: 13, fontWeight: "600", color: "#555" },
  sectionMeta: { fontSize: 13, color: "#555", flexShrink: 1 },
  diffCounts: { flexDirection: "row", gap: 8 },
  addedCount: { color: "#14703c", fontSize: 12 },
  removedCount: { color: "#a02633", fontSize: 12 },
  commitRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "#e7e7e7" },
  status: { color: palette.secondary, fontWeight: "700", fontSize: 12 },
  leadingStatus: { width: 20, textAlign: "center", fontFamily: "monospace", fontSize: 13 },
  empty: { color: "#575757", textAlign: "center", paddingTop: 12 },
  image: { width: "100%", minHeight: 280 },
  bottom: { alignItems: "flex-end", padding: 16 },
  searchFooter: { flexDirection: "row", gap: 8, marginHorizontal: 12, marginTop: 6 },
  searchBar: { minHeight: 44, flex: 1, borderRadius: 24, paddingHorizontal: 13,
    flexDirection: "row", alignItems: "center", gap: 8, borderColor: "#dedede", borderWidth: StyleSheet.hairlineWidth, backgroundColor: "#f4f4f4" },
  clearSearch: { minHeight: 44, width: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: "#f4f4f4",
    borderColor: "#dedede", borderWidth: StyleSheet.hairlineWidth },
  searchInput: { flex: 1, paddingVertical: 8, fontSize: 16, color: "#171717" },
  primary: { borderRadius: 22, minHeight: 42, paddingHorizontal: 18, justifyContent: "center", backgroundColor: "#171717" },
  primaryLabel: { color: "#fff", fontSize: 15, fontWeight: "600" },
  sheetActions: { paddingHorizontal: 16, paddingBottom: 12 },
  inserted: { color: "#14703c", backgroundColor: "#e9f6ec" },
  removed: { color: "#9b2833", backgroundColor: "#faeded" },
  code: { fontFamily: Platform.OS === "android" ? "monospace" : "Consolas", color: "#171717", fontSize: 13, lineHeight: 19 },
});
