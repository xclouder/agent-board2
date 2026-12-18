import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import { requests, type Snapshot, type Task, type Team, type TeamMember, type Params } from "@agentboard2/protocol";
import { SettingMenu } from "./ProviderSettings";
import { Graph } from "./FlowChart";
import { layoutFlowChart } from "./flowChartLayout";
import { Button, ErrorText, Field, palette, stageStyle, taskDisplayStage } from "./ui";

type Props = { client: BoardClient; snapshot: Snapshot; open(task: Task): void };
const labels = { running: "调度中", paused: "已暂停调度", completed: "已验收", cancelled: "已终止" };
const reason = (e: unknown) => e instanceof Error ? e.message : String(e);

function Dependencies({ members, tasks, open }: {
  members: Team["members"]; tasks?: Task[]; open?(task: Task): void;
}) {
  const linked = members.map(m => tasks?.find(t => t.id === m.taskId));
  const data = layoutFlowChart({
    component: "FlowChart", label: "任务依赖", direction: "LR",
    nodes: members.map((m, i) => ({
      id: String(i), label: (i + 1) + " · " + (m.title.trim().slice(0, 14) || "未命名"),
      kind: m.submitted ? "end" : linked[i]?.active ? "start" : "process",
    })),
    edges: members.flatMap((m, i) => m.needs.map(n => ({ from: String(n), to: String(i) }))),
  });
  return <View style={s.card}>
    <Text style={s.title}>任务依赖</Text>
    <View style={{ height: Math.min(360, data.height + 56) }}>
      <Graph data={data} scale={1} label="任务依赖" onNode={open && (id => {
        const task = linked[Number(id)];
        if (task) open(task);
      })} />
    </View>
  </View>;
}

