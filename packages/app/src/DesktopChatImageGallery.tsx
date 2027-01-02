import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import type { ChatAttachment } from "@agentboard2/protocol";
import { containAndroidImage, fitAndroidImage, zoomAndroidImage, type ImagePoint, type ImageSize, type ImageView } from "./androidImageGeometry";
import type { ChatGalleryImage } from "./chatImageEntries";
import { ComposerIcon } from "./ComposerIcons";
import { palette } from "./ui";

type FileActions = {
  download?(path: string): void;
  loadLarge?(path: string, current: () => boolean): Promise<Blob | undefined>;
};
type GalleryAccess = FileActions & { open(id: string): void; load(path: string): Promise<string> };
const access = createContext<GalleryAccess | undefined>(undefined);
const fitView: ImageView = { x: 0, y: 0, zoom: 1 };
const zoomStep = 1.25;

export function DesktopChatImageGallery({ images, loadFile, visible, children, download, loadLarge }: FileActions & {
  images: readonly ChatGalleryImage[];
  loadFile(path: string): Promise<ChatAttachment>;
  visible: boolean;
  children: ReactNode;
}) {
  const [session, setSession] = useState<{ images: readonly ChatGalleryImage[]; selected: string }>();
  const cache = useRef(new Map<string, Promise<string>>());
  const latest = useRef(images);
  const currentLoad = useRef(loadFile);
  latest.current = images;
  currentLoad.current = loadFile;
  const controller = useRef<GalleryAccess>({
    open(selected) { setSession({ images: latest.current, selected }); },
    load(path) {
      const previous = cache.current.get(path);
      if (previous) return previous;
      if (cache.current.size >= 12) {
        const oldest = cache.current.keys().next();
        if (!oldest.done) cache.current.delete(oldest.value);
      }
      const reading = currentLoad.current(path).then((payload) => {
        if (payload.kind !== "image") throw new Error("此文件不是可预览的图片");
        return `data:${payload.mimeType};base64,${payload.data}`;
      }).finally(() => {
        if (cache.current.get(path) === reading) cache.current.delete(path);
      });
      cache.current.set(path, reading);
      return reading;
    },
  });
  controller.current.download = download;
  controller.current.loadLarge = loadLarge;
  const live = session?.images.filter((captured) => images.some((entry) => entry.id === captured.id &&
    ("uri" in captured.source
      ? "uri" in entry.source && entry.source.uri === captured.source.uri
      : "path" in entry.source && entry.source.path === captured.source.path))) ?? [];
  const index = live.findIndex(({ id }) => id === session?.selected);
  useEffect(() => { if (session && index < 0) setSession(undefined); }, [session, index]);
  return <access.Provider value={controller.current}>
    {children}
    {visible && session && index >= 0 && <DesktopImageDialog images={live} index={index}
      setIndex={(next) => setSession({ images: session.images, selected: live[next].id })} close={() => setSession(undefined)} />}
  </access.Provider>;
}

