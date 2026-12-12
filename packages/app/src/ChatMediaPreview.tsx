import { Buffer } from "buffer";
import { useEvent } from "expo";
import { randomUUID } from "expo-crypto";
import { File, FileMode, Paths } from "expo-file-system";
import { useVideoPlayer, VideoView } from "expo-video";
import { createContext, useEffect, useState } from "react";
import { Image, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import type { ChatMedia } from "./chatMedia";
import { chatWorkspaceFilePath } from "./desktopChatFileLink";
import { workspaceFileChunks } from "./downloadChatWorkspaceFile";
import { ComposerIcon } from "./ComposerIcons";
import { Dialog, ErrorText, palette, Pending } from "./ui";

export const ChatMediaContext = createContext<((media: ChatMedia) => void) | undefined>(undefined);

export function ChatMediaTile({ media, open }: { media: ChatMedia; open(): void }) {
  const [broken, setBroken] = useState<string>();
  const image = media.kind === "image" && "uri" in media.source ? media.source.uri : undefined;
  const label = media.kind === "video" ? "预览视频" : "预览图片";
  return <Pressable accessibilityRole="button" accessibilityLabel={`${label} ${media.name}`} onPress={open} style={styles.tile}>
    {image && image !== broken ?
      <Image source={{ uri: image }} resizeMode="contain" style={styles.thumbnail} onError={() => setBroken(image)} /> :
      <ComposerIcon name={media.kind === "video" ? "play" : "photo"} size={20} color={palette.accent} />}
    <Text numberOfLines={1} style={styles.label}>{media.name}</Text>
  </Pressable>;
}

export function ChatMediaPreview({ media, client, taskId, cwd, close }: {
  media: ChatMedia; client?: BoardClient; taskId: string; cwd: string; close(): void;
}) {
  const { height, width } = useWindowDimensions();
  const [preview, setPreview] = useState<{ uri?: string; error?: string; progress?: number }>({});
  const path = "path" in media.source ? media.source.path : undefined;
  const uri = "uri" in media.source ? media.source.uri : preview.uri;
  useEffect(() => {
    if (path === undefined) return;
    setPreview({});
    let live = true;
    let finished = false;
    const current = () => live;
    let dispose: (() => void) | undefined;
    const cleanup = () => {
      try { dispose?.(); } catch { /* The cache can be evicted while a preview is closing. */ }
      dispose = undefined;
    };
    void (async () => {
      if (!client) throw new Error("主机离线，无法读取工作区文件");
      const within = chatWorkspaceFilePath(path, cwd);
      if (!within) throw new Error("请选择当前工作区内的媒体文件");
      if (media.kind === "image") {
        const image = await client.call("chat.image", { taskId, path: within.path });
        if (live && image.kind === "image") setPreview({ uri: `data:${image.mimeType};base64,${image.data}` });
        return;
      }
      const target = { taskId, path: within.path };
      const first = await client.call("chat.workspace.download", { ...target, offset: 0 });
      if (!live) return;
      if (first.size === 0) throw new Error("视频文件为空");
      if (first.size > 100 * 1024 * 1024) throw new Error("工作区视频预览上限为 100 MB");
      const chunks = workspaceFileChunks(client, target, first, current);
      const collect = async (write: (bytes: Uint8Array<ArrayBuffer>) => void) => {
        for await (const chunk of chunks) {
          if (!live) return;
          const bytes = new Uint8Array(Buffer.from(chunk.data, "base64"));
          if (bytes.length !== chunk.bytes) throw new Error("视频数据不完整");
          write(bytes);
          setPreview({ progress: Math.round((chunk.offset + chunk.bytes) / first.size * 100) });
        }
      };
      if (Platform.OS === "web") {
        const bytes: Uint8Array<ArrayBuffer>[] = [];
        await collect((part) => bytes.push(part));
        if (!live) return;
        const url = URL.createObjectURL(new Blob(bytes, { type: media.mimeType }));
        dispose = () => URL.revokeObjectURL(url);
        setPreview({ uri: url });
      } else {
        const file = new File(Paths.cache, `agentboard2-video-${randomUUID()}.${media.extension}`);
        file.create();
        dispose = () => { if (file.exists) file.delete(); };
        const handle = file.open(FileMode.WriteOnly);
        try { await collect((part) => handle.writeBytes(part)); }
        finally { handle.close(); }
        if (live) setPreview({ uri: file.uri });
      }
    })().catch((error: unknown) => {
      cleanup();
      if (live) setPreview({ error: error instanceof Error ? error.message : String(error) });
    }).finally(() => {
      finished = true;
      if (!live) cleanup();
    });
    return () => {
      live = false;
      if (finished) cleanup();
    };
  }, [client, cwd, media, path, taskId]);
  const stageHeight = Math.round(Math.min(height * 0.65, width * 0.65, 540));
  return <Dialog title={media.kind === "video" ? "视频预览" : "图片预览"} subtitle={media.name} close={close} maxWidth={950} compact>
    <View style={[styles.stage, { height: stageHeight }]}>
      {preview.error ? <ErrorText error={preview.error} /> : uri ?
        media.kind === "video" ? <ChatVideo uri={uri} /> :
          <Image source={{ uri }} accessibilityLabel={media.name} resizeMode="contain" style={styles.player}
            onError={() => setPreview({ error: "无法加载此图片" })} /> :
        <Pending label={preview.progress === undefined ? "正在读取媒体" : `正在读取视频 ${preview.progress}%`} />}
    </View>
  </Dialog>;
}

function ChatVideo({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri);
  const { status } = useEvent(player, "statusChange", { status: player.status });
  if (status === "error") return <ErrorText error="无法播放此视频，请检查链接或视频格式" />;
  return <VideoView player={player} nativeControls playsInline contentFit="contain"
    fullscreenOptions={{ enable: true }} style={styles.player} />;
}

const styles = StyleSheet.create({
  stage: { width: "100%", borderRadius: 8, overflow: "hidden", backgroundColor: "#121319", justifyContent: "center", alignItems: "center" },
  player: { width: "100%", height: "100%" },
  tile: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", maxWidth: "100%", gap: 10,
    borderWidth: 1, borderColor: palette.edge, backgroundColor: palette.paper, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 9 },
  thumbnail: { width: 84, height: 58 },
  label: { flexShrink: 1, color: palette.accent, fontSize: 13, fontWeight: "600" },
});
