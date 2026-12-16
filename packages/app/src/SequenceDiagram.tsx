import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import type { AgentSurface } from "@agentboard2/protocol";
import { DiagramPanel } from "./DiagramPanel";
import { palette } from "./ui";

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
  return <DiagramPanel type="时序图" label={props.label}
    summary={props.participants.length + " 个参与方 · " + props.messages.length + " 步"}
    more={props.messages.length > previewLimit ? "查看全部 " + props.messages.length + " 步" : undefined}
    preview={open => <Timeline diagram={props} scale={1} open={open} />}
    expanded={scale => <Timeline diagram={props} scale={scale} />} />;
}

const styles = StyleSheet.create({
  preview: { flexGrow: 0 },
  viewport: { flex: 1, borderWidth: 1, borderColor: palette.edge, borderRadius: 10 },
  center: { flexGrow: 1, justifyContent: "center" },
  headers: { flexDirection: "row", backgroundColor: palette.paper },
  participant: { flex: 1, borderRadius: 8, padding: 8, backgroundColor: palette.accentSoft, justifyContent: "center" },
  name: { color: palette.accent, fontWeight: "700", textAlign: "center" },
  lifeline: { position: "absolute", top: 0, bottom: 0, width: 1, backgroundColor: "#cbd2e2" },
  caption: { color: palette.ink, textAlign: "center", backgroundColor: palette.paper },
});
