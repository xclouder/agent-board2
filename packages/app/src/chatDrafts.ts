import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { Directory, File, Paths } from "expo-file-system";
import { Buffer } from "buffer";
import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";
import type { ChatAttachment, Message } from "@agentboard2/protocol";

export type Draft = { text: string; attachments: ChatAttachment[] };
export type PendingRewind = { id: string; epoch?: number; total?: number; recoveryOnly?: boolean; entry: Pick<Message, "id" | "text" | "attachments"> };
export type RecoveredQueueDraft = { draft: Draft; notice: string; id?: string };
export type DetachedQueueEdit = {
  id: string; messageId: string; leaseId?: string; unsaved: Draft;
  attempt?: { saved: Draft; receipts?: boolean; bodyKey?: string };
};
export type StoredDraft = Draft & { delivery?: { id: string; intent: "queue" | "steer" | "revise"; command?: "compact" | "clear" }; rewind?: PendingRewind;
  queueRecovery?: RecoveredQueueDraft[]; detachedQueueEdit?: DetachedQueueEdit };
export const emptyDraft: Draft = { text: "", attachments: [] };
export const chatDraftKey = (machine: string, id: string) => `agentboard2:draft:${machine}:${id}`;

function getDraftFile(key: string) {
  const directory = new Directory(Paths.document, "agentboard2-drafts");
  directory.create({ intermediates: true, idempotent: true });
  return new File(directory, encodeURIComponent(key) + ".json");
}

export async function readDraft(key: string): Promise<string | null> {
  if (Platform.OS === "web") {
    const draft = await webDraft(key);
    return draft ? JSON.stringify(draft) : null;
  }
  const file = getDraftFile(key);
  return file.exists ? file.text() : null;
}

export async function writeDraft(key: string, draft: StoredDraft, consumedRecoveries?: ReadonlySet<string>): Promise<void> {
  if (Platform.OS === "web") {
    const consumed = new Set(consumedRecoveries);
    await updateWebDraft(key, ({ detachedQueueEdit, queueRecovery }) => ({ ...draft, detachedQueueEdit,
      queueRecovery: queueRecovery?.filter((item) => !consumed.has(queueRecoveryKey(item))) }));
  } else {
    const file = getDraftFile(key);
    if (hasDraftContent(draft)) file.write(JSON.stringify(draft));
    else if (file.exists) file.delete();
  }
}

function hasDraftContent(draft: StoredDraft) {
  return draft.text || draft.attachments.length || draft.rewind || draft.queueRecovery?.length || draft.detachedQueueEdit;
}

function legacyWebDraft(key: string): StoredDraft | undefined {
  try {
    const saved = window.localStorage.getItem(key);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (typeof parsed?.text === "string" && Array.isArray(parsed.attachments)) return parsed;
    }
  } catch { /* The legacy store may be unavailable. */ }
}

let draftDatabase: Promise<IDBDatabase> | undefined;
function openDraftDatabase() {
  draftDatabase ??= new Promise((resolve, reject) => {
    const request = window.indexedDB.open("agentboard2-drafts", 1);
    request.onupgradeneeded = () => { request.result.createObjectStore("drafts"); };
    request.onsuccess = () => { resolve(request.result); };
    request.onerror = () => { reject(request.error); };
  });
  return draftDatabase;
}

async function webDraft(key: string): Promise<StoredDraft | undefined> {
  const database = await openDraftDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction("drafts").objectStore("drafts").get(key);
    request.onsuccess = () => { resolve(request.result ?? legacyWebDraft(key)); };
    request.onerror = () => { reject(request.error); };
  });
}

async function updateWebDraft(key: string, update: (saved: StoredDraft) => StoredDraft | undefined): Promise<boolean> {
  const database = await openDraftDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction("drafts", "readwrite");
    const store = transaction.objectStore("drafts");
    const request = store.get(key);
    let changed = false;
    request.onsuccess = () => {
      const draft = update(request.result ?? legacyWebDraft(key) ?? emptyDraft);
      if (!draft) return;
      changed = true;
      if (hasDraftContent(draft)) store.put(draft, key);
      else store.delete(key);
    };
    transaction.oncomplete = () => {
      if (changed) {
        try { window.localStorage.removeItem(key); } catch { /* Nothing can be migrated out of a blocked legacy store. */ }
      }
      resolve(changed);
    };
    transaction.onabort = () => { reject(transaction.error); };
  });
}

