import { useState, type ReactNode } from "react";
import { Platform, Pressable, Switch, Text, View, useWindowDimensions } from "react-native";
import * as Clipboard from "expo-clipboard";
import { Button, ErrorText, Field, palette } from "../ui";
import { ComposerIcon } from "../ComposerIcons";
import { useCatalog } from "./Slot";
import { useLayout } from "./LayoutContext";
import { accents, docks, move, parseLayout, preset, presets, themes, type Layout } from "./layout";
import type { CatalogItem } from "./slots";

const ink = { color: palette.ink, fontSize: 14, fontWeight: "600" } as const;
const hint = { color: palette.muted, fontSize: 13, lineHeight: 19 } as const;
const row = { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 } as const;
const section = { borderWidth: 1, borderColor: palette.edge, backgroundColor: palette.paper, borderRadius: 14, padding: 16, gap: 12 } as const;
const positions = { left: "左侧", right: "右侧", bottom: "底部" };

function Choice({ label, active, onPress, accent = palette.accent }: {
  label: string; active: boolean; onPress(): void; accent?: string;
}) {
  return <Pressable accessibilityRole="button" accessibilityState={{ selected: active }} onPress={onPress}
    style={({ pressed }) => ({ paddingHorizontal: 12, paddingVertical: 8, borderWidth: 1, borderRadius: 9,
      borderColor: active ? accent : palette.edge, backgroundColor: active ? accent + "12" : palette.paper, opacity: pressed ? 0.7 : 1 })}>
    <Text style={{ fontSize: 13, color: active ? accent : palette.secondary, fontWeight: active ? "700" : "500" }}>{label}</Text>
  </Pressable>;
}

function Step({ label, value, min, max, step, change }: {
  label: string; value: number; min: number; max: number; step: number; change(value: number): void;
}) {
  return <View style={[row, { justifyContent: "space-between" }]}>
    <Text style={hint}>{label}</Text>
    <View style={row}>
      <Button label={"减小" + label} disabled={value <= min} onPress={() => change(Math.max(min, value - step))}>−</Button>
      <Text style={[ink, { minWidth: 32, textAlign: "center" }]}>{value}</Text>
      <Button label={"增大" + label} disabled={value >= max} onPress={() => change(Math.min(max, value + step))}>＋</Button>
    </View>
  </View>;
}

function Preview({ value, items }: { value: Layout; items?: CatalogItem }) {
  const theme = themes[value.theme];
  const labels = items ? sorted(items, value).filter(e => visible(items.name, e, value)) : [];
  const details = value.positions["workspace.panels"] ?? "right";
  return <View accessibilityLabel="布局预览" style={{ height: 182, backgroundColor: theme.canvas, overflow: "hidden",
    borderWidth: 1, borderColor: palette.edge, borderRadius: 12, flexDirection: value.sidebar === "left" ? "row" : "row-reverse" }}>
    <View style={{ width: `${Math.round(value.railWidth / 10)}%`, backgroundColor: theme.rail, padding: 9, gap: 6 }}>
      <Text numberOfLines={1} style={{ fontSize: 11, fontWeight: "700", color: palette.onDark, marginBottom: 4 }}>AgentBoard2</Text>
      {labels.slice(0, 4).map((item, index) => <Text key={item.id} numberOfLines={1}
        style={{ color: palette.onDark, backgroundColor: index ? "transparent" : value.accent, padding: 4, borderRadius: 4, fontSize: 10 }}>
        {item.label ?? item.id}
      </Text>)}
    </View>
    <View style={{ flex: 1, flexDirection: details === "bottom" ? "column" : details === "left" ? "row-reverse" : "row", padding: 8, gap: 8 }}>
      <View style={{ flex: 1, justifyContent: "space-between", gap: value.spacing / 2 }}>
        <Text numberOfLines={1} style={[ink, { fontSize: value.font }]}>项目工作区</Text>
        <View style={{ backgroundColor: theme.paper, padding: 10, borderRadius: 8, gap: 8, flex: 1 }}>
          <View style={{ width: "72%", height: 6, backgroundColor: value.accent, borderRadius: 4 }} />
          {[95, 80, 54].map(size => <View key={size} style={{ width: `${size}%`, height: 5, borderRadius: 4, backgroundColor: palette.edge }} />)}
        </View>
        <View style={{ height: 30, backgroundColor: theme.paper, borderRadius: 7, borderWidth: 1,
          borderColor: value.picks["composer.input"] === "outline" ? value.accent : palette.edge }} />
      </View>
      <View style={{ padding: 8, backgroundColor: theme.paper, borderRadius: 8, gap: 8,
        ...(details !== "bottom" && { width: `${Math.round(value.dockWidth / 12)}%` }) }}>
        <Text numberOfLines={1} style={{ fontSize: 11, color: value.accent }}>详情</Text>
        {details !== "bottom" && [1, 2, 3].map(i => <View key={i} style={{ height: 5, backgroundColor: palette.edge }} />)}
      </View>
    </View>
  </View>;
}

