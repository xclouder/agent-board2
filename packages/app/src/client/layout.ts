import type { Rules } from "./slots";

export const accents = ["#4a49c7", "#087f73", "#2064c6", "#ab4b24", "#ae3768"];
export const themes = {
  classic: { label: "经典", rail: "#191c31", canvas: "#f5f6fa", paper: "#ffffff" },
  sea: { label: "海松", rail: "#103c3c", canvas: "#edf6f3", paper: "#fcfffd" },
  warm: { label: "暖砂", rail: "#41312e", canvas: "#f6f1eb", paper: "#fffdfa" },
};
export type Dock = "left" | "right" | "bottom";
export const docks: Dock[] = ["left", "right", "bottom"];
export type Layout = Rules & {
  version: 1;
  theme: keyof typeof themes;
  accent: string;
  font: number;
  spacing: number;
  sidebar: "left" | "right";
  railWidth: number;
  dockWidth: number;
  positions: Record<string, Dock>;
};

export const presets = { developer: "开发者", manager: "项目管理", issues: "缺陷排查", chat: "极简聊天" };
export function preset(id: keyof typeof presets = "developer"): Layout {
  const layout: Layout = {
    version: 1, accent: accents[0], theme: "classic", font: 14, spacing: 12,
    sidebar: "left", railWidth: 226, dockWidth: 300,
    positions: {}, order: {}, hidden: [], shown: [], picks: {},
  };
  if (id === "manager") {
    layout.theme = "sea"; layout.accent = accents[1]; layout.spacing = 8;
    layout.picks["board.card"] = "compact";
    layout.shown.push("layout.bottom/summary");
  }
  if (id === "issues") {
    layout.theme = "warm"; layout.accent = accents[3]; layout.dockWidth = 340;
    layout.shown.push("layout.bottom/summary");
    layout.order["sidebar.items"] = ["panel.tapd/bugs", "home", "usage"];
    layout.positions["workspace.panels"] = "right";
  }
  if (id === "chat") {
    layout.railWidth = 188;
    layout.hidden.push("sidebar.items/usage", "sidebar.footer/ask", "workspace.statusBar/workspace");
    layout.shown.push("message.wrap/bubble");
    layout.picks["composer.input"] = "outline";
  }
  return layout;
}

const safe = (key: unknown): key is string => typeof key === "string" && /^[a-zA-Z][\w./:-]{0,300}$/.test(key)
  && !Object.hasOwn(Object.prototype, key) && key !== "prototype";
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("布局格式不正确，请使用本应用导出的 v1 布局");
}
function ids(value: unknown): string[] {
  check(Array.isArray(value) && value.length <= 512 && value.every(safe));
  return [...new Set<string>(value)];
}
function table<T>(value: unknown, parse: (x: unknown) => T): Record<string, T> {
  check(value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length <= 512);
  return Object.fromEntries(Object.entries(value).map(([key, val]) => {
    check(safe(key));
    return [key, parse(val)];
  }));
}

// Import only presentation values. Plugin code, paths, commands and credentials
// cannot be installed through a shared layout.
export function parseLayout(raw: string): Layout {
  check(raw.length <= 65536);
  let data;
  try { data = JSON.parse(raw); } catch { throw Error("无法解析布局 JSON"); }
  check(data?.version === 1 && typeof data.theme === "string" && Object.hasOwn(themes, data.theme));
  check(typeof data.accent === "string" && /^#[a-fA-F0-9]{6}$/.test(data.accent));
  check(data.sidebar === "left" || data.sidebar === "right");
  const number = (x: number, min: number, max: number) => { check(Number.isInteger(x) && x >= min && x <= max); return x; };
  return {
    version: 1, theme: data.theme, accent: data.accent, sidebar: data.sidebar,
    font: number(data.font, 12, 20), spacing: number(data.spacing, 6, 20),
    railWidth: number(data.railWidth, 176, 320), dockWidth: number(data.dockWidth, 240, 460),
    order: table(data.order, ids), hidden: ids(data.hidden), shown: ids(data.shown),
    picks: table(data.picks, x => { check(safe(x)); return x; }),
    positions: table(data.positions, x => { check(docks.includes(x as Dock)); return x as Dock; }),
  };
}
export function move(ids: string[], from: string, to: string) {
  const next = [...ids];
  const a = ids.indexOf(from), b = ids.indexOf(to);
  if (a >= 0 && b >= 0) next.splice(b, 0, ...next.splice(a, 1));
  return next;
}
export function layoutKey(workspace: string, project?: string) {
  return "agentboard2:layout:v1:" + JSON.stringify([workspace, project ?? null]);
}
