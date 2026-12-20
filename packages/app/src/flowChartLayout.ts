import dagre from "@dagrejs/dagre";
import type { AgentSurface } from "@agentboard2/protocol";

export type Flow = Extract<AgentSurface["components"][number], { component: "FlowChart" }>;
export type StateDiagram = Extract<AgentSurface["components"][number], { component: "StateDiagram" }>;
type Point = { x: number; y: number };
type Cubic = { p0: Point; cp1: Point; cp2: Point; p1: Point };

const round = (n: number) => Math.round(n * 100) / 100;
const charWidth = (char: string) => (/[MW@%]/u.test(char) ? 13.5 : /[A-Z]/u.test(char) ? 9.5 : /[ -~]/u.test(char) ? 7.6 : 13.5);

function measureText(text: string) {
  let width = 0;
  for (const char of text) width += charWidth(char);
  return width;
}

function wrapTokens(tokens: string[], limit: number) {
  const lines: string[] = [];
  let line = "";
  let width = 0;
  let longest = 0;
  const flush = () => {
    const trimmed = line.trim();
    if (!trimmed) return;
    lines.push(trimmed);
    longest = Math.max(longest, measureText(trimmed));
    line = "";
    width = 0;
  };
  for (const token of tokens) {
    const tokenWidth = measureText(token);
    if (!line && token === " ") continue;
    if (width > 0 && width + tokenWidth > limit) {
      flush();
      if (token === " ") continue;
    }
    if (tokenWidth > limit) {
      for (const char of token) {
        const cw = charWidth(char);
        if (width > 0 && width + cw > limit) flush();
        line += char;
        width += cw;
      }
      continue;
    }
    line += token;
    width += tokenWidth;
  }
  flush();
  return { lines, width: longest };
}

// Reserve balanced multi-line space before routing edges, including mixed CJK and Latin labels.
function caption(text: string, limit: number, lineHeight = 18) {
  const clean = text.trim().replace(/\s+/gu, " ");
  if (!clean) return { lines: [] as string[], width: 0, height: 0 };
  const tokens = clean.match(/\s|[!-~]+|[^\s!-~]/gu) ?? [];
  const total = measureText(clean);
  if (total <= limit) return { lines: [clean], width: total, height: lineHeight };
  const greedy = wrapTokens(tokens, limit);
  let best = greedy;
  if (greedy.lines.length === 2) {
    let bestDiff = Infinity;
    for (let i = 1; i < tokens.length; i++) {
      const left = tokens.slice(0, i).join("").trim();
      const right = tokens.slice(i).join("").trim();
      if (!left || !right) continue;
      const lw = measureText(left), rw = measureText(right);
      if (lw > limit || rw > limit) continue;
      const diff = Math.abs(lw - rw) + (lw > rw ? 0.5 : 0);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = { lines: [left, right], width: Math.max(lw, rw) };
      }
    }
  } else if (greedy.lines.length > 2) {
    const balancedLimit = Math.min(limit, Math.ceil(total / greedy.lines.length) + 8);
    const balanced = wrapTokens(tokens, balancedLimit);
    if (balanced.lines.length <= greedy.lines.length) best = balanced;
  }
  return { lines: best.lines, width: best.width, height: best.lines.length * lineHeight };
}

// Dagre clips edges to a rectangle. Extend them to the actual diamond or rounded outline.
function boundary(node: Point & { width: number; height: number; radius: number; kind?: string }, point: Point) {
  const dx = point.x - node.x, dy = point.y - node.y;
  const w = node.width / 2, h = node.height / 2;
  if (Math.hypot(dx, dy) < 1e-6) return point;
  if (node.kind === "decision") {
    const factor = 1 / (Math.abs(dx) / w + Math.abs(dy) / h);
    return { x: node.x + dx * factor, y: node.y + dy * factor };
  }
  const r = node.radius;
  if (Math.abs(dx) <= w - r || Math.abs(dy) <= h - r) return point;
  const a = dx * dx + dy * dy;
  const b = Math.abs(dx) * (w - r) + Math.abs(dy) * (h - r);
  const c = (w - r) ** 2 + (h - r) ** 2 - r * r;
  const factor = (b + Math.sqrt(Math.max(0, b * b - a * c))) / a;
  return { x: node.x + dx * factor, y: node.y + dy * factor };
}

