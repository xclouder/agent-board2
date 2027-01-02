import { useRef, useState, type ReactNode } from "react";
import { View, Text, Pressable, ScrollView, StyleSheet, type GestureResponderEvent } from "react-native";
import Svg, { Path, Defs, Pattern, Rect, Circle } from "react-native-svg";
import {
  edgeLabel,
  type TeamCanvas,
  type CanvasRun,
  type TeamMember,
  type Role,
  type Handoff,
} from "@agentboard2/protocol";
import { palette as p, Button } from "./ui";
const green = "#168363",
  orange = "#b05c08";
type Point = { x: number; y: number };
export type PickItem = { node: number } | { edge: number };
type Edit = {
  roles: Role[];
  add(r: Role, pos?: Point): void;
  move(index: number, pos: Point): void;
  link(from: number, to: number): void;
  tidy(): void;
};
type Props = {
  canvas: TeamCanvas;
  members: TeamMember[];
  selected?: PickItem;
  select(s?: PickItem): void;
  edit?: Edit;
  flow?: CanvasRun;
  sidebar: ReactNode;
  compact: boolean;
  inspect: ReactNode;
};
const w = 212,
  h = 128;
export function place(i: number) {
  return { x: 42 + (i % 3) * 410, y: 115 + Math.floor(i / 3) * 332 };
}
const clamp = (n: number) => Math.min(30000, Math.max(0, Math.round(n)));
function path(e: Handoff, a: Point, b: Point, offset: number) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  if (e.limit !== undefined && Math.abs(dx) > w) {
    const x = a.x + w * 0.25,
      y = a.y + h,
      X = b.x + w * 0.5,
      Y = b.y + h,
      sign = Math.sign(X - x),
      mid = Math.max(y, Y) + 80 + offset * 48;
    return {
      d: `M${x} ${y} V${mid - 16} q0 16 ${16 * sign} 16 H${X - 16 * sign} q${16 * sign} 0 ${16 * sign} -16 V${Y} m-5 8 l5 -8 5 8`,
      x: (x + X) / 2,
      y: mid,
    };
  }
  if (e.limit !== undefined && Math.abs(dy) > h) {
    const x = a.x + w,
      y = a.y + h / 2,
      X = b.x + w,
      Y = b.y + h / 2,
      sign = Math.sign(dy);
    const mid = Math.max(x, X) + 112 + offset * 48;
    return {
      d: `M${x} ${y} H${mid - 16} q16 0 16 ${sign * 16} V${Y - sign * 16} q0 ${sign * 16} -16 ${sign * 16} H${X} m8 -5 l-8 5 8 5`,
      x: mid,
      y: (y + Y) / 2,
    };
  }
  if (Math.abs(dx) < w + 70 && Math.abs(dy) > h) {
    const s = Math.sign(dy),
      x = a.x + w * 0.7,
      y = a.y + (s > 0 ? h : 0),
      X = b.x + w * 0.7,
      Y = b.y + (s > 0 ? 0 : e.to === -1 ? 80 : h),
      mid = (y + Y) / 2;
    return {
      d: `M${x} ${y} C${x} ${mid} ${X} ${mid} ${X} ${Y} m-5 ${-s * 8} l5 ${s * 8} 5 ${-s * 8}`,
      x: (x + X) / 2,
      y: mid,
    };
  }
  const s = dx < 0 ? -1 : 1,
    x = a.x + (s > 0 ? w : 0),
    y = a.y + h / 2,
    X = b.x + (s > 0 ? 0 : w),
    Y = b.y + (e.to < 0 ? 40 : h / 2),
    mid = (x + X) / 2;
  return {
    d: `M${x} ${y} C${mid} ${y} ${mid} ${Y} ${X} ${Y} m${-s * 8} -5 l${s * 8} 5 ${-s * 8} 5`,
    x: mid,
    y: (y + Y) / 2,
  };
}

