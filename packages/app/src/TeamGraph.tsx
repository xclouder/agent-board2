import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Defs, Path, Pattern, Rect } from "react-native-svg";
import dagre from "@dagrejs/dagre";
import type { Task, Team } from "@agentboard2/protocol";
import { ProviderIcon } from "./ComposerIcons";
import { palette } from "./ui";

const width = 214, height = 108;
type Point = { x: number; y: number };

function curve(points: Point[]) {
  let d = "M" + points[0].x + " " + points[0].y;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const mid = (a.x + b.x) / 2;
    d += ` C ${mid} ${a.y} ${mid} ${b.y} ${b.x} ${b.y}`;
  }
  return d;
}

function layout(needs: number[][], all: boolean) {
  const graph = new dagre.graphlib.Graph().setGraph({
    rankdir: "LR", nodesep: 20, ranksep: 80, marginx: 22, marginy: 24,
  });
  // The approved plan is topologically ordered. Hide shortcuts already represented
  // by another path, without changing which reports the captain receives.
  const ancestors: Set<number>[] = [];
  let reduced = false;
  needs.forEach((parents, i) => {
    graph.setNode(String(i), { width, height });
    ancestors.push(new Set(parents.flatMap(n => [n, ...ancestors[n]])));
    for (const n of parents) {
      const redundant = parents.some(p => ancestors[p].has(n));
      if (redundant) reduced = true;
      if (all || !redundant) graph.setEdge(String(n), String(i), {});
    }
  });
  dagre.layout(graph);
  const nodes = needs.map((_, i) => graph.node(String(i)));
  const edges = graph.edges().map(edge => {
    const from = Number(edge.v), to = Number(edge.w);
    const a = nodes[from], b = nodes[to];
    // Preserve the routing lanes between distant columns, but attach every
    // edge at the same side port with a horizontal tangent.
    const lanes = graph.edge(edge).points.slice(2, -2).filter((_, i) => i % 2 === 0);
    const path = curve([{ x: a.x + width / 2, y: a.y }, ...lanes, { x: b.x - width / 2, y: b.y }]);
    return { from, to, path };
  });
  return { nodes, edges, reduced, w: graph.graph().width!, h: graph.graph().height! };
}

const green = "#147755", violet = palette.accent, gray = palette.secondary, amber = "#92540c";
function state(team: Team["status"] | undefined, member: Team["members"][number], task: Task | undefined, final: boolean) {
  if (!team) return { color: "#365ca4", label: member.write ? "可写" : "只读" };
  if (member.error || task?.error || (member.taskId && !task)) return { color: palette.danger, label: "需处理" };
  if (task?.stage === "done") return { color: green, label: "已完成" };
  if (member.submitted) return { color: green, label: final ? "待验收" : "已提交" };
  if (team === "cancelled") return { color: gray, label: "已取消" };
  if (task?.permission) return { color: amber, label: "等待授权" };
  if (task?.active) return { color: violet, label: "执行中" };
  if (task?.stage === "running") return { color: amber, label: "等待继续" };
  return { color: gray, label: team === "paused" ? "已暂停" : "待执行" };
}

