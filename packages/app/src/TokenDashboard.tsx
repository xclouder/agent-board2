import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { Task } from "@agentboard2/protocol";
import { PlanUsagePanel } from "./PlanUsagePanel";
import { shortTokens, tokenDetail, usageSummary } from "./tokenUsage";
import { Button, palette as p } from "./ui";
import type { useFleet } from "./useFleet";

function Choice({ title, active, select }: { title: string; active: boolean; select(): void }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ selected: active }} onPress={select}
    style={({ pressed }) => [s.choice, active && s.selected, pressed && { opacity: 0.7 }]}>
    <Text style={{ color: active ? p.paper : p.secondary, fontWeight: "600", fontSize: 12 }}>{title}</Text>
  </Pressable>;
}

function Trend({ data }: { data: ReturnType<typeof usageSummary>["trend"] }) {
  const [selected, setSelected] = useState<string>();
  const max = Math.max(...data.map(d => d.counts?.total ?? 0), 1);
  const focus = data.find(d => d.day === selected) ?? data.findLast(d => d.counts) ?? data.at(-1)!;
  return <View style={[s.panel, { gap: 10 }]}>
    <View style={s.line}>
      <Text style={[s.title, { flex: 1 }]}>近 {data.length} 天消耗</Text>
      <Text style={s.note}>{focus.day.slice(5)}　{focus.counts ? focus.counts.total.toLocaleString() + " Tokens" : "无上报"}</Text>
    </View>
    <View style={[s.line, { gap: 0 }]}>
      {data.map(({ day, counts }, i) => {
        const label = day.slice(5).replace("-", "/");
        const active = day === focus.day;
        return <Pressable key={day} accessibilityRole="button" accessibilityLabel={day + " " + (counts?.total ?? "无上报")}
          accessibilityState={{ selected: active }} onPress={() => setSelected(day)}
          style={{ flex: 1, alignItems: "center" }}>
          <View style={{ height: 84, width: "68%", maxWidth: 48, justifyContent: "flex-end" }}>
            <View style={{ height: Math.max(2, 84 * (counts?.total ?? 0) / max), borderTopLeftRadius: 4, borderTopRightRadius: 4,
              backgroundColor: counts?.total ? active ? p.accent : "#a6a8f4" : p.edge }} />
          </View>
          {data.length === 7 && <Text style={[s.note, { fontSize: 10, marginTop: 6 }, active && { color: p.accent }]}>{i === 6 ? "今天" : label}</Text>}
        </Pressable>;
      })}
    </View>
    {data.length === 30 && <View style={[s.line, { justifyContent: "space-between" }]}>
      <Text style={s.note}>{data[0].day.slice(5)}</Text><Text style={s.note}>今天</Text>
    </View>}
    <Text style={s.note}>{focus.counts ? tokenDetail(focus.counts) : "当天没有用量记录"}</Text>
  </View>;
}

