import { modes as teamModes } from "./teamPlanning";
import { teamCoverage } from "@agentboard2/protocol";
import { useState, type ReactNode } from "react";
import { Linking, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import type { BoardClient } from "@agentboard2/client";
import type { Team, Task, Snapshot, Params, TeamNode, TeamMember } from "@agentboard2/protocol";
import { ProviderIcon } from "./ComposerIcons";
import { Button, Field, palette as p, ErrorText } from "./ui";
import { TeamGraph, nodeState } from "./TeamGraph";
import { MemberFields, routeLabel } from "./TeamEditor";

type Action = Omit<Params<"team.control">, "id">;
type Props = {
  team: Team; client: BoardClient; snapshot: Snapshot;
  open(task: Task): void; act(input: Action): void; busy: boolean;
};
const green = "#15805d", amber = "#a66012";
const format = (n: number) => n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n);
const role = (m: TeamNode, i: number) => m.role || "T" + (i + 1) + " · " + m.title;
function Section({ title, children, initial = true }: { title: string; children: ReactNode; initial?: boolean }) {
  const [visible, set] = useState(initial);
  return <View style={s.panel}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: visible }} style={s.row} onPress={() => set(!visible)}>
      <Text style={[s.title, s.grow]}>{title}</Text><Text style={s.link}>{visible ? "收起" : "展开"}</Text>
    </Pressable>
    {visible && children}
  </View>;
}

function Metric({ name, value, hint, color, fraction }: {
  name: string; value: string; hint: string; color: string; fraction?: number;
}) {
  return <View style={[s.box, { flexBasis: 180, flexGrow: 1 }]}>
    <Text style={s.small}><Text style={{ color }}>■  </Text>{name}</Text>
    <View style={s.row}>
      <Text style={{ fontSize: 24, color: p.ink, fontWeight: "700", flex: 1 }}>{value}</Text>
      {fraction !== undefined && <View style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
        <Svg width={44} height={44} style={StyleSheet.absoluteFill}>
          <Circle cx={22} cy={22} r={19} stroke={p.edge} strokeWidth={4} fill="none" />
          {!!fraction && <Circle cx={22} cy={22} r={19} stroke={color} strokeWidth={4} fill="none"
            strokeDasharray={[119.38 * fraction, 120]} strokeLinecap="round" transform="rotate(-90 22 22)" />}
        </Svg>
        <Text style={{ fontSize: 10, color: p.ink, fontWeight: "700" }}>{Math.round(fraction * 100)}%</Text>
      </View>}
    </View>
    <Text style={s.small}>{hint}</Text>
  </View>;
}

