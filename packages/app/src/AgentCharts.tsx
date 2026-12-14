import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Line, Path, Polyline } from "react-native-svg";
import type { AgentSurface } from "@agentboard2/protocol";
import { palette } from "./ui";

type Chart = Extract<AgentSurface["components"][number], { component: "PieChart" | "DonutChart" | "LineChart" }>;
const colors = [palette.accent, "#0d9488", "#e49a27", "#df6172", "#388aca", "#9562cf", "#739b42", "#c66428"];
const compact = (n: number) => String(Number(n.toPrecision(4)));
const angle = (fraction: number) => (fraction - 0.25) * Math.PI * 2;
const xy = (fraction: number, radius: number) =>
  [80 + radius * Math.cos(angle(fraction)), 80 + radius * Math.sin(angle(fraction))].join(" ");

export function ShareChart({ component, label, points, unit = "" }: Exclude<Chart, { component: "LineChart" }>) {
  const [index, select] = useState<number>();
  const total = points.reduce((sum, p) => sum + p.value, 0);
  const donut = component === "DonutChart";
  const active = index !== undefined && points[index] ? index : undefined;
  const toggle = (i: number) => select(active === i ? undefined : i);
  let offset = 0;
  const slices = points.map(({ value, label }, i) => {
    const start = offset;
    offset += value;
    const share = total ? value / total : 0;
    const color = colors[i] ?? `hsl(${(i * 137) % 360}, 55%, 42%)`;
    const percent = Number((share * 100).toFixed(1)) + "%";
    const radius = active === i ? 78 : 74;
    const inner = donut ? 47 : 0;
    const r = (radius + inner) / 2;
    const props = { fill: "none", stroke: color, strokeWidth: radius - inner,
      opacity: active === undefined || active === i ? 1 : 0.45, onPress: () => toggle(i) };
    // A single SVG arc cannot draw a full circle.
    const arc = !share ? null : share === 1 ? <Circle key={i} cx={80} cy={80} r={r} {...props} /> :
      <Path key={i} d={`M ${xy(start / total, r)} A ${r} ${r} 0 ${share > 0.5 ? 1 : 0} 1 ${xy(offset / total, r)}`} {...props} />;
    return { arc, color, label, percent, amount: value + unit };
  });
  return <View style={styles.chart}>
    <Text style={styles.title}>{label}</Text>
    <View style={styles.split}>
      <View style={styles.disc}>
        <Svg width="100%" height="100%" viewBox="0 0 160 160">
          {total ? slices.map(s => s.arc) : <Circle cx={80} cy={80} r={61} stroke={palette.edge} strokeWidth={26} fill="none" />}
        </Svg>
        {(donut || !total) && <View pointerEvents="none" style={styles.center}>
          <Text style={styles.muted}>{!total ? "暂无占比" : active === undefined ? "合计" : "占比"}</Text>
          {!!total && <Text numberOfLines={1} adjustsFontSizeToFit style={styles.centerValue}>
            {active === undefined ? compact(total) : slices[active].percent}
          </Text>}
        </View>}
      </View>
      <View style={styles.legend}>
        {slices.map((s, i) => <Pressable key={i} accessibilityRole="button" aria-pressed={i === active} accessibilityState={{ selected: i === active }}
          accessibilityLabel={[s.label, s.amount, s.percent].join(" ")} onPress={() => toggle(i)}
          style={({ pressed }) => [styles.entry, (pressed || i === active) && styles.selected]}>
          <View style={[styles.dot, { backgroundColor: s.color }]} />
          <Text style={styles.name}>{s.label}</Text>
          <Text style={styles.amount}>{s.amount}</Text>
          <Text style={styles.percent}>{total ? s.percent : "—"}</Text>
        </Pressable>)}
      </View>
    </View>
  </View>;
}

export function TrendChart({ label, points, unit = "" }: Extract<Chart, { component: "LineChart" }>) {
  const [width, setWidth] = useState(0);
  const [index, select] = useState<number>();
  const active = index !== undefined && points[index] ? index : points.length - 1;
  const values = points.map(p => p.value);
  const low = Math.min(...values), high = Math.max(...values);
  const y = (value: number) => high === low ? 74 : 12 + (high - value) / (high - low) * 124;
  const ticks = low === high ? [low] : [high, low < 0 && high > 0 ? 0 : (low + high) / 2, low];
  const plotWidth = Math.max(width, points.length * 52);
  const x = (i: number) => (i + 0.5) * plotWidth / points.length;
  return <View style={styles.chart}>
    <Text style={styles.title}>{label}</Text>
    <Text selectable style={styles.readout}>{points[active].label} · {points[active].value}{unit}</Text>
    <View style={{ flexDirection: "row" }}>
      <View style={{ width: 60 }}>
        {ticks.map((v, i) => <Text key={i} numberOfLines={1} style={[styles.tick, { top: y(v) - 9 }]}>{compact(v)}</Text>)}
      </View>
      <ScrollView horizontal nestedScrollEnabled style={{ flex: 1 }} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
        <View style={{ width: plotWidth, height: 176 }}>
          <Svg width={plotWidth} height={148} pointerEvents="none">
            {ticks.map((v, i) => <Line key={i} x1={0} x2={plotWidth} y1={y(v)} y2={y(v)}
              stroke={v === 0 ? palette.muted : palette.edge} />)}
            {points.length > 1 && <Polyline points={values.map((v, i) => x(i) + "," + y(v)).join(" ")}
              fill="none" stroke={palette.accent} strokeWidth={2.5} strokeLinejoin="round" />}
            {values.map((v, i) => <Circle key={i} cx={x(i)} cy={y(v)} r={i === active ? 5 : 3}
              fill={i === active ? palette.accent : palette.paper} stroke={palette.accent} strokeWidth={2} />)}
          </Svg>
          <View style={[StyleSheet.absoluteFill, { flexDirection: "row" }]}>
            {points.map((p, i) => <Pressable key={i} accessibilityRole="button" aria-pressed={i === active} accessibilityState={{ selected: i === active }}
              accessibilityLabel={p.label + " " + p.value + unit} onPress={() => select(i)} style={styles.column}>
              <Text numberOfLines={1} style={[styles.muted, i === active && styles.readout]}>{p.label}</Text>
            </Pressable>)}
          </View>
        </View>
      </ScrollView>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  chart: { gap: 8 },
  title: { color: palette.ink, fontSize: 14, fontWeight: "600" },
  split: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "center", gap: 12 },
  disc: { width: 160, maxWidth: "100%", aspectRatio: 1 },
  center: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  centerValue: { fontSize: 17, fontWeight: "700", color: palette.ink, maxWidth: "54%" },
  legend: { flexGrow: 1, flexBasis: 220, maxWidth: "100%" },
  entry: { flexDirection: "row", alignItems: "center", padding: 8, gap: 7, borderRadius: 8, minHeight: 40 },
  selected: { backgroundColor: palette.accentSoft },
  dot: { width: 10, height: 10, borderRadius: 5 },
  name: { flex: 1, color: palette.ink, fontSize: 13 },
  amount: { maxWidth: "40%", color: palette.ink, fontWeight: "600", fontSize: 13 },
  percent: { color: palette.muted, textAlign: "right", width: 50, fontSize: 13 },
  muted: { color: palette.muted, fontSize: 12 },
  readout: { color: palette.accent, fontWeight: "600" },
  tick: { position: "absolute", right: 6, maxWidth: 54, lineHeight: 18, fontSize: 11, color: palette.muted },
  column: { flex: 1, justifyContent: "flex-end", alignItems: "center", padding: 4, minWidth: 0 },
});
