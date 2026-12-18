import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Svg, { G, Path, Rect, Text as SvgText } from "react-native-svg";
import { DiagramPanel } from "./DiagramPanel";
import { layoutFlowChart, type Flow } from "./flowChartLayout";
import { palette } from "./ui";

type Layout = ReturnType<typeof layoutFlowChart>;
const previewHeight = 340;
const colors = {
  start: { fill: palette.accentSoft, stroke: "#9896eb", text: palette.accent },
  process: { fill: "#f5f7fd", stroke: "#bdc9e4", text: palette.ink },
  decision: { fill: "#fff7e7", stroke: "#e0aa54", text: "#864f0d" },
  end: { fill: "#e7f7f1", stroke: "#69bb9e", text: "#116956" },
};

function Caption({ lines, x, y, color, small }: {
  lines: string[]; x: number; y: number; color: string; small?: boolean;
}) {
  return <>{lines.map((line, i) => <SvgText key={i} x={x} y={y + (i - (lines.length - 1) / 2) * 18 + 4.5}
    textAnchor="middle" fontSize={small ? 12 : 13} fontWeight="600" fill={color}>{line}</SvgText>)}</>;
}

export function Graph({ data, scale, open, label, onNode }: {
  data: Layout; scale: number; open?: () => void; label: string; onNode?(id: string): void;
}) {
  const [selection, select] = useState<string>();
  const current = data.nodes.find(n => n.id === selection);
  const connected = new Set<string>();
  for (const edge of data.edges) {
    if (edge.from === current?.id || edge.to === current?.id) {
      connected.add(edge.from);
      connected.add(edge.to);
    }
  }
  const width = data.width * scale;
  const height = open ? Math.min(previewHeight, data.height * scale) : data.height * scale;
  const svg = <Svg width={width} height={height} viewBox={`0 0 ${data.width} ${height / scale}`} pointerEvents="none">
    {data.edges.map((edge, i) => {
      const active = edge.from === current?.id || edge.to === current?.id;
      const stroke = active ? palette.accent : "#8493ae";
      return <G key={i} opacity={current && !active ? 0.22 : 1}>
        <Path d={edge.path} fill="none" stroke={stroke} strokeWidth={active ? 2.6 : 1.6} strokeLinejoin="round" />
        <Path d="M 0 0 L -9 -4.5 L -9 4.5 Z" fill={stroke}
          transform={`translate(${edge.tip.x} ${edge.tip.y}) rotate(${edge.angle})`} />
      </G>;
    })}
    {data.edges.map((edge, i) => edge.label && <G key={i}
      opacity={current && edge.from !== current.id && edge.to !== current.id ? 0.3 : 1}>
      <Rect x={edge.x - edge.width / 2} y={edge.y - edge.height / 2} width={edge.width} height={edge.height}
        rx={6} fill={palette.paper} />
      <Caption {...edge} color={palette.secondary} small />
    </G>)}
    {data.nodes.map(node => {
      const { id, kind = "process", x, y, width: w, height: h } = node;
      const active = id === current?.id;
      const theme = colors[kind];
      const shape = { fill: active ? palette.accent : theme.fill,
        stroke: active || connected.has(id) ? palette.accent : theme.stroke, strokeWidth: 1.5 };
      return <G key={id} opacity={current && !active && !connected.has(id) ? 0.38 : 1}>
        {kind === "decision"
          ? <Path d={`M ${x} ${y - h / 2} l ${w / 2} ${h / 2} l ${-w / 2} ${h / 2} l ${-w / 2} ${-h / 2} Z`}
              strokeLinejoin="round" {...shape} />
          : <Rect x={x - w / 2} y={y - h / 2} width={w} height={h} rx={node.radius} {...shape} />}
        <Caption {...node} color={active ? palette.paper : theme.text} />
      </G>;
    })}
  </Svg>;
  if (open) return <Pressable accessibilityRole="button" accessibilityLabel={"查看流程图 " + label}
    onPress={open} style={{ width, height }}>{svg}</Pressable>;
  return <View style={styles.viewport}>
    <View style={styles.info}>
      <Text style={styles.hint} numberOfLines={2}>{current ? "已选中 · " + current.label :
        onNode ? "点选已启动的节点进入会话" : "点选节点，突出显示相连的路径"}</Text>
      {current && <Pressable accessibilityRole="button" hitSlop={7} onPress={() => select(undefined)}>
        <Text style={styles.reset}>清除选择</Text>
      </Pressable>}
    </View>
    <ScrollView horizontal nestedScrollEnabled style={styles.viewport} contentContainerStyle={styles.center}>
      <ScrollView style={{ width, flexGrow: 0, flexShrink: 0 }} nestedScrollEnabled contentContainerStyle={styles.center}>
        <View style={{ width, height }}>
          {svg}
          {data.nodes.map(n => <Pressable key={n.id} accessibilityRole="button" accessibilityLabel={"节点 " + n.label}
            accessibilityState={{ selected: current?.id === n.id }} onPress={() => {
              select(n.id === current?.id ? undefined : n.id);
              onNode?.(n.id);
            }}
            style={{ position: "absolute", left: (n.x - n.width / 2) * scale, top: (n.y - n.height / 2) * scale,
              width: n.width * scale, height: n.height * scale }} />)}
        </View>
      </ScrollView>
    </ScrollView>
  </View>;
}

export function FlowChart(props: Flow) {
  const { label, nodes, edges, direction } = props;
  const [width, setWidth] = useState(0);
  const data = useMemo(() => layoutFlowChart({ component: "FlowChart", label, nodes, edges, direction }),
    [label, nodes, edges, direction]);
  const scale = Math.max(0.76, Math.min(1, (width || data.width) / data.width, previewHeight / data.height));
  return <DiagramPanel type="流程图" label={label} summary={nodes.length + " 个节点 · " + edges.length + " 条连线"}
    more={data.height * scale > previewHeight ? "查看完整流程 · " + nodes.length + " 个节点" : undefined}
    preview={open => <ScrollView horizontal nestedScrollEnabled style={{ flexGrow: 0 }}
      onLayout={event => setWidth(event.nativeEvent.layout.width)} contentContainerStyle={styles.center}>
      <Graph {...{ data, scale, open, label }} />
    </ScrollView>}
    expanded={zoom => <Graph data={data} scale={zoom} label={label} />} />;
}

const styles = StyleSheet.create({
  viewport: { flex: 1, minHeight: 0 },
  center: { flexGrow: 1, justifyContent: "center" },
  info: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 10, paddingVertical: 8,
    backgroundColor: palette.canvas, borderRadius: 8 },
  hint: { flex: 1, fontSize: 12, color: palette.secondary },
  reset: { fontSize: 13, color: palette.accent, fontWeight: "600" },
});
