import { useEffect, useRef, useState } from "react";
import { Keyboard, PanResponder, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import type { QueuedMessage } from "@agentboard2/protocol";
import { AndroidChatActions } from "./AndroidChatSheet";
import { AndroidDictationButton, AndroidDictationMeter, useAndroidDictation } from "./AndroidDictation";
import { DictationSetup } from "./DictationSetup";
import { chooseAttachments, type Draft } from "./chatDrafts";
import { ComposerIcon, ComposerIconButton } from "./ComposerIcons";
import { insertDictationText, type DictationAnchor } from "./dictationText";
import { ErrorText } from "./ui";
import { useQueuedChatEditor } from "./useQueuedChatEditor";

type RowLayout = { y: number; height: number };
type Drag = { id: string; origin: number; startScroll: number; dy: number; pageY: number; target?: string };

export function AndroidChatQueue({ client, taskId, projectId, rows, active, activeTurn, stopping, paused, prompt, canSteer, advanced, receipts,
  busy, hostDictation, hostName, voiceBusy, onVoiceBusy, returnDraft }: {
  client?: BoardClient; taskId: string; projectId: string; rows: QueuedMessage[]; active: boolean; activeTurn?: string; stopping?: boolean; paused?: boolean;
  prompt: boolean; canSteer: boolean; advanced?: boolean; receipts?: boolean; busy: boolean;
  hostDictation: boolean; hostName: string; voiceBusy: boolean; onVoiceBusy(recording: boolean): void;
  returnDraft(draft: Draft, notice: string): void;
}) {
  const [fold, setFold] = useState<{ prompt: boolean; open: boolean }>();
  const [menu, setMenu] = useState<string>();
  const [expanded, setExpanded] = useState<string>();
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<string>();
  const [hover, setHover] = useState<string>();
  const pending = useRef(false);
  const mounted = useRef(true);
  const { editor, setEditor, leaseReady, uncertain, begin: beginEdit, save: saveEdit, close: closeEdit, appendAttachments, returnVanishedDraft } =
    useQueuedChatEditor({ client, taskId, rows, advanced, receipts, reportError: setError, returnDraft });
  const ids = useRef(rows.map(({ id }) => id));
  const layouts = useRef(new Map<string, RowLayout>());
  const scroll = useRef<ScrollView>(null);
  const scrollTop = useRef(0);
  const viewport = useRef({ top: 0, height: 0, content: 0 });
  const drag = useRef<Drag | undefined>(undefined);
  const autoScroll = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const disabled = !client || busy || updating;
  const open = !!editor || (fold?.prompt === prompt ? fold.open : !prompt);
  const editedId = editor?.id;
  const selection = useRef<DictationAnchor>(undefined);
  const dictationAnchor = useRef<DictationAnchor>(undefined);
  const dictation = useAndroidDictation(Boolean(editor) && !voiceBusy, hostDictation ? client : undefined, hostDictation, (text) => {
    setEditor((current) => current ? { ...current, text: insertDictationText(current.text, text, dictationAnchor.current).text } : current);
  }, setError, projectId);
  const recording = Boolean(dictation.phase);
  useEffect(() => {
    onVoiceBusy(recording);
    return () => onVoiceBusy(false);
  }, [onVoiceBusy, recording]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; clearInterval(autoScroll.current); };
  }, []);

  useEffect(() => {
    const current = rows.map(({ id }) => id);
    const previous = ids.current;
    ids.current = current;
    if (drag.current && (current.length !== previous.length || current.some((id, index) => id !== previous[index]))) {
      clearInterval(autoScroll.current);
      drag.current = undefined;
      setHover(undefined);
    }
    if (current.length && current.some((id) => !previous.includes(id))) setFold({ prompt, open: true });
    if (!current.length) setFold(undefined);
    for (const id of layouts.current.keys()) if (!current.includes(id)) layouts.current.delete(id);
  }, [rows, prompt]);

  useEffect(() => {
    if (drag.current && (disabled || !advanced || !open || editedId)) {
      clearInterval(autoScroll.current);
      drag.current = undefined;
      setHover(undefined);
    }
  }, [disabled, advanced, open, editedId]);

  function perform(action: (online: BoardClient) => Promise<unknown>) {
    if (!client || pending.current || disabled) return;
    pending.current = true;
    setUpdating(true);
    setError(undefined);
    void action(client).catch((failure: unknown) => {
      if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure));
    }).finally(() => {
      pending.current = false;
      if (mounted.current) setUpdating(false);
    });
  }

  function begin(row: QueuedMessage) {
    perform((online) => beginEdit(online, row));
  }

  function cancelEdit() {
    if (dictation.phase) dictation.cancel();
    closeEdit();
    setError(undefined);
    Keyboard.dismiss();
  }

  function recalculateTarget() {
    const current = drag.current;
    if (!current) return;
    const origin = layouts.current.get(current.id);
    if (!origin) return;
    const center = current.origin + current.dy + scrollTop.current - current.startScroll;
    let target = current.id;
    for (const [id, row] of layouts.current) {
      const midpoint = row.y + row.height / 2;
      const existing = layouts.current.get(target)!.y;
      if (center > current.origin && midpoint <= center && row.y > existing) target = id;
      if (center < current.origin && midpoint >= center && row.y < existing) target = id;
    }
    current.target = target;
    setHover(target);
  }

  function startDrag(row: QueuedMessage, pageY: number) {
    const layout = layouts.current.get(row.id);
    if (!layout || disabled) return;
    drag.current = { id: row.id, origin: layout.y + layout.height / 2, startScroll: scrollTop.current, dy: 0, pageY };
    setHover(row.id);
    scroll.current?.getNativeScrollRef()?.measureInWindow((_x, top, _width, height) => { viewport.current = { ...viewport.current, top, height }; });
    autoScroll.current = setInterval(() => {
      const active = drag.current;
      const { top, height, content } = viewport.current;
      if (!active || !height) return;
      const margin = 27;
      const direction = active.pageY < top + margin ? -1 : active.pageY > top + height - margin ? 1 : 0;
      const y = Math.max(0, Math.min(content - height, scrollTop.current + direction * 13));
      if (y === scrollTop.current) return;
      scrollTop.current = y;
      scroll.current?.scrollTo({ y, animated: false });
      recalculateTarget();
    }, 40);
  }

  function finishDrag(commit: boolean) {
    clearInterval(autoScroll.current);
    if (commit) recalculateTarget();
    const current = drag.current;
    drag.current = undefined;
    setHover(undefined);
    if (!commit || !current?.target || current.target === current.id) return;
    const from = rows.findIndex(({ id }) => id === current.id);
    const to = rows.findIndex(({ id }) => id === current.target);
    if (from < 0 || to < 0) return;
    const relativeTo = current.target;
    perform((online) => online.call("chat.queue.move", {
      taskId, messageId: current.id, relativeTo, direction: to < from ? "before" : "after",
    }));
  }

  const selected = rows.find(({ id }) => id === menu);
  const pickedIndex = selected ? rows.indexOf(selected) : -1;
  const nudge = (row: QueuedMessage, direction: "up" | "down") =>
    perform((online) => online.call("chat.queue.move", { taskId, messageId: row.id, direction }));
  const canSendNow = (row: QueuedMessage) => !prompt && !stopping &&
    (!active || canSteer && row.command !== "compact");
  const clear = () => perform((online) => online.call("chat.queue.remove", { taskId, messageIds: rows.map(({ id }) => id) }));
  const send = (row: QueuedMessage) => {
    if (canSendNow(row)) perform((online) => online.call("chat.queue.send", { taskId, messageId: row.id,
      expectedTurn: active ? activeTurn : null }));
  };
  if (!rows.length && !editor && !paused && !error) return null;

  const label = `${paused ? "已暂停" : "排队中"} · ${rows.length}`;
  return <>
    <View style={styles.frame}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open }}
          disabled={!!editor || !rows.length} onPress={() => setFold({ prompt, open: !open })} style={styles.toggle}>
          <Text style={styles.heading}>{paused ? "已暂停" : "排队中"}</Text>
          <Text style={styles.meta}>· {rows.length}</Text>
          {!open && rows[0] && <Text numberOfLines={1} style={[styles.meta, styles.fill]}>· 你 {rows[0].text}</Text>}
          {open && <View style={styles.fill} />}
          <View style={!open ? styles.up : undefined}><ComposerIcon name="chevron" size={15} /></View>
        </Pressable>
        {paused && <View style={styles.pausedActions}>
          {advanced && rows.length > 0 && <TextButton label="清空" disabled={disabled || !!editor} run={clear} />}
          <TextButton label="继续发送" disabled={disabled || active || !!editor || !rows.length}
            run={() => perform((online) => online.call("chat.queue.resume", { taskId }))} />
        </View>}
      </View>
      {open && <ScrollView ref={scroll} nestedScrollEnabled keyboardShouldPersistTaps="handled" scrollEnabled={!hover}
        style={{ maxHeight: editor ? 250 : 178 }} onLayout={(event) => { viewport.current.height = event.nativeEvent.layout.height; }}
        onContentSizeChange={(_width, height) => { viewport.current.content = height; }}
        onScroll={(event) => { scrollTop.current = event.nativeEvent.contentOffset.y; }} scrollEventThrottle={16}>
        {rows.map((row) => <View key={row.id} style={[styles.divided, hover === row.id && styles.hover]}
          onLayout={(event) => layouts.current.set(row.id, event.nativeEvent.layout)}>
          {editor?.id === row.id ? <View style={styles.editing}>
            <Text style={styles.meta}>编辑消息</Text>
            <View style={styles.editComposer}>
              <TextInput autoFocus multiline accessibilityLabel="编辑排队消息" value={editor.text} editable={!disabled && !recording}
                style={styles.field} onChangeText={(text) => setEditor((current) => current ? { ...current, text } : current)}
                onSelectionChange={({ nativeEvent }) => { selection.current = { ...nativeEvent.selection, text: editor.text }; }} />
              {editor.attachments?.map((attachment, index) => <TextButton key={index} label={`移除 ${attachment.name}`} disabled={disabled}
                run={() => setEditor((current) => current && ({ ...current, attachments: current.attachments?.filter((_, offset) => offset !== index) }))} />)}
              <View style={styles.editorActions}>
                <ComposerIconButton icon="plus" label="给排队消息添加附件" phone disabled={disabled || (editor.attachments?.length ?? 0) >= 3}
                  onPress={() => perform(async () => {
                    appendAttachments(editor.id, await chooseAttachments());
                  })} />
                {dictation.phase ? <AndroidDictationMeter phase={dictation.phase} level={dictation.level}
                  seconds={dictation.seconds} hostName={hostDictation ? hostName : undefined} /> : <View style={styles.fill} />}
                <AndroidDictationButton phase={dictation.phase} disabled={disabled || voiceBusy}
                  start={() => { dictationAnchor.current = selection.current; void dictation.start(); }} stop={dictation.stop} />
                {uncertain && <TextButton label="放回输入框" run={() => { returnVanishedDraft(); Keyboard.dismiss(); }} />}
                <TextButton label="取消" disabled={updating} run={cancelEdit} />
                <TextButton label="保存" primary
                  disabled={disabled || recording || Boolean(editor.leaseId && !leaseReady) || !editor.text.trim() && !editor.attachments?.length}
                  run={() => perform(async (online) => {
                    if (await saveEdit(online) && mounted.current) cancelEdit();
                  })} />
              </View>
            </View>
          </View> : <View style={styles.row}>
            {advanced && rows.length > 1 && !editor && <Grip disabled={disabled} label={`拖动排队消息 ${row.text.slice(0, 60)}`}
              nudge={(direction) => nudge(row, direction)}
              start={(y) => startDrag(row, y)} move={(dy, y) => {
                if (!drag.current) return;
                drag.current.dy = dy;
                drag.current.pageY = y;
                recalculateTarget();
              }} finish={finishDrag} />}
            <Pressable accessibilityRole="button" accessibilityLabel={row.text}
              accessibilityState={{ expanded: expanded === row.id }} style={styles.fill}
              onPress={() => setExpanded((old) => old === row.id ? undefined : row.id)}>
              <Text style={styles.meta}>你{row.attachments?.length ? ` · ${row.attachments.length} 个附件` : ""}</Text>
              <Text numberOfLines={expanded === row.id ? undefined : 1} style={styles.message}>{row.text}</Text>
            </Pressable>
            <ComposerIconButton icon="sendNow" label="现在发送" disabled={disabled || !canSendNow(row)} onPress={() => send(row)} />
            <ComposerIconButton icon="more" label="排队消息更多操作" disabled={disabled} onPress={() => setMenu(row.id)} />
          </View>}
        </View>)}
        {editor && !rows.some(({ id }) => id === editor.id) && <View style={styles.editor}>
          <Text style={styles.meta}>该消息已离开队列</Text><Text selectable style={styles.message}>{editor.text}</Text>
          <TextButton label="放回输入框" run={() => { returnVanishedDraft(); Keyboard.dismiss(); }} />
          <TextButton label="关闭编辑" run={cancelEdit} />
        </View>}
      </ScrollView>}
      {error && <View style={styles.editor}><ErrorText error={error} /></View>}
    </View>
    {dictation.setupOpen && <DictationSetup client={hostDictation ? client : undefined} close={dictation.closeSetup} />}
    {selected && <AndroidChatActions title={selected.text.slice(0, 48)} close={() => setMenu(undefined)} actions={[
      { icon: "sendNow", label: "现在发送", disabled: !canSendNow(selected) || disabled, run: () => send(selected) },
      { icon: "pencil", label: "编辑消息", disabled: disabled || !!editor, run: () => begin(selected) },
      ...(!advanced && rows.length > 1 ? [
        { icon: "send" as const, label: "上移", disabled: disabled || pickedIndex < 1, run: () => nudge(selected, "up") },
        { icon: "send" as const, label: "下移", disabled: disabled || pickedIndex === rows.length - 1, run: () => nudge(selected, "down") },
      ] : []),
      { icon: "trash", label: "删除消息", destructive: true, disabled, run: () =>
        perform((online) => online.call("chat.queue.remove", { taskId, messageId: selected.id })) },
      ...(advanced && !active && !paused && rows.length > 1 && !editor
        ? [{ icon: "trash" as const, label: "清空队列", destructive: true, disabled, run: clear }] : []),
    ]} />}
  </>;
}

