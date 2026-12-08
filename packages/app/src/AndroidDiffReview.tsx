import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Clipboard from "expo-clipboard";
import { CryptoDigestAlgorithm, digestStringAsync, randomUUID } from "expo-crypto";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { ActivityIndicator, Animated, FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions, type FlatListProps } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import { formatWorkspaceReviewNotes, type WorkspaceBranchChange, type WorkspaceBranchComparison, type WorkspaceReview, type WorkspaceReviewNote } from "@agentboard2/protocol";
import { AndroidChatSheet } from "./AndroidChatSheet";
import { diffSyntaxKey, highlightAndroidDiff } from "./androidCodeSyntax";
import { AndroidSyntaxText } from "./AndroidSyntaxText";
import { commentLabel, NoteEditor, ReviewNoteRow, SendReviewNotes, type NoteAnchor, type NoteRange, type NoteTarget } from "./AndroidReviewNotes";
import { codeColumns } from "./AndroidWorkspaceSource";
import { ComposerIcon, ComposerIconButton } from "./ComposerIcons";
import { Button, ErrorText } from "./ui";
import { diffAnchorIndex, parseWorkspaceDiff, type DiffAnchor, type DiffLine } from "./workspaceDiff";

export type DiffReviewScope =
  | { kind: "branch"; comparison: Pick<WorkspaceBranchComparison, "head" | "mergeBase"> }
  | { kind: "staged"; tree?: string }
  | { kind: "unstaged" };

type DiffResult = { text: string; truncated: boolean; binary?: boolean };
type Viewed = Record<string, string>;
type File = WorkspaceBranchChange;
const emptyPatch = parseWorkspaceDiff("");
const scopeLabels = { branch: "本分支改动", staged: "暂存的更改", unstaged: "更改" };

function fileKey(file: File, scope: DiffReviewScope) {
  return JSON.stringify([scope.kind, file.path, file.previousPath ?? ""]);
}

async function readDiff(client: BoardClient, taskId: string, scope: DiffReviewScope, file: File, documents: boolean): Promise<DiffResult> {
  const args = { taskId, path: file.path, previousPath: file.previousPath };
  if (scope.kind === "branch") return client.call("chat.workspace.branchDiff", { ...args, ...scope.comparison });
  if (file.status !== "?") return client.call("chat.workspace.diff", { ...args, staged: scope.kind === "staged" });
  const source = await client.call(documents ? "chat.workspace.open" : "chat.file", { taskId, path: file.path });
  return source.kind === "text" ? { text: source.text, truncated: "truncated" in source && source.truncated === true }
    : { text: "", truncated: false, binary: true };
}