export function TeamGraph({ members, tasks, status, open }: {
  members: Team["members"]; tasks?: Task[]; status?: Team["status"]; open?(task: Task): void;
}) {
  const [all, setAll] = useState(false);
  const [selected, select] = useState<number>();
  const [hover, setHover] = useState<number>();
  const focus = hover ?? selected;
  const topology = JSON.stringify(members.map(m => m.needs));
  const data = useMemo(() => layout(JSON.parse(topology), all), [topology, all]);
  const linked = members.map(m => tasks?.find(t => t.id === m.taskId));
  const states = members.map((m, i) => state(status, m, linked[i], i === members.length - 1));
  return <View style={s.frame}>
    <View style={s.header}>
      <Text style={s.heading}>任务依赖</Text>
      <Text style={s.hint}>{open ? "点击已启动的任务进入会话" : "点击任务查看关联路径"}</Text>
      {data.reduced && <Pressable accessibilityRole="button" hitSlop={6} onPress={() => setAll(!all)}>
        <Text style={s.toggle}>{all ? "精简连线" : "显示全部连线"}</Text>
      </Pressable>}
    </View>
    <View style={[s.canvas, { height: Math.min(436, data.h) + 1 }]}>
      <Svg width="100%" height="100%" style={StyleSheet.absoluteFill} pointerEvents="none">
        <Defs><Pattern id="teamDots" width="18" height="18" patternUnits="userSpaceOnUse">
          <Circle cx={9} cy={9} r={0.95} fill="#d6dae2" />
        </Pattern></Defs>
        <Rect width="100%" height="100%" fill="url(#teamDots)" />
      </Svg>
      <ScrollView horizontal nestedScrollEnabled contentContainerStyle={s.center}>
        <ScrollView nestedScrollEnabled style={{ width: data.w + (data.h > 436 ? 16 : 0), flexGrow: 0, flexShrink: 0 }}
          contentContainerStyle={s.center}>
          <View style={{ width: data.w, height: data.h }}>
            <Svg width={data.w} height={data.h} pointerEvents="none">
              {data.edges.map(({ from, to, path }) => {
                const active = from === focus || to === focus;
                return <Path key={from + "-" + to} d={path} fill="none" stroke={states[from].color}
                  strokeWidth={active ? 2.8 : 2} opacity={active ? 1 : focus !== undefined ? 0.2 : 0.68} />;
              })}
            </Svg>
            {data.nodes.map(({ x, y }, i) => {
              const m = members[i], task = linked[i], { color, label } = states[i];
              const title = m.title.trim() || "未命名";
              return <Pressable key={i} accessibilityRole="button" accessibilityLabel={"节点 " + (i + 1) + " · " + title}
                accessibilityHint={label} onHoverIn={() => setHover(i)} onHoverOut={() => setHover(undefined)}
                onPress={() => task && open ? open(task) : select(selected === i ? undefined : i)}
                style={[s.node, { left: x - width / 2, top: y - height / 2, borderColor: focus === i ? color : color + "42" }]}>
                <View style={[s.bar, { backgroundColor: color }]} />
                <View style={s.row}>
                  <Text style={s.id}>T{i + 1}</Text>
                  <Text style={[s.status, { color, backgroundColor: color + "15", borderColor: color + "40" }]}>{label}</Text>
                </View>
                <Text numberOfLines={2} style={s.title}>{title}</Text>
                <View style={[s.row, s.footer]}>
                  <View style={s.icon}><ProviderIcon id={m.providerId} label={m.providerId} size={12} /></View>
                  <Text style={s.provider} numberOfLines={1}>{m.providerId}</Text>
                  <Text style={s.model} numberOfLines={1}>{m.model || "默认模型"}</Text>
                </View>
                {m.needs.length > 0 && <View style={[s.port, { left: -6, borderColor: color }]} />}
                {data.edges.some(e => e.from === i) && <View style={[s.port, { right: -6, borderColor: color }]} />}
              </Pressable>;
            })}
          </View>
        </ScrollView>
      </ScrollView>
    </View>
  </View>;
}

const s = StyleSheet.create({
  frame: { borderRadius: 14, borderWidth: 1, borderColor: palette.edge, backgroundColor: palette.paper, overflow: "hidden" },
  header: { flexDirection: "row", alignItems: "center", padding: 17, gap: 14, flexWrap: "wrap" },
  heading: { color: palette.ink, fontSize: 17, fontWeight: "600" },
  hint: { color: palette.muted, fontSize: 12, flexGrow: 1 },
  toggle: { color: palette.accent, fontSize: 13, fontWeight: "600" },
  canvas: { backgroundColor: palette.paper, borderTopWidth: 1, borderTopColor: palette.edge },
  center: { flexGrow: 1, justifyContent: "center" },
  node: { position: "absolute", width, height, borderRadius: 11, backgroundColor: palette.paper, borderWidth: 1,
    boxShadow: "0 3px 10px #1b213410",
    paddingHorizontal: 14, paddingVertical: 10, justifyContent: "space-between" },
  bar: { position: "absolute", left: -1, top: 12, bottom: 12, width: 3, borderRadius: 2 },
  port: { position: "absolute", top: height / 2 - 6, width: 10, height: 10, borderWidth: 2, borderRadius: 4, backgroundColor: palette.paper },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 },
  id: { color: palette.secondary, backgroundColor: palette.canvas, paddingHorizontal: 7, lineHeight: 19, borderRadius: 5, fontSize: 11, fontWeight: "700" },
  status: { paddingHorizontal: 7, fontSize: 11, lineHeight: 18, borderRadius: 7, borderWidth: 1, fontWeight: "600" },
  title: { color: palette.ink, fontSize: 14, lineHeight: 18, fontWeight: "600" },
  footer: { borderTopWidth: 1, borderColor: palette.edge, paddingTop: 8 },
  icon: { backgroundColor: palette.canvas, borderRadius: 5, height: 17, width: 17, alignItems: "center", justifyContent: "center" },
  provider: { color: palette.secondary, flexShrink: 1, fontSize: 12, fontWeight: "600" },
  model: { color: palette.muted, fontSize: 11, marginLeft: "auto", flexShrink: 1 },
});
