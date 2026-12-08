import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { parseGitHubLink, previewableLinkUrl, type GitHubLinkPreviewResult, type LinkPreviewResult } from "@agentboard2/protocol";
import { ComposerIcon } from "./ComposerIcons";
import { GitHubLinkCard } from "./DesktopGitHubLinkCard";
import { palette } from "./ui";

export type LoadLinkPreview = (url: string) => Promise<LinkPreviewResult>;
export type LoadGitHubPreview = (url: string) => Promise<GitHubLinkPreviewResult>;
type Anchor = { link: HTMLElement; url: string };
type CardResult = LinkPreviewResult | GitHubLinkPreviewResult;
type Card = Anchor & { result?: CardResult; retrying?: boolean };

const cardWidth = 384;
const gap = 4;
const margin = 8;
const passiveImage = /^data:image\/(?:png|jpeg|gif|webp|avif|x-icon|vnd\.microsoft\.icon|svg\+xml)[;,]/iu;

function imageUrl(raw: string | null | undefined): string | undefined {
  return raw && passiveImage.test(raw) ? raw : undefined;
}

function anchorUrl(raw: string) {
  return previewableLinkUrl(raw) ?? (parseGitHubLink(raw) ? new URL(raw).href : null);
}

function currentAnchor({ link, url }: Anchor) {
  return link.isConnected && anchorUrl(link.dataset.chatLink ?? "") === url;
}