function ReviewHistory({ team, open, snapshot }: Props) {
  const flow = team.workflow!;
  const version = team.reviewVersion;
  const rounds = team.reviewRounds ?? [];
  const [expanded, expand] = useState<string>();
  return <View style={s.panel}>
    <View style={s.row}>
      <Text style={[s.title,{flex:1}]}>{flow.trackMR ? "MR" : "本地"} 交叉评审</Text>
      <Text style={s.small}>阻断至 {flow.threshold}　·　自动修复 {team.members[2]?.round ?? 0} / {team.maxRepairs} 轮</Text>
    </View>
    {version && <View style={s.row}>
      <View style={s.grow}>
        <Text selectable style={s.link}>{version.url}</Text>
        <Text selectable style={s.small}>{version.branch} · {version.sha}</Text>
      </View>
      <Button onPress={() => void Linking.openURL(version.url)}>查看 MR</Button>
    </View>}
    {!rounds.length && <Text style={s.small}>等待首轮审查，后续按问题 ID 跟踪修复结果。</Text>}
    {rounds.map((round,i) => {
      const previous = rounds[i-1]?.findings ?? [];
      const blockers = round.findings.filter(f=>f.severity <= flow.threshold).length;
      const task = snapshot.tasks.find(t=>t.id===round.taskId);
      const latest = i === rounds.length - 1;
      return <View key={i} style={s.box}>
        <View style={s.row}>
          <Pressable accessibilityRole="button" style={s.grow} onPress={()=>expand(expanded===String(i) ? undefined : String(i))}>
            <Text style={[s.link,{color:round.verdict === "pass" ? green : amber}]}>第 {i+1} 次审查 · {round.verdict === "pass" ? "通过" : round.verdict === "reject" ? "需人工判断" : "需修复"}　{round.version?.sha.slice(0,10)}</Text>
            <Text style={s.small}>{["P0","P1","P2","P3"].map(p=>p+" × "+round.findings.filter(f=>f.severity===p).length).join("　")}　·　阻断 {blockers}　·　已解决 {round.resolved.length}</Text>
          </Pressable>
          {!latest && <Button kind="ghost" onPress={()=>expand(expanded===String(i)?undefined:String(i))}>{expanded===String(i)?"收起":"详情"}</Button>}
          {task && <Button onPress={()=>open(task)}>审查会话</Button>}
        </View>
        {(latest || expanded===String(i)) && <>
          {round.resolved.length>0 && <Text selectable style={[s.small,{color:green}]}>已解决　{round.resolved.join("、")}</Text>}
          {round.findings.map(f=>{
            const old = previous.find(item=>item.id===f.id);
            return <View key={f.id} style={{gap:3}}>
              <Text selectable style={s.body}>{f.id} · {old && old.severity!==f.severity ? old.severity+" 调至 " : ""}{f.severity} · {old ? "仍存在" : "新增"}　{f.description}</Text>
              {!!(f.file || f.suggestion) && <Text selectable style={s.small}>{f.file}{f.line ? " L"+f.line : ""}　{f.suggestion}</Text>}
            </View>;
          })}
        </>}
      </View>;
    })}
  </View>;
}

