import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { ComposerIcon } from "./ComposerIcons";
import { Dialog, palette } from "./ui";

export function DiagramPanel({ type, label, summary, preview, expanded, more }: {
  type: "时序图" | "流程图" | "状态图"; label: string; summary: string; more?: string;
  preview(open: () => void): ReactNode;
  expanded(scale: number): ReactNode;
}) {
  const [visible, setVisible] = useState(false);
  const [zoom, setZoom] = useState(100);
  const { height } = useWindowDimensions();
  const open = () => { setZoom(100); setVisible(true); };
  return <View style={styles.panel}>
    <Pressable accessibilityRole="button" accessibilityLabel={"放大查看 " + label} onPress={open}
      style={({ pressed }) => [styles.bar, pressed && styles.pressed]}>
      <Text style={styles.title}>{label}</Text>
      <ComposerIcon name="zoomIn" size={17} color={palette.accent} />
      <Text style={styles.action}>放大查看</Text>
    </Pressable>
    {preview(open)}
    {more && <Pressable accessibilityRole="button" onPress={open} style={styles.more}>
      <Text style={styles.action}>{more}</Text>
    </Pressable>}
    {visible && <Dialog title={label} compact height={height - 40} maxWidth={1280} close={() => setVisible(false)}>
      <View style={styles.tools}>
        <Text style={styles.summary}>{summary}</Text>
        {([-25, 0, 25] as const).map(delta => {
          const disabled = zoom + delta < 50 || zoom + delta > 200;
          return <Pressable key={delta} accessibilityRole="button" disabled={disabled}
            accessibilityLabel={delta === 0 ? "重置缩放" : delta > 0 ? "放大" + type : "缩小" + type}
            onPress={() => setZoom(delta ? zoom + delta : 100)}
            style={({ pressed }) => [styles.control, pressed && styles.pressed, disabled && styles.disabled]}>
            {delta ? <ComposerIcon name={delta > 0 ? "plus" : "minus"} size={18} /> :
              <Text style={styles.action}>{zoom}%</Text>}
          </Pressable>;
        })}
      </View>
      {expanded(zoom / 100)}
    </Dialog>}
  </View>;
}

const styles = StyleSheet.create({
  panel: { borderRadius: 12, borderWidth: 1, borderColor: palette.edge, overflow: "hidden" },
  bar: { flexDirection: "row", alignItems: "center", gap: 5, padding: 12, backgroundColor: palette.canvas },
  title: { flex: 1, color: palette.ink, fontSize: 14, fontWeight: "600" },
  action: { color: palette.accent, fontSize: 13, fontWeight: "600" },
  more: { padding: 10, alignItems: "center", borderTopWidth: 1, borderColor: palette.edge },
  tools: { flexDirection: "row", alignItems: "center", gap: 4 },
  summary: { flex: 1, fontSize: 12, color: palette.muted },
  control: { minWidth: 36, height: 36, paddingHorizontal: 7, borderRadius: 8, backgroundColor: palette.canvas,
    justifyContent: "center", alignItems: "center" },
  pressed: { backgroundColor: palette.accentSoft },
  disabled: { opacity: 0.4 },
});