export function stashDetachedQueueEdit(key: string, edit: DetachedQueueEdit) {
  return updateWebDraft(key, (saved) => ({ ...saved, detachedQueueEdit: edit }));
}

export function queueRecoveryKey(recovery: RecoveredQueueDraft): string {
  return recovery.id ?? JSON.stringify(recovery.draft);
}

function appendQueueRecovery(items: RecoveredQueueDraft[] | undefined, recovery?: RecoveredQueueDraft) {
  if (!recovery || (!recovery.draft.text && !recovery.draft.attachments.length) || items?.some(({ id }) => id === recovery.id)) return items;
  return [...items ?? [], recovery];
}

export function stageQueueRecovery(key: string, recovery: RecoveredQueueDraft) {
  return updateWebDraft(key, (saved) => ({ ...saved, queueRecovery: appendQueueRecovery(saved.queueRecovery, recovery) }));
}

export function restoreDetachedQueueEdit(key: string, id: string, recovery?: RecoveredQueueDraft) {
  return updateWebDraft(key, (saved) => {
    if (saved.detachedQueueEdit?.id !== id) return;
    const queueRecovery = appendQueueRecovery(saved.queueRecovery, recovery);
    return { ...saved, queueRecovery, detachedQueueEdit: undefined };
  });
}

export async function choosePhotos(limit: number): Promise<ChatAttachment[]> {
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.99,
    allowsMultipleSelection: true, selectionLimit: limit });
  if (result.canceled) return [];
  return Promise.all(result.assets.slice(0, limit).map((asset) => {
    const file = new File(asset.uri);
    return readAttachment(file, asset.fileName ?? file.name, asset.mimeType ?? file.type, asset.fileSize);
  }));
}

export async function pasteAndroidFiles(limit: number): Promise<ChatAttachment[]> {
  const media = requireOptionalNativeModule<{
    clipboardFiles(): Promise<Array<{ uri: string; name: string; type: string }>>;
  }>("AgentBoardAndroidImageActions");
  if (!media?.clipboardFiles) throw new Error("请更新 Android 客户端后粘贴附件");
  const files = await media.clipboardFiles();
  if (!files.length) throw new Error("剪贴板中没有可读取的图片或文件，请使用添加附件");
  if (files.length > limit) throw new Error("每个任务最多添加 3 个附件");
  return Promise.all(files.map(({ uri, name, type }) => readAttachment(new File(uri), name, type)));
}

export async function chooseAttachments(limit?: number): Promise<ChatAttachment[]> {
  const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
  if (result.canceled) return [];
  if (limit !== undefined && result.assets.length > limit) throw new Error("每个任务最多添加 3 个附件");
  return Promise.all(result.assets.slice(0, 3).map(async (asset): Promise<ChatAttachment> => {
    const input = Platform.OS === "web" ? asset.file : new File(asset.uri);
    if (!input) throw new Error("无法读取附件");
    const type = asset.mimeType ?? ("type" in input ? input.type : undefined);
    return readAttachment(input, asset.name, type, asset.size);
  }));
}

export async function browserAttachments(files: globalThis.File[], limit = 3): Promise<ChatAttachment[]> {
  return Promise.all(files.slice(0, limit).map((file) => readAttachment(file, file.name, file.type)));
}

async function readAttachment(input: Pick<File, "text" | "arrayBuffer" | "size">, fileName: string, type?: string, size?: number): Promise<ChatAttachment> {
  const name = fileName.slice(0, 180);
  if (type === "image/png" || type === "image/jpeg" || type === "image/webp" || type === "image/gif") {
    if ((size ?? input.size ?? 0) > 2_000_000) throw new Error("图片附件需小于 2 MB");
    const bytes = await input.arrayBuffer();
    if (bytes.byteLength > 2_000_000) throw new Error("图片附件需小于 2 MB");
    return { kind: "image", name, mimeType: type, data: Buffer.from(bytes).toString("base64") };
  }
  if ((size ?? input.size ?? 0) > 100_000) throw new Error("文本附件需小于 100 KB");
  const text = await input.text();
  if (text.length > 100_000 || text.includes("\0")) throw new Error("请选择文本文件或支持的图片");
  return { kind: "text", name, text };
}
