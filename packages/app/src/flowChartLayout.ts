import dagre from "@dagrejs/dagre";
import type { AgentSurface } from "@agentboard2/protocol";

export type Flow = Extract<AgentSurface["components"][number], { component: "FlowChart" }>;
type Point = { x: number; y: number };

// Reserve space before routing edges, including for mixed CJK and Latin labels.
function caption(text: string, limit: number) {
  const lines: string[] = [];
  let line = "", width = 0, longest = 0;
  for (const char of text.replace(/\s+/gu, " ")) {
    const size = /[MW@%]/.test(char) ? 14 : /[A-Z]/.test(char) ? 10 : /[ -~]/.test(char) ? 8 : 14;
    if (width + size > limit) {
      lines.push(line.trim());
      width = 0;
      line = "";
    }
    line += char;
    width += size;
    longest = Math.max(longest, width);
  }
  if (line) lines.push(line.trim());
  return { lines, width: longest, height: lines.length * 18 };
}

// Dagre clips edges to a rectangle. Extend them to the actual diamond or rounded outline.
function boundary(node: Point & { width: number; height: number; radius: number; kind?: string }, point: Point) {
  const dx = point.x - node.x, dy = point.y - node.y;
  const w = node.width / 2, h = node.height / 2;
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

export function layoutFlowChart({ nodes, edges, direction = "TB" }: Flow) {
  const graph = new dagre.graphlib.Graph({ multigraph: true }).setGraph({
    rankdir: direction, nodesep: 32, ranksep: 40, edgesep: 26, marginx: 16, marginy: 16,
  });
  // Keep arbitrary user IDs out of graphlib's internal key space.
  const ids = new Map(nodes.map((node, i) => [node.id, "n" + i]));
  const boxes = nodes.map(node => {
    const diamond = node.kind === "decision";
    const terminal = node.kind === "start" || node.kind === "end";
    const text = caption(node.label, diamond ? 112 : 154);
    const width = diamond ? Math.max(136, text.width * 2 + 28) : Math.max(100, text.width + 34);
    const height = diamond ? text.height * 2 + 42 : text.height + 26;
    graph.setNode(ids.get(node.id)!, { width, height });
    return { ...node, lines: text.lines, width, height, radius: terminal ? height / 2 : 9 };
  });
  const captions = edges.map((edge, i) => {
    const text = caption(edge.label ?? "", 98);
    const width = edge.label ? text.width + 12 : 0, height = edge.label ? text.height + 4 : 0;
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
    const points = route.points;
    points[0] = boundary(byId.get(edge.from)!, points[0]);
    const last = points.length - 1;
    const tip = points[last] = boundary(byId.get(edge.to)!, points[last]);
    const before = points[last - 1];
    const angle = Math.atan2(tip.y - before.y, tip.x - before.x) * 180 / Math.PI;
    return { ...edge, ...captions[i], x: route.x as number, y: route.y as number, tip, angle,
      path: "M" + points.map(p => p.x + " " + p.y).join(" L") };
  });
  return { nodes: placed, edges: links, width: graph.graph().width!, height: graph.graph().height! };
}