export function TokenDashboard({ fleet, compact, open }: {
  fleet: ReturnType<typeof useFleet>; compact: boolean; open(machine: string, task: Task): void;
}) {
  const [period, setPeriod] = useState(0);
  const [provider, setProvider] = useState("");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(30);
  const [today, setToday] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setToday(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const { counts, reported, rows, trend, providers } = useMemo(() =>
    usageSummary(fleet.machines, period, provider, query, today), [fleet.machines, period, provider, query, today]);
  const metrics = [["Token 总量", counts?.total], ["输入", counts?.input], ["输出", counts?.output], ["缓存读取", counts?.cached]] as const;
  return <ScrollView testID="token-dashboard" keyboardShouldPersistTaps="handled" style={{ flex: 1 }}
    contentContainerStyle={{ padding: compact ? 14 : 24, paddingBottom: 56, gap: 18, width: "100%", maxWidth: 1340, alignSelf: "center" }}>
    <View style={s.line}>
      <Text accessibilityRole="header" style={{ fontSize: 23, fontWeight: "700", color: p.ink }}>Token 看板</Text>
      <View style={{ flex: 1 }} />
      {!!fleet.machines.some(m => m.status !== "online") && <Text style={s.note}>离线主机仅显示已有记录</Text>}
    </View>
    <PlanUsagePanel fleet={fleet} />
    <View style={[s.line, { flexWrap: "wrap" }]}>
      <Text style={[s.title, { marginRight: 8 }]}>Token 消耗</Text>
      {([[0, "全部"], [1, "今天"], [7, "近 7 天"], [30, "近 30 天"]] as const).map(([n, title]) =>
        <Choice key={n} title={title} active={period === n} select={() => { setPeriod(n); setProvider(""); setLimit(30); }} />)}
      <TextInput accessibilityLabel="搜索用量" value={query} onChangeText={v => { setQuery(v); setLimit(30); }}
        placeholder="搜索任务、项目或主机" placeholderTextColor={p.muted} style={[s.search, compact && { maxWidth: "100%", width: "100%" }]} />
    </View>
    <View style={[s.line, { flexWrap: "wrap", alignItems: "stretch" }]}>
      {metrics.map(([name, value], i) => <View key={name} style={s.metric}>
        <Text style={s.note}>{name}</Text>
        <Text selectable numberOfLines={1} adjustsFontSizeToFit style={[s.value, i === 0 && { color: p.accent }, compact && { fontSize: 18 }]}>
          {value?.toLocaleString() ?? "—"}
        </Text>
      </View>)}
    </View>
    {(providers.length > 0 || !!provider) && <View style={[s.line, { flexWrap: "wrap" }]}>
      <Choice title="全部 Agent" active={!provider} select={() => { setProvider(""); setLimit(30); }} />
      {providers.map(([id, item]) => <Choice key={id} title={item.name + "  " + shortTokens(item.total)} active={id === provider}
        select={() => { setProvider(id === provider ? "" : id); setLimit(30); }} />)}
      {!!provider && !providers.some(([id]) => provider === id) && <Choice title={provider + " ×"} active select={() => setProvider("")} />}
    </View>}
    {period !== 1 && trend.some(d => d.counts) && <Trend data={trend} />}
    <View style={[s.panel, { paddingBottom: 6 }]}>
      <View style={[s.line, { marginBottom: 8 }]}>
        <Text style={[s.title, { flex: 1 }]}>任务与会话</Text>
        <Text style={s.note}>{reported} 项有记录 · 按用量降序</Text>
      </View>
      {!rows.length && <Text style={[s.note, { paddingVertical: 24, textAlign: "center" }]}>当前范围暂无用量记录</Text>}
      {rows.slice(0, limit).map(({ task, name, machine, project, counts }) => {
        const disabled = machine.status !== "online" || task.archived;
        return <Pressable key={JSON.stringify([machine.key, task.id])} disabled={disabled} accessibilityRole="button"
          onPress={() => open(machine.key, task)} style={({ pressed }) => [s.row, pressed && { backgroundColor: p.accentSoft }]}>
          <View style={s.line}>
            <Text style={s.heading} numberOfLines={1}>{task.title || task.description || "未命名会话"}</Text>
            <Text selectable={disabled} style={[s.amount, !counts && s.note]}>{counts ? counts.total.toLocaleString() : "未上报"}</Text>
          </View>
          <View style={[s.line, { flexWrap: "wrap", justifyContent: "space-between", gap: 4 }]}>
            <Text style={s.note} numberOfLines={1}>{[machine.name, project, name, task.archived && "已归档"].filter(Boolean).join(" / ")}</Text>
            {counts && <Text style={s.note}>{tokenDetail(counts)}</Text>}
          </View>
        </Pressable>;
      })}
      {rows.length > limit && <Button kind="ghost" onPress={() => setLimit(n => n + 30)}>显示更多（剩余 {rows.length - limit} 项）</Button>}
    </View>
    <Text style={s.note}>统计当前主机列表中的任务和会话，按执行主机的本地日期归集。套餐额度包含账号在其他地方的使用。缓存读取单独列示，不再加到总量。未上报的数据用「—」表示，无日期的历史数据只计入全部时间。</Text>
  </ScrollView>;
}

const s = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center", gap: 8 },
  panel: { backgroundColor: p.paper, borderColor: p.edge, borderWidth: 1, padding: 16, borderRadius: 12 },
  note: { fontSize: 12, lineHeight: 18, color: p.muted, flexShrink: 1 },
  choice: { backgroundColor: p.paper, borderColor: p.edge, borderWidth: 1, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 10 },
  selected: { backgroundColor: p.accent, borderColor: p.accent },
  search: { minWidth: 170, flexGrow: 1, marginLeft: "auto", maxWidth: 310, color: p.ink, backgroundColor: p.paper, borderRadius: 8,
    borderColor: p.edge, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 8, fontSize: 13 },
  title: { fontWeight: "700", fontSize: 16, color: p.ink },
  metric: { backgroundColor: p.paper, flexBasis: "22%", flexGrow: 1, minWidth: 125, padding: 14, gap: 8, borderRadius: 12 },
  value: { fontWeight: "700", color: p.ink, fontSize: 22, fontVariant: ["tabular-nums"] },
  row: { borderTopWidth: 1, borderColor: p.edge, paddingVertical: 12, gap: 5 },
  heading: { flex: 1, fontSize: 14, color: p.ink, fontWeight: "600" },
  amount: { color: p.accent, fontWeight: "700", fontSize: 15, fontVariant: ["tabular-nums"] },
});