function dedupePoints(points: Point[]): Point[] {
  if (points.length <= 2) return points;
  const out: Point[] = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const prev = out[out.length - 1];
    if (Math.hypot(points[i].x - prev.x, points[i].y - prev.y) >= 2) out.push(points[i]);
  }
  const last = points[points.length - 1];
  const prev = out[out.length - 1];
  if (out.length > 1 && Math.hypot(last.x - prev.x, last.y - prev.y) < 2) out[out.length - 1] = last;
  else out.push(last);
  return out;
}

function clampHandle(anchor: Point, handle: Point, maxLength: number): Point {
  const dx = handle.x - anchor.x;
  const dy = handle.y - anchor.y;
  const len = Math.hypot(dx, dy);
  if (len <= maxLength || len < 1e-6) return handle;
  const scale = maxLength / len;
  return { x: anchor.x + dx * scale, y: anchor.y + dy * scale };
}

function faceNormal(node: Point & { width: number; height: number; kind?: string }, point: Point): Point | undefined {
  if (node.kind === "decision") return undefined;
  const hw = node.width / 2, hh = node.height / 2;
  const dx = point.x - node.x, dy = point.y - node.y;
  if (Math.abs(Math.abs(dy) - hh) <= 2.5 && Math.abs(dx) <= hw - 4) return { x: 0, y: dy >= 0 ? 1 : -1 };
  if (Math.abs(Math.abs(dx) - hw) <= 2.5 && Math.abs(dy) <= hh - 4) return { x: dx >= 0 ? 1 : -1, y: 0 };
  return undefined;
}

// Convert Dagre's routing waypoints into smooth C1 cubic Bezier curves.
function buildCurveSegments(
  rawPoints: Point[],
  direction: "TB" | "LR",
  startNormal?: Point,
  endNormal?: Point,
): Cubic[] {
  const pts = dedupePoints(rawPoints);
  if (pts.length < 2) return [];
  if (pts.length === 2) {
    const [p0, p1] = pts;
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const axisAligned = direction === "TB" ? Math.abs(dx) < 2 : Math.abs(dy) < 2;
    if (axisAligned || Math.hypot(dx, dy) < 4) {
      return [{
        p0,
        cp1: { x: p0.x + dx / 3, y: p0.y + dy / 3 },
        cp2: { x: p0.x + (dx * 2) / 3, y: p0.y + (dy * 2) / 3 },
        p1,
      }];
    }
    const vertical = direction === "TB" ? Math.abs(dy) >= Math.abs(dx) * 0.3 : Math.abs(dy) > Math.abs(dx) / 0.3;
    const cp1 = vertical ? { x: p0.x, y: p0.y + dy * 0.5 } : { x: p0.x + dx * 0.5, y: p0.y };
    const cp2 = vertical ? { x: p1.x, y: p1.y - dy * 0.5 } : { x: p1.x - dx * 0.5, y: p1.y };
    return [{ p0, cp1, cp2, p1 }];
  }

  // Centripetal Catmull-Rom (alpha = 0.5) avoids cusps/overshoot while passing cleanly through waypoints.
  const segments: Cubic[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p0 = i > 0 ? pts[i - 1] : { x: 2 * p1.x - p2.x, y: 2 * p1.y - p2.y };
    const p3 = i + 2 < pts.length ? pts[i + 2] : { x: 2 * p2.x - p1.x, y: 2 * p2.y - p1.y };
    const segLen = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    if (segLen < 1e-6) continue;
    const d1 = Math.max(1e-3, Math.hypot(p1.x - p0.x, p1.y - p0.y)) ** 0.5;
    const d2 = Math.max(1e-3, segLen) ** 0.5;
    const d3 = Math.max(1e-3, Math.hypot(p3.x - p2.x, p3.y - p2.y)) ** 0.5;
    const a = d1 * d1, b = d2 * d2, c = d3 * d3;
    const denom1 = 3 * d1 * (d1 + d2);
    const denom2 = 3 * d3 * (d3 + d2);
    const rawCp1 = {
      x: (a * p2.x - b * p0.x + (2 * a + 3 * d1 * d2 + b) * p1.x) / denom1,
      y: (a * p2.y - b * p0.y + (2 * a + 3 * d1 * d2 + b) * p1.y) / denom1,
    };
    const rawCp2 = {
      x: (c * p1.x - b * p3.x + (2 * c + 3 * d3 * d2 + b) * p2.x) / denom2,
      y: (c * p1.y - b * p3.y + (2 * c + 3 * d3 * d2 + b) * p2.y) / denom2,
    };
    const maxHandle = segLen * 0.45;
    let cp1 = clampHandle(p1, rawCp1, maxHandle);
    let cp2 = clampHandle(p2, rawCp2, maxHandle);
    if (i === 0 && startNormal) {
      const dot = (p2.x - p1.x) * startNormal.x + (p2.y - p1.y) * startNormal.y;
      if (dot > 6) {
        const len = Math.min(maxHandle, Math.max(14, dot * 0.48));
        cp1 = { x: p1.x + startNormal.x * len, y: p1.y + startNormal.y * len };
      }
    }
    if (i === pts.length - 2 && endNormal) {
      const dot = (p1.x - p2.x) * endNormal.x + (p1.y - p2.y) * endNormal.y;
      if (dot > 6) {
        const len = Math.min(maxHandle, Math.max(14, dot * 0.48));
        cp2 = { x: p2.x + endNormal.x * len, y: p2.y + endNormal.y * len };
      }
    }
    segments.push({ p0: p1, cp1, cp2, p1: p2 });
  }
  return segments;
}

