import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { AgentControls, PlanUsage, ProviderInfo } from "@agentboard2/protocol";
import type { BoardClient } from "@agentboard2/client";
import { ProviderIcon } from "./ComposerIcons";
import { Button, palette as p } from "./ui";
import type { Machine, useFleet } from "./useFleet";

const resetTime = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const supported = new Set(["codex", "claude", "antigravity", "cursor"]);

function PlanCard({ machine, provider, client, refresh }: {
  machine: Machine; provider: ProviderInfo; client?: BoardClient; refresh: number;
}) {
  const { id, name } = provider;
  const [result, setResult] = useState<PlanUsage & { at: number }>();
  const [busy, setBusy] = useState(false);
  const enabled = machine.snapshot?.capabilities?.providerUsage;
  const online = machine.status === "online";
  useEffect(() => {
    if (!client || !online || !enabled) {
      setBusy(false);
      return;
    }
    let active = true;
    setBusy(true);
    void client.call("provider.usage", { providerId: id })
      .catch(() => ({ windows: [], detail: "查询失败，请稍后重试" }))
      .then(value => {
        if (!active) return;
        setResult({ ...value, at: Date.now() });
        setBusy(false);
      });
    return () => { active = false; };
  }, [id, online, enabled, client, refresh, machine.connectionEpoch]);

  const latest = machine.snapshot?.chats?.reduce<AgentControls | undefined>((current, task) => {
    const candidate = task.controls;
    return task.providerId === id && candidate?.usage?.length && (candidate.usageAt ?? 0) > (current?.usageAt ?? -1)
      ? candidate : current;
  }, undefined);
  const recent = !!latest?.usageAt && latest.usageAt > (result?.at ?? 0);
  const useSession = !enabled || recent;
  const windows = (useSession ? latest?.usage : result?.windows) ?? [];
  const plan = useSession ? latest?.plan : result?.plan;
  const detail = !online ? "主机离线" : !enabled ? "升级主机后可查询" : busy || !result ? "查询中…" : result.detail || "该账号未返回额度";
  return <View style={s.card}>
    <View style={s.line}>
      <ProviderIcon id={id} label={name} size={18} />
      <Text style={s.title}>{name}</Text>
      {!!plan && <Text style={s.tag}>{plan}</Text>}
      <View style={{ flex: 1 }} />
      <Text style={[s.small, { maxWidth: "40%" }]} numberOfLines={1}>{[machine.name, !useSession && result?.account].filter(Boolean).join(" / ")}</Text>
    </View>
    {!windows.length ? <Text style={s.small}>{detail}</Text> : <>
      {windows.map(({ label, usedPercent, resetsAt }, i) => {
        const expired = resetsAt !== undefined && resetsAt * 1000 <= Date.now();
        const color = expired ? p.muted : usedPercent >= 95 ? p.danger : usedPercent >= 80 ? "#ad610e" : p.accent;
        return <View key={i} style={{ gap: 5 }}>
          <View style={s.line}>
            <Text style={[s.small, { flex: 1, color: p.ink }]}>{label}</Text>
            <Text style={[s.small, { color, fontWeight: "700" }]}>{expired ? "已到重置时间" : "已用 " + usedPercent + "%"}</Text>
          </View>
          {!expired && <View style={s.track}><View style={{ backgroundColor: color, height: 6, width: `${Math.min(100, usedPercent)}%` }} /></View>}
          {!expired && resetsAt !== undefined && <Text style={s.small}>{resetTime.format(resetsAt * 1000)} 重置</Text>}
        </View>;
      })}
      {(!online || useSession || busy) && <Text style={s.small}>{!online ? "离线快照" : busy ? "正在刷新…" : "最近会话上报"}</Text>}
    </>}
  </View>;
}

export function PlanUsagePanel({ fleet }: { fleet: ReturnType<typeof useFleet> }) {
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document === "undefined" || !document.hidden) setRefresh(n => n + 1);
    }, 5 * 60_000);
    return () => clearInterval(timer);
  }, []);
  const plans = fleet.machines.flatMap(machine => (machine.snapshot?.providers ?? []).filter(p => p.enabled)
    .map(provider => ({ provider, machine })));
  const other = [...new Set(plans.filter(({ provider }) => !supported.has(provider.id)).map(({ provider }) => provider.name))];
  const tracked = plans.filter(({ provider }) => supported.has(provider.id));
  return <View style={{ gap: 10 }}>
    <View style={s.line}>
      <Text style={{ color: p.ink, fontSize: 16, fontWeight: "700", flex: 1 }}>Coding Plan 额度</Text>
      <Button disabled={!tracked.length} onPress={() => setRefresh(n => n + 1)}>刷新额度</Button>
    </View>
    <View style={[s.line, { alignItems: "stretch", flexWrap: "wrap", gap: 12 }]}>
      {tracked.map(({ provider, machine }) =>
        <PlanCard key={machine.key + "/" + provider.id} machine={machine} provider={provider}
          client={fleet.connectedClient(machine.key)} refresh={refresh} />)}
    </View>
    {!plans.length && <Text style={s.small}>连接主机并启用 Agent 后可查看额度。</Text>}
    {!!other.length && <Text style={s.small}>{other.join("、")} 暂不支持查询套餐额度，已上报的 Token 仍计入消耗。</Text>}
  </View>;
}

const s = StyleSheet.create({
  card: { flexGrow: 1, flexBasis: 245, minWidth: 0, backgroundColor: p.paper, borderWidth: 1, borderColor: p.edge,
    borderRadius: 12, padding: 15, gap: 12 },
  line: { flexDirection: "row", alignItems: "center", gap: 7 },
  title: { color: p.ink, fontWeight: "700", fontSize: 14, flexShrink: 1 },
  tag: { backgroundColor: p.accentSoft, color: p.accent, fontSize: 11, fontWeight: "600", paddingHorizontal: 6,
    paddingVertical: 3, borderRadius: 5, flexShrink: 1 },
  small: { color: p.muted, fontSize: 12, lineHeight: 17 },
  track: { backgroundColor: p.edge, height: 6, borderRadius: 4, overflow: "hidden" },
});
