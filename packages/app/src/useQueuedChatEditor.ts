import { randomUUID } from "expo-crypto";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { DaemonResponseError, type BoardClient } from "@agentboard2/client";
import type { ChatAttachment, QueuedMessage } from "@agentboard2/protocol";
import { restoreDetachedQueueEdit, stashDetachedQueueEdit, type Draft, type RecoveredQueueDraft } from "./chatDrafts";
import { detachedQueuedDraft, queuedDraftKey, savedQueuedDraftKey, unsavedQueuedDraft, type QueueBody } from "./queuedChatDraft";

type Editor = QueuedMessage & { leaseId?: string; original: QueueBody };
type Lease = { taskId: string; messageId: string; leaseId: string };
type Attempt = { leaseId?: string; draft: QueueBody; receipts: boolean };
export type QueueEditorSnapshot = { editor: Editor; attempt?: Attempt; session?: string; connected?: BoardClient };
export type QueueEditorMove = {
  arrive(): QueueEditorSnapshot | undefined;
  depart(snapshot: QueueEditorSnapshot): boolean;
};

export function useQueuedChatEditor({ client, taskId, rows, advanced, receipts, reportError, returnDraft, draftKey, move }: {
  client?: BoardClient; taskId: string; rows: readonly QueuedMessage[]; advanced?: boolean; receipts?: boolean;
  draftKey?: string;
  move?: QueueEditorMove;
  reportError(error?: string): void;
  returnDraft(draft: Draft, notice: string, id?: string): void;
}) {
  const [editor, setEditor] = useState<Editor>();
  const [leaseReady, setLeaseReady] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const editing = useRef(editor);
  editing.current = editor;
  const attempted = useRef<Attempt>(undefined);
  const draftSession = useRef<string>(undefined);
  const moveTarget = useRef(move);
  moveTarget.current = move;
  const transferredLease = useRef<string>(undefined);
  const attachmentRecovery = useRef<{ messageId: string; notice: string }>(undefined);
  const mounted = useRef(true);
  const connected = useRef(client);
  const finishing = useRef(false);
  const acquiredOn = useRef<BoardClient>(undefined);
  const pendingRelease = useRef(new Map<string, Lease>());
  const verifyLease = useRef<((online: BoardClient) => Promise<boolean>) | undefined>(undefined);
  const checkReceipt = useRef<((online: BoardClient) => Promise<boolean>) | undefined>(undefined);
  connected.current = client;
  const leaseId = editor?.leaseId;
  const editedId = editor?.id;
  const original = editor?.original;
  const editorGone = !!editor && !rows.some(({ id }) => id === editor.id);
  const close = useCallback((recovery?: RecoveredQueueDraft) => {
    if (draftKey && draftSession.current) {
      void restoreDetachedQueueEdit(draftKey, draftSession.current, recovery)
        .catch(() => reportError("无法更新设备上的排队草稿"));
    }
    finishing.current = true;
    editing.current = undefined;
    attempted.current = undefined;
    draftSession.current = undefined;
    attachmentRecovery.current = undefined;
    setEditor(undefined);
    setLeaseReady(false);
    setUncertain(false);
  }, [draftKey, reportError]);

  const moveDraft = useCallback((draft: Editor, base: QueueBody, notice: string) => {
    const unsaved = draftKey ? detachedQueuedDraft(draft, base) : unsavedQueuedDraft(draft, base);
    const id = draftSession.current;
    close({ draft: unsaved, notice, id });
    attachmentRecovery.current = { messageId: draft.id, notice };
    reportError(undefined);
    if (unsaved.text || unsaved.attachments.length) returnDraft(unsaved, notice, id);
  }, [close, draftKey, reportError, returnDraft]);

  const release = useCallback(async (online: BoardClient, lease: Lease) => {
    pendingRelease.current.set(lease.leaseId, lease);
    try {
      await online.call("chat.queue.editLease", { ...lease, action: "release" });
      pendingRelease.current.delete(lease.leaseId);
    } catch {
      // A new connection retries the release using the same lease ID.
    }
  }, []);

  useLayoutEffect(() => {
    mounted.current = true;
    const snapshot = moveTarget.current?.arrive();
    if (snapshot) {
      editing.current = snapshot.editor;
      attempted.current = snapshot.attempt;
      draftSession.current = snapshot.session;
      acquiredOn.current = snapshot.connected;
      setEditor(snapshot.editor);
    }
    return () => {
      mounted.current = false;
      const editor = editing.current;
      if (editor && moveTarget.current?.depart({ editor, attempt: attempted.current, session: draftSession.current,
        connected: connected.current ?? acquiredOn.current })) transferredLease.current = editor.leaseId;
    };
  }, []);

  const checkpoint = useCallback(async () => {
    if (!mounted.current) return;
    const current = editing.current;
    const id = draftSession.current;
    if (!draftKey || !id || !current) return;
    const attempt = attempted.current;
    const unsaved = detachedQueuedDraft(current, current.original);
    if (!attempt && !unsaved.text && !unsaved.attachments.length) {
      await restoreDetachedQueueEdit(draftKey, id);
      return;
    }
    await stashDetachedQueueEdit(draftKey, {
      id, messageId: current.id, leaseId: current.leaseId, unsaved,
      attempt: attempt && { saved: detachedQueuedDraft(current, attempt.draft), receipts: attempt.receipts,
        bodyKey: attempt.receipts ? undefined : savedQueuedDraftKey(attempt.draft) },
    });
  }, [draftKey]);

  useLayoutEffect(() => {
    if (!editor || !draftKey) return;
    void checkpoint().catch(() => reportError("无法在设备上保存排队草稿"));
  }, [checkpoint, draftKey, editor, reportError]);

  useEffect(() => {
    if (!editedId || !leaseId || !original) return;
    let open = true;
    const params = { taskId, messageId: editedId, leaseId };
    const base = original;
    const openedWith = acquiredOn.current;
    let warned = false;
    let chain: Promise<unknown> = Promise.resolve();
    function giveBack(base: QueueBody, notice: string) {
      const draft = editing.current;
      if (!open || !draft || draft.leaseId !== leaseId) return;
      moveDraft(draft, base, notice);
    }
    async function saved(online: BoardClient) {
      const attempt = attempted.current;
      if (!open || !attempt || attempt.leaseId !== leaseId) return false;
      const confirmed = receipts && attempt.receipts
        ? await online.call("chat.queue.editStatus", params)
        : await online.call("chat.page", { taskId }).then(({ queued, messages }) => {
          const row = queued?.find(({ id }) => id === editedId) ?? messages.find(({ id, role }) => id === editedId && role === "user");
          return !!row && queuedDraftKey(row) === savedQueuedDraftKey(attempt.draft);
        });
      if (!confirmed) return false;
      const draft = editing.current;
      if (!open || !draft || draft.leaseId !== leaseId || attempted.current !== attempt) return true;
      if (queuedDraftKey(draft) !== queuedDraftKey(attempt.draft)) {
        const next = { ...params, leaseId: randomUUID() };
        let stored;
        try {
          stored = await online.call("chat.queue.editLease", { ...next, action: "acquire" });
        } catch (error) {
          void release(online, next);
          if (!(error instanceof DaemonResponseError)) throw error;
        }
        const latest = editing.current;
        if (stored && open && latest && latest.leaseId === leaseId && queuedDraftKey(stored) === savedQueuedDraftKey(attempt.draft)) {
          attempted.current = undefined;
          finishing.current = false;
          acquiredOn.current = online;
          const rebased = { ...latest, leaseId: next.leaseId, original: stored };
          editing.current = rebased;
          setEditor(rebased);
          setLeaseReady(true);
          setUncertain(false);
          reportError(undefined);
          return true;
        }
        if (stored) void release(online, next);
      }
      giveBack(attempt.draft, "本次提交已保存，之后的编辑已放回输入框。");
      return true;
    }
    checkReceipt.current = saved;
    function verify(online: BoardClient) {
      const result = chain.then(async () => {
        if (!open || editing.current?.leaseId !== leaseId || await saved(online)) return false;
        if (!open || editing.current?.leaseId !== leaseId) return false;
        try {
          await online.call("chat.queue.editLease", { ...params, action: "renew" });
        } catch (error) {
          if (!open || editing.current?.leaseId !== leaseId) return false;
          if (!(error instanceof DaemonResponseError)) throw error;
          setLeaseReady(false);
          const { queued } = await online.call("chat.page", { taskId });
          const current = queued?.find(({ id }) => id === editedId);
          if (!open || editing.current?.leaseId !== leaseId || await saved(online)) return false;
          if (!current || queuedDraftKey(current) !== queuedDraftKey(base)) {
            const attempt = attempted.current;
            if (attempt && attempt.leaseId === leaseId && !(receipts && attempt.receipts)) {
              setUncertain(true);
              reportError("旧版主机无法确认上次保存。你可以把编辑内容放回输入框。");
              return false;
            }
            giveBack(base, current ? "排队消息已在另一端修改，你的编辑已放回输入框。"
              : "此消息已发送或移除，你的编辑已放回输入框。");
            return false;
          }
          let row;
          try {
            row = await online.call("chat.queue.editLease", { ...params, action: "acquire" });
          } catch (failure) {
            if (await saved(online)) return false;
            throw failure;
          }
          if (!row || queuedDraftKey(row) !== queuedDraftKey(base)) {
            giveBack(base, "排队消息已在另一端修改，你的编辑已放回输入框。");
            return false;
          }
        }
        if (!open || editing.current?.leaseId !== leaseId) return false;
        setLeaseReady(true);
        setUncertain(false);
        return true;
      });
      chain = result.catch(() => {});
      return result;
    }
    verifyLease.current = verify;
    function refresh() {
      const online = connected.current;
      if (!open || !online || finishing.current) return;
      void verify(online).then((held) => {
        if (held && open && warned) {
          warned = false;
          reportError(undefined);
        }
      }, (error: unknown) => {
        if (open) {
          warned = true;
          setLeaseReady(false);
          reportError(error instanceof Error ? error.message : "暂时无法续期消息编辑");
        }
      });
    }
    const timer = setInterval(refresh, 30_000);
    const state = Platform.OS === "web" ? undefined : AppState.addEventListener("change", (next) => {
      if (next === "active") refresh();
    });
    if (Platform.OS === "web") window.addEventListener("focus", refresh);
    return () => {
      open = false;
      clearInterval(timer);
      state?.remove();
      if (Platform.OS === "web") window.removeEventListener("focus", refresh);
      verifyLease.current = undefined;
      checkReceipt.current = undefined;
      void chain.then(() => {
        if (transferredLease.current === leaseId) return;
        const peer = connected.current ?? openedWith;
        if (peer) void release(peer, params);
      });
    };
  }, [taskId, editedId, leaseId, original, receipts, release, moveDraft, reportError]);

  useEffect(() => {
    if (!client) return;
    for (const lease of pendingRelease.current.values()) void release(client, lease);
  }, [client, release]);

  useEffect(() => {
    if (!client) return;
    if (!verifyLease.current || finishing.current) return;
    setLeaseReady(false);
    let current = true;
    void verifyLease.current(client).then(
      (held) => { if (held && current) reportError(undefined); },
      (error: unknown) => { if (current) reportError(error instanceof Error ? error.message : String(error)); },
    );
    return () => { current = false; };
  }, [client, editorGone, leaseId, reportError]);

  async function begin(online: BoardClient, row: QueuedMessage) {
    finishing.current = false;
    attachmentRecovery.current = undefined;
    draftSession.current = randomUUID();
    if (!advanced) { if (mounted.current) setEditor({ ...row, original: row }); return; }
    const leaseId = randomUUID();
    const params = { taskId, messageId: row.id, leaseId };
    let current: QueuedMessage | null;
    try {
      current = await online.call("chat.queue.editLease", { ...params, action: "acquire" });
    } catch (error) {
      void release(connected.current ?? online, params);
      throw error;
    }
    if (current && mounted.current) {
      acquiredOn.current = online;
      setLeaseReady(true);
      setEditor({ ...current, leaseId, original: current });
    } else {
      await release(connected.current ?? online, params);
    }
  }

  async function save(online: BoardClient) {
    if (!editor) return true;
    finishing.current = true;
    const existing = attempted.current;
    const draft = existing?.draft ?? { text: editor.text, attachments: editor.attachments };
    try {
      if (editor.leaseId) {
        if (!verifyLease.current) throw new Error("编辑已结束，请重新打开排队消息");
        if (!await verifyLease.current(online) || !mounted.current) return !editing.current;
      }
      attempted.current = { leaseId: editor.leaseId, draft, receipts: !!(editor.leaseId && receipts) };
      await checkpoint();
      if (!mounted.current) return false;
      await online.call("chat.queue.edit", { taskId, messageId: editor.id, leaseId: editor.leaseId, draft });
      const latest = editing.current;
      if (mounted.current && latest?.id === editor.id && latest.leaseId === editor.leaseId) {
        if (queuedDraftKey(latest) !== queuedDraftKey(draft) &&
          await checkReceipt.current?.(connected.current ?? online).catch(() => false)) return !editing.current;
        moveDraft(latest, draft, "本次提交已保存，之后的编辑已放回输入框。");
      }
      return !editing.current;
    } catch (error) {
      if (!mounted.current) return false;
      if (await checkReceipt.current?.(connected.current ?? online).catch(() => false)) return !editing.current;
      if (!mounted.current) return false;
      if (error instanceof DaemonResponseError) {
        attempted.current = undefined;
        await checkpoint().catch(() => reportError("无法在设备上保存排队草稿"));
      }
      finishing.current = false;
      throw error;
    }
  }

  function appendAttachments(messageId: string, attachments: ChatAttachment[]) {
    if (!mounted.current || !attachments.length) return;
    const current = editing.current;
    if (current?.id === messageId) {
      const next = { ...current, attachments: [...current.attachments ?? [], ...attachments].slice(0, 3) };
      editing.current = next;
      setEditor(next);
    } else if (attachmentRecovery.current?.messageId === messageId) {
      returnDraft({ text: "", attachments }, attachmentRecovery.current.notice);
    }
  }

  function returnVanishedDraft() {
    const draft = editing.current;
    if (draft) moveDraft(draft, draft.original, "排队消息的编辑已放回输入框。");
  }

  return { editor, setEditor, leaseReady, uncertain, begin, save, close, appendAttachments, returnVanishedDraft };
}
