import { Buffer } from "buffer";
import { randomUUID } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { requireOptionalNativeModule } from "expo";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Image, Modal, PanResponder, Platform, Pressable, StyleSheet, Text, View, type GestureResponderEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ChatAttachment } from "@agentboard2/protocol";
import { AndroidChatActionRows } from "./AndroidChatSheet";
import { ComposerIcon } from "./ComposerIcons";
import { containAndroidImage, fitAndroidImage, zoomAndroidImage, type ImagePoint, type ImageSize, type ImageView } from "./androidImageGeometry";

export type ChatImage = Extract<ChatAttachment, { kind: "image" }>;
type ImageAction = "copy" | "save" | "share";
const media = Platform.OS === "android" ? requireOptionalNativeModule<{
  copy(uri: string, mimeType: string, name: string): Promise<void>;
  share(uri: string, mimeType: string): Promise<void>;
  save(uri: string, mimeType: string, name: string): Promise<void>;
}>("AgentBoardAndroidImageActions") : null;
const initialView: ImageView = { x: 0, y: 0, zoom: 1 };
const extensions = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" } as const;
const stagedDirectory = /^(copy|save|share)-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u;
const imageCache = () => new Directory(Paths.cache, "agentboard2-chat-images");

const chatImageSource = (image: ChatImage) => ({ uri: `data:${image.mimeType};base64,${image.data}` });

export function AndroidChatImageThumbnail({ image, open }: { image: ChatImage; open(): void }) {
  const source = useMemo(() => chatImageSource(image), [image]);
  return <Pressable accessibilityRole="imagebutton" accessibilityLabel={`查看图片 ${image.name}`}
    onPress={open} style={styles.transcriptThumbnail}>
    <Image accessible={false} source={source} style={StyleSheet.absoluteFill} resizeMode="contain" />
  </Pressable>;
}

export function ChatDraftImageThumbnail({ image, open, remove }: { image: ChatImage; open(): void; remove?(): void }) {
  const source = useMemo(() => chatImageSource(image), [image]);
  return <View style={styles.draftThumbnail}>
    <Pressable accessibilityRole="button" accessibilityLabel={`预览图片 ${image.name}`} onPress={open} style={StyleSheet.absoluteFill}>
      <Image accessible={false} source={source} style={[StyleSheet.absoluteFill, styles.draftImage]} resizeMode="cover" />
    </Pressable>
    {remove && <Pressable accessibilityRole="button" accessibilityLabel={`移除 ${image.name}`} onPress={remove} style={styles.remove}>
      <ComposerIcon name="close" size={13} color="#171717" />
    </Pressable>}
  </View>;
}

function cleanImageCache(remove: (directory: Directory) => boolean) {
  try {
    const cache = imageCache();
    if (!cache.exists) return;
    for (const item of cache.list()) {
      if (!(item instanceof Directory) || !stagedDirectory.test(item.name)) continue;
      try { if (remove(item)) item.delete(); } catch { /* Cached files can be evicted concurrently. */ }
    }
  } catch { /* Cache access is best effort. */ }
}

