import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties,
  type DragEvent, type ReactNode } from "react";
import { Text, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import type { Project, QueuedMessage } from "@agentboard2/protocol";
import { browserAttachments, chooseAttachments, type Draft } from "./chatDrafts";
import { ComposerIcon } from "./ComposerIcons";
import { DesktopDictationButton, DesktopDictationStatus, useDesktopDictation } from "./DesktopDictation";
import { insertDictationText, type DictationAnchor } from "./dictationText";
import { PromptField, type PromptFieldHandle } from "./PromptField";
import { ErrorText, palette } from "./ui";
import { useQueuedChatEditor, type QueueEditorMove } from "./useQueuedChatEditor";

const queueItemType = "application/x-agentboard2-queued-message";
const noKeys = () => {};
type Drop = { id: string; edge: "before" | "after" };
export type DesktopChatQueueHandle = { sendHead(): void };
type Props = {
  taskId: string; rows: readonly QueuedMessage[]; client?: BoardClient; active: boolean; activeTurn?: string;
  paused?: boolean; stopping?: boolean; prompt: boolean; canSteer: boolean; advanced?: boolean; receipts?: boolean; busy: boolean;
  focusComposer(): void;
  captureSendReveal(): () => void;
  draftKey: string; blockEdit: boolean; retain(taskId: string, editing: boolean): void;
  move?: QueueEditorMove;
  voiceClient?: BoardClient;
  project?: Project;
  visible: boolean;
  openDictationSetup(): void;
  returnDraft(draft: Draft, notice: string): void;
};

export const DesktopChatQueue = forwardRef<DesktopChatQueueHandle, Props>(function DesktopChatQueue(
  { taskId, rows, client, active, activeTurn, paused, stopping, prompt, canSteer, advanced, receipts, busy, focusComposer, captureSendReveal,
    returnDraft, draftKey, blockEdit, retain, move, voiceClient, project, visible, openDictationSetup }, ref,
) {
  const [error, setError] = useState<string>();
  const [updating, setUpdating] = useState<string>();
  const [fold, setFold] = useState<{ prompt: boolean; open: boolean }>();
  const [shortPane, setShortPane] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [drop, setDrop] = useState<Drop>();
  const [dragging, setDragging] = useState<string>();
  const root = useRef<HTMLElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const field = useRef<PromptFieldHandle>(null);
  const pending = useRef(false);
  const alive = useRef(true);
  const grabbed = useRef<string>(undefined);
  const queueIds = useRef(rows.map(({ id }) => id));
  const listId = useId();
  const promptVisible = useRef(prompt);
  promptVisible.current = prompt;
  const { editor, setEditor, leaseReady, uncertain, begin, save, close, appendAttachments, returnVanishedDraft } =
    useQueuedChatEditor({ taskId, client, rows, advanced, receipts, reportError: setError, returnDraft, draftKey, move });
  const disabled = !client || busy || !!updating;
  const showRows = !!editor || (fold?.prompt === prompt ? fold.open : !prompt || !shortPane);
  const canSend = (row: QueuedMessage) => !prompt && !stopping &&
    (!active || canSteer && row.command !== "compact");
  const editorId = editor?.id;
  const lockFocus = useRef(false);
  const rowLimit = shortPane ? 1 : prompt ? 3 : 6;
  const clippedRows = !editor && rowLimit < 6 ? Math.max(0, rows.length - rowLimit) : 0;
  const listed = clippedRows && !showAll ? rows.slice(0, rowLimit) : rows;
  const available = !!(rows.length || error || editor);
  const keepMounted = !!(editor || updating);
  const dictated = useRef<{ messageId: string; anchor?: DictationAnchor }>(undefined);
  const dictationSave = useRef(false);
  const [saveAfterDictation, setSaveAfterDictation] = useState(false);
  const dictation = useDesktopDictation({
    enabled: !!editor && !prompt && !!client && rows.some(({ id }) => id === editor.id),
    blocked: busy || !!updating, visible, client: voiceClient, targetId: editorId ?? "", targetLabel: "排队消息",
    project,
    onError: setError, onSetup: openDictationSetup,
    onStart: () => {
      if (!editor) return;
      const selection = field.current?.selection();
      dictated.current = { messageId: editor.id, anchor: selection && { text: editor.text, ...selection } };
      dictationSave.current = false;
      field.current?.focus();
    },
    onText: (text) => {
      const target = dictated.current;
      if (!target || editor?.id !== target.messageId) return;
      const inserted = insertDictationText(editor.text, text, target.anchor);
      setEditor((current) => current?.id === target.messageId
        ? { ...current, text: insertDictationText(current.text, text, target.anchor).text } : current);
      const host = root.current;
      if (host?.getClientRects().length && (document.activeElement === document.body || host.contains(document.activeElement))) {
        field.current?.focus(inserted.caret);
      }
      setSaveAfterDictation(dictationSave.current);
      dictationSave.current = false;
    },
  });

  useLayoutEffect(() => { retain(taskId, keepMounted || !!move?.arrive()); }, [keepMounted, move, retain, taskId]);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useLayoutEffect(() => {
    const ids = rows.map(({ id }) => id);
    const previous = queueIds.current;
    if (grabbed.current && (previous.length !== ids.length || ids.some((id, index) => id !== previous[index]))) endDrag();
    queueIds.current = ids;
    if (!ids.length) { setFold(undefined); setShowAll(false); }
    else if (!editorId && list.current && ids.some((id) => !previous.includes(id))) list.current.scrollTop = list.current.scrollHeight;
  }, [rows, editorId]);
  useLayoutEffect(() => {
    const pane = root.current?.closest<HTMLElement>('[id^="agentboard2-chat-pane-"]');
    if (!pane) return;
    const measure = () => setShortPane(pane.clientHeight < 660);
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    measure();
    return () => observer.disconnect();
  }, [available]);
  useEffect(() => { if (rowLimit === 6) setShowAll(false); }, [rowLimit]);

  useLayoutEffect(() => {
    if (editorId && lockFocus.current) {
      lockFocus.current = false;
      const host = root.current;
      if (host && (document.activeElement === document.body || host.contains(document.activeElement))) {
        host.querySelector<HTMLElement>("[data-chat-queue-editor]")?.scrollIntoView({ block: "nearest" });
        field.current?.focus();
      }
    }
  }, [editorId]);

  function refocusComposer(pane = root.current?.closest('[id^="agentboard2-chat-pane-"]')) {
    requestAnimationFrame(() => {
      const group = pane?.closest("[data-group-id]");
      if (!alive.current || !pane?.isConnected || !pane.getClientRects().length || group?.getAttribute("data-active") === "false" || promptVisible.current) return;
      if (document.activeElement === document.body || root.current?.contains(document.activeElement)) focusComposer();
    });
  }

  function invoke(id: string, action: (peer: BoardClient) => Promise<unknown>, restoreFocus = false) {
    if (!client || disabled || pending.current) return;
    const focusStayed = root.current?.contains(document.activeElement);
    const pane = root.current?.closest('[id^="agentboard2-chat-pane-"]');
    pending.current = true;
    setUpdating(id);
    setError(undefined);
    void action(client).then((result) => {
      if (restoreFocus && focusStayed && result !== false) refocusComposer(pane);
    }, (failure: unknown) => {
      if (alive.current) setError(failure instanceof Error ? failure.message : String(failure));
    }).finally(() => {
      pending.current = false;
      if (alive.current) setUpdating(undefined);
    });
  }

  function run(row: QueuedMessage) {
    if (!canSend(row) || row.id === editorId) return;
    send(row.id, (peer) => peer.call("chat.queue.send", { taskId, messageId: row.id,
      expectedTurn: active ? activeTurn : null }));
  }

  function send(id: string, action: (peer: BoardClient) => Promise<unknown>) {
    const reveal = captureSendReveal();
    invoke(id, async (peer) => {
      const result = await action(peer);
      if (result !== false) reveal();
      return result;
    }, true);
  }
  useImperativeHandle(ref, () => ({ sendHead() { if (rows[0]) run(rows[0]); } }));

  function endDrag() {
    grabbed.current = undefined;
    setDragging(undefined);
    setDrop(undefined);
  }

  function dragOver(event: DragEvent<HTMLLIElement>, row: QueuedMessage) {
    if (!grabbed.current || disabled || editorId || !event.dataTransfer.types.includes(queueItemType)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const box = event.currentTarget.getBoundingClientRect();
    const edge = event.clientY < box.top + box.height / 2 ? "before" : "after";
    setDrop((previous) => previous?.id === row.id && previous.edge === edge ? previous : { id: row.id, edge });
    const viewport = list.current?.getBoundingClientRect();
    if (list.current && viewport) {
      if (event.clientY < viewport.top + 18) list.current.scrollTop -= 8;
      else if (event.clientY > viewport.bottom - 18) list.current.scrollTop += 8;
    }
  }

  function dropOn(event: DragEvent<HTMLLIElement>, row: QueuedMessage) {
    if (!grabbed.current) return;
    event.preventDefault();
    const source = grabbed.current;
    const box = event.currentTarget.getBoundingClientRect();
    const direction = event.clientY < box.top + box.height / 2 ? "before" : "after";
    const same = event.dataTransfer.getData(queueItemType) === source;
    endDrag();
    if (same && source !== row.id && !editorId) {
      invoke(source, (peer) => peer.call("chat.queue.move", { taskId, direction, messageId: source, relativeTo: row.id }));
    }
  }

  const canSave = !!editor && !disabled && (!editor.leaseId || leaseReady) && editor.text.trim().length <= 100_000 &&
    (Boolean(editor.text.trim()) || Boolean(editor.attachments?.length));
  function saveEditor() {
    if (dictation.recording) {
      dictationSave.current = true;
      dictation.stop();
      return;
    }
    if (canSave) invoke(editorId!, save, true);
  }

  useEffect(() => {
    if (!saveAfterDictation || dictation.recording || disabled) return;
    setSaveAfterDictation(false);
    saveEditor();
  }, [saveAfterDictation, dictation.recording, disabled]);

  function cancelEditor() {
    dictation.cancel();
    close();
    refocusComposer();
  }

  if (!available) return null;
  return <section ref={root} data-chat-desktop-queue role="region" aria-label="排队消息" style={{
    alignSelf: "center", width: "100%", color: palette.ink, borderRadius: 9,
    border: `1px solid ${palette.edge}`, background: palette.canvas, boxSizing: "border-box",
  }}>
    <style>{`
      [data-chat-desktop-queue] .ab2-queue-button:not(:disabled):hover { background: ${palette.accentSoft} !important; color: ${palette.ink} !important; }
      [data-chat-desktop-queue] .ab2-queue-button:disabled { opacity: .45; cursor: default !important; }
      @media (hover: hover) {
        [data-chat-queue-tools] { opacity: 0; pointer-events: none; }
        [data-chat-queue-row]:hover [data-chat-queue-tools],
        [data-chat-queue-row]:focus-within [data-chat-queue-tools] { opacity: 1; pointer-events: auto; }
      }
    `}</style>
    <header style={{ padding: "3px 6px", minHeight: 31, display: "flex", alignItems: "center", gap: 4 }}>
      <button type="button" className="ab2-queue-button" style={{ ...queueButton, flex: 1, justifyContent: "flex-start", minWidth: 0, padding: "0 6px" }}
        aria-expanded={showRows} aria-controls={listId} disabled={!!editor || !rows.length}
        onClick={() => setFold({ prompt, open: !showRows })}>
        <span style={ellipsis}>{showRows ? paused ? "已暂停" : "已排队" : `${paused ? "已暂停 · " : ""}${rows.length} 条排队消息`}</span>
        <span style={{ display: "flex", transform: showRows ? "rotate(180deg)" : undefined }}><ComposerIcon name="chevron" size={12} /></span>
      </button>
      {paused && <>
        {advanced && <QueueButton icon="trash" text="清空" label="清空队列" disabled={disabled || !!editor || !rows.length}
          run={() => invoke("clear", (peer) => peer.call("chat.queue.remove", { taskId, messageIds: rows.map(({ id }) => id) }), true)} />}
        <QueueButton icon="play" text="继续发送" primary disabled={disabled || active || prompt || !!editor || !rows.length}
          run={() => send("resume", (peer) => peer.call("chat.queue.resume", { taskId }))} />
      </>}
    </header>
    <ul ref={list} id={listId} hidden={!showRows} aria-label="排队消息列表"
      style={{ margin: 0, padding: "0 5px 4px", listStyle: "none", overflowY: "auto",
        maxHeight: editor ? "min(280px, 35vh)" : "min(178px, 23vh)" }}>
      {listed.map((row, index) => <li key={row.id} data-chat-queue-row data-queued-message-id={row.id}
        onDragOver={(event) => dragOver(event, row)} onDrop={(event) => dropOn(event, row)}
        style={{ position: "relative", minWidth: 0, opacity: dragging === row.id ? 0.5 : undefined }}>
        {dragging && drop?.id === row.id && dragging !== row.id && <div aria-hidden style={{
          position: "absolute", zIndex: 1, left: 3, right: 3, [drop.edge === "before" ? "top" : "bottom"]: 0,
          borderTop: `2px solid ${palette.accent}`, pointerEvents: "none",
        }} />}
        {editor?.id === row.id ? <div data-chat-queue-editor style={{ padding: 6, display: "grid", gap: 6 }}>
          <div style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12, color: palette.muted }}>
            <ComposerIcon name="pencil" size={13} />正在编辑消息
          </div>
          <div style={{ border: `1px solid ${palette.edge}`, borderRadius: 8, padding: 6, background: palette.paper }}>
            {visible && dictation.recording && <DesktopDictationStatus dictation={dictation} />}
            <PromptField ref={field} value={editor.text} disabled={!!updating} label="编辑排队消息" caret={noKeys}
              change={(text) => setEditor((current) => current && current.id === editorId ? { ...current, text } : current)}
              keys={(key, { shift, command }) => {
                if (key === "Escape" && !updating) { cancelEditor(); return true; }
                if (key === "Enter" && (!shift || command)) { saveEditor(); return true; }
                return false;
              }}
              receive={(files) => invoke(editor.id, async () =>
                appendAttachments(editor.id, await browserAttachments(files, 3 - (editor.attachments?.length ?? 0))))} />
            {!!editor.attachments?.length && <div style={{ ...actionRow, flexWrap: "wrap" }}>
              {editor.attachments.map((file, index) => <QueueButton key={index} icon="close" text={file.name} label={`移除 ${file.name}`}
                disabled={!!updating} run={() => setEditor((current) => current && current.id === editorId
                  ? { ...current, attachments: current.attachments?.filter((_, i) => index !== i) } : current)} />)}
            </div>}
            <div style={actionRow}>
              <QueueButton icon="plus" label="给排队消息添加附件" disabled={disabled || (editor.attachments?.length ?? 0) >= 3}
                run={() => invoke(editor.id, async () => appendAttachments(editor.id, await chooseAttachments()))} />
              <span style={{ flex: 1 }} />
              {voiceClient && <DesktopDictationButton dictation={dictation} label="队列语音输入" />}
              {uncertain && <QueueButton text="放回输入框" run={() => { returnVanishedDraft(); refocusComposer(); }} />}
              <QueueButton text="取消" disabled={!!updating} run={cancelEditor} />
              <QueueButton text="保存" primary disabled={!canSave && !dictation.recording} run={saveEditor} />
            </div>
          </div>
        </div> : <QueueRow row={row} active={active} locked={disabled} canSend={canSend(row)} send={() => run(row)}
          blockEdit={blockEdit}
          edit={() => {
            lockFocus.current = true;
            invoke(row.id, (peer) => begin(peer, row));
          }} editingElsewhere={!!editor}
          remove={() => invoke(row.id, (peer) => peer.call("chat.queue.remove", { taskId, messageId: row.id }), true)}
          grip={rows.length > 1 && !editor && <button type="button" className="ab2-queue-button" style={{ ...queueButton, cursor: "grab" }}
            title="拖动排序，或按上、下方向键" aria-label={`移动排队消息 ${queueLine(row).slice(0, 60)}`} aria-disabled={disabled}
            draggable={advanced && !disabled}
            onDragStart={(event) => {
              if (!advanced || disabled) { event.preventDefault(); return; }
              grabbed.current = row.id;
              setDragging(row.id);
              event.dataTransfer.setData(queueItemType, row.id);
              event.dataTransfer.effectAllowed = "move";
              const card = event.currentTarget.closest("li");
              if (card) event.dataTransfer.setDragImage(card, 10, 12);
            }}
            onDragEnd={endDrag}
            onKeyDown={(event) => {
              if (disabled || event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
              event.preventDefault();
              const direction = event.key === "ArrowUp" ? "up" : "down";
              if (index + (direction === "up" ? -1 : 1) < 0 || index + (direction === "up" ? -1 : 1) >= rows.length) return;
              invoke(row.id, (peer) => peer.call("chat.queue.move", { taskId, messageId: row.id, direction }));
            }}><ComposerIcon name="grip" size={14} /></button>} />}
      </li>)}
      {editor && !rows.some(({ id }) => id === editorId) && <li style={{ padding: 7 }}>
        <Text>该消息已离开队列</Text>
        <View style={{ paddingVertical: 5 }}><Text selectable>{editor.text}</Text></View>
        <QueueButton text="放回输入框" run={() => { returnVanishedDraft(); refocusComposer(); }} />
        <QueueButton text="关闭编辑" run={() => { close(); refocusComposer(); }} />
      </li>}
    </ul>
    {showRows && !!clippedRows && <div style={{ padding: "0 7px 4px" }}>
      <QueueButton text={showAll ? "收起其余消息" : `还有 ${clippedRows} 条`} expanded={showAll} controls={listId}
        run={() => setShowAll(!showAll)} />
    </div>}
    {error && <div style={{ padding: 5 }}><ErrorText error={error} /></div>}
  </section>;
});

function queueLine(row: QueuedMessage) {
  return row.text.trim() || row.attachments?.map(({ name }) => name).join("、") || "";
}

function QueueRow({ row, active, locked, editingElsewhere, canSend, blockEdit, grip, send, edit, remove }: {
  row: QueuedMessage; active: boolean; locked: boolean; editingElsewhere: boolean; canSend: boolean; grip: ReactNode;
  blockEdit: boolean; send(): void; edit(): void; remove(): void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  const line = useRef<HTMLDivElement>(null);
  const textId = useId();
  const text = queueLine(row);
  useLayoutEffect(() => {
    const node = line.current;
    if (!node || expanded) return;
    const measure = () => setClipped(node.scrollWidth > node.clientWidth || /\n/u.test(text));
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, [text, expanded, canSend, active]);
  return <div style={{ ...actionRow, minHeight: 30, padding: "0 4px", alignItems: expanded ? "flex-start" : "center" }}>
    {grip || <span style={{ display: "flex", padding: "0 4px" }}><ComposerIcon name="queue" size={13} /></span>}
    <div ref={line} id={textId} title={expanded ? undefined : text}
      style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: "20px", ...(expanded
        ? { whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 138, overflowY: "auto" } : ellipsis) }}>{text}</div>
    <div data-chat-queue-tools style={{ ...actionRow, flexShrink: 0 }}>
      <QueueButton icon="pencil" label="编辑排队消息" disabled={locked || blockEdit || editingElsewhere} run={edit} />
      <QueueButton icon="trash" label="删除排队消息" disabled={locked} run={remove} />
    </div>
    {!!row.attachments?.length && <span title={row.attachments.map(({ name }) => name).join("\n")}
      style={{ ...actionRow, color: palette.muted, fontSize: 11, whiteSpace: "nowrap" }}>
      <ComposerIcon name="file" size={12} />{row.attachments.length}
    </span>}
    {(clipped || expanded) && <QueueButton icon="chevron" label={expanded ? "收起排队消息" : "展开排队消息"}
      expanded={expanded} controls={textId} run={() => setExpanded(!expanded)} />}
    {canSend && <QueueButton icon={active ? "steer" : "sendNow"} text={active ? "立即发送" : "发送"}
      label={active ? "立即发送到当前回合" : "现在发送"} disabled={locked} run={send} />}
  </div>;
}

function QueueButton({ text, icon, label, disabled, primary, expanded, controls, run }: {
  text?: string; icon?: Parameters<typeof ComposerIcon>[0]["name"]; label?: string; disabled?: boolean; primary?: boolean;
  expanded?: boolean; controls?: string; run(): void;
}) {
  return <button type="button" className={primary ? undefined : "ab2-queue-button"} aria-label={label}
    aria-expanded={expanded} aria-controls={controls} title={label ?? text} disabled={disabled} onClick={run}
    style={{ ...queueButton, padding: text ? "0 7px" : "0 4px",
      ...(primary && { background: palette.accent, color: palette.paper, opacity: disabled ? 0.45 : 1 }) }}>
    {icon && <span style={{ display: "flex", transform: expanded ? "rotate(180deg)" : undefined }}>
      <ComposerIcon name={icon} size={13} color={primary ? palette.paper : undefined} /></span>}
    {text}
  </button>;
}

const actionRow: CSSProperties = { display: "flex", alignItems: "center", gap: 3 };
const ellipsis: CSSProperties = { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" };
const queueButton: CSSProperties = { ...actionRow, justifyContent: "center", flexShrink: 0, minWidth: 23, minHeight: 25,
  color: palette.secondary, background: "transparent", border: 0, borderRadius: 5, cursor: "pointer", font: "inherit", fontSize: 12 };
