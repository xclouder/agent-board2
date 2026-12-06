import { useEffect, useRef, useState, type ReactNode } from "react";
import { Modal, Platform, Pressable, StyleSheet, useWindowDimensions, View, type ViewStyle } from "react-native";
import { palette } from "./ui";

type Anchor = { x: number; y: number; width: number; height: number };

export function ComposerPopover({ label, trigger, disabled, width, height, align = "end", triggerStyle, children }: {
  label: string; trigger: ReactNode; disabled?: boolean; width: number; height: number;
  align?: "start" | "end"; triggerStyle?: ViewStyle; children(close: () => void): ReactNode;
}) {
  const anchorView = useRef<View>(null);
  const [anchor, setAnchor] = useState<Anchor>();
  const viewport = useWindowDimensions();
  const close = () => setAnchor(undefined);

  useEffect(() => {
    if (!anchor || Platform.OS !== "web") return;
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        setAnchor(undefined);
      }
    }
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [anchor]);

  const measure = () => anchorView.current?.measureInWindow((x, y, width, height) => setAnchor({ x, y, width, height }));
  useEffect(() => {
    if (anchor) measure();
  }, [viewport.width, viewport.height]);

  let overlay: ReactNode;
  if (anchor) {
    const cardWidth = Math.min(width, viewport.width - 16);
    const left = Math.max(8, Math.min(align === "start" ? anchor.x : anchor.x + anchor.width - cardWidth, viewport.width - cardWidth - 8));
    const below = viewport.height - (anchor.y + anchor.height) - 8;
    const above = anchor.y - 8;
    const opensUp = above >= height || above >= below;
    const position = opensUp ? { bottom: viewport.height - anchor.y + 4 } : { top: anchor.y + anchor.height + 4 };
    overlay = <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      <Pressable accessible={false} importantForAccessibility="no" style={StyleSheet.absoluteFill} onPress={close} />
      <View style={[styles.card, position, { left, width: cardWidth, maxHeight: Math.max(64, (opensUp ? above : below) - 4) }]}>
        {children(close)}
      </View>
    </View>;
  }
  return <View ref={anchorView} collapsable={false} style={styles.anchor}>
    <Pressable accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ expanded: Boolean(anchor), disabled }} disabled={disabled}
      style={({ pressed }) => [styles.trigger, triggerStyle, (pressed || anchor) && styles.hover,
        disabled && { opacity: 0.5 }]} onPress={anchor ? close : measure}>
      {trigger}
    </Pressable>
    {overlay && (Platform.OS === "web"
      ? (require("react-dom") as { createPortal(node: ReactNode, container: Element): ReactNode }).createPortal(
        <div style={{ position: "fixed", inset: 0, zIndex: 1000 }}>{overlay}</div>, document.body)
      : <Modal transparent visible onRequestClose={close}>{overlay}</Modal>)}
  </View>;
}

const styles = StyleSheet.create({
  anchor: { flexShrink: 1, minWidth: 0 },
  trigger: { flexDirection: "row", alignItems: "center", gap: 5, minHeight: 32, borderRadius: 7 },
  hover: { backgroundColor: palette.canvas },
  card: { position: "absolute", overflow: "hidden", borderWidth: 1, borderColor: palette.edge, borderRadius: 9,
    backgroundColor: palette.paper, boxShadow: "0 8px 28px #17213830", elevation: 10 },
});