// Trim the tail of the final Bezier segment via De Casteljau so the stroke meets the arrowhead cleanly.
function trimCubicEnd(seg: Cubic, trimPx: number): Cubic {
  const segLen = Math.hypot(seg.p1.x - seg.p0.x, seg.p1.y - seg.p0.y);
  if (segLen <= trimPx * 1.6) return seg;
  const t = Math.max(0.55, 1 - trimPx / segLen);
  const lerp = (a: Point, b: Point): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const q0 = lerp(seg.p0, seg.cp1);
  const q1 = lerp(seg.cp1, seg.cp2);
  const q2 = lerp(seg.cp2, seg.p1);
  const r0 = lerp(q0, q1);
  const r1 = lerp(q1, q2);
  const s0 = lerp(r0, r1);
  return { p0: seg.p0, cp1: q0, cp2: r0, p1: s0 };
}

function endTangentAngle(seg: Cubic): number {
  for (const ref of [seg.cp2, seg.cp1, seg.p0]) {
    const dx = seg.p1.x - ref.x;
    const dy = seg.p1.y - ref.y;
    if (Math.hypot(dx, dy) > 1e-4) return (Math.atan2(dy, dx) * 180) / Math.PI;
  }
  return 0;
}

function formatCurvePath(segments: Cubic[]): string {
  if (!segments.length) return "";
  const trimmed = segments.slice(0, -1);
  trimmed.push(trimCubicEnd(segments[segments.length - 1], 5.5));
  const start = trimmed[0].p0;
  return `M ${round(start.x)} ${round(start.y)}` + trimmed.map(({ cp1, cp2, p1 }) =>
    ` C ${round(cp1.x)} ${round(cp1.y)} ${round(cp2.x)} ${round(cp2.y)} ${round(p1.x)} ${round(p1.y)}`,
  ).join("");
}

export function roundedDiamondPath(x: number, y: number, w: number, h: number, cornerRadius = 8): string {
  const hw = w / 2, hh = h / 2;
  const edge = Math.hypot(hw, hh);
  const d = Math.min(cornerRadius, edge * 0.24);
  const dx = (hw / edge) * d;
  const dy = (hh / edge) * d;
  const top = { x, y: y - hh };
  const right = { x: x + hw, y };
  const bottom = { x, y: y + hh };
  const left = { x: x - hw, y };
  return [
    `M ${round(top.x + dx)} ${round(top.y + dy)}`,
    `L ${round(right.x - dx)} ${round(right.y - dy)}`,
    `Q ${round(right.x)} ${round(right.y)} ${round(right.x - dx)} ${round(right.y + dy)}`,
    `L ${round(bottom.x + dx)} ${round(bottom.y - dy)}`,
    `Q ${round(bottom.x)} ${round(bottom.y)} ${round(bottom.x - dx)} ${round(bottom.y - dy)}`,
    `L ${round(left.x + dx)} ${round(left.y + dy)}`,
    `Q ${round(left.x)} ${round(left.y)} ${round(left.x + dx)} ${round(left.y - dy)}`,
    `L ${round(top.x - dx)} ${round(top.y + dy)}`,
    `Q ${round(top.x)} ${round(top.y)} ${round(top.x + dx)} ${round(top.y + dy)}`,
    "Z",
  ].join(" ");
}