type Row = CatalogItem["entries"][number];
function visible(name: string, item: Row, value: Layout) {
  const id = name + "/" + item.id;
  return item.fixed || (!value.hidden.includes(id) && (!item.hidden || value.shown.includes(id)));
}
function sorted(region: CatalogItem, value: Layout) {
  const order = value.order[region.name] ?? [];
  const rank = (key: string) => order.includes(key) ? order.indexOf(key) : order.length;
  return [...region.entries].sort((a, b) => rank(a.id) - rank(b.id) || (a.order ?? 0) - (b.order ?? 0));
}

function Drag({ name, id, drop, children }: { name: string; id: string; drop(from: string): void; children: ReactNode }) {
  if (Platform.OS !== "web") return children;
  return <div draggable data-layout-entry={id} style={{ cursor: "grab" }}
    onDragStart={event => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", name + ":" + id); }}
    onDragOver={event => { event.preventDefault(); event.currentTarget.style.boxShadow = "0 -2px " + palette.accent; }}
    onDragLeave={event => { event.currentTarget.style.boxShadow = ""; }}
    onDrop={event => {
      event.preventDefault();
      event.currentTarget.style.boxShadow = "";
      const source = event.dataTransfer.getData("text/plain");
      if (source.startsWith(name + ":")) drop(source.slice(name.length + 1));
    }}>{children}</div>;
}

function Editor({ initial }: { initial: Layout }) {
  const layout = useLayout();
  const catalog = useCatalog();
  const [value, setValue] = useState(initial);
  const [local, setLocal] = useState(layout.local);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [transfer, setTransfer] = useState<string>();
  const [selected, select] = useState("sidebar.items");
  const { width } = useWindowDimensions();
  const regions = catalog.filter(r => r.entries.length && (r.kind === "list" || r.kind === "hoc" || r.kind === "chain" ||
    (r.kind === "single" && r.entries.length > 1)) && !r.name.startsWith("layout."));
  const region = regions.find(r => r.name === selected) ?? regions[0];
  function change(patch: Partial<Layout>) {
    setValue(previous => ({ ...previous, ...patch })); setNotice(""); setError("");
  }
  async function save() {
    setBusy(true);
    try { await layout.save(value, local); setError(""); setNotice(local ? "已保存当前项目布局" : "已保存默认布局"); }
    catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  function toggle(item: Row) {
    const id = region.name + "/" + item.id;
    const shown = value.shown.filter(key => key !== id), hidden = value.hidden.filter(key => key !== id);
    if (visible(region.name, item, value)) hidden.push(id);
    else shown.push(id);
    change({ hidden, shown });
  }
  const summary = docks.find(d => value.shown.includes("layout." + d + "/summary"));
  const keys = region ? sorted(region, value).map(item => item.id) : [];
  function reorder(from: string, to: string) {
    change({ order: { ...value.order, [region.name]: move(keys, from, to) } });
  }
  const buttons = <View style={row}>
    <Button kind="primary" disabled={busy} onPress={() => void save()} style={{ backgroundColor: value.accent }}>保存布局</Button>
    <Button onPress={() => { change(layout.config); setLocal(layout.local); }}>撤销更改</Button>
    <Button kind="ghost" onPress={() => change(preset())}>恢复默认布局</Button>
    {!!notice && <Text accessibilityRole="alert" style={{ color: "#087f73" }}>{notice}</Text>}
  </View>;
  return <View style={{ gap: 14, maxWidth: 1040 }}>
    <View style={section}>
      <View style={[row, { justifyContent: "space-between" }]}>
        <Text style={ink}>工作台预设</Text>
        <Text style={hint}>{local ? layout.project : "当前账号默认布局"}</Text>
      </View>
      <View style={row}>{(Object.keys(presets) as Array<keyof typeof presets>).map(id =>
        <Choice key={id} label={presets[id]} active={JSON.stringify(value) === JSON.stringify(preset(id))}
          onPress={() => change(preset(id))} />)}</View>
      <View style={{ flexDirection: width > 1040 ? "row" : "column", gap: 16 }}>
        <View style={{ flex: width > 1040 ? 1 : undefined, minWidth: 0 }}><Preview value={value} items={catalog.find(r => r.name === "sidebar.items")} /></View>
        <View style={{ gap: 10, justifyContent: "center" }}>
          <Text style={hint}>导航栏位置</Text>
          <View style={row}>{(["left", "right"] as const).map(d => <Choice key={d} label={positions[d]} active={value.sidebar === d}
            onPress={() => change({ sidebar: d })} />)}</View>
          <Text style={hint}>会话详情面板</Text>
          <View style={row}>{docks.map(d => <Choice key={d} label={positions[d] + "详情"} active={(value.positions["workspace.panels"] ?? "right") === d}
            onPress={() => change({ positions: { ...value.positions, "workspace.panels": d } })} />)}</View>
        </View>
      </View>
      <View style={row}><Text style={hint}>任务概览</Text>
        {[undefined, ...docks].map(d => <Choice key={d ?? "off"} label={d ? positions[d] + "概览" : "不显示"} active={summary === d}
          onPress={() => change({ shown: [...value.shown.filter(key => !/^layout\.(left|bottom|right)\/summary$/.test(key)),
            ...(d ? ["layout." + d + "/summary"] : [])] })} />)}
      </View>
      {layout.project && <View style={row}><Switch accessibilityLabel="仅当前项目" value={local}
        onValueChange={next => {
          if (layout.local) change(next ? layout.config : layout.defaults);
          setLocal(next); setNotice("");
        }} />
        <Text style={hint}>仅对「{layout.project}」生效</Text></View>}
      {layout.local && !local && <Text style={hint}>已切换到默认布局。保存后将移除当前项目的覆盖设置。</Text>}
      {buttons}
      <ErrorText error={error || layout.error} />
    </View>
    <View style={section}>
      <Text style={ink}>界面入口与组件</Text>
      <Text style={hint}>选择一个区域。拖动条目或使用箭头排序，关闭开关可隐藏入口。</Text>
      <View style={row}>{regions.map(item =>
        <Choice key={item.name} label={item.label} active={region === item} onPress={() => select(item.name)} />)}</View>
      {region && (region.kind === "single" ? <View style={row}>
        {region.entries.map(item => <Choice key={item.id} label={item.label ?? item.id}
          active={(value.picks[region.name] ?? [...region.entries].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))[0].id) === item.id}
          onPress={() => change({ picks: { ...value.picks, [region.name]: item.id } })} />)}
      </View> : sorted(region, value).map((item, i) => {
        const title = item.label ?? item.id;
        return <Drag key={item.id} id={item.id} name={region.name} drop={from => reorder(from, item.id)}>
          <View style={[row, { paddingVertical: 8, borderTopWidth: 1, borderColor: palette.edge }]}>
            <Text style={hint}>⠿</Text><Text style={[ink, { flex: 1 }]}>{title}</Text>
            {keys.length > 1 && <>
              <Button kind="ghost" label={"上移" + title} disabled={!i} onPress={() => reorder(item.id, keys[i - 1])}>↑</Button>
              <Button kind="ghost" label={"下移" + title} disabled={i === keys.length - 1} onPress={() => reorder(item.id, keys[i + 1])}>↓</Button>
            </>}
            {item.fixed ? <Text style={hint}>固定</Text> : <Switch accessibilityLabel={"显示" + title}
              trackColor={{ true: value.accent }} value={visible(region.name, item, value)} onValueChange={() => toggle(item)} />}
          </View>
        </Drag>;
      }))}
    </View>
    <View style={section}>
      <Text style={ink}>外观与尺寸</Text>
      <View style={row}>{(Object.keys(themes) as Array<keyof typeof themes>).map(theme =>
        <Choice key={theme} label={themes[theme].label} active={value.theme === theme} onPress={() => change({ theme })} />)}</View>
      <View style={row}><Text style={hint}>强调色</Text>{accents.map((accent, i) =>
        <Pressable key={accent} accessibilityRole="button" accessibilityLabel={"强调色 " + ["紫", "绿", "蓝", "橙", "红"][i]}
          accessibilityState={{ selected: value.accent === accent }} onPress={() => change({ accent })}
          style={{ borderRadius: 16, width: 30, height: 30, backgroundColor: accent, alignItems: "center", justifyContent: "center" }}>
          {value.accent === accent && <ComposerIcon name="check" color="#fff" />}
        </Pressable>)}</View>
      <Step label="内容字号" min={12} max={20} step={1} value={value.font} change={font => change({ font })} />
      <Step label="卡片间距" min={6} max={20} step={2} value={value.spacing} change={spacing => change({ spacing })} />
      <Step label="导航栏宽度" min={176} max={320} step={12} value={value.railWidth} change={railWidth => change({ railWidth })} />
      <Step label="详情面板宽度" min={240} max={460} step={20} value={value.dockWidth} change={dockWidth => change({ dockWidth })} />
    </View>
    <View style={section}>
      <Text style={ink}>分享布局</Text>
      <View style={row}>
        <Button onPress={() => setTransfer(JSON.stringify(value, null, 2))}>导出布局</Button>
        <Button onPress={() => setTransfer("")}>导入布局</Button>
      </View>
      {transfer !== undefined && <>
        <Field label="布局 JSON" value={transfer} onChange={setTransfer} multiline inputStyle={{ height: 130 }} />
        <View style={row}>
          <Button onPress={() => {
            try { change(parseLayout(transfer)); setNotice("已导入预览，保存后生效"); }
            catch (e) { setError(String(e)); }
          }}>应用到预览</Button>
          <Button onPress={() => void Clipboard.setStringAsync(transfer).then(() => setNotice("已复制布局")).catch(() => setError("复制失败，请手动选择文本"))}>复制布局</Button>
          <Button kind="ghost" onPress={() => setTransfer(undefined)}>收起</Button>
        </View>
        <ErrorText error={error} />
      </>}
    </View>
    <View style={row}>
      <Button kind="primary" disabled={busy} onPress={() => void save()}>应用并保存</Button>
      <Text style={hint}>{notice || (local ? "仅对当前项目生效" : "保存至默认布局")}</Text>
    </View>
  </View>;
}

export function LayoutEditor() {
  const layout = useLayout();
  return layout.ready ? <Editor initial={layout.config} /> : <Text style={hint}>正在加载布局…</Text>;
}