function stageImage(image: ChatImage, operation: ImageAction) {
  const cache = imageCache();
  cache.create({ intermediates: true, idempotent: true });
  const directory = new Directory(cache, `${operation}-${randomUUID()}`);
  directory.create();
  try {
    const sanitized = image.name.replace(/\.[^.]+$/u, "").replace(/[\\/:*?"<>|\p{Cc}]/gu, "_").trim();
    let name = "";
    let bytes = 0;
    for (const character of sanitized) {
      bytes += Buffer.byteLength(character);
      if (bytes > 180) break;
      name += character;
    }
    name = name.trim().replace(/^\.+|\.+$/gu, "") || "AgentBoard2";
    const filename = `${name}.${extensions[image.mimeType]}`;
    const file = new File(directory, filename);
    file.write(new Uint8Array(Buffer.from(image.data, "base64")));
    return { directory, file, filename };
  } catch (error) {
    directory.delete();
    throw error;
  }
}

type ViewerImage = ChatImage | { name: string; uri: string };

export function AndroidChatImageViewer({ image, close, actions }: { image: ViewerImage; close(): void; actions?: ReactNode }) {
  const insets = useSafeAreaInsets();
  const [menu, setMenu] = useState(false);
  const [status, setStatus] = useState<string>();
  const action = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    cleanImageCache((item) => !item.name.startsWith("copy-") && (item.info().modificationTime ?? Infinity) < cutoff);
    return () => { alive.current = false; clearTimeout(timer.current); };
  }, []);
  const showStatus = (text: string) => {
    if (!alive.current) return;
    clearTimeout(timer.current);
    setStatus(text);
    timer.current = setTimeout(() => setStatus(undefined), 2200);
  };
  const run = async (operation: ImageAction) => {
    if (action.current || "uri" in image) return;
    action.current = true;
    setMenu(false);
    try {
      if (!media) throw new Error("图片操作不可用");
      if (operation === "save" && Number(Platform.Version) < 29) {
        showStatus("保存图片需要 Android 10 或更新版本");
        return;
      }
      const { directory, file, filename } = stageImage(image, operation);
      let keep = false;
      try {
        if (operation === "save") {
          await media.save(file.contentUri, image.mimeType, filename);
          showStatus("图片已保存");
        } else if (operation === "copy") {
          await media.copy(file.contentUri, image.mimeType, filename);
          keep = true;
          cleanImageCache((item) => item.name.startsWith("copy-") && item.uri !== directory.uri);
          showStatus("图片已复制");
        } else {
          await media.share(file.contentUri, image.mimeType);
          keep = true;
        }
      } finally {
        if (!keep) cleanImageCache((item) => item.uri === directory.uri);
      }
    } catch {
      showStatus(operation === "copy" ? "复制图片失败" : operation === "save" ? "保存图片失败" : "无法打开图片分享");
    } finally { action.current = false; }
  };

  return <Modal transparent animationType="fade" statusBarTranslucent navigationBarTranslucent
    onRequestClose={() => menu ? setMenu(false) : close()}>
    <View accessibilityViewIsModal style={[styles.viewer, { paddingTop: insets.top, paddingBottom: insets.bottom,
      paddingLeft: insets.left, paddingRight: insets.right }]}>
      <ImageCanvas image={image}>
        {media && "data" in image && <ViewerButton icon="shareImage" label="图片操作" onPress={() => setMenu(true)} />}
        <ViewerButton icon="close" label="关闭图片" onPress={close} />
      </ImageCanvas>
      {actions && <View style={{ paddingHorizontal: 16 }}>{actions}</View>}
      {status && <Text accessibilityLiveRegion="polite" style={[styles.toast, { bottom: insets.bottom + 16 }]}>{status}</Text>}
      {menu && <View accessibilityViewIsModal style={styles.overlay}>
        <Pressable accessibilityRole="button" accessibilityLabel="关闭图片操作" style={StyleSheet.absoluteFill} onPress={() => setMenu(false)} />
        <View style={[styles.actionSheet, { paddingBottom: insets.bottom + 7 }]}>
          <View style={styles.grabber} />
          <AndroidChatActionRows actions={[
            { icon: "copy", label: "复制图片", disabled: !media, run: () => void run("copy") },
            { icon: "download", label: "保存图片", disabled: !media, run: () => void run("save") },
            { icon: "shareImage", label: "分享…", disabled: !media, run: () => void run("share") },
          ]} />
        </View>
      </View>}
    </View>
  </Modal>;
}