export function AndroidDiffReview({ client, taskId, reviewKey, scope, initialFiles, initialPath, writable, documents, reviewEnabled, onBack, onChange, onOpenChat }: {
  client?: BoardClient; taskId: string; reviewKey: string; scope: DiffReviewScope; initialFiles: File[]; initialPath: string;
  writable: boolean; documents: boolean; reviewEnabled: boolean; onBack(): void; onChange(): void; onOpenChat(taskId: string): void;
}) {
  const [files, setFiles] = useState(initialFiles);
  const [index, setIndex] = useState(() => Math.max(0, files.findIndex(({ path }) => path === initialPath)));
  const [sheet, setSheet] = useState<"files" | "actions" | "complete" | "note" | "sendNotes" | "clearNotes">();
  const [result, setResult] = useState<{ client: BoardClient; file: File; attempt: number; diff?: DiffResult; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  const [actionError, setActionError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [viewed, setViewed] = useState<Viewed>({});
  const [ready, setReady] = useState(false);
  const [review, setReview] = useState<WorkspaceReview>();
  const [reviewError, setReviewError] = useState<string>();
  const [selection, setSelection] = useState<NoteRange>();
  const [fingerprint, setFingerprint] = useState<{ diff: DiffResult; value: string }>();
  const [editor, setEditor] = useState<{ id: string; anchor: NoteAnchor; existing?: WorkspaceReviewNote; excerpt: DiffLine[] }>();
  const [sendOnly, setSendOnly] = useState<string[]>();
  const [sentTo, setSentTo] = useState<string>();
  const reviewGeneration = useRef(0);
  const pending = useRef(false);
  const mounted = useRef(false);
  const saved = useRef<Viewed>({});
  const file = files[index];
  const revision = scope.kind === "branch" ? scope.comparison.mergeBase + "/" + scope.comparison.head
    : scope.kind === "staged" ? scope.tree ?? "session" : undefined;
  const persistent = revision !== undefined && revision !== "session";
  const resultForFile = result?.file === file && result?.client === client && result?.attempt === attempt ? result : undefined;
  const diff = resultForFile?.diff;
  const patch = useMemo(() => diff ? parseWorkspaceDiff(diff.text, file.status === "?") : emptyPatch, [diff, file]);
  const parts = file?.path.split("/") ?? [];
  const name = parts.pop();
  const folder = parts.at(-1);
  const isViewed = (item: File) => revision !== undefined && viewed[fileKey(item, scope)] === revision;
  const isCurrentViewed = file && isViewed(file);
  const viewedCount = files.filter(isViewed).length;
  const canStage = scope.kind === "unstaged" && writable;
  const location = file?.status === "?" ? "未跟踪" : scopeLabels[scope.kind];
  const subtitle = [folder, location, `${index + 1} / ${files.length}`].filter(Boolean).join(" · ");
  const loaded = Boolean(client && diff);
  const anchorKey = fingerprint?.diff === diff ? fingerprint?.value : undefined;
  const canComment = Boolean(client && reviewEnabled && review && anchorKey && !busy);
  const notes = review?.notes ?? [];
  const unsent = notes.filter((note) => !note.delivery);
  const currentNotes = notes.filter((note) => file && note.path === file.path && note.previousPath === file.previousPath && note.scope === scope.kind);
  const lineNumbers = useMemo(() => new Set(patch.lines.filter((line) => line.kind !== "removed").map((line) => line.number)), [patch]);
  const inlineNotes = currentNotes.filter((note) => note.range && note.diff === anchorKey && lineNumbers.has(note.range.end));
  const fileNotes = currentNotes.filter((note) => !inlineNotes.includes(note));
  const outgoing = sendOnly ? unsent.filter((note) => sendOnly.includes(note.id)) : unsent;
  const sendBatch: WorkspaceReviewNote[] = [];
  let batchSize = 0;
  for (const note of outgoing) {
    const size = formatWorkspaceReviewNotes([note]).length + 2;
    if (batchSize + size > 100_000) break;
    batchSize += size;
    sendBatch.push(note);
  }

  useEffect(() => {
    mounted.current = true;
    void AsyncStorage.getItem(reviewKey).then((value) => {
      if (!mounted.current || !value) return;
      const parsed: unknown = JSON.parse(value);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      saved.current = Object.fromEntries(Object.entries(parsed).filter(([, id]) => typeof id === "string"));
      setViewed(saved.current);
    }).catch(() => {}).finally(() => { if (mounted.current) setReady(true); });
    return () => { mounted.current = false; };
  }, [reviewKey]);

  useEffect(() => {
    if (!file || !client) return;
    let live = true;
    void readDiff(client, taskId, scope, file, documents).then(
      (diff) => { if (live) setResult({ client, file, attempt, diff }); },
      (error: unknown) => { if (live) setResult({ client, file, attempt, error: error instanceof Error ? error.message : String(error) }); },
    );
    return () => { live = false; };
  }, [attempt, client, documents, file, scope, taskId]);

  useEffect(() => {
    if (!client || !reviewEnabled) return;
    const generation = ++reviewGeneration.current;
    void client.call("chat.workspace.review.get", { taskId }).then((next) => {
      if (generation === reviewGeneration.current) { setReview(next); setReviewError(undefined); }
    }, (error: unknown) => {
      if (generation === reviewGeneration.current) setReviewError(error instanceof Error ? error.message : String(error));
    });
    return () => { reviewGeneration.current++; };
  }, [client, reviewEnabled, taskId]);

  useEffect(() => {
    if (!reviewEnabled || !diff || !file) return;
    let live = true;
    const identity = JSON.stringify([scope.kind, scope.kind === "branch" ? scope.comparison : undefined, file.status, diff.text, diff.truncated]);
    void digestStringAsync(CryptoDigestAlgorithm.SHA256, identity).then((value) => {
      if (live) setFingerprint({ diff, value });
    }).catch((error: unknown) => {
      if (live) setReviewError(error instanceof Error ? error.message : String(error));
    });
    return () => { live = false; };
  }, [diff, file, reviewEnabled, scope]);

  function choose(nextIndex: number) {
    if (pending.current) return;
    setSheet(undefined);
    setIndex(nextIndex);
    setActionError(undefined);
    setSelection(undefined);
  }

  function move(delta: number) {
    choose((index + delta + files.length) % files.length);
  }

  async function setFileViewed(item: File, checked: boolean) {
    if (!revision || !ready || pending.current) return false;
    const key = fileKey(item, scope);
    const next = { ...saved.current };
    delete next[key];
    if (checked) next[key] = revision;
    const nextSaved = Object.fromEntries(Object.entries(next).slice(-1000));
    const previous = saved.current;
    saved.current = nextSaved;
    setViewed(nextSaved);
    if (!persistent) return true;
    pending.current = true;
    setBusy(true);
    setActionError(undefined);
    try {
      await AsyncStorage.setItem(reviewKey, JSON.stringify(nextSaved));
      return mounted.current;
    } catch {
      saved.current = previous;
      setViewed(previous);
      setActionError("无法保存已查看状态");
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function markAndContinue() {
    if (!(await setFileViewed(file, true))) return;
    for (let offset = 1; offset < files.length; offset++) {
      const candidate = (index + offset) % files.length;
      if (!isViewed(files[candidate])) {
        choose(candidate);
        return;
      }
    }
    setSheet("complete");
  }

  async function changeStaging(stage: boolean) {
    if (!client || pending.current) return;
    pending.current = true;
    setBusy(true);
    setSheet(undefined);
    setActionError(undefined);
    try {
      const { updated } = await client.call("chat.workspace.stage", { taskId, action: stage ? "stage" : "unstage", path: file.path });
      if (!updated) throw new Error("文件状态已变化，请返回源代码管理刷新");
      onChange();
      if (!mounted.current) return;
      const remaining = files.filter((item) => item !== file);
      if (remaining.length) {
        setFiles(remaining);
        setIndex(index % remaining.length);
      } else {
        onBack();
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function readReview() {
    if (!client) throw new Error("机器离线");
    const generation = ++reviewGeneration.current;
    const next = await client.call("chat.workspace.review.get", { taskId });
    if (mounted.current && generation === reviewGeneration.current) { setReview(next); setReviewError(undefined); }
    return next;
  }

  async function runNoteAction(work: () => Promise<void>) {
    if (!client || pending.current) return;
    pending.current = true;
    setBusy(true);
    setReviewError(undefined);
    try { await work(); }
    catch (error) { if (mounted.current) setReviewError(error instanceof Error ? error.message : String(error)); }
    finally { pending.current = false; if (mounted.current) setBusy(false); }
  }

  function openNote(range?: NoteRange, existing?: WorkspaceReviewNote) {
    if (busy || (!existing && (!canComment || !anchorKey))) return;
    const anchor = existing ?? { path: file.path, previousPath: file.previousPath, scope: scope.kind, diff: anchorKey!, range };
    const location = anchor.range;
    const excerpt = location && anchor.diff === anchorKey ? patch.lines.filter((row) =>
      row.kind !== "removed" && row.number !== undefined && row.number >= location.start && row.number <= location.end).slice(0, 6) : [];
    setReviewError(undefined);
    setEditor({ id: existing?.id ?? randomUUID(), anchor, existing, excerpt });
    setSheet("note");
  }

  function closeNote() {
    if (pending.current) return;
    setEditor(undefined);
    setSheet(undefined);
    setReviewError(undefined);
  }

  function mergeNotes(changed: WorkspaceReviewNote[]) {
    reviewGeneration.current++;
    setReview((current) => {
      const all = new Map(current?.notes.map((note) => [note.id, note]));
      for (const note of changed) all.set(note.id, note);
      return { ...current, sessions: current?.sessions ?? [], notes: [...all.values()] };
    });
  }

  async function deliver(target: NoteTarget, comments: WorkspaceReviewNote[]) {
    if (!client || !comments.length) return;
    const sent = await client.call("chat.workspace.review.send", { taskId, target, notes: comments.map(({ id, revision }) => ({ id, revision })) });
    if (!mounted.current) return;
    mergeNotes(sent.notes);
    setSheet(undefined);
    setSentTo(sent.taskId);
  }

  function saveNote(body: string, send: boolean) {
    if (!client || !editor) return;
    const { id, anchor, existing } = editor;
    void runNoteAction(async () => {
      const note = await client.call("chat.workspace.review.save", { taskId, noteId: id, revision: existing?.revision, draft: { ...anchor, body } });
      if (!mounted.current) return;
      mergeNotes([note]);
      setSelection(undefined);
      setEditor(undefined);
      setSheet(undefined);
      if (!send || note.delivery) return;
      const next = await readReview();
      if (!mounted.current) return;
      if (next.sessions.length === 1) await deliver({ kind: "existing", taskId: next.sessions[0].id }, [note]);
      else { setSendOnly([note.id]); setSheet("sendNotes"); }
    });
  }

  function removeNotes(removed: WorkspaceReviewNote[]) {
    if (!client) return;
    void runNoteAction(async () => {
      await client.call("chat.workspace.review.remove", { taskId, notes: removed.map(({ id, revision }) => ({ id, revision })) });
      if (!mounted.current) return;
      const ids = new Set(removed.map(({ id }) => id));
      reviewGeneration.current++;
      setReview((current) => current && { ...current, notes: current.notes.filter(({ id }) => !ids.has(id)) });
      setEditor(undefined);
      setSheet(undefined);
    });
  }

  function sendNotes() {
    setSendOnly(undefined);
    setSheet("sendNotes");
    void runNoteAction(async () => { await readReview(); });
  }

  function copyNotes(comments: WorkspaceReviewNote[]) {
    void Clipboard.setStringAsync(formatWorkspaceReviewNotes(comments)).then(() => setSheet(undefined))
      .catch(() => setReviewError("无法复制审阅批注"));
  }

  if (!file) return null;
  const primary = canStage ? "暂存并查看下一文件" : revision && !isCurrentViewed ? "标为已查看并继续" : "下一文件";
  const canContinue = !busy && (canStage || Boolean(revision && !isCurrentViewed) ? loaded && (!revision || ready) : files.length > 1);
  return <>
    <View style={styles.header}>
      <ComposerIconButton icon="back" label="返回" phone disabled={busy} onPress={onBack} />
      <Pressable accessibilityRole="button" accessibilityLabel={`${name}，跳转到其他文件`} disabled={busy} onPress={() => setSheet("files")}
        style={styles.titleButton}>
        <View style={styles.titleRow}>
          <Text numberOfLines={1} ellipsizeMode="middle" style={styles.title}>{name}</Text>
          <ComposerIcon name="chevron" size={14} />
        </View>
        <Text numberOfLines={1} style={styles.subtitle}>{subtitle}</Text>
      </Pressable>
      <ComposerIconButton icon="more" label="审阅操作" phone disabled={busy} onPress={() => setSheet("actions")} />
    </View>
    <View style={styles.summary}>
      <View style={styles.summaryRow}>
        <LineStats added={file.added ?? patch.added} removed={file.removed ?? patch.removed} />
        <View style={styles.spacer} />
        {revision && <ViewedBox checked={Boolean(isCurrentViewed)} label="已查看" disabled={!ready || !loaded || busy}
          onPress={() => { void setFileViewed(file, !isCurrentViewed); }} />}
      </View>
      {file.previousPath && <Text numberOfLines={1} style={styles.meta}>从 {file.previousPath} 重命名</Text>}
    </View>
    <ErrorText error={actionError} />
    {!sheet && <ErrorText error={reviewError} />}
    {sentTo && <Pressable accessibilityRole="button" onPress={() => onOpenChat(sentTo)} style={styles.sentBanner}>
      <Text style={styles.meta}>批注已发送 · 打开会话</Text>
      <ComposerIcon name="comment" size={14} />
    </Pressable>}
    {fileNotes.length > 0 && <ScrollView style={styles.fileNotes} keyboardShouldPersistTaps="handled">
      {fileNotes.map((note) => <ReviewNoteRow key={note.id} note={note} stale={Boolean(anchorKey && note.diff !== anchorKey)} open={() => openNote(undefined, note)} />)}
    </ScrollView>}
    <View style={styles.body}>
      {!client ? <Text style={styles.message}>机器离线</Text>
        : !resultForFile ? <View style={styles.loading}><ActivityIndicator color="#555" /><Text style={styles.meta}>正在加载差异</Text></View>
        : resultForFile.error ? <ErrorText error={resultForFile.error} />
        : patch.lines.length ? <DiffLines key={file.path} path={file.path} lines={patch.lines} truncated={Boolean(diff?.truncated || patch.truncated)}
          selection={selection} onSelect={canComment ? setSelection : undefined} notes={inlineNotes} openNote={(note) => openNote(undefined, note)} />
        : <Text style={styles.message}>{patch.binary || diff?.binary ? "二进制文件" : "此文件没有可显示的文本差异"}</Text>}
    </View>
    <View style={styles.footer}>
      {selection ? <>
        <Pressable accessibilityRole="button" accessibilityLabel="清除选区" style={styles.nav} onPress={() => setSelection(undefined)}>
          <ComposerIcon name="close" color="#171717" size={22} />
        </Pressable>
        <Pressable accessibilityRole="button" disabled={!canComment} onPress={() => openNote(selection)} style={styles.primary}>
          <ComposerIcon name="comment" size={19} color="#fff" /><Text style={styles.primaryLabel}>{commentLabel(selection)}</Text>
        </Pressable>
      </> : <>
      <NavButton direction="back" label="上一文件" disabled={busy || files.length < 2} onPress={() => move(-1)} />
      <Pressable accessibilityRole="button" accessibilityLabel={primary} disabled={!canContinue}
        style={({ pressed }) => [styles.primary, !canContinue && styles.disabled, pressed && styles.pressed]}
        onPress={() => { if (canStage) void changeStaging(true); else if (revision && !isCurrentViewed) void markAndContinue(); else move(1); }}>
        {busy ? <ActivityIndicator color="#fff" /> : <View style={!canStage && (!revision || isCurrentViewed) && styles.reverse}>
          <ComposerIcon name={canStage ? "plus" : revision && !isCurrentViewed ? "check" : "back"} color="#fff" size={19} />
        </View>}
        <Text style={styles.primaryLabel}>{primary}</Text>
      </Pressable>
      <NavButton direction="forward" label="下一文件" disabled={busy || files.length < 2} onPress={() => move(1)} />
      </>}
    </View>
    {sheet === "files" && <FilePicker files={files} current={index} reviewed={isViewed} viewedCount={viewedCount} viewable={Boolean(revision)}
      ready={ready && !busy} onChoose={choose} onToggle={(item) => { void setFileViewed(item, !isViewed(item)); }} onClose={() => setSheet(undefined)} />}
    {sheet === "actions" && <AndroidChatSheet title="审阅操作" done close={() => setSheet(undefined)}>
      <View style={styles.actions}>
        {scope.kind === "staged" && writable && <Button kind="ghost" disabled={!loaded} onPress={() => { void changeStaging(false); }}>取消暂存</Button>}
        {reviewEnabled && <>
          <Button kind="ghost" disabled={!canComment} onPress={() => openNote()}>添加文件批注</Button>
          <Button kind="ghost" disabled={!notes.length} onPress={() => copyNotes(notes)}>复制批注</Button>
          <Button kind="ghost" disabled={!unsent.length || !client} onPress={sendNotes}>发送未发送的批注</Button>
          <Button kind="ghost" disabled={!notes.some((note) => note.delivery) || !client} onPress={() => setSheet("clearNotes")}>清理已发送的批注</Button>
        </>}
        <Button kind="ghost" disabled={!diff?.text} onPress={() => {
          const text = diff?.text;
          if (!text) return;
          void Clipboard.setStringAsync(text).catch(() => setActionError("无法复制差异"));
          setSheet(undefined);
        }}>复制差异</Button>
        <Button kind="ghost" disabled={!client} onPress={() => {
          setSheet(undefined); setActionError(undefined); setSelection(undefined); setAttempt((value) => value + 1);
          if (reviewEnabled) void runNoteAction(async () => { await readReview(); });
        }}>重新加载</Button>
      </View>
    </AndroidChatSheet>}
    {sheet === "complete" && <AndroidChatSheet title="全部文件已查看" done close={() => setSheet(undefined)}>
      <Text style={styles.completed}>{files.length} 个文件 · {notes.length} 条批注</Text>
      {unsent.length > 0 && <Button kind="dark" onPress={sendNotes}>发送批注</Button>}
    </AndroidChatSheet>}
    {sheet === "note" && editor && <NoteEditor key={editor.id} anchor={editor.anchor} existing={editor.existing} excerpt={editor.excerpt}
      busy={busy} error={reviewError} cancel={closeNote} save={saveNote}
      remove={() => { if (editor.existing) removeNotes([editor.existing]); }} />}
    {sheet === "sendNotes" && <SendReviewNotes review={review} count={sendBatch.length} busy={busy || !sendBatch.length} error={reviewError}
      close={() => { if (!pending.current) setSheet(undefined); }} copy={() => copyNotes(sendBatch)}
      send={(target) => { void runNoteAction(() => deliver(target, sendBatch)); }} />}
    {sheet === "clearNotes" && <AndroidChatSheet title="清理已发送的批注？" cancelLabel="取消" close={() => { if (!busy) setSheet(undefined); }}
      confirm={{ label: "清理", disabled: busy, run: () => removeNotes(notes.filter((note) => note.delivery)) }}>
      <ErrorText error={reviewError} />
      <Text style={styles.completed}>已发给 Agent 的消息仍可在会话里查看。</Text>
    </AndroidChatSheet>}
  </>;
}

function LineStats({ added, removed }: { added?: number; removed?: number }) {
  return <>
    {added ? <Text style={styles.addCount}>+{added}</Text> : null}
    {removed ? <Text style={styles.removeCount}>−{removed}</Text> : null}
  </>;
}

function ViewedBox({ checked, disabled, label, onPress }: { checked: boolean; disabled: boolean; label: string; onPress(): void }) {
  return <Pressable accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{ checked, disabled }}
    disabled={disabled} hitSlop={8} onPress={onPress} style={[styles.checkbox, checked && styles.checked, disabled && styles.disabled]}>
    {checked && <ComposerIcon name="check" color="#fff" size={15} />}
  </Pressable>;
}

function NavButton({ direction, label, disabled, onPress }: { direction: "back" | "forward"; label: string; disabled: boolean; onPress(): void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.nav, disabled && styles.disabled, pressed && styles.pressed]}>
    <View style={direction === "forward" && styles.reverse}><ComposerIcon name="back" color="#171717" size={22} /></View>
  </Pressable>;
}

function diffRowKey(item: DiffLine, index: number) {
  return `${item.kind}:${item.number ?? item.fold?.start ?? index}`;
}

const DiffMetrics = createContext<((key: string, top: number, height: number) => void) | undefined>(undefined);
type DiffCellProps = ComponentProps<NonNullable<FlatListProps<DiffLine>["CellRendererComponent"]>>;

function DiffCell({ cellKey, item: _item, index: _index, onLayout, ...view }: DiffCellProps) {
  const report = useContext(DiffMetrics);
  return <View {...view} onLayout={(event) => {
    const { y, height } = event.nativeEvent.layout;
    report?.(cellKey, y, height);
    onLayout?.(event);
  }} />;
}

export function DiffLines({ path, lines, syntaxRows, truncated, anchor, selection, onSelect, notes = [], openNote, renderDiscussion, openFold, review }: {
  path: string; lines: DiffLine[]; syntaxRows?: DiffLine[]; anchor?: DiffAnchor;
  truncated: boolean; selection?: NoteRange; onSelect?(range: NoteRange | undefined): void;
  notes?: WorkspaceReviewNote[]; openNote?(note: WorkspaceReviewNote): void; renderDiscussion?(line: DiffLine): ReactNode;
  openFold?(start: number): void; review?: boolean;
}) {
  const { width } = useWindowDimensions();
  const list = useRef<FlatList<DiffLine>>(null);
  const anchorCancelled = useRef(false);
  const positionedAnchor = useRef<string | undefined>(undefined);
  const rowOffsets = useRef(new Map<string, number>());
  const cellHeights = useRef(new Map<string, number>());
  const [measurements, setMeasurements] = useState(0);
  const scrollY = useRef(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const offset = useRef(new Animated.Value(0)).current;
  const drag = useRef<{ lines: DiffLine[]; index: number; y: number; inRow: number; anchor: number } | null>(null);
  const rowHeights = useRef(new Map<string, number>());
  const held = useRef(false);
  const [dragging, setDragging] = useState(false);
  const sourceRows = syntaxRows ?? lines;
  const syntax = useMemo(() => highlightAndroidDiff(sourceRows, path), [sourceRows, path]);
  const targetIndex = anchor ? diffAnchorIndex(lines, anchor.line, anchor.side) : -1;
  const target = lines[targetIndex];
  const initialIndex = useRef(targetIndex >= 0 ? Math.max(0, targetIndex - 14) : undefined);
  const pairedNumbers = anchor?.side === "old" && target?.kind === "context" && target.oldNumber !== undefined &&
    target.oldNumber !== target.number ? `${target.oldNumber}/${target.number}` : undefined;
  const notesByLine = useMemo(() => {
    const result = new Map<number, WorkspaceReviewNote[]>();
    for (const note of notes) {
      const number = note.range?.end;
      if (number !== undefined) result.set(number, [...(result.get(number) ?? []), note]);
    }
    return result;
  }, [notes]);
  const dimensions = useMemo(() => {
    let digits = pairedNumbers?.length ?? 1;
    let columns = 1;
    for (const line of lines) {
      digits = Math.max(digits, String(line.number ?? "").length);
      columns = Math.max(columns, codeColumns(line.text));
    }
    return { numberWidth: Math.max(22, digits * 8 + 8), columns: Math.min(columns, 1800) };
  }, [lines, pairedNumbers]);
  useEffect(() => {
    if (drag.current && drag.current.lines !== lines) {
      drag.current = null;
      setDragging(false);
    }
  }, [lines]);
  const lineHeight = review ? 18 : 20;
  const recordCell = useCallback((key: string, top: number, height: number) => {
    rowOffsets.current.set(key, top);
    const estimated = key.startsWith("fold:") ? 32 : key.startsWith("separator:") ? 20 : lineHeight;
    const previous = cellHeights.current.get(key) ?? estimated;
    if (Math.abs(previous - height) >= 0.5) {
      cellHeights.current.set(key, height);
      setMeasurements((value) => value + 1);
    }
  }, [lineHeight]);
  const layouts = useMemo(() => {
    if (!anchor) return;
    let offset = 0;
    return lines.map((row, index) => {
      const length = cellHeights.current.get(diffRowKey(row, index)) ?? (row.fold ? 32 : row.kind === "separator" ? 20 : lineHeight);
      const layout = { offset, length, index };
      offset += length;
      return layout;
    });
  }, [anchor, lines, lineHeight, measurements]);
  const targetKey = anchor ? `${anchor.side}:${anchor.line}` : undefined;
  useEffect(() => {
    if (!target || !targetKey || !viewportHeight || positionedAnchor.current === targetKey) return;
    let attempts = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const rowKey = diffRowKey(target, targetIndex);
    const jump = () => {
      if (anchorCancelled.current || !list.current) return;
      const top = rowOffsets.current.get(rowKey);
      if (attempts > 0 && top !== undefined && top >= scrollY.current && top + lineHeight <= scrollY.current + viewportHeight) {
        positionedAnchor.current = targetKey;
        return;
      }
      if (top === undefined) list.current.scrollToIndex({ index: targetIndex, animated: false, viewOffset: viewportHeight * 0.3 });
      else list.current.scrollToOffset({ offset: Math.max(0, top - viewportHeight * 0.3), animated: false });
      if (++attempts < 8) retry = setTimeout(jump, 110);
    };
    const frame = requestAnimationFrame(jump);
    return () => { cancelAnimationFrame(frame); clearTimeout(retry); };
  }, [target, targetIndex, targetKey, viewportHeight, lineHeight]);

  function rowHeight(index: number) {
    return rowHeights.current.get(diffRowKey(lines[index], index)) ?? (lines[index].fold ? 32 : lineHeight);
  }
  function finishDrag() {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
  }
  function shiftRange(y: number) {
    const active = drag.current;
    if (!active || active.lines !== lines) return;
    let distance = y - active.y + active.inRow;
    let index = active.index;
    while (distance < 0 && index > 0) {
      index--;
      distance += rowHeight(index);
    }
    while (index < lines.length - 1) {
      const height = rowHeight(index);
      if (distance < height) break;
      distance -= height;
      index++;
    }
    const step = index < active.index ? 1 : -1;
    for (let candidate = index; candidate !== active.index + step; candidate += step) {
      const row = lines[candidate];
      if (row.number !== undefined && row.kind !== "removed") {
        onSelect?.({ start: Math.min(active.anchor, row.number), end: Math.max(active.anchor, row.number) });
        return;
      }
    }
  }
  const { numberWidth, columns } = dimensions;
  const expandedWidth = Math.max(width, 30 + numberWidth + columns * 9);
  return <Animated.ScrollView horizontal nestedScrollEnabled scrollEnabled={!dragging} style={styles.spacer} contentContainerStyle={styles.diffFrame}
    scrollEventThrottle={16} onScroll={Animated.event([{ nativeEvent: { contentOffset: { x: offset } } }], { useNativeDriver: true })}>
    <DiffMetrics.Provider value={recordCell}><FlatList ref={list} data={lines} nestedScrollEnabled scrollEnabled={!dragging}
      style={{ width: expandedWidth }} keyExtractor={diffRowKey} CellRendererComponent={anchor ? DiffCell : undefined}
      initialScrollIndex={initialIndex.current} initialNumToRender={initialIndex.current === undefined ? 10 : 38}
      getItemLayout={layouts ? (_, index) => layouts[index] : undefined}
      onLayout={(event) => setViewportHeight(event.nativeEvent.layout.height)}
      onScroll={(event) => { scrollY.current = event.nativeEvent.contentOffset.y; }} scrollEventThrottle={16}
      onScrollBeginDrag={() => { anchorCancelled.current = true; }}
      onScrollToIndexFailed={({ index }) => {
        let offset = 0;
        for (let i = 0; i < index; i++) offset += rowHeight(i);
        list.current?.scrollToOffset({ offset: Math.max(0, offset - viewportHeight * 0.3), animated: false });
      }}
      renderItem={({ item, index }) => {
        const key = diffRowKey(item, index);
        if (item.kind === "separator") return <Text numberOfLines={1} style={styles.separator}>{item.text}</Text>;
        if (item.fold) {
          const { start, count } = item.fold;
          return <Animated.View onLayout={(event) => rowHeights.current.set(key, event.nativeEvent.layout.height)}
            style={{ width, transform: [{ translateX: offset }] }}>
            <Pressable accessibilityRole="button" accessibilityLabel={`展开 ${count} 行未改动代码`}
              style={styles.fold} onPress={() => openFold?.(start)}>
              <View style={[styles.foldGutter, { width: numberWidth + 14 }]}><ComposerIcon name="unfold" size={14} color="#006ac5" /></View>
              <View style={styles.foldBody}>
                <Text style={styles.foldLabel}>{count} 行未改动</Text>
                {item.text ? <Text numberOfLines={1} style={styles.foldContext}>{item.text}</Text> : null}
              </View>
            </Pressable>
          </Animated.View>;
        }
        const added = item.kind === "added";
        const removed = item.kind === "removed";
        const number = item.number;
        const selectable = !removed && number !== undefined && onSelect;
        const selected = !removed && number !== undefined && Boolean(selection && number >= selection.start && number <= selection.end);
        const discussion = renderDiscussion?.(item);
        const rowStyle = [styles.line, { height: lineHeight }, added && styles.addLine, removed && styles.removeLine, selected && styles.selectedLine];
        const columns = <>
          <Animated.View style={[styles.gutter, added && styles.addLine, removed && styles.removeLine, selected && styles.selectedLine, { transform: [{ translateX: offset }] }]}>
            <Text style={[styles.number, { width: numberWidth, lineHeight }, added && styles.addNumber, removed && styles.removeNumber]}>
              {index === targetIndex && pairedNumbers ? pairedNumbers : item.number}
            </Text>
            <Text style={[styles.sign, { lineHeight }, added && styles.addCount, removed && styles.removeCount]}>{added ? "+" : removed ? "−" : " "}</Text>
          </Animated.View>
          <Text numberOfLines={1} style={[styles.code, { marginLeft: numberWidth + 14, lineHeight }]}>
            <AndroidSyntaxText text={item.text} segments={syntax.get(diffSyntaxKey(item))} expandTabs />
          </Text>
        </>;
        return <View onLayout={(event) => rowHeights.current.set(key, event.nativeEvent.layout.height)}>
          {selectable ? <Pressable accessibilityRole="button" accessibilityLabel={`选择第 ${number} 行`} accessibilityHint={item.text}
            accessibilityState={{ selected }} style={rowStyle} delayLongPress={280}
            onPressIn={() => { held.current = false; }}
            onPress={() => { if (!held.current) onSelect(review && selected || selection?.start === number && selection.end === number ? undefined : { start: number, end: number }); }}
            onLongPress={(event) => {
              drag.current = { lines, index, y: event.nativeEvent.pageY, inRow: Math.max(0, Math.min(lineHeight - 1, event.nativeEvent.locationY)), anchor: number };
              held.current = true;
              setDragging(true);
              onSelect({ start: number, end: number });
            }}
            onTouchMove={(event) => shiftRange(event.nativeEvent.pageY)} onTouchEnd={finishDrag} onTouchCancel={finishDrag}>
            {columns}
          </Pressable> : <View accessible accessibilityLabel={`${added ? "新增" : removed ? "删除" : "第"} ${item.number} 行 ${item.text}`}
            style={rowStyle}>{columns}</View>}
          {!removed && number !== undefined && notesByLine.get(number)?.map((note) => (
            <Animated.View key={note.id} style={{ width, transform: [{ translateX: offset }] }}>
              <ReviewNoteRow note={note} stale={false} open={() => openNote?.(note)} />
            </Animated.View>
          ))}
          {discussion && <Animated.View style={{ width, transform: [{ translateX: offset }] }}>{discussion}</Animated.View>}
        </View>;
      }}
      ListFooterComponent={truncated ? <Text style={styles.message}>差异已截断</Text> : undefined} /></DiffMetrics.Provider>
  </Animated.ScrollView>;
}

type FileRow = { item: File; index: number; depth: number };
type FolderRow = { folder: string; name: string; depth: number; count: number };
type Folder = { path: string; name: string; entries: FileRow[]; children: Map<string, Folder>; count: number };

function fileRows(files: File[], query: string, collapsed: ReadonlySet<string>) {
  const root: Folder = { path: "", name: "", entries: [], children: new Map(), count: 0 };
  for (const [index, item] of files.entries()) {
    if (query && !item.path.toLowerCase().includes(query)) continue;
    const parts = item.path.split("/").slice(0, -1);
    let parent = root;
    for (const name of parts) {
      let child = parent.children.get(name);
      if (!child) {
        child = { path: parent.path ? parent.path + "/" + name : name, name, entries: [], children: new Map(), count: 0 };
        parent.children.set(name, child);
      }
      child.count++;
      parent = child;
    }
    parent.entries.push({ item, index, depth: parts.length });
  }
  const rows: Array<FolderRow | FileRow> = [];
  function visit(folder: Folder, depth: number) {
    for (let child of folder.children.values()) {
      let name = child.name;
      while (!child.entries.length && child.children.size === 1) {
        const descendant = child.children.values().next().value;
        if (!descendant) break;
        child = descendant;
        name += `/${child.name}`;
      }
      rows.push({ folder: child.path, name, depth, count: child.count });
      if (query || !collapsed.has(child.path)) visit(child, depth + 1);
    }
    rows.push(...folder.entries);
  }
  visit(root, 0);
  return rows;
}

export function FilePicker({ files, current, reviewed, viewedCount, viewable, ready, onChoose, onToggle, onClose, subtitle, more, canToggle }: {
  files: File[]; current: number; reviewed(file: File): boolean; viewedCount: number; viewable: boolean; ready: boolean;
  onChoose(index: number): void; onToggle(file: File): void; onClose(): void;
  subtitle?: string; more?: { load(): void; loading?: boolean }; canToggle?(file: File): boolean;
}) {
  const [search, setSearch] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const query = search.trim().toLowerCase();
  const rows = useMemo(() => fileRows(files, query, collapsed), [files, query, collapsed]);
  return <AndroidChatSheet title="文件" subtitle={subtitle ?? (viewable ? `已查看 ${viewedCount} / ${files.length}` : `${files.length} 个文件`)}
    expanded background="#f2f2f2" done close={onClose}>
    <View style={styles.spacer}>
      <View style={styles.search}>
        <ComposerIcon name="search" size={18} />
        <TextInput accessibilityLabel="跳转到文件" placeholder="跳转到文件" placeholderTextColor="#606060"
          style={styles.searchInput} autoCorrect={false} autoCapitalize="none" value={search} onChangeText={setSearch} />
      </View>
      <FlatList data={rows} keyboardShouldPersistTaps="handled" style={styles.spacer}
        keyExtractor={(row) => "item" in row ? "file:" + row.item.path : "folder:" + row.folder}
        ListEmptyComponent={<Text style={styles.message}>没有匹配的文件</Text>}
        ListFooterComponent={more ? <Button kind="ghost" disabled={more.loading} onPress={more.load}>加载更多文件</Button> : undefined}
        renderItem={({ item: row }) => {
          if ("folder" in row) {
            const open = Boolean(query) || !collapsed.has(row.folder);
            return <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }}
              onPress={() => setCollapsed((old) => {
                const next = new Set(old);
                if (old.has(row.folder)) next.delete(row.folder); else next.add(row.folder);
                return next;
              })} style={[styles.folder, { paddingLeft: 16 + row.depth * 15 }]}>
              <View style={!open && styles.folded}><ComposerIcon name="chevron" size={13} /></View>
              <Text numberOfLines={1} style={styles.folderName}>{row.name}</Text>
              <Text style={styles.meta}>{row.count}</Text>
            </Pressable>;
          }
          return <View style={[styles.fileRow, { paddingLeft: 16 + row.depth * 15 }]}>
            <Pressable accessibilityRole="button" accessibilityLabel={row.item.path}
              accessibilityState={{ selected: row.index === current }} style={styles.fileButton} onPress={() => onChoose(row.index)}>
              <Text style={[styles.fileStatus, row.item.status === "A" && styles.addCount, row.item.status === "D" && styles.removeCount]}>
                {row.item.status === "?" ? "U" : row.item.status}
              </Text>
              <Text numberOfLines={1} ellipsizeMode="middle" style={styles.fileName}>{row.item.path.split("/").at(-1)}</Text>
              <LineStats added={row.item.added} removed={row.item.removed} />
              {row.index === current && <ComposerIcon name="check" size={16} />}
            </Pressable>
            {viewable && <ViewedBox checked={reviewed(row.item)} label={`${row.item.path} 已查看`}
              disabled={!ready || canToggle?.(row.item) === false} onPress={() => onToggle(row.item)} />}
          </View>;
        }} />
    </View>
  </AndroidChatSheet>;
}

const border = { borderColor: "#dfdfdf", borderBottomWidth: StyleSheet.hairlineWidth };
const mono = { fontFamily: "monospace" };
const dim = "#5a5a5a";
const styles = StyleSheet.create({
  header: { flexDirection: "row", paddingHorizontal: 12, alignItems: "center", gap: 9, height: 53, ...border },
  titleButton: { flex: 1, minWidth: 0, alignItems: "center", minHeight: 44, justifyContent: "center" },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  title: { flexShrink: 1, color: "#171717", fontSize: 17, fontWeight: "600" },
  subtitle: { color: dim, fontSize: 12 },
  summary: { paddingVertical: 7, paddingHorizontal: 16, ...border },
  summaryRow: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 22 },
  sentBanner: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 9, backgroundColor: "#eef7ee" },
  fileNotes: { maxHeight: 135, flexGrow: 0 },
  meta: { color: dim, fontSize: 12 },
  checkbox: { height: 20, width: 20, borderRadius: 4, borderWidth: 1.3, borderColor: "#666", alignItems: "center", justifyContent: "center" },
  checked: { backgroundColor: "#2464ac", borderColor: "#2464ac" },
  addCount: { color: "#14723a", ...mono, fontSize: 12 },
  removeCount: { color: "#a22637", ...mono, fontSize: 12 },
  spacer: { flex: 1 },
  body: { flex: 1 },
  diffFrame: { flexGrow: 1 },
  message: { color: dim, textAlign: "center", padding: 16 },
  loading: { flex: 1, justifyContent: "center", alignItems: "center", gap: 8 },
  line: { flexDirection: "row", alignItems: "stretch", backgroundColor: "#fff" },
  gutter: { position: "absolute", left: 0, top: 0, bottom: 0, zIndex: 1, flexDirection: "row", backgroundColor: "#fff" },
  addLine: { backgroundColor: "#d7f9e1" },
  selectedLine: { backgroundColor: "#dceafd" },
  removeLine: { backgroundColor: "#ffe0e2" },
  number: { ...mono, fontSize: 12, lineHeight: 20, textAlign: "right", paddingRight: 5, color: dim, backgroundColor: "#f1f1f1" },
  addNumber: { backgroundColor: "#a9eab9", color: "#135b2c" },
  removeNumber: { backgroundColor: "#ffb9bf", color: "#8e2633" },
  sign: { ...mono, width: 14, textAlign: "center", fontSize: 12, lineHeight: 20, borderRightWidth: StyleSheet.hairlineWidth, borderColor: "#ddd" },
  code: { ...mono, flex: 1, paddingHorizontal: 5, color: "#202020", fontSize: 12, lineHeight: 20 },
  separator: { ...mono, color: "#375e85", backgroundColor: "#edf5ff", fontSize: 11, lineHeight: 20, paddingLeft: 16 },
  fold: { flexDirection: "row", alignItems: "center", minHeight: 32, backgroundColor: "#ddf2ff",
    borderBottomWidth: StyleSheet.hairlineWidth, borderColor: "#d6e1ec" },
  foldGutter: { alignSelf: "stretch", backgroundColor: "#a7d6fa", alignItems: "center", justifyContent: "center" },
  foldBody: { flex: 1, paddingLeft: 8, paddingRight: 10, flexDirection: "row", alignItems: "center", gap: 8 },
  foldLabel: { color: "#006ac5", fontSize: 12 },
  foldContext: { ...mono, color: "#535d67", fontSize: 12, flex: 1 },
  footer: { flexDirection: "row", alignItems: "center", gap: 8, borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: "#dfdfdf", paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8 },
  nav: { width: 48, height: 48, borderRadius: 12, backgroundColor: "#f2f2f2", alignItems: "center", justifyContent: "center" },
  reverse: { transform: [{ scaleX: -1 }] },
  primary: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, height: 48, borderRadius: 12, backgroundColor: "#171717" },
  primaryLabel: { fontSize: 15, fontWeight: "600", color: "#fff", flexShrink: 1 },
  pressed: { opacity: 0.75 },
  disabled: { opacity: 0.45 },
  actions: { padding: 12 },
  completed: { color: dim, textAlign: "center", padding: 16 },
  search: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, marginHorizontal: 16, paddingHorizontal: 11, marginVertical: 9,
    backgroundColor: "#e3e3e3", borderRadius: 14 },
  searchInput: { flex: 1, fontSize: 14, color: "#171717" },
  folder: { flexDirection: "row", alignItems: "center", minHeight: 36, gap: 7, paddingRight: 16 },
  folderName: { flex: 1, color: dim, fontSize: 14 },
  folded: { transform: [{ rotate: "-90deg" }] },
  fileRow: { ...border, flexDirection: "row", alignItems: "center", gap: 8, paddingRight: 16 },
  fileButton: { flex: 1, flexDirection: "row", alignItems: "center", minHeight: 44, gap: 7 },
  fileStatus: { ...mono, fontSize: 12, width: 16, color: dim },
  fileName: { flex: 1, color: "#171717", fontSize: 14 },
});