export function TeamConsole(props: Props) {
  const { team, snapshot, open, busy, act } = props;
  const compact = useWindowDimensions().width < 760;
  const [confirm, ask] = useState<Action["action"]>();
  const [reason, setReason] = useState("");
  const [editor, edit] = useState<TeamMember>();
  const nodes = team.members.map((m, i) => {
    const task = snapshot.tasks.find(t => t.id === m.taskId);
    return { m, i, task, ...nodeState(team.status, m, task, i === team.members.length - 1) };
  }).filter(n => !n.m.removed);
  const final = nodes.at(-1)!;
  const groups = new Map<string, typeof nodes>();
  for (const n of nodes) {
    const key = role(n.m, n.i);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(n);
  }
  const active = [...groups.values()].filter(list => list.some(n => n.task?.active)).length;
  const running = nodes.filter(n => n.task?.active).length;
  const done = nodes.filter(n => n.m.submitted).length;
  const blocked = nodes.filter(n => !n.m.submitted && n.m.needs.some(i => !team.members[i].submitted)).length;
  const issues = nodes.filter(n => n.m.error || n.task?.error || n.task?.permission || n.label === "等待继续").length;
  const reported = team.members.flatMap(m => m.tokens ? [m.tokens] : []);
  if (team.plannerTokens) reported.push(team.plannerTokens);
  const sum = (key: "input" | "output" | "total") => reported.reduce((total, u) => total + u[key], 0);
  const cached = reported.reduce((total, u) => total + (u.cached ?? 0), 0);
  const basis = reported.reduce((total, u) => total + (u.cached === undefined ? 0 : u.input), 0);
  const closed = team.status === "completed" || team.status === "cancelled";
  const status = team.archived ? "已归档" : team.frozen ? "已停止" : team.status === "paused" ? "暂停调度" :
    team.manuallyCompleted ? "手动完成" : closed ? team.status === "completed" ? "已验收" : "已终止" : final.m.submitted ? "待验收" : "协作中";
  const headline = snapshot.projects.find(p => p.id === team.projectId)?.name;
  const mutable = !team.workflow && !closed && !team.frozen && !final.m.taskId;
  const unread = team.notes?.filter(n => !n.delivered).length ?? 0;
  function confirmAction(action: Action["action"]) {
    if (confirm !== action) ask(action);
    else { ask(undefined); act({ action }); }
  }
  const source = [...snapshot.tasks, ...(snapshot.chats ?? [])].find(t => t.id === (team.designerTaskId || team.captainTaskId || team.sourceTaskId));
  return <>
    <View style={[s.panel, { backgroundColor: "#f9faff", borderColor: "#d8def4" }]}>
      <View style={s.row}>
        <View style={s.avatar}><ProviderIcon id={final.m.providerId} label={final.m.providerId} size={24} /></View>
        <View style={s.grow}>
          <Text style={s.title}>{team.taskTitle || team.goal}</Text>
          <Text style={s.small}>{teamModes[team.mode??"temporary"].name}{team.rosterId ? " · 常驻团队" : ""}{team.organizationVersions?" · 组织版本 "+Object.values(team.organizationVersions).map(v=>"v"+v).join(" / "):""}{team.name ? " · " + team.name : ""}</Text>
          <Text style={s.small}>{headline} · {status} · {done} / {nodes.length} 已提交 · {groups.size} 名成员</Text>
        </View>
        {source && <Button kind="ghost" onPress={() => open(source)}>{team.designerTaskId ? "设计师会话" : team.captainTaskId ? "负责人会话" : "来源会话"}</Button>}
        {final.task && <Button kind="primary" onPress={() => open(final.task!)}>查看汇总</Button>}
      </View>
      {!!team.taskTitle && team.taskTitle !== team.goal && <Text selectable style={s.body}>{team.goal}</Text>}
      <View style={[s.row, { alignItems: "stretch" }]}>
        <Metric name="任务进度" color={green} value={done + "/" + nodes.length} fraction={done / nodes.length}
          hint={running + " 执行中 · " + blocked + " 等待依赖"} />
        <Metric name="活跃成员" color={p.accent} value={active + "/" + groups.size}
          hint={active + " 工作中 · " + (groups.size - active) + " 空闲"} />
        <Metric name="实时 Token" color="#3378c6" value={reported.length ? format(sum("total")) : "—"}
          hint={reported.length ? "输入 " + format(sum("input")) + " · 输出 " + format(sum("output")) : "未收到用量数据"} />
        <Metric name="缓存命中" color="#0d9488" value={basis ? (100 * cached / basis).toFixed(1) + "%" : "—"}
          hint={basis ? "缓存读取 " + format(cached) : "未收到缓存数据"} />
      </View>
      <View style={[s.row, { gap: 4 }]}>
        {nodes.map(n => <View key={n.i} style={{ flex: 1, height: 6, borderRadius: 3,
          backgroundColor: n.m.submitted ? green : n.task?.active ? p.accent : n.m.error ? p.danger : "#dce2ee" }} />)}
      </View>
      <Text style={s.small}>执行中 {running}　等待依赖 {blocked}　已交付 {done}　需处理 {issues}　·　用量仅统计已上报任务（{reported.length}）</Text>
      {team.pendingDecision && <View style={s.box}>
        <Text style={s.body}>负责人请求{team.pendingDecision.action === "archive" ? "结束并归档" : "恢复团队"} · {team.pendingDecision.reason}</Text>
        <View style={s.row}>
          <Button disabled={busy} onPress={() => act({ action: team.pendingDecision!.action, text: team.pendingDecision!.reason })}>确认请求</Button>
          <Button disabled={busy} onPress={() => act({ action: "dismiss" })}>拒绝</Button>
        </View>
      </View>}
      {team.frozen && <Field label="恢复原因" value={reason} onChange={setReason} />}
      <View style={s.row}>
        {!closed && <>
          <Button disabled={busy || (!!team.frozen && !reason.trim())} onPress={() => act(team.status === "paused" ?
            { action: "resume", text: reason || undefined } : { action: "pause" })}>{team.status === "paused" ? "恢复调度" : "暂停后续调度"}</Button>
          {!team.frozen && <Button disabled={busy} onPress={() => confirmAction("halt")}>{confirm === "halt" ? "确认中断全部成员" : "停止全队"}</Button>}
          <Button disabled={busy} onPress={() => confirmAction("complete")}>{confirm === "complete" ? "确认停止并完成" : "标记完成"}</Button>
          <Button disabled={busy} onPress={() => confirmAction("cancel")}>{confirm === "cancel" ? "确认永久终止" : "终止团队"}</Button>
        </>}
        {team.archived ? <Button onPress={() => act({ action: "restore" })}>移出归档</Button> :
          <Button disabled={busy} onPress={() => closed ? act({ action: "archive" }) : confirmAction("archive")}>
            {confirm === "archive" ? "确认终止并归档" : "归档"}</Button>}
        {confirm === "complete" && <Text style={s.small}>将停止全队并移至「已完成」，保留当前交付进度。此操作不会验收成果，完成后无法恢复调度。</Text>}
        {confirm && <Button kind="ghost" onPress={() => ask(undefined)}>取消操作</Button>}
      </View>
    </View>
    {team.workflow && <ReviewHistory {...props}/>}
    {!!team.experts?.length && <Section title={"能力目录 · "+team.experts.length+" 名候选专家"}>
      {team.experts.map((m,i)=>{
        const jobs=nodes.filter(n=>n.m.expert===i);
        return <View key={i} style={s.box}>
          <Text style={s.title}>{m.group?m.group+" · ":""}{m.role||m.title}　{jobs.filter(n=>n.task?.active).length}/{m.capacity??1} 执行中</Text>
          <Text style={s.small}>{m.instruction} {m.resource?" · 独占 "+m.resource:""}</Text>
          {jobs.map(n=><Button kind="ghost" disabled={!n.task} key={n.i} onPress={()=>n.task && open(n.task)}>{n.m.requestedBy?.map(k=>"T"+(k+1)).join("、")} → T{n.i+1} · {n.label}</Button>)}
        </View>;
      })}
    </Section>}
    {!!team.memory?.length && <Section title="团队共享发现">
      {team.memory.map((n,i)=><Text key={i} selectable style={s.body}>T{n.from+1} · {n.text}</Text>)}
    </Section>}
    <TeamGraph compact={compact} members={team.members} tasks={snapshot.tasks} status={team.status} open={open} />
    <Section title={groups.size + " 名成员"}>
      <View style={[s.row, { alignItems: "stretch" }]}>
        {[...groups].map(([name, list]) => {
          const current = list.find(n => n.task?.active) ?? list.find(n => !n.m.submitted) ?? list.at(-1)!;
          const delivered = list.filter(n => n.m.submitted).length;
          const pending = team.notes?.some(n => !n.delivered && list.some(item => item.i === n.to));
          return <View key={name} style={[s.box, { flexBasis: 340, flexGrow: 1, flexShrink: 1, alignSelf: "stretch" }]}>
            <View style={s.row}>
              <View style={[s.avatar, pending && { borderColor: amber, borderWidth: 2 }]}>
                <ProviderIcon id={current.m.providerId} label={name} size={20} />
              </View>
              <View style={s.grow}>
                <Text style={s.title}>{name}</Text>
                <Text style={s.small}>{routeLabel(current.m, current.task)} · {current.m.write ? "可写" : "只读"}</Text>
              </View>
              <Text style={{ color: current.color, fontWeight: "600" }}>{current.label}  {delivered}/{list.length}</Text>
            </View>
            <View style={{ height: 5, backgroundColor: p.edge, borderRadius: 4 }}>
              <View style={{ width: `${100 * delivered / list.length}%`, backgroundColor: green, height: 5, borderRadius: 4 }} />
            </View>
            {list.map(n => <Member key={n.i} {...props} index={n.i} task={n.task} mutable={mutable} />)}
          </View>;
        })}
      </View>
      {mutable && <Button onPress={() => edit(editor ? undefined : {
        title: "", instruction: "", write: false, needs: [], providerId: final.m.providerId,
      })}>{editor ? "取消添加" : "新增成员或任务"}</Button>}
      {editor && <><MemberFields member={editor} change={patch => edit({ ...editor, ...patch })}
        nodes={team.members.slice(0, -1)} {...props} />
        <Button disabled={busy} kind="primary" onPress={() => { act({ action: "add", member: editor }); edit(undefined); }}>确认添加并调度</Button></>}
    </Section>
    <Section title={"团队留言 · " + (team.notes?.length ?? 0) + " 条 · " + unread + " 未送达"}>
      {!team.notes?.length && <Text style={s.small}>暂无留言</Text>}
      {team.notes?.map(n => <View key={n.id} style={s.box}>
        <Text style={s.small}>{team.members[n.from]?.title || (n.from === -2 ? "负责人" : "用户")} → {team.members[n.to]?.title} · {n.delivered ? "已送达" : "未送达"}</Text>
        <Text selectable style={s.body}>{n.text}</Text>
      </View>)}
    </Section>
    {nodes.some(n => n.m.acceptance) && <Section title="验收覆盖">
      {teamCoverage(team.goal, team.members).map(({ item, tasks, passed }) => <View key={item} style={s.row}>
        <Text style={[s.body, s.grow]}>{item}</Text>
        <Text style={[s.small, { color: passed ? green : tasks.length ? p.secondary : p.danger }]}>
          {tasks.length ? tasks.map(n => "T" + n).join(" · ") + (passed ? "  已通过" : "  待验证") : "未分配"}
        </Text>
      </View>)}
      {nodes.filter(n => n.m.acceptance).map(({ m, i }) => <View key={i} style={s.box}>
        <Text style={s.title}>T{i + 1} · {m.title} · {m.verdict || (m.submitted ? "已提交" : "待验证")}</Text>
        <Text style={s.body}>{m.acceptance}</Text>
        <Text selectable style={s.small}>{m.error || m.evidence || m.verify}</Text>
      </View>)}
    </Section>}
    <Section title="团队动态">
      {[...(team.events ?? [])].reverse().map((event, i) => <View key={i} style={{ gap: 4 }}>
        <Text selectable style={s.body}>{new Date(event.at).toLocaleString()}  {event.index !== undefined && "T" + (event.index + 1)}  {event.text}</Text>
        {event.previous && <Text selectable style={s.small}>修订前 · {event.previous}</Text>}
      </View>)}
    </Section>
  </>;
}