function Grip(props: { disabled: boolean; label: string; start(y: number): void; move(dy: number, y: number): void;
  finish(commit: boolean): void; nudge(direction: "up" | "down"): void }) {
  const actions = useRef(props);
  actions.current = props;
  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => !actions.current.disabled,
    onPanResponderGrant: (_, { y0 }) => actions.current.start(y0),
    onPanResponderMove: (_, { dy, moveY }) => actions.current.move(dy, moveY),
    onPanResponderRelease: () => actions.current.finish(true),
    onPanResponderTerminate: () => actions.current.finish(false),
    onPanResponderTerminationRequest: () => false,
  })).current;
  return <View {...pan.panHandlers} style={styles.grip} accessible accessibilityRole="adjustable" accessibilityLabel={props.label}
    accessibilityState={{ disabled: props.disabled }} accessibilityActions={[{ name: "increment", label: "下移" }, { name: "decrement", label: "上移" }]}
    onAccessibilityAction={({ nativeEvent }) => { if (!props.disabled) props.nudge(nativeEvent.actionName === "increment" ? "down" : "up"); }}>
    <ComposerIcon name="grip" size={17} />
  </View>;
}

function TextButton({ label, disabled, primary, run }: { label: string; disabled?: boolean; primary?: boolean; run(): void }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={run}
    style={[styles.textButton, primary && styles.saveButton, disabled && styles.dim]}>
    <Text style={[styles.buttonLabel, primary && styles.saveLabel]}>{label}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  fill: { flex: 1, minWidth: 0 },
  frame: { borderWidth: StyleSheet.hairlineWidth, borderColor: "#d6d6d6", borderRadius: 17, backgroundColor: "#f3f3f3", overflow: "hidden" },
  header: { flexDirection: "row", alignItems: "center", paddingHorizontal: 11, minHeight: 36, gap: 4 },
  toggle: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 5, paddingRight: 3, minHeight: 36 },
  pausedActions: { flexDirection: "row", alignItems: "center" },
  heading: { color: "#515151", fontWeight: "600", fontSize: 12 },
  meta: { color: "#595959", fontSize: 12 },
  up: { transform: [{ rotate: "180deg" }] },
  divided: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: "#d8d8d8" },
  row: { flexDirection: "row", alignItems: "center", paddingVertical: 8, paddingHorizontal: 11, minHeight: 58, gap: 8 },
  message: { color: "#181818", fontSize: 14, marginTop: 2 },
  hover: { backgroundColor: "#e6e6e6" },
  grip: { width: 21, height: 40, alignItems: "center", justifyContent: "center" },
  editor: { padding: 9, gap: 5 },
  editing: { gap: 5, paddingBottom: 8 },
  editComposer: { marginHorizontal: 11, borderRadius: 24, borderWidth: 1, borderColor: "#e0e0e0", backgroundColor: "#fff", padding: 7 },
  field: { minHeight: 41, maxHeight: 116, color: "#171717", fontSize: 15, padding: 5, textAlignVertical: "top" },
  editorActions: { flexDirection: "row", alignItems: "center", gap: 5 },
  textButton: { paddingVertical: 9, paddingHorizontal: 7, alignSelf: "flex-start", justifyContent: "center" },
  buttonLabel: { color: "#202020", fontSize: 12, fontWeight: "600" },
  saveButton: { backgroundColor: "#171717", alignSelf: "center", minHeight: 38, borderRadius: 24, paddingHorizontal: 13 },
  saveLabel: { color: "#fff", fontSize: 14, fontWeight: "500" },
  dim: { opacity: 0.45 },
});
