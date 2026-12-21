import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { AgentSurface } from "@agentboard2/protocol";
import { palette } from "./ui";
import { ShareChart, TrendChart } from "./AgentCharts";
import { SequenceDiagram } from "./SequenceDiagram";
import { FlowChart } from "./FlowChart";

type Widget = AgentSurface["components"][number];

function DataTable({ columns, rows }: Extract<Widget, { component: "Table" }>) {
  const [width, setWidth] = useState(0);
  const cell = { width: Math.max(132, width / columns.length), padding: 9 };
  const [sort, setSort] = useState<{ index: number; descending: boolean }>();
  const sorted = sort && sort.index < columns.length ? [...rows].sort((a, b) => {
    const x = a[sort.index], y = b[sort.index];
    const order = x.trim() && y.trim() && Number.isFinite(+x) && Number.isFinite(+y) ? +x - +y : x.localeCompare(y);
    return sort.descending ? -order : order;
  }) : rows;
  return <ScrollView horizontal nestedScrollEnabled onLayout={e => setWidth(e.nativeEvent.layout.width)}>
    <View>
      <View style={[styles.row, { backgroundColor: palette.accentSoft }]}>
        {columns.map((name, index) => <Pressable key={index} accessibilityRole="button" accessibilityLabel={"按" + name + "排序"}
          onPress={() => setSort({ index, descending: sort?.index === index && !sort.descending })}>
          <Text style={[styles.label, cell]}>{name}{sort?.index === index ? sort.descending ? " ↓" : " ↑" : " ↕"}</Text>
        </Pressable>)}
      </View>
      {sorted.map((row, i) => <View key={i} style={[styles.row, i % 2 === 1 && styles.stripe]}>
        {row.map((value, j) => <Text selectable key={j} style={[styles.text, cell]}>{value}</Text>)}
      </View>)}
    </View>
  </ScrollView>;
}

function WidgetView({ item }: { item: Widget }) {
  const [expanded, setExpanded] = useState(false);
  switch (item.component) {
    case "Text": return <Text selectable style={styles.text}>{item.text}</Text>;
    case "Metric": return <View style={styles.stripe}>
      <Text style={styles.muted}>{item.label}</Text>
      <Text selectable style={styles.metric}>{item.value}</Text>
      {!!item.detail && <Text style={styles.muted}>{item.detail}</Text>}
    </View>;
    case "Table": return <DataTable {...item} />;
    case "PieChart":
    case "DonutChart": return <ShareChart {...item} />;
    case "LineChart": return <TrendChart {...item} />;
    case "SequenceDiagram": return <SequenceDiagram {...item} />;
    case "StateDiagram":
    case "FlowChart": return <FlowChart diagram={item} />;
    case "Diff": return <View>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)}>
        <Text style={styles.label}>{expanded ? "▾ " : "▸ "}{item.label}</Text>
      </Pressable>
      {expanded && <Text selectable style={styles.code}>{item.patch.split("\n").map((line, i) =>
        <Text key={i} style={{ color: line.startsWith("+") ? "#187549" : line.startsWith("-") ? "#af3737" : palette.ink }}>{line + "\n"}</Text>)}</Text>}
    </View>;
    case "Progress":
    case "BarChart": {
      const chart = item.component === "BarChart";
      const points = chart ? item.points : [{ label: item.label, value: item.percent }];
      const max = chart ? Math.max(...points.map(p => Math.abs(p.value))) || 1 : 100;
      const signed = points.some(p => p.value < 0);
      return <View style={{ gap: 8 }}>
        {chart && <Text style={styles.label}>{item.label}</Text>}
        {points.map(({ label, value }, index) => {
          const width = Math.abs(value) / max * (signed ? 50 : 100);
          return <View key={index} style={{ gap: 4 }}>
            <View style={styles.row}>
              <Text style={[styles.text, { flex: 1 }]}>{label}</Text>
              <Text style={styles.label}>{value}{chart ? item.unit : "%"}</Text>
            </View>
            <View style={styles.track}>
              <View style={{ height: 8, borderRadius: 4, width: `${width}%`,
                marginLeft: `${signed ? 50 - (value < 0 ? width : 0) : 0}%`,
                backgroundColor: value < 0 ? "#bc5232" : palette.accent }} />
            </View>
          </View>;
        })}
      </View>;
    }
  }
}

export function AgentDashboard({ surface }: { surface: AgentSurface }) {
  const diagramsOnly = surface.components.every(({ component }) =>
    component === "SequenceDiagram" || component === "StateDiagram" || component === "FlowChart");
  return <View style={[styles.container, !diagramsOnly && styles.card]}>
    <Text selectable style={styles.title}>{surface.title}</Text>
    {surface.components.map((item, index) => <WidgetView key={item.component + index} item={item} />)}
  </View>;
}

const styles = StyleSheet.create({
  container: { marginVertical: 8, gap: 14 },
  card: { padding: 14, borderRadius: 14, borderWidth: 1, borderColor: palette.edge, backgroundColor: palette.paper },
  title: { color: palette.ink, fontWeight: "700", fontSize: 16 },
  label: { color: palette.ink, fontWeight: "600", fontSize: 14 },
  text: { color: palette.ink, fontSize: 14, lineHeight: 20 },
  muted: { color: palette.muted, fontSize: 13 },
  metric: { fontWeight: "700", color: palette.accent, fontSize: 24 },
  track: { backgroundColor: palette.accentSoft, height: 8, borderRadius: 4, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center" },
  stripe: { backgroundColor: palette.canvas },
  code: { marginTop: 8, fontFamily: "monospace", fontSize: 12, padding: 8, backgroundColor: palette.canvas },
});