export function flowSelection(edges: Flow["edges"], selected: string | undefined, trace: boolean) {
  const nodes = new Set<string>();
  const links = new Set<number>();
  if (selected) {
    nodes.add(selected);
    // Walk each direction separately so a shared entry or exit doesn't pull in sibling branches.
    for (const forward of [true, false]) {
      const visited = new Set([selected]);
      for (const id of visited) {
        edges.forEach(({ from, to }, index) => {
          if ((forward ? from : to) !== id) return;
          links.add(index);
          const next = forward ? to : from;
          nodes.add(next);
          if (trace) visited.add(next);
        });
      }
    }
  }
  return { nodes, links };
}

export function layoutFlowChart(diagram: Flow | StateDiagram) {
  const { direction = "TB" } = diagram;
  const state = diagram.component === "StateDiagram";
  const nodes: Flow["nodes"] = state ? diagram.states : diagram.nodes;
  const edges = state ? diagram.transitions : diagram.edges;
  const verticalFlow = !state && direction === "TB";
  const graph = new dagre.graphlib.Graph({ multigraph: true }).setGraph({
    rankdir: direction, nodesep: 42, ranksep: verticalFlow ? 32 : 52, edgesep: 34, marginx: 24, marginy: verticalFlow ? 16 : 24,
  });
  // Keep arbitrary user IDs out of graphlib's internal key space.
  const ids = new Map(nodes.map((node, i) => [node.id, "n" + i]));
  const boxes = nodes.map((node, i) => {
    const running = state && node.id === diagram.currentState;
    const status = state ? [node.id === diagram.initialState && "● 初始", running && "当前",
      diagram.states[i].final && "◉ 终态"].filter(Boolean).join(" · ") : "";
    const diamond = node.kind === "decision";
    const terminal = node.kind === "start" || node.kind === "end";
    const text = caption(node.label, diamond ? 116 : 160);
    const width = diamond ? Math.max(144, text.width * 1.9 + 36) : Math.max(108, text.width + 38, measureText(status) + 32);
    const height = diamond ? Math.max(76, text.height * 1.95 + 34) : Math.max(44, text.height + 26) + (status ? 20 : 0);
    graph.setNode(ids.get(node.id)!, { width, height });
    return { ...node, status, running, lines: text.lines, width, height, radius: terminal ? height / 2 : 12 };
  });
  const captions = edges.map((edge, i) => {
    const text = caption(edge.label ?? "", 104, 16);
    const width = edge.label ? text.width + 18 : 0;
    const height = edge.label ? text.height + 8 : 0;
    graph.setEdge(ids.get(edge.from)!, ids.get(edge.to)!, { width, height, labelpos: "c" }, "e" + i);
    return { width, height, lines: text.lines };
  });
  dagre.layout(graph);
  const placed = boxes.map(node => {
    const { x, y } = graph.node(ids.get(node.id)!);
    return { ...node, x, y };
  });
  const byId = new Map(placed.map(node => [node.id, node]));
  const links = edges.map((edge, i) => {
    const route = graph.edge(ids.get(edge.from)!, ids.get(edge.to)!, "e" + i);
    const points = route.points.map((point: Point) => ({ x: point.x, y: point.y }));
    const sourceNode = byId.get(edge.from)!;
    const targetNode = byId.get(edge.to)!;
    points[0] = boundary(sourceNode, points[0]);
    const last = points.length - 1;
    const tip = points[last] = boundary(targetNode, points[last]);
    const segments = buildCurveSegments(points, direction, faceNormal(sourceNode, points[0]), faceNormal(targetNode, tip));
    const angle = segments.length
      ? endTangentAngle(segments[segments.length - 1])
      : Math.atan2(tip.y - points[last - 1].y, tip.x - points[last - 1].x) * 180 / Math.PI;
    const path = segments.length
      ? formatCurvePath(segments)
      : "M" + points.map(p => `${round(p.x)} ${round(p.y)}`).join(" L");
    return { ...edge, ...captions[i], x: route.x as number, y: route.y as number, tip, angle, path };
  });
  return { state, nodes: placed, edges: links, width: graph.graph().width!, height: graph.graph().height! };
}