function ViewerButton({ icon, label, onPress }: {
  icon: "shareImage" | "close" | "zoomIn" | "zoomOut" | "fitImage"; label: string; onPress(): void;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={styles.control}>
    <ComposerIcon name={icon} size={21} color="#171717" />
  </Pressable>;
}

const point = (touch: { locationX: number; locationY: number }): ImagePoint => ({ x: touch.locationX, y: touch.locationY });
const touchPoints = (event: GestureResponderEvent) => event.nativeEvent.touches
  .map((touch) => ({ ...point(touch), id: String(touch.identifier) }))
  .sort((a, b) => a.id.localeCompare(b.id));
const distance = (a: ImagePoint, b: ImagePoint) => Math.hypot(a.x - b.x, a.y - b.y);
const center = (a: ImagePoint, b: ImagePoint) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

function ImageCanvas({ image, children }: { image: ViewerImage; children: ReactNode }) {
  const [viewport, setViewport] = useState<ImageSize>();
  const [natural, setNatural] = useState<ImageSize>();
  const [visible, setVisible] = useState(initialView);
  const [failed, setFailed] = useState(false);
  const view = useRef(initialView);
  const measure = useRef<{ fit: ImageSize; viewport: ImageSize }>(undefined);
  const previous = useRef<ReturnType<typeof touchPoints>>([]);
  const start = useRef<ImagePoint>(undefined);
  const moved = useRef(false);
  const lastTap = useRef<{ at: number; position: ImagePoint }>(undefined);
  const source = useMemo(() => "uri" in image ? { uri: image.uri } : chatImageSource(image), [image]);
  const fit = useMemo(() => natural && viewport ? fitAndroidImage(natural, viewport) : undefined, [natural, viewport]);

  function update(next: ImageView) {
    view.current = next;
    setVisible(next);
  }

  useEffect(() => {
    if (!fit || !viewport) return;
    const prior = measure.current;
    measure.current = { fit, viewport };
    if (!prior) { update(containAndroidImage(initialView, fit, viewport)); return; }
    const current = view.current;
    const x = viewport.width / 2 - (prior.viewport.width / 2 - current.x) * fit.width / prior.fit.width;
    const y = viewport.height / 2 - (prior.viewport.height / 2 - current.y) * fit.height / prior.fit.height;
    update(containAndroidImage({ ...current, x, y }, fit, viewport));
  }, [fit, viewport]);

  const settleTap = (event: GestureResponderEvent) => {
    const current = point(event.nativeEvent.changedTouches[0] ?? event.nativeEvent);
    const geometry = measure.current;
    if (!geometry || moved.current || !start.current || distance(start.current, current) > 10) {
      lastTap.current = undefined;
      return;
    }
    const now = Date.now();
    const before = lastTap.current;
    if (before && now - before.at < 320 && distance(before.position, current) < 28) {
      const base = view.current;
      const { fit, viewport } = geometry;
      update(base.zoom > 1.05 ? containAndroidImage(initialView, fit, viewport) : zoomAndroidImage(base, 2.5, current, current, fit, viewport));
      lastTap.current = undefined;
    } else lastTap.current = { position: current, at: now };
  };

  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderGrant: (event) => {
      previous.current = touchPoints(event);
      start.current = previous.current[0];
      moved.current = previous.current.length > 1;
    },
    onPanResponderStart: (event) => {
      previous.current = touchPoints(event);
      if (previous.current.length > 1) {
        moved.current = true;
        lastTap.current = undefined;
      }
    },
    onPanResponderEnd: (event) => { previous.current = touchPoints(event); },
    onPanResponderMove: (event) => {
      const points = touchPoints(event);
      const old = previous.current;
      previous.current = points;
      const geometry = measure.current;
      if (!geometry || !points.length) return;
      if (points.length !== old.length || points.some(({ id }, index) => id !== old[index].id)) {
        moved.current = true;
        return;
      }
      const { fit, viewport } = geometry;
      const current = view.current;
      if (points.length === 2) {
        const span = distance(old[0], old[1]);
        if (span >= 1) update(zoomAndroidImage(current, current.zoom * distance(points[0], points[1]) / span,
          center(old[0], old[1]), center(points[0], points[1]), fit, viewport));
        moved.current = true;
      } else if (points.length === 1) {
        if (!moved.current && start.current && distance(start.current, points[0]) < 5) return;
        const anchor = moved.current ? old[0] : start.current ?? old[0];
        moved.current = true;
        update(containAndroidImage({ zoom: current.zoom, x: current.x + points[0].x - anchor.x,
          y: current.y + points[0].y - anchor.y }, fit, viewport));
      } else moved.current = true;
    },
    onPanResponderRelease: settleTap,
    onPanResponderTerminate: () => { moved.current = true; lastTap.current = undefined; },
    onPanResponderTerminationRequest: () => false,
  }), []);

  function zoom(by?: number) {
    if (!fit || !viewport) return;
    const middle = { x: viewport.width / 2, y: viewport.height / 2 };
    const current = view.current;
    update(by === undefined ? containAndroidImage(initialView, fit, viewport)
      : zoomAndroidImage(current, current.zoom * by, middle, middle, fit, viewport));
  }

  return <View style={styles.frame}>
    <View style={styles.toolbar}>
      {fit && !failed && <>
        <ViewerButton icon="zoomOut" label="缩小" onPress={() => zoom(1 / 1.5)} />
        <ViewerButton icon="fitImage" label="适应窗口" onPress={() => zoom()} />
        <ViewerButton icon="zoomIn" label="放大" onPress={() => zoom(1.5)} />
      </>}
      <View style={{ flex: 1 }} />
      {children}
    </View>
    <View collapsable={false} style={styles.canvas} onLayout={({ nativeEvent: { layout: size } }) => {
      setViewport((old) => old?.width === size.width && old.height === size.height ? old : { width: size.width, height: size.height });
    }}>
      {!failed && <Image accessibilityLabel={image.name} source={source} resizeMode="stretch"
        onLoad={({ nativeEvent: { source } }) => { if (source.width > 0 && source.height > 0) setNatural({ width: source.width, height: source.height }); }}
        onError={() => setFailed(true)} style={[styles.image, fit ? { left: visible.x, top: visible.y,
          width: fit.width * visible.zoom, height: fit.height * visible.zoom } : styles.loading]} />}
      {failed ? <Text accessibilityRole="alert" style={styles.error}>图片无法预览</Text> :
        <View collapsable={false} style={StyleSheet.absoluteFill} {...pan.panHandlers} />}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  draftThumbnail: { width: 62, height: 62 },
  transcriptThumbnail: { width: 120, height: 90, maxWidth: "100%", overflow: "hidden", borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth, borderColor: "#e8e8e8", backgroundColor: "#f4f4f4" },
  draftImage: { overflow: "hidden", borderRadius: 12, backgroundColor: "#edf0f2" },
  remove: { position: "absolute", top: -4, right: -4, width: 29, height: 29, borderRadius: 15,
    backgroundColor: "#f5f5f5", alignItems: "center", justifyContent: "center", borderWidth: StyleSheet.hairlineWidth, borderColor: "#d0d0d0" },
  viewer: { flex: 1, overflow: "hidden", backgroundColor: "#fff" },
  toolbar: { flexDirection: "row", gap: 7, paddingVertical: 8, paddingHorizontal: 12, alignItems: "center" },
  control: { width: 44, height: 44, borderRadius: 22, backgroundColor: "#f1f1f1", alignItems: "center", justifyContent: "center" },
  frame: { flex: 1 },
  canvas: { overflow: "hidden", flex: 1, justifyContent: "center", alignItems: "center" },
  image: { position: "absolute" },
  loading: { width: 1, height: 1, opacity: 0 },
  error: { color: "#696969", fontSize: 14 },
  overlay: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.38)", justifyContent: "flex-end" },
  actionSheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, backgroundColor: "#f3f3f3" },
  grabber: { width: 34, height: 4, borderRadius: 2, alignSelf: "center", backgroundColor: "#b0b0b0", marginVertical: 9 },
  toast: { position: "absolute", alignSelf: "center", color: "#fff", backgroundColor: "#252525", borderRadius: 22,
    overflow: "hidden", paddingVertical: 9, paddingHorizontal: 16, fontSize: 13 },
});
