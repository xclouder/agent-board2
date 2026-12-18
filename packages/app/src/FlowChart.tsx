import { useId, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Defs, G, LinearGradient, Path, Pattern, Rect, Stop, Text as SvgText } from "react-native-svg";
import { DiagramPanel } from "./DiagramPanel";
import { layoutFlowChart, roundedDiamondPath, type Flow } from "./flowChartLayout";
import { palette } from "./ui";

type Layout = ReturnType<typeof layoutFlowChart>;
const previewHeight = 340;
const colors = {
  start: { top: "#f4f3ff", bottom: "#e5e3ff", stroke: "#918de8", text: "#4338ca" },
  process: { top: "#ffffff", bottom: "#f3f6fd", stroke: "#c4cfe6", text: "#1e293b" },
  decision: { top: "#fffdf4", bottom: "#fef0cf", stroke: "#e2a944", text: "#8a4f08" },
  end: { top: "#effcf6", bottom: "#daf3e7", stroke: "#54b78a", text: "#0f6248" },
  active: { top: "#5c58e8", bottom: "#4743d4", stroke: "#3c38be", text: "#ffffff" },
} as const;

function Caption({ lines, x, y, color, small }: {
  lines: string[]; x: number; y: number; color: string; small?: boolean;
}) {
  const lineHeight = small ? 16 : 18;
  const baseline = small ? 4 : 4.5;
  return <>{lines.map((line, i) => <SvgText key={i} x={x} y={y + (i - (lines.length - 1) / 2) * lineHeight + baseline}
    textAnchor="middle" fontSize={small ? 11.5 : 13} fontWeight="600" fill={color}>{line}</SvgText>)}</>;
}

export function Graph({ data, scale, open, label, onNode }: {
  data: Layout; scale: number; open?: () => void; label: string; onNode?(id: string): void;
}) {
  const [selection, select] = useState<string>();
  const prefix = "fc-" + useId().replace(/[^a-z0-9-]/giu, "");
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
  const viewHeight = height / scale;
  const svg = <Svg width={width} height={height} viewBox={`0 0 ${data.width} ${viewHeight}`} pointerEvents="none">
    <Defs>
      <Pattern id={`${prefix}-dots`} width="18" height="18" patternUnits="userSpaceOnUse">
        <Circle cx={9} cy={9} r={0.9} fill="#dde3ee" />
      </Pattern>
      {(Object.entries(colors) as Array<[keyof typeof colors, typeof colors[keyof typeof colors]]>).map(([key, tone]) =>
        <LinearGradient key={key} id={`${prefix}-grad-${key}`} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={tone.top} />
          <Stop offset="1" stopColor={tone.bottom} />
        </LinearGradient>)}
    </Defs>
    <Rect x={0} y={0} width={data.width} height={viewHeight} fill="#fbfcfe" />
    <Rect x={0} y={0} width={data.width} height={viewHeight} fill={`url(#${prefix}-dots)`} />
    {data.edges.map((edge, i) => {
      const active = edge.from === current?.id || edge.to === current?.id;
      const stroke = active ? palette.accent : "#8b9bb6";
      return <G key={i} opacity={current && !active ? 0.2 : 1}>
        <Path d={edge.path} fill="none" stroke={stroke} strokeWidth={active ? 2.5 : 1.75}
          strokeLinecap="round" strokeLinejoin="round" />
        <Path d="M 0 0 L -9.5 -4.2 Q -7.2 0 -9.5 4.2 Z" fill={stroke}
          transform={`translate(${edge.tip.x} ${edge.tip.y}) rotate(${edge.angle})`} />
      </G>;
    })}
    {data.edges.map((edge, i) => {
      if (!edge.label) return null;
      const active = edge.from === current?.id || edge.to === current?.id;
      const rx = Math.min(11, edge.height / 2);
      const bx = edge.x - edge.width / 2;
      const by = edge.y - edge.height / 2;
      return <G key={i} opacity={current && !active ? 0.28 : 1}>
        <Rect x={bx} y={by + 1.5} width={edge.width} height={edge.height} rx={rx} fill="#16203a" opacity={0.05} />
        <Rect x={bx} y={by} width={edge.width} height={edge.height} rx={rx}
          fill="#ffffff" fillOpacity={0.96}
          stroke={active ? palette.accent : "#dbe2f0"} strokeWidth={active ? 1.25 : 1} />
        <Caption {...edge} color={active ? palette.accent : "#475569"} small />
      </G>;
    })}
    {data.nodes.map(node => {
      const { id, kind = "process", x, y, width: w, height: h } = node;
      const active = id === current?.id;
      const linked = connected.has(id);
      const theme = active ? colors.active : colors[kind];
      const fill = `url(#${prefix}-grad-${active ? "active" : kind})`;
      const stroke = active || linked ? palette.accent : theme.stroke;
      const strokeWidth = active || linked ? 1.85 : 1.4;
      const diamondPath = kind === "decision" ? roundedDiamondPath(x, y, w, h, 8) : undefined;
      return <G key={id} opacity={current && !active && !linked ? 0.36 : 1}>
        {active && (diamondPath
          ? <Path d={diamondPath} fill="none" stroke={palette.accent} strokeWidth={6} opacity={0.16} />
          : <Rect x={x - w / 2} y={y - h / 2} width={w} height={h} rx={node.radius} fill="none"
              stroke={palette.accent} strokeWidth={6} opacity={0.16} />)}
        {diamondPath ? <>
          <Path d={roundedDiamondPath(x, y + 3, w, h, 8)} fill="#16203a" opacity={0.06} />
          <Path d={roundedDiamondPath(x, y + 1, w, h, 8)} fill="#16203a" opacity={0.04} />
          <Path d={diamondPath} fill={fill} stroke={stroke} strokeWidth={strokeWidth} strokeLinejoin="round" />
        </> : <>
          <Rect x={x - w / 2} y={y - h / 2 + 3} width={w} height={h} rx={node.radius} fill="#16203a" opacity={0.06} />
          <Rect x={x - w / 2} y={y - h / 2 + 1} width={w} height={h} rx={node.radius} fill="#16203a" opacity={0.04} />
          <Rect x={x - w / 2} y={y - h / 2} width={w} height={h} rx={node.radius}
            fill={fill} stroke={stroke} strokeWidth={strokeWidth} />
        </>}
        <Caption {...node} color={theme.text} />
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
    preview={open => <ScrollView horizontal nestedScrollEnabled style={{ flexGrow: 0, backgroundColor: "#fbfcfe" }}
      onLayout={event => setWidth(event.nativeEvent.layout.width)} contentContainerStyle={styles.center}>
      <Graph {...{ data, scale, open, label }} />
    </ScrollView>}
    expanded={zoom => <Graph data={data} scale={zoom} label={label} />} />;
}

const styles = StyleSheet.create({
  viewport: { flex: 1, minHeight: 0, backgroundColor: "#fbfcfe" },
  center: { flexGrow: 1, justifyContent: "center" },
  info: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 10, paddingVertical: 8,
    backgroundColor: palette.canvas, borderRadius: 8 },
  hint: { flex: 1, fontSize: 12, color: palette.secondary },
  reset: { fontSize: 13, color: palette.accent, fontWeight: "600" },
});