function useImageSource(entry: ChatGalleryImage, visible: boolean, full = false) {
  const gallery = useContext(access);
  const uri = "uri" in entry.source ? entry.source.uri : entry.cachedUri;
  const path = "path" in entry.source ? entry.source.path : undefined;
  const [loaded, setLoaded] = useState<{ path: string; src?: string; error?: string }>();
  useEffect(() => {
    if (!visible || !path || !gallery || uri) return;
    let current = true;
    let objectUrl: string | undefined;
    // Only fetch oversized originals on an explicit open, never for scrolling thumbnails.
    void gallery.load(path).catch(async (error) => {
      if (!current || !full || !gallery.loadLarge || !String(error).includes("超过预览上限")) throw error;
      const blob = await gallery.loadLarge(path, () => current);
      if (current && blob) return objectUrl = URL.createObjectURL(blob);
    }).then((src) => {
      if (current) setLoaded({ path, src });
    }, (error) => {
      if (current) setLoaded({ path, error: error instanceof Error ? error.message : String(error) });
    });
    return () => {
      current = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [gallery, path, visible, full, uri]);
  return { src: uri ?? (loaded?.path === path ? loaded?.src : undefined),
    error: loaded?.path === path ? loaded?.error : undefined,
    download: path && gallery?.download ? () => gallery.download?.(path) : undefined };
}

export function DesktopChatImageTile({ entry, prose, inline }: { entry: ChatGalleryImage; prose?: boolean; inline?: boolean }) {
  const gallery = useContext(access);
  const target = useRef<HTMLButtonElement>(null);
  const [near, setNear] = useState(false);
  const [broken, setBroken] = useState<string>();
  const { src } = useImageSource(entry, near);
  useEffect(() => {
    const element = target.current;
    if (!element) return;
    const observer = new IntersectionObserver(([intersection]) => {
      if (!intersection.isIntersecting) return;
      setNear(true);
      observer.disconnect();
    }, { rootMargin: "160px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return <button ref={target} type="button" aria-label={`查看图片 ${entry.name}`} title={entry.name}
    style={{ ...styles.tile, ...(prose ? styles.proseTile : inline ? styles.inlineTile : undefined) }}
    onClick={(event) => { event.stopPropagation(); gallery?.open(entry.id); }}>
    {src && src !== broken && near ? <img alt="" draggable={false} src={src} referrerPolicy="no-referrer"
      onError={() => setBroken(src)} style={prose ? styles.proseImage : styles.tileImage} /> :
      <span style={styles.tileLabel}><ComposerIcon name="photo" size={16} /><span style={styles.ellipsis}>{entry.name}</span></span>}
  </button>;
}

function DesktopImageDialog({ images, index, setIndex, close }: {
  images: readonly ChatGalleryImage[]; index: number; setIndex?(index: number): void; close(): void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const direction = useRef<"previous" | "next">(undefined);
  const copying = useRef(false);
  const entry = images[index];
  const step = (by: number) => {
    if (!images[index + by]) return;
    direction.current = by < 0 ? "previous" : "next";
    setIndex?.(index + by);
  };
  useEffect(() => {
    const dialog = modal.current;
    const opener = document.activeElement;
    if (!dialog) return;
    const owner = dialog.parentElement;
    dialog.showModal();
    dialog.focus({ preventScroll: true });
    return () => {
      dialog.close();
      if (document.querySelector("dialog[open]")) return;
      const fallback = owner?.querySelector<HTMLElement>('[aria-label="查找消息"]');
      (opener instanceof HTMLElement && opener.isConnected ? opener : fallback)?.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    const dialog = modal.current;
    if (!dialog?.open) return;
    const preferred = direction.current;
    direction.current = undefined;
    if (preferred) {
      const other = preferred === "previous" ? "next" : "previous";
      (dialog.querySelector<HTMLElement>(`[data-image-step="${preferred}"]:not(:disabled)`) ??
        dialog.querySelector<HTMLElement>(`[data-image-step="${other}"]:not(:disabled)`) ?? dialog).focus({ preventScroll: true });
    } else if (!dialog.contains(document.activeElement)) dialog.focus({ preventScroll: true });
  }, [entry.id]);
  return <dialog ref={modal} aria-label="图片预览" style={styles.dialog} onCancel={(event) => { event.preventDefault(); close(); }}
    onKeyDown={(event) => {
      if (event.key === "Escape") { event.stopPropagation(); event.preventDefault(); close(); }
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        step(event.key === "ArrowLeft" ? -1 : 1);
      }
    }}>
    <DesktopImageCanvas key={entry.id} entry={entry} index={index} count={images.length} step={step} close={close} copying={copying} />
  </dialog>;
}

export function DesktopSingleChatImage({ entry, close }: { entry: ChatGalleryImage; close(): void }) {
  return <DesktopImageDialog images={[entry]} index={0} close={close} />;
}

type Drag = { start: ImagePoint; last: ImagePoint; pan: boolean; alt: boolean; moved: boolean };
const pointer = (event: { clientX: number; clientY: number }) => ({ x: event.clientX, y: event.clientY });

function DesktopImageCanvas({ entry, index, count, step, close, copying }: {
  entry: ChatGalleryImage; index: number; count: number; step(by: number): void; close(): void; copying: { current: boolean };
}) {
  const stage = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const canvas = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const drags = useRef(new Map<number, Drag>());
  const [natural, setNatural] = useState<ImageSize>();
  const [viewport, setViewport] = useState<ImageSize>();
  const [view, setView] = useState(fitView);
  const [panning, setPanning] = useState(false);
  const [broken, setBroken] = useState(false);
  const [feedback, setFeedback] = useState<string>();
  const { src, error, download } = useImageSource(entry, true, true);
  const fit = natural && viewport ? fitAndroidImage(natural, viewport, 12) : undefined;
  const box = fit && viewport ? containAndroidImage(view, fit, viewport) : undefined;
  const fitWidth = fit?.width;
  const fitHeight = fit?.height;

  useEffect(() => {
    const changed = () => setFullscreen(document.fullscreenElement === stage.current);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement === stage.current) await document.exitFullscreen();
      else await stage.current?.requestFullscreen();
    } catch { setFeedback("当前环境不支持全屏"); }
  }

  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(undefined), 2500);
    return () => clearTimeout(timer);
  }, [feedback]);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const observer = new ResizeObserver(([bounds]) => {
      const { width, height } = bounds.contentRect;
      setViewport((old) => old?.width === width && old.height === height ? old : { width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = canvas.current;
    if (!element || !viewport || !fitWidth || !fitHeight) return;
    const geometry = { width: fitWidth, height: fitHeight };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.height : 1;
      const dy = event.deltaY * scale;
      const dx = event.deltaX * scale;
      if (event.ctrlKey || (!event.shiftKey && !dx)) {
        const bounds = element.getBoundingClientRect();
        const anchor = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
        setView((value) => zoomAndroidImage(containAndroidImage(value, geometry, viewport), value.zoom * Math.exp(-dy * (event.ctrlKey ? .01 : .002)),
          anchor, anchor, geometry, viewport));
      } else {
        setView((value) => {
          const current = containAndroidImage(value, geometry, viewport);
          const sideways = event.shiftKey && !dx;
          return containAndroidImage({ ...current, x: current.x - (sideways ? dy : dx),
            y: current.y - (sideways ? 0 : dy) }, geometry, viewport);
        });
      }
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [fitWidth, fitHeight, viewport]);

  function zoom(by: number) {
    if (!fit || !viewport) return;
    const middle = { x: viewport.width / 2, y: viewport.height / 2 };
    setView((value) => zoomAndroidImage(containAndroidImage(value, fit, viewport), value.zoom * by, middle, middle, fit, viewport));
  }

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || drags.current.size >= 2) return;
    const start = pointer(event);
    const pan = !!box && (box.zoom !== 1 || event.altKey || event.pointerType !== "mouse");
    const multi = drags.current.size > 0;
    for (const other of drags.current.values()) other.moved = true;
    drags.current.set(event.pointerId, { start, last: start, alt: event.altKey, pan, moved: multi });
    event.currentTarget.setPointerCapture(event.pointerId);
    setPanning(pan);
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const current = drags.current.get(event.pointerId);
    if (!current) return;
    const next = pointer(event);
    if (!current.moved && Math.hypot(next.x - current.start.x, next.y - current.start.y) < 4) return;
    current.moved = true;
    if (drags.current.size === 2 && fit && viewport) {
      const other = Array.from(drags.current.values()).find((item) => item !== current)!.last;
      const bounds = event.currentTarget.getBoundingClientRect();
      const midpoint = (p: ImagePoint) => ({ x: (other.x + p.x) / 2 - bounds.left, y: (other.y + p.y) / 2 - bounds.top });
      const distance = (p: ImagePoint) => Math.hypot(other.x - p.x, other.y - p.y);
      const previous = current.last;
      current.last = next;
      const scale = distance(next) / Math.max(1, distance(previous));
      setView((value) => zoomAndroidImage(containAndroidImage(value, fit, viewport), value.zoom * scale,
        midpoint(previous), midpoint(next), fit, viewport));
      return;
    }
    const delta = { x: next.x - current.last.x, y: next.y - current.last.y };
    current.last = next;
    if (current.pan && fit && viewport) setView((value) => {
      const start = containAndroidImage(value, fit, viewport);
      return containAndroidImage({ ...start, x: start.x + delta.x, y: start.y + delta.y }, fit, viewport);
    });
  }

  function endDrag(event: PointerEvent<HTMLDivElement>, activate: boolean) {
    const current = drags.current.get(event.pointerId);
    if (!current) return;
    drags.current.delete(event.pointerId);
    if (!drags.current.size) setPanning(false);
    if (!activate || current.alt || current.moved || Math.hypot(event.clientX - current.start.x, event.clientY - current.start.y) >= 4) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const point = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    if (!fit || !box || !viewport || point.x < box.x || point.y < box.y ||
      point.x > box.x + fit.width * box.zoom || point.y > box.y + fit.height * box.zoom) { close(); return; }
    setView(box.zoom === 1 ? zoomAndroidImage(box, 2, point, point, fit, viewport) : fitView);
  }

  async function copy() {
    const picture = image.current;
    if (!picture || !natural || !src) return;
    if (copying.current) { setFeedback("正在复制图片…"); return; }
    copying.current = true;
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") throw new Error("无法访问图片剪贴板");
      if (natural.width * natural.height > 32_000_000) throw new Error("图片尺寸过大");
      const png = imageAsPng(picture, src);
      void png.catch(() => {});
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      setFeedback("已复制为 PNG");
    } catch { setFeedback("无法复制这张图片"); }
    finally { copying.current = false; }
  }

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const dialog = canvas.current?.closest("dialog");
      if (!dialog?.open || !dialog.contains(document.activeElement) || (!event.ctrlKey && !event.metaKey)) return;
      if (!["+", "=", "-", "0"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "0") setView(fitView);
      else zoom(event.key === "-" ? 1 / zoomStep : zoomStep);
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [fitWidth, fitHeight, viewport]);

  return <div ref={stage} style={{ ...styles.stage, background: fullscreen ? "#171c2e" : styles.stage.background }}>
    <div ref={canvas} style={{ ...styles.canvas, cursor: panning ? "grabbing" : undefined }}
      onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={(event) => endDrag(event, true)}
      onPointerCancel={(event) => endDrag(event, false)} onLostPointerCapture={(event) => endDrag(event, false)}>
      {src && !broken && <img ref={image} alt={entry.name} src={src} draggable={false} referrerPolicy="no-referrer"
        onLoad={({ currentTarget }) => setNatural({ width: currentTarget.naturalWidth, height: currentTarget.naturalHeight })}
        onError={() => setBroken(true)} style={box && fit ? { position: "absolute", userSelect: "none", left: box.x, top: box.y,
          width: fit.width * box.zoom, height: fit.height * box.zoom, cursor: panning ? "grabbing" : box.zoom === 1 ? "zoom-in" : "zoom-out" }
          : { visibility: "hidden", position: "absolute" }} />}
      {(!natural || broken) && <span role="status" style={styles.loading}>{error ?? (broken ? "图片无法预览" : "正在读取图片…")}</span>}
    </div>
    <div style={{ ...styles.header, paddingTop: fullscreen ? 12 : 46 }}>
      <span style={styles.title} title={entry.name}>{entry.name}</span>
      <div style={styles.toolbar} role="group" aria-label="图片操作">
        {count > 1 && <>
          <ImageButton icon="back" label="上一张图片" step="previous" disabled={index === 0} action={() => step(-1)} />
          <ImageButton icon="back" label="下一张图片" step="next" reverse disabled={index + 1 === count} action={() => step(1)} />
          <span style={styles.count} aria-live="polite">{index + 1} / {count}</span><span style={styles.separator} />
        </>}
        <ImageButton icon="zoomOut" label="缩小" disabled={!box || box.zoom <= .25} action={() => zoom(1 / zoomStep)} />
        <ImageButton icon="zoomIn" label="放大" disabled={!box || box.zoom >= 8} action={() => zoom(zoomStep)} />
        <ImageButton icon="fitImage" label="适应窗口" disabled={!box || box.zoom === 1} action={() => setView(fitView)} />
        {document.fullscreenEnabled && <button type="button" onClick={toggleFullscreen}
          style={{ ...styles.control, width: "auto", padding: "0 6px", color: palette.ink, cursor: "pointer" }}>
          {fullscreen ? "退出全屏" : "全屏"}
        </button>}
        {download && <ImageButton icon="download" label="下载原图" action={download} />}
        <ImageButton icon="copy" label="复制为 PNG" disabled={!natural || broken} action={() => void copy()} />
        <ImageButton icon="close" label="关闭图片" action={close} />
      </div>
    </div>
    {feedback && <span role="status" style={styles.status}>{feedback}</span>}
  </div>;
}

async function imageAsPng(picture: HTMLImageElement, uri: string): Promise<Blob> {
  let image = picture;
  if (/^https?:\/\//iu.test(uri)) {
    image = new Image();
    image.crossOrigin = "anonymous";
    image.referrerPolicy = "no-referrer";
    image.src = uri;
    await image.decode();
  }
  const buffer = document.createElement("canvas");
  buffer.width = image.naturalWidth;
  buffer.height = image.naturalHeight;
  if (!(buffer.width && buffer.height) || buffer.width * buffer.height > 32_000_000) throw new Error("图片尺寸过大");
  const context = buffer.getContext("2d");
  if (!context) throw new Error("无法读取图片");
  context.drawImage(image, 0, 0);
  return new Promise<Blob>((resolve, reject) => buffer.toBlob((blob) => blob ? resolve(blob) : reject(new Error("无法生成 PNG")), "image/png"));
}

function ImageButton({ icon, label, disabled, reverse, step, action }: {
  icon: "back" | "zoomIn" | "zoomOut" | "fitImage" | "download" | "copy" | "close";
  label: string; disabled?: boolean; reverse?: boolean; step?: "previous" | "next"; action(): void;
}) {
  return <button type="button" aria-label={label} title={label} data-image-step={step} disabled={disabled} onClick={action}
    style={{ ...styles.control, opacity: disabled ? .35 : 1, cursor: disabled ? "default" : "pointer" }}>
    <span style={{ display: "flex", transform: reverse ? "rotate(180deg)" : undefined }}><ComposerIcon name={icon} size={17} /></span>
  </button>;
}

const inset: CSSProperties = { position: "absolute", inset: 0 };
const ellipsis: CSSProperties = { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
const styles = {
  ellipsis,
  tile: { display: "inline-flex", flex: "0 0 auto", width: 80, height: 80, border: `1px solid ${palette.edge}`,
    padding: 0, borderRadius: 7, background: palette.canvas, justifyContent: "center", alignItems: "center", overflow: "hidden", cursor: "zoom-in" },
  proseTile: { width: 120, maxWidth: "100%", height: 90, alignSelf: "flex-start" },
  inlineTile: { width: 40, height: 35, verticalAlign: "middle", margin: "0 3px" },
  tileImage: { width: "100%", height: "100%", objectFit: "cover" },
  proseImage: { display: "block", maxWidth: "100%", maxHeight: "100%", objectFit: "contain" },
  tileLabel: { display: "inline-flex", maxWidth: "100%", alignItems: "center", gap: 5, padding: "4px 6px", color: palette.muted, fontSize: 12 },
  dialog: { position: "fixed", inset: 0, margin: 0, width: "100vw", height: "100dvh", maxWidth: "none", maxHeight: "none", padding: 0,
    border: 0, background: "transparent", outline: "none", overflow: "hidden" },
  stage: { ...inset, display: "flex", flexDirection: "column", background: "rgba(23,28,46,.78)", color: palette.ink },
  canvas: { position: "relative", flex: 1, minHeight: 0, overflow: "hidden", touchAction: "none", userSelect: "none", display: "grid", placeItems: "center" },
  loading: { color: palette.paper, pointerEvents: "none" },
  header: { order: -1, padding: "46px 12px 0", display: "flex", justifyContent: "space-between", alignItems: "flex-start",
    gap: 10, flexWrap: "wrap", pointerEvents: "none" },
  title: { ...ellipsis, boxSizing: "border-box", pointerEvents: "auto", maxWidth: "100%", background: palette.paper, padding: "5px 9px", border: `1px solid ${palette.edge}`,
    borderRadius: 8, fontSize: 13 },
  toolbar: { display: "flex", boxSizing: "border-box", pointerEvents: "auto", maxWidth: "100%", flexWrap: "wrap", marginLeft: "auto", alignItems: "center", gap: 2, padding: 3,
    border: `1px solid ${palette.edge}`, borderRadius: 8, background: palette.paper },
  control: { width: 30, height: 30, display: "grid", placeItems: "center", border: 0, borderRadius: 5, background: "transparent", padding: 0 },
  count: { minWidth: 37, textAlign: "center", color: palette.muted, fontSize: 12, fontVariantNumeric: "tabular-nums" },
  separator: { height: 16, width: 1, background: palette.edge, margin: "0 2px" },
  status: { position: "absolute", bottom: 20, left: "50%", transform: "translateX(-50%)", background: palette.paper, borderRadius: 8,
    padding: "6px 12px", fontSize: 13, pointerEvents: "none" },
} satisfies Record<string, CSSProperties>;