function Member(props: Props & { index: number; task?: Task; mutable: boolean }) {
  const { index, team, task, open, act, busy, mutable } = props;
  const m = team.members[index];
  const [details, show] = useState(false);
  const [editing, edit] = useState<TeamMember>();
  const [message, write] = useState("");
  const [remove, confirm] = useState<"remove" | "release">();
  const final = index === team.members.length - 1;
  const editable = mutable && !m.submitted && !final && (team.mode!=="fixed" || !!m.requestedBy);
  return <View style={{ gap: 8 }}>
    <View style={s.row}>
      <Pressable accessibilityRole="button" onPress={() => show(!details)} style={s.grow}>
        <Text style={s.link}>{details ? "收起详情" : "成员详情"} · T{index + 1} {m.role ? m.title : ""}</Text>
      </Pressable>
      {task && <Button kind="ghost" onPress={() => open(task)}>进入会话</Button>}
      {team.status === "running" && !task?.active && !m.submitted && (m.error || task?.stage === "running" || (m.taskId && !task)) &&
        <Button disabled={busy} onPress={() => act({ action: "retry", index })}>重试</Button>}
    </View>
    {!!m.activity && <Text style={s.small}>最近步骤 · {m.activity}</Text>}
    {!!m.progress && <Text style={s.small} numberOfLines={3}>{m.progress}</Text>}
    <ErrorText error={m.error || task?.error || (m.taskId && !task ? "任务不存在" : undefined)} />
    {details && <>
      {m.recentSteps?.map((step,i)=><Text key={i} style={s.small}>{step}</Text>)}
      {m.released && <Text style={s.small}>成员已退出，等待共享池领取或手动转派</Text>}
      {!!m.persona && <Text style={s.body}>{m.persona}</Text>}
      <Text selectable style={s.body}>{m.instruction}</Text>
      <Text style={s.small}>执行轮次 {(m.attempts?.length ?? 0) + 1} · {m.tokens ? format(m.tokens.total) + " tokens" : "用量未上报"}</Text>
      {m.evidence && <Text selectable style={s.body}>{m.evidence}</Text>}
      {m.attempts?.map((a, i) => {
        const previous = props.snapshot.tasks.find(t => t.id === a.taskId);
        return <Button key={a.taskId} disabled={!previous} onPress={() => previous && open(previous)}>历史会话 {i + 1} · {a.role}</Button>;
      })}
      {!m.submitted && !team.frozen && ["running", "paused"].includes(team.status) && <>
        <Field label="给成员留言" value={message} onChange={write} placeholder="在成员启动或当前回合结束后送达" />
        <Button disabled={busy || !message.trim()} onPress={() => { act({ action: "message", index, text: message }); write(""); }}>发送留言</Button>
      </>}
      {editable && <>
        <View style={s.row}>
          {team.mode!=="fixed" && <Button onPress={() => edit(editing ? undefined : m)}>{editing ? "取消编辑" : "修改或转派"}</Button>}
          {team.mode!=="fixed" && !remove && !m.released && <Button disabled={busy} onPress={() => confirm("release")}>移除成员</Button>}
          {!remove && <Button disabled={busy} onPress={() => confirm("remove")}>移除任务</Button>}
          {remove && <>
            <Button disabled={busy} onPress={() => { act({ action: remove, index }); confirm(undefined); }}>
              {remove === "release" ? "确认中断并回收该成员的全部未完成任务" : "确认中断并移除任务"}</Button>
            <Button kind="ghost" onPress={() => confirm(undefined)}>取消</Button>
          </>}
        </View>
        {editing && <>
          <MemberFields {...props} member={editing} change={patch => edit({ ...editing, ...patch })} nodes={team.members.slice(0, index)} />
          <Text style={s.small}>保存会中断当前执行并交接。仅转派会保留原任务要求与依赖。</Text>
          <View style={s.row}>
            <Button disabled={busy} onPress={() => { act({ action: "amend", member: editing, index }); edit(undefined); }}>保存修订</Button>
            <Button disabled={busy} onPress={() => { act({ action: "assign", member: editing, index }); edit(undefined); }}>仅转派</Button>
            <Button disabled={busy} onPress={() => act({ action: "assign", index, member: { ...editing, role: "负责人",
              providerId: team.members.at(-1)!.providerId, model: team.members.at(-1)!.model, effort: team.members.at(-1)!.effort } })}>负责人接管</Button>
          </View>
        </>}
      </>}
    </>}
  </View>;
}

const s = StyleSheet.create({
  panel: { borderWidth: 1, borderColor: p.edge, borderRadius: 15, backgroundColor: p.paper, padding: 17, gap: 14 },
  box: { borderWidth: 1, borderColor: p.edge, borderRadius: 11, backgroundColor: p.paper, padding: 13, gap: 9, justifyContent: "space-between" },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 10, alignItems: "center" },
  grow: { flex: 1, minWidth: 120, gap: 4 },
  avatar: { width: 40, height: 40, backgroundColor: p.accentSoft, borderRadius: 13, alignItems: "center", justifyContent: "center" },
  small: { fontSize: 12, lineHeight: 18, color: p.secondary },
  body: { fontSize: 14, lineHeight: 21, color: p.ink },
  title: { fontSize: 16, fontWeight: "600", color: p.ink },
  link: { fontSize: 13, color: p.accent, fontWeight: "600" },
});