export function CanvasGraph({ canvas: c, members, edit, selected, select, flow, sidebar, inspect, compact }: Props) {
  const host = useRef<View>(null);
  const [size, resize] = useState({ width: 660, height: 560 });
  const [view, setView] = useState<{ x: number; y: number; z: number }>();
  const [wire, connect] = useState<number>();
  const [cursor, point] = useState<Point>();
  const [connecting, toggle] = useState(false);
  const [ghost, drag] = useState<Role>();
  const [palette, show] = useState(false);
  const positions = [...c.positions, c.end];
  const pos = (i: number) => (i < 0 ? c.end : c.positions[i]);
  const links = c.edges.map((e, i) => {
    const route = path(e, pos(e.from), pos(e.to), c.edges.slice(0, i).filter((q) => q.limit !== undefined).length);
    return { e, ...route, color: e.limit !== undefined ? orange : e.to === -1 ? green : p.accent };
  });
  const width = Math.max(...positions.map((a) => a.x + w + 42), ...links.map((link) => link.x + 100)),
    height = Math.max(...positions.map((a) => a.y + h + 62), ...links.map((link) => link.y + 45));
  const z = Math.max(0.32, Math.min(1.1, size.width / width, size.height / height));
  const v = view ?? { x: (size.width - width * z) / 2, y: (size.height - height * z) / 2, z };
  const zoom = (factor: number) => {
    const next = Math.max(0.25, Math.min(2, v.z * factor)),
      k = next / v.z;
    setView({ x: v.x * k + (size.width * (1 - k)) / 2, y: v.y * k + (size.height * (1 - k)) / 2, z: next });
  };
  const origin = useRef({ x: 0, y: 0 });
  type Gesture = {
    kind: "pan" | "wire" | "node" | "role";
    index: number;
    role?: Role;
    start: Point;
    at: Point;
    view: typeof v;
  };
  const gesture = useRef<Gesture | undefined>(undefined);
  function choose(i: number) {
    if (edit && wire !== undefined) {
      if (i !== wire) edit.link(wire, i);
      connect(undefined);
      toggle(false);
    } else if (edit && connecting && i >= 0) connect(i);
    else select({ node: i });
  }
  function handle(event: GestureResponderEvent, release: boolean) {
    const g = gesture.current;
    if (!g) return;
    const dx = event.nativeEvent.pageX - g.start.x,
      dy = event.nativeEvent.pageY - g.start.y;
    const x = (event.nativeEvent.pageX - origin.current.x - g.view.x) / g.view.z,
      y = (event.nativeEvent.pageY - origin.current.y - g.view.y) / g.view.z;
    const moved = Math.abs(dx) + Math.abs(dy) > 5;
    if (release) {
      gesture.current = undefined;
      drag(undefined);
      point(undefined);
    }
    if (g.kind === "role" && g.role) {
      if (!release) {
        if (moved) {
          drag(g.role);
          point({ x, y });
        }
      } else if (
        !moved ||
        (x * v.z + v.x >= 0 && y * v.z + v.y >= 0 && x * v.z + v.x < size.width && y * v.z + v.y < size.height)
      ) {
        edit?.add(g.role, moved ? { x: clamp(x - w / 2), y: clamp(y - h / 2) } : undefined);
        show(false);
        if (!moved) setView(undefined);
      }
    } else if (g.kind === "wire") {
      if (!release) point({ x, y });
      else if (moved) {
        const hit = positions.findIndex(
          (a) => x >= a.x - 14 && x <= a.x + w + 14 && y >= a.y - 12 && y <= a.y + h + 12,
        );
        if (hit !== -1 && hit !== g.index) edit?.link(g.index, hit === members.length ? -1 : hit);
        connect(undefined);
        toggle(false);
      }
    } else if (g.kind === "pan") {
      if (moved) setView({ ...g.view, x: g.view.x + dx, y: g.view.y + dy });
      else if (release) {
        select(undefined);
        connect(undefined);
        toggle(false);
      }
    } else if (moved && edit) {
      setView(g.view);
      edit.move(g.index, { x: clamp(g.at.x + dx / g.view.z), y: clamp(g.at.y + dy / g.view.z) });
    } else if (release) choose(g.index);
  }
  function bind(kind: Gesture["kind"], index = -1, role?: Role) {
    return {
      onStartShouldSetResponder: () => true,
      onResponderTerminationRequest: () => false,
      onResponderGrant: (e: GestureResponderEvent) => {
        host.current?.measureInWindow((x, y) => {
          origin.current = { x, y };
        });
        gesture.current = {
          kind,
          index,
          role,
          start: { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY },
          at: pos(index),
          view: v,
        };
        if (kind === "wire") connect(index);
      },
      onResponderMove: (e: GestureResponderEvent) => handle(e, false),
      onResponderRelease: (e: GestureResponderEvent) => handle(e, true),
      onResponderTerminate: () => {
        gesture.current = undefined;
        drag(undefined);
        point(undefined);
        connect(undefined);
      },
    };
  }
  const left = (
    <ScrollView keyboardShouldPersistTaps="handled" style={s.rail} contentContainerStyle={s.inset}>
      {sidebar}
      {edit?.roles.map((r) => (
        <View
          key={r.id}
          accessibilityRole="button"
          accessibilityLabel={"添加角色 " + r.name}
          {...bind("role", -1, r)}
          style={[s.row, { paddingVertical: 10, cursor: "pointer" }]}
        >
          <Text style={s.icon}>{r.name.slice(0, 1).toUpperCase()}</Text>
          <View style={{ flex: 1 }}>
            <Text style={s.bold} numberOfLines={1}>
              {r.name}
            </Text>
            <Text style={s.small} numberOfLines={1}>
              {r.providerId} · {r.skills.length} Skills
            </Text>
          </View>
          <Text style={s.small}>⠿</Text>
        </View>
      ))}
    </ScrollView>
  );
  return (
    <View style={{ flex: 1, flexDirection: compact ? "column" : "row", minHeight: 0 }}>
      {!compact && left}
      <View
        ref={host}
        collapsable={false}
        onLayout={(e) => resize(e.nativeEvent.layout)}
        testID="team-canvas"
        style={s.board}
      >
        <View {...bind("pan")} style={StyleSheet.absoluteFill}>
          <Svg width="100%" height="100%" pointerEvents="none">
            <Defs>
              <Pattern id="grid" width="20" height="20" patternUnits="userSpaceOnUse">
                <Circle cx="10" cy="10" r="1" fill="#d5dbef" />
              </Pattern>
            </Defs>
            <Rect width="100%" height="100%" fill="url(#grid)" />
          </Svg>
        </View>
        <View
          pointerEvents="box-none"
          style={{
            position: "absolute",
            left: v.x,
            top: v.y,
            width,
            height,
            transformOrigin: "0px 0px",
            transform: [{ scale: v.z }],
          }}
        >
          <Svg width={width} height={height} pointerEvents="none" style={{ position: "absolute", overflow: "visible" }}>
            {links.map(({ d, e, color }, i) => (
              <Path
                key={i}
                d={d}
                stroke={color}
                strokeWidth={selected && "edge" in selected && selected.edge === i ? 4 : 2}
                strokeDasharray={e.limit !== undefined ? "7 5" : undefined}
                fill="none"
              />
            ))}
            {wire !== undefined && c.positions[wire] && cursor && (
              <Path
                d={`M${pos(wire).x + w} ${pos(wire).y + h / 2} L${cursor.x} ${cursor.y}`}
                stroke={p.accent}
                strokeWidth={2}
                fill="none"
              />
            )}
          </Svg>
          {positions.map(({ x, y }, k) => {
            const i = k === members.length ? -1 : k,
              m = members[i],
              end = !m;
            const active = (selected && "node" in selected && selected.node === i) || wire === i;
            const live = flow?.active === i;
            return (
              <View
                key={i}
                {...bind("node", i)}
                accessibilityRole="button"
                accessibilityLabel={end ? "交付结论" : "节点 " + (i + 1) + " · " + m.title}
                style={[
                  s.node,
                  {
                    left: x,
                    top: y,
                    height: end ? 84 : h,
                    borderColor: live || active ? p.accent : end ? "#a8dfcd" : "#cdd5eb",
                    borderWidth: live || active ? 2 : 1,
                  },
                ]}
              >
                <View style={s.row}>
                  <Text style={[s.icon, end && { backgroundColor: "#dcf5eb", color: green }]}>
                    {end ? "✓" : m.role?.slice(0, 1).toUpperCase() || i + 1}
                  </Text>
                  <View style={{ flex: 1 }}>
                    <Text style={s.bold} numberOfLines={1}>
                      {end ? "交付结论" : m.role}
                    </Text>
                    {!end && (
                      <Text style={s.small} numberOfLines={1}>
                        {m.title === m.role ? "角色 " + (i + 1) : m.title}
                      </Text>
                    )}
                  </View>
                  {!end && (
                    <Text style={{ fontSize: 12, color: live ? p.accent : green }}>
                      {live ? "当前" : flow?.history.some((row) => row.node === i) ? "✓" : i === c.start ? "起点" : ""}
                    </Text>
                  )}
                </View>
                <Text numberOfLines={end ? 1 : 2} style={s.small}>
                  {end ? c.conclusion : m.instruction || "点击填写职责"}
                </Text>
                {!end && (
                  <Text style={s.small} numberOfLines={1}>
                    {m.providerId}　·　{m.write ? "可写" : "只读"}
                  </Text>
                )}
                <View
                  pointerEvents="none"
                  style={[s.port, { position: "absolute", left: -7, top: end ? 32 : h / 2 - 7 }]}
                />
                {!end && edit && (
                  <View
                    accessibilityRole="button"
                    accessibilityLabel={"从 " + m.title + " 连线"}
                    {...bind("wire", i)}
                    style={s.socket}
                  >
                    <View style={s.port} />
                  </View>
                )}
              </View>
            );
          })}
          {links.map(({ e, x, y, color }, i) => (
            <Pressable
              key={i}
              accessibilityRole="button"
              accessibilityLabel={"交接 " + (i + 1) + " · " + edgeLabel(e)}
              onPress={() => {
                connect(undefined);
                select({ edge: i });
              }}
              style={[s.badge, { left: x - 86, top: y - 16 }]}
            >
              <Text
                numberOfLines={1}
                style={[
                  s.label,
                  {
                    color,
                    borderColor: color + "66",
                    backgroundColor: selected && "edge" in selected && selected.edge === i ? "#eeedff" : "white",
                  },
                ]}
              >
                {edgeLabel(e)}
                {e.limit !== undefined ? " · " + (flow ? (flow.counts[i] || 0) + "/" : "最多 ") + e.limit + " 次" : ""}
              </Text>
            </Pressable>
          ))}
          {ghost && cursor && (
            <Text pointerEvents="none" style={[s.label, { position: "absolute", left: cursor.x, top: cursor.y }]}>
              {ghost.name}
            </Text>
          )}
        </View>
        <View style={s.tools}>
          {compact && <Button onPress={() => show(!palette)}>{edit ? "角色库" : "记录"}</Button>}
          {edit && (
            <>
              <Button
                kind={connecting || wire !== undefined ? "primary" : "secondary"}
                onPress={() => {
                  toggle(!connecting && wire === undefined);
                  connect(undefined);
                }}
              >
                {connecting || wire !== undefined ? "取消连线" : "连线"}
              </Button>
              <Button
                onPress={() => {
                  edit.tidy();
                  setView(undefined);
                }}
              >
                整理布局
              </Button>
            </>
          )}
          <Button label="缩小" onPress={() => zoom(0.82)}>
            −
          </Button>
          <Button label="适应画布" onPress={() => setView(undefined)}>
            {Math.round(v.z * 100)}%
          </Button>
          <Button label="放大" onPress={() => zoom(1.22)}>
            ＋
          </Button>
        </View>
        {edit && (
          <Text pointerEvents="none" style={s.tip}>
            {wire !== undefined
              ? "选择交接目标"
              : connecting
                ? "选择起点角色"
                : !members.length
                  ? "从角色库拖入或点击角色，开始编排"
                  : "拖动画布平移 · 从右侧圆点连线 · 点击连线设置条件"}
          </Text>
        )}
        {compact && palette && (
          <View style={{ position: "absolute", left: 0, top: 58, bottom: 0, backgroundColor: "white" }}>{left}</View>
        )}
      </View>
      {inspect && (
        <ScrollView
          style={compact ? { maxHeight: "44%", backgroundColor: "white" } : s.right}
          contentContainerStyle={s.inset}
          keyboardShouldPersistTaps="handled"
        >
          {inspect}
        </ScrollView>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 9 },
  rail: { width: 208, flexGrow: 0, backgroundColor: "white" },
  right: { width: 292, flexGrow: 0, backgroundColor: "white" },
  inset: { padding: 16, gap: 13 },
  board: { flex: 1, overflow: "hidden", backgroundColor: "#f7f9ff", borderColor: p.edge, borderWidth: 1, minWidth: 0 },
  node: {
    position: "absolute",
    width: w,
    backgroundColor: "white",
    borderRadius: 14,
    padding: 13,
    justifyContent: "space-between",
    cursor: "pointer",
    boxShadow: "0px 3px 10px #232d5710",
  },
  icon: {
    backgroundColor: p.accentSoft,
    padding: 7,
    color: p.accent,
    fontWeight: "bold",
    textAlign: "center",
    minWidth: 32,
    borderRadius: 9,
  },
  small: { fontSize: 12, lineHeight: 17, color: p.secondary },
  bold: { fontSize: 14, color: p.ink, fontWeight: "700" },
  port: { height: 14, width: 14, borderRadius: 8, borderWidth: 2, borderColor: p.accent, backgroundColor: "white" },
  socket: {
    position: "absolute",
    right: -16,
    top: h / 2 - 16,
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
  },
  tools: { position: "absolute", top: 12, left: 12, right: 8, flexDirection: "row", flexWrap: "wrap", gap: 5 },
  badge: { position: "absolute", width: 172, alignItems: "center" },
  label: {
    borderWidth: 1,
    borderRadius: 18,
    fontWeight: "600",
    paddingVertical: 7,
    paddingHorizontal: 10,
    fontSize: 12,
    backgroundColor: "white",
  },
  tip: { position: "absolute", bottom: 12, left: 16, right: 16, fontSize: 12, color: p.secondary, textAlign: "center" },
});
