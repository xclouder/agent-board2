import { useEffect, useMemo, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Defs, Path, Pattern, Rect } from "react-native-svg";
import dagre from "@dagrejs/dagre";
import type { Task, Team } from "@agentboard2/protocol";
import { ProviderIcon } from "./ComposerIcons";
import { palette } from "./ui";

const height = 108;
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

function layout(needs: number[][], all: boolean, width: number, compact: boolean) {
  const graph = new dagre.graphlib.Graph().setGraph({
    rankdir: "LR", nodesep: 20, ranksep: compact ? 40 : 80, marginx: compact ? 12 : 22, marginy: 24,
  });
  // A repair can be inserted after its reviewer. Follow dependencies by ID.
  const ancestors = needs.map(() => new Set<number>());
  function visit(i: number, n: number) {
    if (ancestors[i].has(n)) return;
    ancestors[i].add(n);
    for (const next of needs[n]) visit(i, next);
  }
  needs.forEach((parents, i) => parents.forEach(n => visit(i, n)));
  let reduced = false;
  needs.forEach((parents, i) => {
    graph.setNode(String(i), { width, height });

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
  return { nodes, edges, ancestors, reduced, w: graph.graph().width!, h: graph.graph().height! };
}

const green = "#147755", violet = palette.accent, gray = palette.secondary, amber = "#92540c";
export function nodeState(team: Team["status"] | undefined, member: Team["members"][number], task: Task | undefined, final: boolean) {
  if (member.removed) return { color: gray, label: "已移除" };
  if (!team) return { color: "#365ca4", label: member.write ? "可写" : "只读" };
  if (member.error || task?.error || (member.taskId && !task)) return { color: palette.danger, label: "需处理" };
  if (task?.stage === "done") return { color: green, label: "已完成" };
  if (member.submitted) return { color: green, label: final ? "待验收" : "已提交" };
  if (team === "cancelled") return { color: gray, label: "已取消" };
  if (task?.permission) return { color: amber, label: "等待授权" };
  if (task?.active) return { color: violet, label: "执行中" };
  if (member.waitingFor) return {color:amber,label:member.waitingFor};
  if (task?.stage === "running") return { color: amber, label: "等待继续" };
  return { color: gray, label: team === "paused" ? "已暂停" : "待执行" };
}

export function TeamGraph({ members, tasks, status, open, edit, toggle, compact = false }: {
  edit?(i:number):void;
  toggle?(i:number,n:number):void;
  compact?: boolean;
  members: Team["members"]; tasks?: Task[]; status?: Team["status"]; open?(task: Task): void;
}) {
  const [all, setAll] = useState(false);
  const [selected, select] = useState<number>();
  const [hover, setHover] = useState<number>();
  const [collapsed, collapse] = useState(false);
  useEffect(() => {
    if (selected === undefined || Platform.OS !== "web" || typeof window?.addEventListener !== "function") return;
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { select(undefined); setHover(undefined); } };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [selected]);
  const focus = hover ?? selected;
  const index = selected ?? members.findIndex(m => !m.removed);
  const detail = members[index];
  const refs = (items: number[]) => items.map(n => "T" + (n + 1)).join("、") || "无";
  const topology = JSON.stringify(members.map(m => [...new Set([...m.needs,...(m.requestedBy??[])])].filter(n=>!!members[n])));
  const width = compact ? 160 : 214;
  const data = useMemo(() => layout(JSON.parse(topology), all, width, compact), [topology, all, width, compact]);
  const linked = members.map(m => tasks?.find(t => t.id === m.taskId));
  const states = members.map((m, i) => nodeState(status, m, linked[i], i === members.length - 1));
  return <View style={s.frame}>
    <View style={s.header}>
      <Text style={s.heading}>任务依赖</Text>
      <Text style={s.hint}>{members.some(m=>m.requestedBy)?"实线表示前置依赖，虚线表示专家请求":"从左到右解锁，点击节点查看详情"}</Text>
      {open && <><Text style={{ color: green }}>● 已提交</Text><Text style={{ color: violet }}>● 执行中</Text>
        <Text style={{ color: gray }}>● 待执行</Text></>}
      <Pressable accessibilityRole="button" hitSlop={6} onPress={() => collapse(!collapsed)}>
        <Text style={s.toggle}>{collapsed ? "展开" : "收起"}</Text>
      </Pressable>
      {data.reduced && <Pressable accessibilityRole="button" hitSlop={6} onPress={() => setAll(!all)}>
        <Text style={s.toggle}>{all ? "精简连线" : "显示全部连线"}</Text>
      </Pressable>}
    </View>
    {!collapsed && <><View style={[s.canvas, { height: Math.min(436, data.h) + 1 }]}>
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
                const active = focus !== undefined && (from === focus || to === focus ||
                  data.ancestors[focus]?.has(to) || data.ancestors[from].has(focus));
                return <Path key={from + "-" + to} d={path} fill="none" stroke={states[from].color}
                  strokeDasharray={members[to].requestedBy?.includes(from)?"6 4":undefined}
                  strokeWidth={active ? 2.8 : 2} opacity={active ? 1 : focus !== undefined ? 0.2 : 0.68} />;
              })}
            </Svg>
            {data.nodes.map(({ x, y }, i) => {
              const m = members[i], task = linked[i], { color, label } = states[i];
              const title = m.title.trim() || "未命名";
              return <Pressable key={i} accessibilityRole="button" accessibilityLabel={"节点 " + (i + 1) + " · " + title}
                accessibilityHint={label} onHoverIn={() => setHover(i)} onHoverOut={() => setHover(undefined)}
                onFocus={() => setHover(i)} onBlur={() => setHover(undefined)}
                accessibilityState={{ selected: selected === i }}
                onPress={() => select(selected === i ? undefined : i)}
                style={[s.node, { width, left: x - width / 2, top: y - height / 2, borderColor: focus === i ? color : color + "42" }]}>
                <View style={[s.bar, { backgroundColor: color }]} />
                <View style={s.row}>
                  <Text style={s.id}>T{i + 1}</Text>
                  <Text style={[s.status, { color, backgroundColor: color + "15", borderColor: color + "40" }]}>{label}</Text>
                </View>
                <Text numberOfLines={2} style={s.title}>{title}</Text>
                <View style={[s.row, s.footer]}>
                  <View style={s.icon}><ProviderIcon id={m.providerId} label={m.providerId} size={12} /></View>
                  <Text style={s.provider} numberOfLines={1}>{m.role || m.providerId}</Text>
                  <Text style={s.model} numberOfLines={1}>{m.activity || m.progress || task?.selectedOptions?.model || m.model || "默认模型"}</Text>
                </View>
                {m.needs.length > 0 && <View style={[s.port, { left: -6, borderColor: color }]} />}
                {data.edges.some(e => e.from === i) && <View style={[s.port, { right: -6, borderColor: color }]} />}
              </Pressable>;
            })}
          </View>
        </ScrollView>
      </ScrollView>
    </View>
    {detail && (!compact || selected !== undefined) && <View style={{ borderTopWidth: 1, borderColor: palette.edge, padding: 15, gap: 7 }}>
      <View style={s.row}>
        <Text style={s.id}>T{index + 1}</Text>
        <Text style={[s.title, { flex: 1 }]}>{detail.title}</Text>
        <Text style={{ color: states[index].color }}>{states[index].label}</Text>
        {edit && index<members.length-1 && <Pressable accessibilityRole="button" onPress={()=>edit(index)}><Text style={s.toggle}>编辑此节点</Text></Pressable>}
        {!!open && linked[index] && <Pressable accessibilityRole="button" hitSlop={6} onPress={() => open(linked[index]!)}>
          <Text style={s.toggle}>打开节点会话</Text>
        </Pressable>}
      </View>
      {toggle && index>0 && index<members.length-1 && <View style={[s.row,{flexWrap:"wrap"}]}>
        <Text style={s.hint}>点击切换前置节点</Text>
        {members.slice(0,index).map((m,i)=><Pressable key={i} accessibilityRole="button" onPress={()=>toggle(index,i)}>
          <Text style={{color:detail.needs.includes(i)?palette.accent:palette.secondary,padding:6}}>{detail.needs.includes(i)?"✓ ":"＋ "}T{i+1} {m.title}</Text>
        </Pressable>)}
      </View>}
      {!!detail.requestedBy?.length && <Text style={s.hint}>请求来自 {refs(detail.requestedBy)} · 交付后自动回信</Text>}
      {!!detail.activity && <Text style={s.hint}>最近步骤 · {detail.activity}</Text>}
      {!!detail.progress && <Text style={s.hint}>进展 · {detail.progress}</Text>}
      <Text style={s.hint}>{detail.role || detail.title} · {detail.providerId} / {linked[index]?.selectedOptions?.model || detail.model || "默认模型"}
        {"    等待 " + refs(detail.needs.filter(n => !members[n].submitted))}
        {"    完成后解锁 " + refs(members.flatMap((m, n) => m.needs.includes(index) && !m.removed ? [n] : []))}</Text>
      <Text style={{ color: palette.secondary, fontSize: 13, lineHeight: 19 }} selectable>{detail.instruction}</Text>
    </View>}</>}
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
  node: { position: "absolute", height, borderRadius: 11, backgroundColor: palette.paper, borderWidth: 1,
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
