import { useEvent, requireOptionalNativeModule } from "expo";
import { randomUUID } from "expo-crypto";
import { useVideoPlayer, VideoView } from "expo-video";
import { createContext, useContext, useEffect, useState } from "react";
import { Image, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import type { ChatMedia } from "./chatMedia";
import { chatReadPath } from "./desktopChatFileLink";
import { AndroidChatImageViewer } from "./AndroidChatImageViewer";
import { DesktopSingleChatImage } from "./DesktopChatImageGallery";
import { AndroidFileTransfer } from "./AndroidFileTransfer";
import { desktopBridge } from "./connectionStorage";
import { openWorkspaceVideo, type VideoBridge } from "./workspaceVideo";
import { ComposerIcon } from "./ComposerIcons";
import { Dialog, ErrorText, palette, Pending } from "./ui";

const videoBridge = Platform.OS === "android"
  ? requireOptionalNativeModule<VideoBridge>("AgentBoardWorkspaceVideo") : desktopBridge?.video;

export const ChatThumbnailContext = createContext<((path: string) => Promise<string>) | undefined>(undefined);
export const ChatMediaContext = createContext<((media: ChatMedia) => void) | undefined>(undefined);

export function ChatMediaTile({ media, open }: { media: ChatMedia; open(media: ChatMedia): void }) {
  const [broken, setBroken] = useState<string>();
  const load = useContext(ChatThumbnailContext);
  const path = media.kind === "image" && "path" in media.source ? media.source.path : undefined;
  const [loaded, setLoaded] = useState<{ path: string; uri: string }>();
  useEffect(() => {
    if (!path || !load) return;
    let live = true;
    void load(path).then((uri) => { if (live) setLoaded({ path, uri }); }, () => {});
    return () => { live = false; };
  }, [load, path]);
  const image = media.kind === "image" && "uri" in media.source ? media.source.uri : loaded?.path === path ? loaded?.uri : undefined;
  const label = media.kind === "video" ? "预览视频" : "预览图片";
  return <Pressable accessibilityRole="button" accessibilityLabel={`${label} ${media.name}`}
    style={[styles.tile, media.kind === "image" && styles.imageTile]}
    onPress={() => open(media.kind === "image" && image && image !== broken ? { ...media, cachedUri: image } : media)}>
    {image && image !== broken ?
      <Image source={{ uri: image }} resizeMode="contain" style={styles.thumbnail} onError={() => setBroken(image)} /> :
      media.kind === "image" ? <View style={[styles.thumbnail, styles.placeholder]}>
        <ComposerIcon name="photo" size={20} color={palette.accent} />
      </View> : <ComposerIcon name="play" size={20} color={palette.accent} />}
    <Text numberOfLines={media.kind === "image" ? 2 : 1}
      style={[styles.label, media.kind === "image" && styles.caption]}>{media.name}</Text>
  </Pressable>;
}

export function ChatMediaPreview({ media, client, taskId, machineKey, cwd, close }: {
  media: ChatMedia; client?: BoardClient; taskId: string; machineKey: string; cwd: string; close(): void;
}) {
  const { height, width } = useWindowDimensions();
  const [preview, setPreview] = useState<{ uri?: string; error?: string }>({});
  const path = "path" in media.source ? media.source.path : undefined;
  const desktopImage = Platform.OS === "web" && media.kind === "image";
  const cached = media.kind === "image" ? media.cachedUri : undefined;
  const uri = "uri" in media.source ? media.source.uri : cached ?? preview.uri;
  useEffect(() => {
    if (path === undefined || desktopImage || cached) return;
    setPreview({});
    const controller = new AbortController();
    const { signal } = controller;
    const fail = (error: unknown) => {
      if (!signal.aborted) setPreview({ error: error instanceof Error ? error.message : String(error) });
    };
    void (async () => {
      if (!client) throw new Error("主机离线，无法读取工作区文件");
      const within = { path: chatReadPath(path, cwd) };
      if (media.kind === "image") {
        const image = await client.call("chat.image", { taskId, path: within.path });
        if (!signal.aborted && image.kind === "image") setPreview({ uri: `data:${image.mimeType};base64,${image.data}` });
        return;
      }
      if (!videoBridge) throw new Error("请更新客户端以播放工作区视频");
      const stream = await openWorkspaceVideo(client, { taskId, path: within.path }, media.mimeType,
        videoBridge, randomUUID(), signal, fail);
      if (stream && !signal.aborted) setPreview({ uri: stream });
    })().catch(fail);
    return () => controller.abort();
  }, [client, cwd, media, path, taskId, desktopImage, cached]);
  const transfer = path && <AndroidFileTransfer client={client} machineKey={machineKey} taskId={taskId} path={path} />;
  if (desktopImage) return <DesktopSingleChatImage entry={{ id: "media", name: media.name, source: media.source, cachedUri: cached }} close={close} />;
  if (media.kind === "image" && uri) {
    return <AndroidChatImageViewer image={{ name: media.name, uri }} close={close} actions={transfer} />;
  }
  const stageHeight = Math.round(Math.min(height * 0.65, width * 0.65, 540));
  return <Dialog title={media.kind === "video" ? "视频预览" : "图片预览"} subtitle={media.name} close={close} maxWidth={950} compact>
    <View style={[styles.stage, { height: stageHeight }]}>
      {preview.error ? <ErrorText error={preview.error} /> : uri ? <ChatVideo uri={uri} /> :
        <Pending label={media.kind === "video" ? "正在连接视频流…" : "正在读取图片…"} />}
    </View>
    {transfer}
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
  imageTile: { flexDirection: "column", width: 146, gap: 4 },
  thumbnail: { width: "100%", height: 90 },
  caption: { width: "100%", textAlign: "center", lineHeight: 18 },
  placeholder: { alignItems: "center", justifyContent: "center", backgroundColor: palette.canvas, borderRadius: 5 },
  label: { flexShrink: 1, color: palette.accent, fontSize: 13, fontWeight: "600" },
});
