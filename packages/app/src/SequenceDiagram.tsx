import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import type { AgentSurface } from "@agentboard2/protocol";
import { ComposerIcon } from "./ComposerIcons";
import { Dialog, palette } from "./ui";

type Diagram = Extract<AgentSurface["components"][number], { component: "SequenceDiagram" }>;
const previewLimit = 5;
const replyColor = "#14796d";

function MessageRow({ message, index, participants, column, scale, preview }: {
  message: Diagram["messages"][number]; index: number; participants: string[];
  column: number; scale: number; preview: boolean;
}) {
  const { from, to, label, kind } = message;
  const start = (participants.indexOf(from) + 0.5) * column;
  const end = (participants.indexOf(to) + 0.5) * column;
  const self = start === end;
  const direction = end > start ? 1 : -1;
  const reply = kind === "response";
  const color = reply ? replyColor : palette.accent;
  const span = Math.abs(end - start);
  const captionWidth = self ? column - 8 : span - 8;
  const height = (self ? 32 : 14) * scale;
  const y = height - 7 * scale;
  const path = self
    ? `M ${start} ${7 * scale} h ${column * 0.32} V ${y} H ${end}`
    : `M ${start} ${y} H ${end}`;
  return <View accessible accessibilityLabel={`${index + 1}. ${from} → ${to}，${label}`}
    style={{ paddingTop: 10 * scale, paddingBottom: 5 * scale }}>
    <Text numberOfLines={preview ? 2 : undefined} style={[styles.caption, {
      marginLeft: (start + end - captionWidth) / 2, width: captionWidth,
      fontSize: 13 * scale, lineHeight: 18 * scale,
    }]}>
      <Text style={{ color, fontWeight: "700" }}>{index + 1} · </Text>{label}
    </Text>
    <Svg width={column * participants.length} height={height} pointerEvents="none">
      <Path d={path} fill="none" stroke={color} strokeWidth={1.6 * scale}
        strokeDasharray={reply ? [5 * scale, 4 * scale] : undefined} />
      <Circle cx={start} cy={7 * scale} r={3 * scale} fill={color} />
      <Path d={`M ${end} ${y} l ${-8 * direction * scale} ${-4.5 * scale} v ${9 * scale} Z`} fill={color} />
    </Svg>
  </View>;
}

function Timeline({ diagram, scale, open }: { diagram: Diagram; scale: number; open?: () => void }) {
  const [width, setWidth] = useState(0);
  const { participants, messages } = diagram;
  const preview = !!open;
  // Keep a three-party exchange visible on phones before the user zooms in.
  const column = Math.max(106, Math.min(260, width / participants.length)) * scale;
  const rows = preview ? messages.slice(0, previewLimit) : messages;
  const body = <View style={{ paddingBottom: 8 }}>
    {participants.map((name, i) => <View key={name} style={[styles.lifeline, { left: (i + 0.5) * column }]} />)}
    {rows.map((message, index) => <MessageRow key={index} {...{ message, index, participants, column, scale, preview }} />)}
  </View>;
  return <ScrollView horizontal nestedScrollEnabled style={preview ? styles.preview : styles.viewport}
    onLayout={event => setWidth(event.nativeEvent.layout.width)} contentContainerStyle={styles.center}>
    <View style={{ width: column * participants.length }}>
      <View style={[styles.headers, { paddingTop: 10 * scale }]}>
        {participants.map(name => <View key={name} style={[styles.participant, { marginHorizontal: 5 * scale }]}>
          <Text numberOfLines={preview ? 2 : undefined} style={[styles.name, { fontSize: 13 * scale }]}>{name}</Text>
        </View>)}
      </View>
      {open ? <Pressable onPress={open} accessibilityRole="button" accessibilityLabel={"查看时序图 " + diagram.label}>
        {body}
      </Pressable> : <ScrollView nestedScrollEnabled style={{ flex: 1 }}>{body}</ScrollView>}
    </View>
  </ScrollView>;
}

export function SequenceDiagram(props: Diagram) {
  const [visible, setVisible] = useState(false);
  const [zoom, setZoom] = useState(100);
  const { height } = useWindowDimensions();
  const open = () => { setZoom(100); setVisible(true); };
  const remaining = props.messages.length - previewLimit;
  return <View style={styles.panel}>
    <Pressable accessibilityRole="button" accessibilityLabel={"放大查看 " + props.label} onPress={open}
      style={({ pressed }) => [styles.bar, pressed && styles.pressed]}>
      <Text style={styles.title}>{props.label}</Text>
      <ComposerIcon name="zoomIn" size={17} color={palette.accent} />
      <Text style={styles.action}>放大查看</Text>
    </Pressable>
    <Timeline diagram={props} scale={1} open={open} />
    {remaining > 0 && <Pressable accessibilityRole="button" onPress={open} style={styles.more}>
      <Text style={styles.action}>查看全部 {props.messages.length} 步</Text>
    </Pressable>}
    {visible && <Dialog title={props.label} compact height={height - 40} maxWidth={1280} close={() => setVisible(false)}>
      <View style={styles.tools}>
        <Text style={styles.summary}>{props.participants.length} 个参与方 · {props.messages.length} 步</Text>
        {([-25, 0, 25] as const).map(delta => {
          const disabled = zoom + delta < 50 || zoom + delta > 200;
          return <Pressable key={delta} accessibilityRole="button" disabled={disabled}
            accessibilityLabel={delta === 0 ? "重置缩放" : delta > 0 ? "放大时序图" : "缩小时序图"}
            onPress={() => setZoom(delta ? zoom + delta : 100)}
            style={({ pressed }) => [styles.control, pressed && styles.pressed, disabled && styles.disabled]}>
            {delta ? <ComposerIcon name={delta > 0 ? "plus" : "minus"} size={18} /> :
              <Text style={styles.action}>{zoom}%</Text>}
          </Pressable>;
        })}
      </View>
      <Timeline diagram={props} scale={zoom / 100} />
    </Dialog>}
  </View>;
}

const styles = StyleSheet.create({
  panel: { borderRadius: 12, borderWidth: 1, borderColor: palette.edge, overflow: "hidden" },
  bar: { flexDirection: "row", alignItems: "center", gap: 5, padding: 12, backgroundColor: palette.canvas },
  title: { flex: 1, color: palette.ink, fontSize: 14, fontWeight: "600" },
  action: { color: palette.accent, fontSize: 13, fontWeight: "600" },
  preview: { flexGrow: 0 },
  viewport: { flex: 1, borderWidth: 1, borderColor: palette.edge, borderRadius: 10 },
  center: { flexGrow: 1, justifyContent: "center" },
  headers: { flexDirection: "row", backgroundColor: palette.paper },
  participant: { flex: 1, borderRadius: 8, padding: 8, backgroundColor: palette.accentSoft, justifyContent: "center" },
  name: { color: palette.accent, fontWeight: "700", textAlign: "center" },
  lifeline: { position: "absolute", top: 0, bottom: 0, width: 1, backgroundColor: "#cbd2e2" },
  caption: { color: palette.ink, textAlign: "center", backgroundColor: palette.paper },
  more: { padding: 10, alignItems: "center", borderTopWidth: 1, borderColor: palette.edge },
  tools: { flexDirection: "row", alignItems: "center", gap: 4 },
  summary: { flex: 1, fontSize: 12, color: palette.muted },
  control: { minWidth: 36, height: 36, paddingHorizontal: 7, borderRadius: 8, backgroundColor: palette.canvas,
    justifyContent: "center", alignItems: "center" },
  pressed: { backgroundColor: palette.accentSoft },
  disabled: { opacity: 0.4 },
});
