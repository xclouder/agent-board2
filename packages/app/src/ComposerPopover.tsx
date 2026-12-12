import { useEffect, useRef, useState, type ReactNode } from "react";
import { Modal, Platform, Pressable, StyleSheet, useWindowDimensions, View, type ViewStyle } from "react-native";
import { palette } from "./ui";

type Anchor = { x: number; y: number; width: number; height: number };
const desktopOverlays: symbol[] = [];

export function ComposerPopover({ label, trigger, disabled, width, height, align = "end", preferBelow = false, withinDialog = false,
  triggerStyle, submenu = false, restoreFocus = false, hasPopup, hoverTip, onOpen, children }: {
  label: string; trigger: ReactNode; disabled?: boolean; width: number; height: number;
  align?: "start" | "end"; preferBelow?: boolean; withinDialog?: boolean; triggerStyle?: ViewStyle; submenu?: boolean; restoreFocus?: boolean;
  hasPopup?: "dialog" | "menu"; hoverTip?: string; onOpen?(): void;
  children(close: (returnFocus?: boolean) => void): ReactNode;
}) {
  const anchorView = useRef<View>(null);
  const cardView = useRef<View>(null);
  const hover = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [anchor, setAnchor] = useState<Anchor>();
  const viewport = useWindowDimensions();
  const close = (returnFocus = true) => {
    clearTimeout(hover.current);
    setAnchor(undefined);
    if (returnFocus && (submenu || restoreFocus) && Platform.OS === "web") {
      const closingCard = cardView.current;
      requestAnimationFrame(() => {
        if (hasPopup && document.activeElement !== document.body &&
          !(closingCard instanceof HTMLElement && closingCard.contains(document.activeElement))) return;
        if (anchorView.current instanceof HTMLElement) anchorView.current.querySelector<HTMLElement>(submenu ? '[role="menuitem"]' : '[role="button"],button')?.focus();
      });
    }
  };
  const visible = Boolean(anchor);

  useEffect(() => () => clearTimeout(hover.current), []);
  useEffect(() => {
    if (!visible || Platform.OS !== "web") return;
    const overlay = Symbol();
    desktopOverlays.push(overlay);
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229 && desktopOverlays.at(-1) === overlay) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    }
    window.addEventListener("keydown", escape, true);
    return () => {
      desktopOverlays.splice(desktopOverlays.indexOf(overlay), 1);
      window.removeEventListener("keydown", escape, true);
    };
  }, [visible, submenu, restoreFocus]);

  const measure = () => {
    clearTimeout(hover.current);
    anchorView.current?.measureInWindow((x, y, width, height) => setAnchor({ x, y, width, height }));
  };
  useEffect(() => {
    if (!submenu || disabled || Platform.OS !== "web" || !(anchorView.current instanceof HTMLElement)) return;
    const element = anchorView.current;
    function openChild(event: KeyboardEvent) {
      if (event.key !== "ArrowRight" || visible) return;
      event.preventDefault();
      measure();
    }
    element.addEventListener("keydown", openChild);
    return () => element.removeEventListener("keydown", openChild);
  }, [submenu, disabled, visible]);
  useEffect(() => {
    if (anchor) measure();
  }, [viewport.width, viewport.height]);

  let overlay: ReactNode;
  if (anchor) {
    const cardWidth = Math.min(width, viewport.width - 16);
    let left = Math.max(8, Math.min(align === "start" ? anchor.x : anchor.x + anchor.width - cardWidth, viewport.width - cardWidth - 8));
    const below = viewport.height - (anchor.y + anchor.height) - 8;
    const above = anchor.y - 8;
    const opensUp = (!preferBelow && above >= height) || (below < height && above >= below);
    const toRight = anchor.x + anchor.width + cardWidth + 12 <= viewport.width;
    const toLeft = anchor.x >= cardWidth + 12;
    let position = opensUp ? { bottom: viewport.height - anchor.y + 4 } : { top: anchor.y + anchor.height + 4 };
    let maxHeight = Math.max(64, (opensUp ? above : below) - 4);
    if (submenu && (toRight || toLeft)) {
      left = toRight ? anchor.x + anchor.width + 4 : anchor.x - cardWidth - 4;
      const top = Math.max(8, Math.min(anchor.y, viewport.height - height - 8));
      position = { top };
      maxHeight = viewport.height - top - 8;
    }
    overlay = <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      <Pressable accessible={false} importantForAccessibility="no" style={StyleSheet.absoluteFill} onPress={() => close(!hasPopup)} />
      <View ref={cardView} style={[styles.card, position, { left, width: cardWidth, maxHeight }]}>
        {children(close)}
      </View>
    </View>;
  }
  const button = <Pressable accessibilityRole={submenu ? "menuitem" : "button"} accessibilityLabel={label} aria-haspopup={submenu ? "menu" : hasPopup}
      accessibilityState={{ expanded: Boolean(anchor), disabled }} disabled={disabled}
      onHoverIn={submenu && !disabled && !visible ? () => { hover.current = setTimeout(measure, 160); } : undefined}
      onHoverOut={submenu ? () => clearTimeout(hover.current) : undefined}
      style={({ pressed }) => [styles.trigger, triggerStyle, (pressed || anchor) && styles.hover,
        disabled && { opacity: 0.5 }]} onPress={() => {
          if (!submenu && anchor) { close(); return; }
          if (!anchor) onOpen?.();
          measure();
        }}>
      {trigger}
    </Pressable>;
  return <View ref={anchorView} collapsable={false} style={styles.anchor}>
    {hoverTip && Platform.OS === "web" ? <span title={hoverTip} style={{ display: "flex" }}>{button}</span> : button}
    {overlay && (Platform.OS === "web" && !withinDialog
      ? (require("react-dom") as { createPortal(node: ReactNode, container: Element): ReactNode }).createPortal(
        <div style={{ position: "fixed", inset: 0, zIndex: 1000 }}>{overlay}</div>, document.body)
      : <Modal transparent visible onRequestClose={Platform.OS === "web" ? () => {} : () => close()}>{overlay}</Modal>)}
  </View>;
}

const styles = StyleSheet.create({
  anchor: { flexShrink: 1, minWidth: 0 },
  trigger: { flexDirection: "row", alignItems: "center", gap: 5, minHeight: 32, borderRadius: 7 },
  hover: { backgroundColor: palette.canvas },
  card: { position: "absolute", overflow: "hidden", borderWidth: 1, borderColor: palette.edge, borderRadius: 9,
    backgroundColor: palette.paper, boxShadow: "0 8px 28px #17213830", elevation: 10 },
});