export function TeamPanel({ client, snapshot, open }: Props) {
  const [teams, setTeams] = useState<Team[]>([]);
  const [draft, setDraft] = useState(false);
  const [selected, select] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [loadError, setLoadError] = useState<string>();
  const revision = useRef(0);
  const team = teams.find(t => t.id === selected) ?? teams[0];
  const providers = snapshot.providers.filter(p => p.enabled).map(p => ({ id: p.id, label: p.name }));
  const projects = snapshot.projects.map(p => ({ id: p.id, label: p.name }));
  const [projectId, setProject] = useState(projects[0]?.id ?? "");
  const [providerId, setProvider] = useState(providers.find(p => p.id === "codex")?.id ?? providers[0]?.id ?? "");
  const [goal, setGoal] = useState("");
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [confirm, setConfirm] = useState<string>();
  const planning = providerId === "codex" || providerId === "antigravity";
  const creating = draft || !team;

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const request = ++revision.current;
      try {
        const result = await client.call("team.list", {});
        if (!stopped && request === revision.current) { setTeams(result); setLoadError(undefined); }
      } catch (e) { if (!stopped) setLoadError(reason(e)); }
      if (!stopped) timer = setTimeout(refresh, 2500);
    }
    void refresh();
    return () => { stopped = true; clearTimeout(timer); };
  }, [client]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try { await action(); }
    catch (e) { setError(reason(e)); }
    finally { setBusy(false); }
  }

  function update(index: number, patch: Partial<TeamMember>) {
    setMembers(rows => rows.map((m, i) => i === index ? { ...m, ...patch } : m));
  }

  function remove(index: number) {
    setMembers(rows => rows.filter((_, i) => i !== index).map(m => ({
      ...m, needs: m.needs.filter(n => n !== index).map(n => n > index ? n - 1 : n),
    })));
  }

  async function plan() {
    if (providerId !== "codex" && providerId !== "antigravity") return;
    const answer = await client.call("quick.ask", { providerId, question: [
      '根据目标规划 2 到 6 个独立任务，只输出 JSON 数组，格式 [{"title":"角色","instruction":"明确的工作和交付物","write":false,"needs":[]}]。',
      "needs 为前置任务的从 0 开始的整数下标，只可依赖更早的任务。可并行的任务不要互相依赖。修改文件必须标记 write 为 true。",
      "不要包含最终汇总，系统将自动追加。目标：" + goal,
    ].join("\n") });
    try {
      const rows = JSON.parse(answer.slice(answer.indexOf("["), answer.lastIndexOf("]") + 1));
      const parsed = requests["team.start"].parse({ projectId, goal, captain: { providerId },
        members: rows.map((m: TeamMember) => ({ title: m.title, instruction: m.instruction,
          needs: m.needs, write: m.write, providerId })) });
      if (parsed.members.some((m, i) => m.needs.some(n => n >= i) || new Set(m.needs).size !== m.needs.length))
        throw new Error();
      setMembers(parsed.members);
    } catch { throw new Error("规划结果格式无效，请重新生成或手动添加任务"); }
  }

  async function approve() {
    const created = await client.call("team.start", { projectId, goal, captain: { providerId }, members });
    revision.current++;
    setTeams(rows => [created, ...rows.filter(t => t.id !== created.id)]);
    select(created.id);
    setDraft(false);
    setMembers([]);
    setGoal("");
  }

  function control(action: Params<"team.control">["action"], index?: number) {
    void run(async () => {
      const next = await client.call("team.control", { id: team.id, action, index });
      revision.current++;
      setConfirm(undefined);
      setTeams(rows => rows.map(t => t.id === next.id ? next : t));
    });
  }

  const count = team?.members.filter(m => m.submitted).length ?? 0;
  return <ScrollView style={{ flex: 1, backgroundColor: palette.canvas }} contentContainerStyle={s.page}>
    <View style={s.row}>
      <Text accessibilityRole="header" style={s.heading}>团队协作</Text>
      <View style={{ flex: 1 }} />
      {!!teams.length && <SettingMenu label="团队记录" value={creating ? "团队记录" : team.goal.slice(0, 22)}
        options={teams.map(t => ({ id: t.id, label: labels[t.status] + " · " + t.goal.slice(0, 36) }))}
        disabled={busy} onSelect={id => { select(id); setDraft(false); setConfirm(undefined); setError(undefined); }} />}
      {!creating && <Button kind="primary" disabled={busy} onPress={() => { setDraft(true); setError(undefined); }}>新建团队</Button>}
    </View>
    <ErrorText error={loadError ?? error} />
    {creating ? <>
      <View style={s.card}>
        <Text style={s.title}>团队目标</Text>
        <View style={s.row}>
          <Text style={s.hint}>本机项目</Text>
          <SettingMenu label="本机项目" value={projects.find(p => p.id === projectId)?.label ?? "请先添加项目"}
            options={projects} disabled={busy || !projects.length} onSelect={setProject} />
          <Text style={s.hint}>负责人</Text>
          <SettingMenu label="负责人" value={providers.find(p => p.id === providerId)?.label ?? "请选择"}
            options={providers} disabled={busy} onSelect={setProvider} />
        </View>
        <Field label="目标与验收要求" value={goal} onChange={setGoal} multiline placeholder="例如：从性能和可靠性两个角度审查最近的提交，列出证据和修复建议" />
        <Text style={s.hint}>自动规划仅使用目标文本。确认后各成员共享项目目录，写入任务串行启动。只读约束由提示词传达，不提供文件隔离。</Text>
        {!planning && <Text style={s.hint}>自动规划支持 Codex 和 Antigravity，也可手动添加任务。</Text>}
        {!members.length && <Button kind="primary" disabled={busy || !planning || !goal.trim() || !projectId}
          onPress={() => run(plan)}>{busy ? "正在规划…" : "生成协作计划"}</Button>}
      </View>
      {!!members.length && <Dependencies members={[...members, { providerId, title: "负责人汇总",
        instruction: "", write: false, needs: members.map((_, i) => i) }]} />}
      {members.map((m, i) => <View key={i} style={s.card}>
        <View style={s.row}>
          <Text style={s.title}>任务 {i + 1}</Text>
          <SettingMenu label="执行 Agent" options={providers} value={providers.find(p => p.id === m.providerId)?.label ?? m.providerId}
            onSelect={id => update(i, { providerId: id, model: undefined })} />
          <Button kind={m.write ? "primary" : "secondary"} onPress={() => update(i, { write: !m.write })}>{m.write ? "允许写入" : "只读"}</Button>
          <Button kind="ghost" onPress={() => remove(i)}>移除</Button>
        </View>
        <Field label="角色或任务名" value={m.title} onChange={title => update(i, { title })} />
        <Field label="职责与交付物" value={m.instruction} multiline onChange={instruction => update(i, { instruction })} />
        <Field label="模型 ID（可选）" value={m.model ?? ""} placeholder="使用 Agent 默认模型" onChange={v => update(i, { model: v.trim() || undefined })} />
        {!!i && <View style={s.row}><Text style={s.hint}>等待以下任务提交</Text>
          {members.slice(0, i).map((prev, n) => <Button key={n} kind={m.needs.includes(n) ? "primary" : "secondary"}
            onPress={() => update(i, { needs: m.needs.includes(n) ? m.needs.filter(x => x !== n) : [...m.needs, n] })}>
            {n + 1} · {prev.title.slice(0, 14)}</Button>)}</View>}
      </View>)}
      <View style={s.row}>
        <Button disabled={busy || members.length >= 12} onPress={() => setMembers([...members, {
          title: "", instruction: "", providerId, needs: [], write: false,
        }])}>添加任务</Button>
        {!!members.length && <Button kind="primary" disabled={busy || !projectId || !goal.trim() || !providerId ||
          members.some(m => !m.title.trim() || !m.instruction.trim() || !m.providerId)}
          onPress={() => run(approve)}>批准并运行</Button>}
      </View>
      {!!members.length && <Text style={s.hint}>全部成员提交后，负责人将自动汇总并交给你验收。</Text>}
    </> : <>
      <View style={s.card}>
        <Text style={s.hint}>{projects.find(p => p.id === team.projectId)?.label} · {labels[team.status]} · {count} / {team.members.length} 已提交</Text>
        <Text style={s.title}>{team.goal}</Text>
        <View style={s.track}><View style={{ width: `${100 * count / team.members.length}%`, height: 6, backgroundColor: palette.accent }} /></View>
        {["running", "paused"].includes(team.status) && <View style={s.row}>
          <Button disabled={busy} onPress={() => control(team.status === "paused" ? "resume" : "pause")}>
            {team.status === "paused" ? "恢复调度" : "暂停后续调度"}</Button>
          <Button disabled={busy} onPress={() => confirm === team.id ? control("cancel") : setConfirm(team.id)}>
            {confirm === team.id ? "确认停止所有成员" : "终止团队"}</Button>
          {confirm === team.id && <Button kind="ghost" onPress={() => setConfirm(undefined)}>返回</Button>}
        </View>}
      </View>
      <Dependencies key={team.id} members={team.members} tasks={snapshot.tasks} open={open} />
      {!!team.notes?.length && <View style={s.card}>
        <Text style={s.title}>团队留言</Text>
        {team.notes.map(n => <View key={n.id} style={{ gap: 4 }}>
          <Text style={s.hint}>{team.members[n.from].title} → {team.members[n.to].title} · {n.delivered ? "已送达" : "未送达"}</Text>
          <Text selectable style={s.body}>{n.text}</Text>
        </View>)}
      </View>}
      {team.members.map((m, i) => {
        const task = snapshot.tasks.find(t => t.id === m.taskId);
        const failure = m.error ?? task?.error ?? (m.taskId && !task ? "任务不存在" : undefined);
        const stage = task && stageStyle[taskDisplayStage(task)];
        const final = i === team.members.length - 1;
        return <View key={i} style={s.card}>
          <View style={s.row}>
            <Text style={s.title}>{i + 1} · {m.title}</Text>
            <Text style={{ color: failure ? palette.danger : m.submitted ? "#247453" : stage?.color ?? palette.secondary }}>
              {failure ? "需处理" : task?.permission ? "等待授权" : m.submitted && !final ? "已提交" : stage?.title ??
                (team.status === "cancelled" ? "已取消" : m.needs.some(n => !team.members[n].submitted) ? "等待依赖" : "等待调度")}
            </Text>
          </View>
          <Text style={s.hint}>{[m.providerId, m.model, m.write ? "写入" : "只读",
            m.needs.length ? "依赖 " + m.needs.map(n => n + 1).join("、") : "无依赖"].filter(Boolean).join(" · ")}</Text>
          <Text style={s.body}>{m.instruction}</Text>
          <ErrorText error={failure} />
          <View style={s.row}>
            {task && <Button kind={final ? "primary" : "secondary"} onPress={() => open(task)}>{final ? "查看汇总" : "进入会话"}</Button>}
            {team.status === "running" && !task?.active && !m.submitted && (failure || task?.stage === "running") &&
              <Button disabled={busy} onPress={() => control("retry", i)}>重试</Button>}
          </View>
        </View>;
      })}
    </>}
  </ScrollView>;
}

const s = StyleSheet.create({
  page: { padding: 24, gap: 16, maxWidth: 940, width: "100%", alignSelf: "center" },
  heading: { fontSize: 24, fontWeight: "700", color: palette.ink },
  title: { fontSize: 17, fontWeight: "600", color: palette.ink },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  card: { padding: 18, backgroundColor: palette.paper, borderRadius: 14, borderColor: palette.edge, borderWidth: 1, gap: 12 },
  body: { fontSize: 14, lineHeight: 22, color: palette.ink },
  hint: { color: palette.secondary, fontSize: 13, lineHeight: 20 },
  track: { backgroundColor: palette.edge, borderRadius: 4, overflow: "hidden" },
});