export function DesktopChatLinkPreview({ root, load, loadGitHub }: {
  root: RefObject<HTMLDivElement | null>; load?: LoadLinkPreview; loadGitHub?: LoadGitHubPreview;
}) {
  const loader = useRef({ load, loadGitHub });
  loader.current = { load, loadGitHub };
  const webEnabled = Boolean(load);
  const githubEnabled = Boolean(loadGitHub);
  const panel = useRef<HTMLDivElement>(null);
  const [card, setCard] = useState<Card>();
  const retry = useRef<() => void>(undefined);

  useEffect(() => {
    const transcript = root.current;
    if (!transcript) return;
    setCard(undefined);
    let active: Anchor | undefined;
    let waiting: Anchor | undefined;
    let fetching: Anchor | undefined;
    let failed: Anchor | undefined;
    let openTimer: ReturnType<typeof setTimeout> | undefined;
    let closeTimer: ReturnType<typeof setTimeout> | undefined;
    const linkChanges = new MutationObserver(() => {
      if (active && !currentAnchor(active)) close();
    });

    function chatLink(target: EventTarget | null): HTMLElement | undefined {
      if (!(target instanceof Element)) return;
      const link = target.closest<HTMLElement>("[data-chat-link]");
      return link && transcript?.contains(link) ? link : undefined;
    }
    function cancelOpen() {
      clearTimeout(openTimer);
      waiting = undefined;
    }
    function close() {
      cancelOpen();
      clearTimeout(closeTimer);
      linkChanges.disconnect();
      if (!active) return;
      active = undefined;
      failed = undefined;
      setCard(undefined);
    }
    async function lookup(target: Anchor): Promise<CardResult | undefined> {
      const { loadGitHub } = loader.current;
      if (loadGitHub && parseGitHubLink(target.url)) {
        const github = await loadGitHub(target.url).catch(() => undefined);
        if (github && github.kind !== "unavailable") return github;
      }
      if (active !== target || !currentAnchor(target)) return;
      const { load } = loader.current;
      const webUrl = previewableLinkUrl(target.url);
      if (load && webUrl) return load(webUrl).catch(() => ({ kind: "unavailable" }));
    }
    function fetchPreview(target: Anchor, retrying = false) {
      if (fetching === target) return;
      fetching = target;
      if (retrying) setCard((previous) => previous && { ...previous, retrying: true });
      else if (webEnabled && previewableLinkUrl(target.url)) setCard(target);
      void lookup(target).then((result) => {
        if (fetching === target) fetching = undefined;
        if (active !== target) return;
        if (!result || !currentAnchor(target)) { close(); return; }
        failed = result.kind === "github-unavailable" ? target : undefined;
        setCard({ ...target, result });
      });
    }
    retry.current = () => { if (active && currentAnchor(active)) fetchPreview(active, true); };
    function show(link: HTMLElement) {
      const url = anchorUrl(link.dataset.chatLink ?? "");
      if (!url || !(githubEnabled && parseGitHubLink(url) || webEnabled && previewableLinkUrl(url))) { close(); return; }
      if ((active?.link === link && active.url === url) || (waiting?.link === link && waiting.url === url)) {
        clearTimeout(closeTimer);
        return;
      }
      close();
      const target = { link, url };
      waiting = target;
      openTimer = setTimeout(() => {
        if (waiting !== target || !currentAnchor(target)) { cancelOpen(); return; }
        waiting = undefined;
        active = target;
        linkChanges.observe(link, { attributes: true, attributeFilter: ["data-chat-link"] });
        fetchPreview(target);
      }, 350);
    }
    function leave(link: HTMLElement | undefined) {
      if (link && waiting?.link === link) cancelOpen();
      if (link && active?.link === link) scheduleClose();
    }
    function scheduleClose() {
      clearTimeout(closeTimer);
      closeTimer = setTimeout(close, 120);
    }
    function insidePanel(target: EventTarget | null) {
      return target instanceof Node && Boolean(panel.current?.contains(target));
    }
    function pointerOver(event: PointerEvent) {
      if (event.pointerType === "touch" || event.buttons !== 0) return;
      if (insidePanel(event.target)) { clearTimeout(closeTimer); return; }
      const link = chatLink(event.target);
      if (link && chatLink(event.relatedTarget) !== link) show(link);
    }
    function pointerOut(event: PointerEvent) {
      if (event.pointerType === "touch") return;
      if (insidePanel(event.target) && !insidePanel(event.relatedTarget)) {
        if (chatLink(event.relatedTarget) === active?.link) return;
        scheduleClose();
        return;
      }
      const link = chatLink(event.target);
      if (link && chatLink(event.relatedTarget) !== link) leave(link);
    }
    function focusIn(event: FocusEvent) {
      const link = chatLink(event.target);
      if (link?.matches(":focus-visible")) show(link);
    }
    function focusOut(event: FocusEvent) {
      if (!insidePanel(event.relatedTarget)) leave(chatLink(event.target));
    }
    function key(event: KeyboardEvent) {
      if (failed && chatLink(event.target) === failed.link && event.key.toLowerCase() === "r" &&
          !event.altKey && !event.ctrlKey && !event.metaKey && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) retry.current?.();
        return;
      }
      if (event.key === "Escape" || (event.key === "Enter" && chatLink(event.target))) close();
    }
    function click(event: Event) {
      if (!insidePanel(event.target)) close();
    }
    function scroll(event: Event) {
      if (!insidePanel(event.target)) close();
    }

    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    window.addEventListener("pointerover", pointerOver, options);
    window.addEventListener("pointerout", pointerOut, options);
    transcript.addEventListener("focusin", focusIn, options);
    transcript.addEventListener("focusout", focusOut, options);
    window.addEventListener("pointerdown", click, options);
    window.addEventListener("contextmenu", click, options);
    window.addEventListener("scroll", scroll, options);
    window.addEventListener("keydown", key, options);
    window.addEventListener("blur", close, { signal: listeners.signal });
    return () => {
      listeners.abort();
      cancelOpen();
      clearTimeout(closeTimer);
      linkChanges.disconnect();
      active = undefined;
      retry.current = undefined;
    };
  }, [root, webEnabled, githubEnabled]);

  const link = card?.link;
  const url = card?.url;
  useLayoutEffect(() => {
    const element = panel.current;
    if (!link || !url || !element) return;
    const position = () => {
      if (!currentAnchor({ link, url })) { setCard(undefined); return; }
      const anchor = link.getBoundingClientRect();
      const above = anchor.top - gap - margin;
      const below = window.innerHeight - anchor.bottom - gap - margin;
      const placeAbove = above >= element.scrollHeight || above > below;
      const limit = Math.max(0, placeAbove ? above : below);
      const height = Math.min(element.scrollHeight, limit);
      const x = Math.max(margin, Math.min(anchor.left, window.innerWidth - element.offsetWidth - margin));
      element.style.maxHeight = `${limit}px`;
      element.style.left = `${x}px`;
      element.style.top = `${Math.max(margin, placeAbove ? anchor.top - gap - height : anchor.bottom + gap)}px`;
      element.style.visibility = limit > 0 ? "visible" : "hidden";
    };
    const observer = new ResizeObserver(position);
    observer.observe(element);
    observer.observe(link);
    window.addEventListener("resize", position);
    position();
    return () => { window.removeEventListener("resize", position); observer.disconnect(); };
  }, [link, url, card?.result]);

  if (!card) return null;
  const { result } = card;
  const preview = result?.kind === "page" ? result.preview : undefined;
  const githubItem = result?.kind === "github" ? result.item : undefined;
  const githubTarget = githubItem?.target ?? (result?.kind === "github-unavailable" ? result.target
    : !result && githubEnabled ? parseGitHubLink(card.url) ?? undefined : undefined);
  const image = imageUrl(preview?.imageDataUrl);
  const icon = imageUrl(preview?.faviconDataUrl);
  const host = new URL(card.url).hostname.replace(/^www\./iu, "");
  const portal = require("react-dom") as { createPortal(node: ReactNode, container: Element): ReactNode };
  return portal.createPortal(
    <div ref={panel} role={result?.kind === "github-unavailable" ? "group" : "tooltip"} data-chat-link-preview="" style={{
      boxSizing: "border-box", position: "fixed", visibility: "hidden", zIndex: 1000, width: cardWidth,
      maxWidth: "calc(100vw - 16px)", overflow: "auto", background: palette.paper, border: `1px solid ${palette.edge}`,
      borderRadius: 8, boxShadow: "0 8px 24px rgba(25,28,49,0.16)", color: palette.ink, userSelect: "text",
    }}>
      <div style={{ padding: 15, display: "flex", flexDirection: "column", gap: 6, overflowWrap: "anywhere" }}>
        {githubTarget ? <GitHubLinkCard target={githubTarget} item={githubItem}
          failed={result?.kind === "github-unavailable"} retrying={card.retrying} retry={() => retry.current?.()} /> : <>
        {image && <img src={image} alt="" style={{ display: "block", width: "100%", aspectRatio: 1.91,
          objectFit: "cover", marginBottom: 5 }} />}
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, color: palette.muted, fontSize: 12 }}>
          {icon ? <img src={icon} alt="" style={{ width: 14, height: 14, objectFit: "cover", borderRadius: 2 }} />
            : <ComposerIcon name="globe" size={14} />}
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{preview?.siteName ?? host}</span>
        </div>
        {preview?.title && <div style={{ ...clampedLines, WebkitLineClamp: 2, fontSize: 14, fontWeight: 600, lineHeight: "19px" }}>{preview.title}</div>}
        {preview?.description && <div style={{ ...clampedLines, WebkitLineClamp: 3, fontSize: 12, lineHeight: "17px",
          color: palette.muted }}>{preview.description}</div>}
        {result?.kind === "unavailable" && <div style={{ color: palette.muted, fontSize: 12 }}>此页面没有预览</div>}
        {!result && <div aria-label="正在加载链接预览" style={{ display: "grid", gap: 6 }}>
          {[90, 100, 66].map((width) => <div key={width} style={{ height: 11, width: `${width}%`, borderRadius: 3,
            background: palette.canvas }} />)}
        </div>}
        </>}
      </div>
    </div>, root.current?.closest("dialog[open]") ?? document.body,
  );
}

const clampedLines = { overflow: "hidden", display: "-webkit-box", WebkitBoxOrient: "vertical" } as const;
