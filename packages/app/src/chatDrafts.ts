import AsyncStorage from "@react-native-async-storage/async-storage";
import * as DocumentPicker from "expo-document-picker";
import { Directory, File, Paths } from "expo-file-system";
import { Buffer } from "buffer";
import { Platform } from "react-native";
import type { ChatAttachment } from "@agentboard2/protocol";

export type Draft = { text: string; attachments: ChatAttachment[] };
export type StoredDraft = Draft & { delivery?: { id: string; intent: "queue" | "steer" } };
export const emptyDraft: Draft = { text: "", attachments: [] };

function getDraftFile(key: string) {
  const directory = new Directory(Paths.document, "agentboard2-drafts");
  directory.create({ intermediates: true, idempotent: true });
  return new File(directory, encodeURIComponent(key) + ".json");
}

export async function readDraft(key: string): Promise<string | null> {
  if (Platform.OS === "web") return AsyncStorage.getItem(key);
  const file = getDraftFile(key);
  return file.exists ? file.text() : null;
}

export async function writeDraft(key: string, draft: StoredDraft): Promise<void> {
  const value = draft.text || draft.attachments.length ? JSON.stringify(draft) : undefined;
  if (Platform.OS === "web") {
    if (value) await AsyncStorage.setItem(key, value);
    else await AsyncStorage.removeItem(key);
  } else {
    const file = getDraftFile(key);
    if (value) file.write(value);
    else if (file.exists) file.delete();
  }
}

export async function chooseAttachments(): Promise<ChatAttachment[]> {
  const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
  if (result.canceled) return [];
  return Promise.all(result.assets.slice(0, 3).map(async (asset): Promise<ChatAttachment> => {
    const input = Platform.OS === "web" ? asset.file : new File(asset.uri);
    if (!input) throw new Error("无法读取附件");
    const name = asset.name.slice(0, 180);
    const type = asset.mimeType ?? ("type" in input ? input.type : undefined);
    if (type === "image/png" || type === "image/jpeg" || type === "image/webp" || type === "image/gif") {
      if ((asset.size ?? input.size ?? 0) > 2_000_000) throw new Error("图片附件需小于 2 MB");
      const bytes = await input.arrayBuffer();
      if (bytes.byteLength > 2_000_000) throw new Error("图片附件需小于 2 MB");
      return { kind: "image", name, mimeType: type, data: Buffer.from(bytes).toString("base64") };
    }
    if ((asset.size ?? input.size ?? 0) > 100_000) throw new Error("文本附件需小于 100 KB");
    const text = await input.text();
    if (text.length > 100_000 || text.includes("\0")) throw new Error("请选择文本文件或支持的图片");
    return { kind: "text", name, text };
  }));
}
