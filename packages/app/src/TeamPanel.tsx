import { loadLibrary, rememberLibrary } from "./libraryCache";
import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import { displayDefinition,organizationVersions,teamDraft, requests, type Snapshot, type Task, type Team, type TeamMember, type Params } from "@agentboard2/protocol";
import { SettingMenu } from "./ProviderSettings";
import { TeamGraph } from "./TeamGraph";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { TeamConsole } from "./TeamConsole";
import { RolesContext, MemberFields, TeamRoute, delivery, crossReview } from "./TeamEditor";
import type { TeamTarget } from "./teamNavigation";
import { Button, ErrorText, Field, palette } from "./ui";

type Plan = Params<"team.start">;
type Props = { generation?:string;target?: TeamTarget; client: BoardClient; snapshot: Snapshot; open(task: Pick<Task, "id" | "projectId"> & Partial<Task>): void };
const labels = { running: "调度中", paused: "已暂停调度", completed: "已验收", cancelled: "已终止" };
const reason = (e: unknown) => e instanceof Error ? e.message : String(e);

export function TeamPanel({ generation,target, client, snapshot, open }: Props) {
  const [catalog,setCatalog] = useState<import("@agentboard2/protocol").Catalog>();
  const [rosterId,choose] = useState(target?.rosterId);
  const [taskTitle,setTaskTitle] = useState(target?.taskTitle);
  const [saved,notice] = useState("");
  const [teams, setTeams] = useState<Team[]>([]);
  const [draft, setDraft] = useState(!!target && !target.id);
  const [selected, select] = useState<string | undefined>(target?.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [loadError, setLoadError] = useState<string>();
  const revision = useRef(0);
  const team = teams.find(t => t.id === selected) ?? teams[0];
  const providers = snapshot.providers.filter(p => p.enabled).map(p => ({ id: p.id, label: p.name }));
  const projects = snapshot.projects.map(p => ({ id: p.id, label: p.name }));
  const [projectId, setProject] = useState(target?.projectId ?? projects[0]?.id ?? "");
  const [providerId, setProvider] = useState(target?.providerId ?? providers.find(p => p.id === "codex")?.id ?? providers[0]?.id ?? "");
  const [goal, setGoal] = useState(target?.goal ?? "");
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [stage, setStage] = useState<{ id: string; revision?: number }>();
  const [captainControl, allow] = useState(false);
  const [name, setName] = useState("");
  const [executionPrompt, setPrompt] = useState("");
  const [feedback, setFeedback] = useState("");
  const [profile, setProfile] = useState("");
  const [templates, setTemplates] = useState<Record<string, Plan>>({});
  const [captain, configure] = useState<{ model?: string; effort?: string }>({});
  const [parallel, setParallel] = useState(6);
  const [repairs, setRepairs] = useState(0);
  const [workflow, setWorkflow] = useState<Plan["workflow"]>();
  function startReviewPlan() {
    const writer = providers.find(p => p.id === "codex")?.id ?? providerId;
    const reviewer = ["gemini", "antigravity"].find(id => id !== writer && providers.some(p => p.id === id))
      ?? providers.find(p => p.id !== writer)?.id ?? writer;
    setMembers(crossReview(writer,reviewer));
    setWorkflow({ kind: "mr-review", threshold: "P1", resume: true, trackMR: true });
    setRepairs(2); more(true); setError(undefined);
  }
  const scroll = useRef<ScrollView>(null);
  const [advanced, more] = useState(false);
  const [discard, confirm] = useState(false);
  const [overview, browse] = useState(false);
  const [filter, search] = useState("");
  const [loaded, ready] = useState(false);
  const [todo, setTodo] = useState(target?.todo);
  const [source, setSource] = useState(target?.sourceTaskId);
  const key = "agentboard2.teams.v1." + snapshot.host.id;
  const gitTeam = !!rosterId?.startsWith("org:");
  const planData = { rosterId, workflow, taskTitle, executionPrompt, goal, projectId, name, members, captain: { providerId, ...captain },
    maxRepairs: repairs, maxParallel: parallel, sourceTaskId: source };
  function applyPlan(data: Plan, asTemplate = false) {
    if (!asTemplate) {
      choose(data.rosterId); setTaskTitle(data.taskTitle);
      setGoal(data.goal); setProject(data.projectId); setName(data.name ?? ""); setSource(data.sourceTaskId);
    }
    setWorkflow(data.workflow);
    if (data.workflow) more(true);
    setPrompt(data.executionPrompt ?? "");
    setProvider(data.captain.providerId);
    configure({ model: data.captain.model, effort: data.captain.effort });
    setParallel(data.maxParallel ?? 6); setRepairs(data.maxRepairs ?? 0); setMembers(data.members);
  }

  function loadRoster(data:import("@agentboard2/protocol").Catalog,id:string) {
    const t = data.rosters.find(r=>r.id===id);
    if (!t) { setError("常驻团队已移除");return; }
    markOutdated(false);choose(id); setName(t.name);notice("");
    applyPlan({...t,projectId,goal,members:t.members.map(m=>{
      const r=data.roles.find(r=>r.id===m.roleId);
      return r ? {...m, role:r.name, providerId:r.providerId, model:r.model, effort:r.effort} : m;
    })},true);
  }
  async function saveRoster() {
    if(!catalog)return;
    const next=await client.call("team.manage",{revision:catalog.revision,change:{op:"roster",roster:{
      ...planData,shared:target?.manage ? catalog.rosters.find(r=>r.id===rosterId)?.shared : undefined,id:target?.manage ? rosterId : undefined,name:name.trim(),
    }}});
    rememberLibrary(client, next);
    setCatalog(next); choose(next.rosters.find(r=>r.name===name.trim())?.id); notice("已保存常驻团队 · "+name.trim());
  }
  useEffect(() => {
    let current = true;
    void loadLibrary(client).then(data=>{
      if (!current) return;
      setCatalog(data);
      if(target?.rosterId)loadRoster(data,target.rosterId);
      if(target?.manage)more(true);
    }).catch(e=>{if(current)setError(reason(e));});
    void AsyncStorage.getItem(key).then(raw => {
      if (!current) return;
      const local = JSON.parse(raw || "{}");
      const saved: Record<string, Plan> = Object.create(null);
      for (const [k, v] of Object.entries(local.templates ?? {})) {
        const parsed = requests["team.start"].safeParse(v);
        if (parsed.success) saved[k] = parsed.data;
      }
      setTemplates(saved);
      if (target?.profile === "mr-review") startReviewPlan();
      else if (target?.profile === "delivery") { setMembers(delivery(providerId, goal)); more(true); }
      else if (target?.profile) {
        if (saved[target.profile]) applyPlan(saved[target.profile], true);
        else setError("没有模板 " + target.profile);
      } else if (!target && local.draft) {
        applyPlan(teamDraft.parse(local.draft)); setDraft(true);
      }
    }).catch(() => setError("无法读取本机团队草稿")).finally(() => { if (current) ready(true); });
    return () => { current = false; };
  }, [key]);

  useEffect(() => {
    if (!loaded || todo || stage || target?.manage || target?.id && !draft) return;
    void AsyncStorage.setItem(key, JSON.stringify({ templates, draft: !rosterId?.startsWith("org:")&&(goal || members.length) ? planData : undefined }))
      .catch(() => setError("本机草稿保存失败"));
  }, [loaded, workflow, rosterId, taskTitle, templates, goal, members, captain, projectId, providerId, parallel, repairs, name, source, executionPrompt, key]);

  const planning = providerId === "codex" || providerId === "antigravity";
  const previousGeneration=useRef(generation);
  const [outdated,markOutdated]=useState(false);
  useEffect(()=>{
    if(previousGeneration.current===generation)return;
    previousGeneration.current=generation;
    let live=true;
    void client.call("team.library",{}).then(data=>{
      if(!live)return;
      setCatalog(data);
      if(rosterId?.startsWith("org:")&&data.references?.[rosterId]?.revision!==catalog?.references?.[rosterId]?.revision)markOutdated(true);
    }).catch(e=>{if(live)setError(reason(e));});
    return ()=>{live=false};
  },[generation,client]);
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
    const answer = await client.call("quick.ask", { providerId, model: captain.model, question: [
      '根据目标规划 2 到 6 个独立任务，只输出 JSON 数组，格式 [{"title":"角色","instruction":"明确的工作和交付物","write":false,"needs":[]}]。',
      "needs 为前置任务的从 0 开始的整数下标，只可依赖更早的任务。可并行的任务不要互相依赖。修改文件必须标记 write 为 true。",
      feedback ? "修订现有计划，保留角色、验收约束和已有分工。原计划：" + JSON.stringify(members) + "。用户反馈：" + feedback : "",
      "不要包含最终汇总，系统将自动追加。目标：" + goal,
    ].join("\n") });
    try {
      const rows = JSON.parse(answer.slice(answer.indexOf("["), answer.lastIndexOf("]") + 1));
      const parsed = requests["team.start"].parse({ projectId, goal, captain: { providerId },
        members: rows.map((m: TeamMember) => ({ title: m.title, instruction: m.instruction,
          needs: m.needs, write: m.write, role: m.role, providerId })) });
      if (parsed.members.some((m, i) => m.needs.some(n => n >= i) || new Set(m.needs).size !== m.needs.length))
        throw new Error();
      setMembers(parsed.members.map(m => {
        const old = members.find(n => n.title === m.title);
        return old ? { ...old, instruction: m.instruction, needs: m.needs, write: m.write } : m;
      }));
      setFeedback("");
    } catch { throw new Error("规划结果格式无效，请重新生成或手动添加任务"); }
  }

  function editStage(t: Team) {
    applyPlan({ goal: t.goal, projectId: t.projectId, captain: t.members.at(-1)!, workflow: t.workflow,
      executionPrompt: t.executionPrompt, maxParallel: t.maxParallel, maxRepairs: t.maxRepairs,
      members: t.members.slice(0, -1).map(m => ({ ...m, needs: m.needs.filter(i => !t.members[i].removed)
        .map(i => t.members.slice(0, i).filter(n => !n.removed).length) })).filter(m => !m.removed) });
    setStage({ id: t.id, revision: t.revision }); confirm(false);
    allow(false); setDraft(true);
  }

  async function approve() {
    const created = await client.call("team.start", { ...planData,todo,orgVersions:organizationVersions(catalog), stagedId: stage?.id, revision: stage?.revision, captainControl });
    setTodo(undefined); setStage(undefined); allow(false);choose(undefined);setTaskTitle(undefined);notice("");
    revision.current++;
    setTeams(rows => [created, ...rows.filter(t => t.id !== created.id)]);
    select(created.id);
    setDraft(false);
    scroll.current?.scrollTo({ y:0, animated:false });
    setMembers([]); setWorkflow(undefined); setRepairs(0); setProfile("");
    setGoal(""); setSource(undefined); setName(""); setPrompt(""); setFeedback(""); confirm(false);
  }

  function control(input: Omit<Params<"team.control">, "id">) {
    void run(async () => {
      const next = await client.call("team.control", { orgVersions:organizationVersions(catalog),id: team.id, revision: team.revision, ...input });
      revision.current++;
      setTeams(rows => rows.map(t => t.id === next.id ? next : t));
    });
  }

  return <RolesContext.Provider value={catalog?.roles.map(r=>({...r,displayName:displayDefinition(catalog,r)})) ?? []}><ScrollView ref={scroll} style={{ flex: 1, backgroundColor: palette.canvas }} contentContainerStyle={s.page}>
    <View style={s.row}>
      <Text accessibilityRole="header" style={s.heading}>团队协作</Text>
      <View style={{ flex: 1 }} />
      {!stage && !!teams.length && <Button onPress={() => browse(!overview)}>{overview ? "返回团队" : "团队控制台"}</Button>}
      {!stage && !!teams.length && <SettingMenu label="团队记录" value={creating ? "团队记录" : team.goal.slice(0, 22)}
        options={teams.map(t => ({ id: t.id, label: (t.staged ? "待审批" : t.manuallyCompleted ? "手动完成" : labels[t.status]) + " · " + t.goal.slice(0, 36) }))}
        disabled={busy} onSelect={id => { setTodo(undefined); select(id); setDraft(false); browse(false); setError(undefined); }} />}
      {!creating && <Button kind="primary" disabled={busy} onPress={() => { setDraft(true); browse(false); setError(undefined); }}>新建团队</Button>}
    </View>
    <ErrorText error={loadError ?? error} />
    {overview ? <>
      <Field label="查找团队" value={filter} onChange={search} placeholder="按名称、项目、目标或成员搜索" />
      {["活动团队", "已结束", "已归档"].map((section, i) => <View key={i} style={s.card}>
        <Text style={s.title}>{section}</Text>
        {teams.filter(t => (t.archived ? 2 : ["running","paused"].includes(t.status) ? 0 : 1) === i)
          .map(t => ({ t, project: projects.find(p => p.id === t.projectId)?.label }))
          .filter(({ t, project }) => [project, t.name, t.goal, ...t.members.map(m => m.role || m.title)].join(" ").toLowerCase().includes(filter.toLowerCase()))
          .map(({ t, project }) => <View key={t.id} style={s.row}>
            <View style={{ flex: 1 }}>
              <Text numberOfLines={2} style={s.body}>{t.taskTitle || t.goal}</Text>
              <Text style={s.hint}>{project} · {t.name || "临时团队"} · {t.staged ? "待审批" : t.manuallyCompleted ? "手动完成" : labels[t.status]} · {t.members.filter(m => m.submitted).length}/{t.members.filter(m => !m.removed).length}
                {t.createdAt ? " · " + new Date(t.createdAt).toLocaleString() : ""}</Text>
            </View>
            <Button onPress={() => { setTodo(undefined); select(t.id); setDraft(false); browse(false); }}>查看团队</Button>
          </View>)}
      </View>)}
    </> : creating ? <>
      <View style={s.card}>
        <Text style={s.title}>{target?.manage ? "常驻团队配置" : taskTitle || "团队目标"}</Text>
        {catalog && !stage && !target?.manage && <View style={s.row}>
          <SettingMenu label="选择常驻团队" value={catalog.rosters.filter(t=>t.id===rosterId).map(t=>displayDefinition(catalog,t))[0] || "临时组队"}
            options={[{id:"",label:"临时组队"},...catalog.rosters.map(t=>({id:t.id,label:displayDefinition(catalog,t)}))]}
            onSelect={id=>{if(id)loadRoster(catalog,id);else{choose(undefined);markOutdated(false);setName("");}}}/>
          {outdated&&<ErrorText error="组织团队已更新或移除，请重新选择团队并检查分工"/>}
          <Text style={s.hint}>{gitTeam?"Git 团队只读，运行前会重新核对版本。如需修改分工，请切换到临时组队。":rosterId?"调整只用于本次任务，不修改常驻配置。":"临时团队仅用于本次任务，可在下方保存为常驻团队。"}</Text>
        </View>}
        <View style={s.row}>
          <Text style={s.hint}>项目</Text>
          <SettingMenu label="项目" value={projects.find(p => p.id === projectId)?.label ?? "请先添加项目"}
            options={projects} disabled={!!stage || busy || !projects.length} onSelect={id => { setProject(id); setSource(undefined); }} />
          <Text style={s.hint}>负责人</Text>
          <SettingMenu label="负责人" value={providers.find(p => p.id === providerId)?.label ?? "请选择"}
            options={providers} disabled={busy || gitTeam} onSelect={id => { setProvider(id); configure({}); }} />
        </View>
        {target?.manage ? <Text style={s.hint}>在下方设置分工并保存。每次创建任务时单独填写目标。</Text> : <>
        {todo && <Text style={s.hint}>批准后，原待办将更新为团队主任务。</Text>}
        <Field label="目标与验收要求" value={goal} onChange={setGoal} multiline placeholder="例如：从性能和可靠性两个角度审查最近的提交，列出证据和修复建议" />
        <Text style={s.hint}>快速规划使用目标文本，项目会话规划可读取项目。成员共享目录，写入任务串行启动。团队默认沿用主机权限。“只读”通过任务指令要求 Agent 不修改文件，不会限制实际访问权限。</Text>
        {!planning && <Text style={s.hint}>自动规划支持 Codex 和 Antigravity，也可手动添加任务。</Text>}
        {!todo && !stage && providerId === "codex" && !members.length && <Button disabled={busy || !goal.trim() || !projectId} onPress={() => run(async () => {
          const task = await client.call("team.plan", { projectId, goal, model: captain.model });
          await AsyncStorage.setItem(key, JSON.stringify({ templates }));
          open(task);
        })}>在项目会话中规划</Button>}
        {stage && <Button kind={captainControl ? "primary" : "secondary"} onPress={() => allow(!captainControl)}>
          {captainControl ? "已允许负责人动态调整只读任务" : "允许负责人动态调整只读任务"}</Button>}
        {!members.length && <Button kind="primary" disabled={busy || !planning || !goal.trim() || !projectId}
          onPress={() => run(plan)}>{busy ? "正在规划…" : "生成协作计划"}</Button>}
        </>}
      </View>
      {!members.length && !gitTeam && <View style={s.card}>
        <View style={s.row}>
          <Text style={[s.title,{flex:1}]}>工作流模板</Text>
          <Button kind="primary" onPress={startReviewPlan}>MR 交叉评审</Button>
        </View>
        <Text style={s.hint}>开发后独立验证和审查。默认打回 P0、P1，最多修复两轮，最终由你验收。</Text>
      </View>}
      {workflow && <View style={[s.card,{borderColor:palette.accent}]}>
        <View style={s.row}>
          <Text style={[s.title,{flex:1}]}>{workflow.trackMR ? "MR" : "本地"} 交叉评审</Text>
          {!gitTeam && <Button kind="ghost" onPress={() => {setWorkflow(undefined);setRepairs(0);}}>转为普通分工</Button>}
        </View>
        <View style={s.row}>
          <SettingMenu disabled={gitTeam} label="交付方式" value={workflow.trackMR ? "创建或更新 MR" : "仅本地"}
            options={[{id:"mr",label:"创建或更新 MR"},{id:"local",label:"仅本地"}]}
            onSelect={v => setWorkflow({...workflow,trackMR:v==="mr"})} />
          <SettingMenu disabled={gitTeam} label="打回条件" value={"阻断至 " + workflow.threshold}
            options={["P0","P1","P2","P3"].map((id,i)=>({id,label:i ? "P0 至 " + id : "仅 P0"}))}
            onSelect={v=>setWorkflow({...workflow,threshold:v as typeof workflow.threshold})}/>
          <SettingMenu disabled={gitTeam} label="修复会话" value={workflow.resume ? "原会话修复" : "新会话修复"}
            options={[{id:"resume",label:"原会话修复"},{id:"new",label:"新会话修复"}]}
            onSelect={v=>setWorkflow({...workflow,resume:v==="resume"})}/>
        </View>
        <View style={s.row}>
          {members.map((m,i) => <View key={i} style={{gap:5,flex:1,minWidth:135}}>
            <Text style={s.hint}>{["开发与修复","独立验证","交叉评审"][i]}</Text>
            <SettingMenu disabled={gitTeam || !!m.roleId} label={["开发 Agent","验证 Agent","审查 Agent"][i]}
              value={m.role || providers.find(p=>p.id===m.providerId)?.label || m.providerId} options={providers}
              onSelect={providerId=>update(i,{providerId,model:undefined,effort:undefined})}/>
          </View>)}
          <View style={{gap:5,flex:1,minWidth:135}}>
            <Text style={s.hint}>自动修复上限</Text>
            <SettingMenu disabled={gitTeam} label="自动修复上限" value={repairs ? repairs+" 轮" : "仅人工处理"}
              options={[0,1,2,3,4,5].map(n=>({id:String(n),label:n ? n+" 轮" : "仅人工处理"}))}
              onSelect={v=>setRepairs(Number(v))}/>
          </View>
        </View>
        <Text style={s.hint}>{workflow.trackMR ? "批准后允许开发 Agent 推送专用分支并用已配置的工具创建或更新同仓库 MR / PR。系统通过 origin 核对版本，不自动合并。" : "仅在工作区内验证和审查，不要求提交或推送。"} 低于阈值的问题仅记录，验证失败或超限需人工处理。</Text>
        {!gitTeam && <View style={[s.row,{alignItems:"flex-start"}]}>
          <View style={{flex:1,minWidth:220}}>
            <Field label="允许修改的相对路径（每行一个目录或文件）" multiline placeholder="例如 src 或 tests"
              value={members[0]?.scope ?? ""} onChange={scope=>update(0,{scope})}/>
          </View>
          <View style={{flex:1,minWidth:220}}>
            <Field label="验证命令（每行一条）" multiline placeholder="例如 npm test"
              value={members[0]?.verify ?? ""} onChange={verify=>update(0,{verify})}/>
          </View>
        </View>}
      </View>}
      {gitTeam ? <View style={s.card}>
        <Text style={s.title}>Git · {catalog?.references?.[rosterId!]?.commit?.slice(0,8)} · 并行上限 {parallel} · 最多修复 {repairs} 次</Text>
        {!!executionPrompt && <Text style={s.hint}>{executionPrompt}</Text>}
      </View> : <View style={s.card}>
        <View style={s.row}>
          <Button onPress={() => more(!advanced)}>{advanced ? "收起设置" : "模板与调度设置"}</Button>
          {!members.length && <Button onPress={() => { setMembers(delivery(providerId, goal)); more(true); }}>质量交付模板</Button>}
          {!!Object.keys(templates).length && <SettingMenu label="加载模板" value="加载模板"
            options={Object.keys(templates).map(k => ({ id: k, label: k }))} onSelect={k => {applyPlan(templates[k], true);setProfile(k);more(true);}} />}
        </View>
        {advanced && <>
          {!target?.manage && !rosterId && <Field label="临时团队名称（可选）" value={name} onChange={setName} placeholder="默认使用团队目标" />}
          <Field label="全员执行要求" multiline value={executionPrompt} onChange={setPrompt} placeholder="例如：统一以中文提交，附验证命令和结果" />
          <Text style={s.hint}>负责人模型</Text>
          <TeamRoute key={providerId} client={client} member={{ ...captain, providerId }} change={patch => configure(v => ({ ...v, ...patch }))} />
          <View style={s.row}>
            <Text style={s.hint}>并行上限</Text>
            <SettingMenu label="并行上限" value={String(parallel)} options={Array.from({ length: 12 }, (_, i) => ({ id: String(i + 1), label: String(i + 1) }))}
              onSelect={v => setParallel(Number(v))} />
            {!workflow && <><Text style={s.hint}>自动修复上限</Text>
            <SettingMenu label="自动修复上限" value={String(repairs)} options={[0,1,2,3,4,5].map(n => ({ id: String(n), label: String(n) }))}
              onSelect={v => setRepairs(Number(v))} /></>}
          </View>
          <Text style={s.hint}>自动修复使用已通过的实现任务权限和范围。验收基于成员上报的证据和文件清单。0 表示仅人工处理。</Text>
          {!target?.manage && !stage && !todo && <>
          <Field label="本机模板名称" value={profile} onChange={setProfile} />
          <View style={s.row}>
            <Button disabled={!profile.trim() || busy||!!rosterId?.startsWith("org:")} onPress={() => run(async () => {
              if (profile.trim() === "mr-review" || profile.trim() === "delivery") throw Error("请避开内置模板名 mr-review 和 delivery");
              const parsed = requests["team.start"].parse({ ...planData, goal: "模板", sourceTaskId: undefined });
              setTemplates({ ...templates, [profile.trim()]: parsed }); notice("已保存本机模板 · " + profile.trim());
            })}>{workflow ? "保存工作流模板" : "保存当前阵容与任务"}</Button>
            {Object.hasOwn(templates, profile.trim()) && <Button onPress={() => {
              const next = { ...templates }; delete next[profile.trim()]; setTemplates(next); notice("已删除模板 · " + profile.trim()); setProfile("");
            }}>删除模板</Button>}
          </View></>}
        </>}
        {!workflow && !target?.manage && !!members.length && planning && <>
          <Field label="反馈给负责人" value={feedback} onChange={setFeedback} placeholder="例如：增加性能审查，拆分前端和后端任务" />
          <Button disabled={busy || !feedback.trim()} onPress={() => run(plan)}>按反馈重新规划</Button>
        </>}
      </View>}
      {!!members.length && <TeamGraph members={[...members, { providerId, title: "负责人汇总",
        instruction: "", write: false, needs: members.map((_, i) => i) }]} />}
      {members.map((m, i) => gitTeam ? (
        <View key={i} style={s.card}>
          <Text style={s.title}>{i + 1} · {m.title}</Text>
          <Text style={s.hint}>
            {m.role ? m.role + " · " : ""}{m.providerId} · {m.model || "默认模型"} · {m.write ? "允许写入" : "只读"}
          </Text>
          <Text style={s.hint}>{m.instruction}</Text>
          {!!m.scope && <Text style={s.hint}>范围　{m.scope}</Text>}
          {!!m.exclude && <Text style={s.hint}>排除　{m.exclude}</Text>}
          {!!m.acceptance && <Text style={s.hint}>验收　{m.acceptance}</Text>}
          {!!m.verify && <Text selectable style={s.hint}>验证　{m.verify}</Text>}
        </View>
      ) : <View key={i} style={s.card}>
        <View style={s.row}>
          <Text style={s.title}>任务 {i + 1}</Text>
          {!workflow && <Button kind="ghost" onPress={() => remove(i)}>移除</Button>}
        </View>
        <MemberFields fixed={!!workflow} client={client} snapshot={snapshot} nodes={members.slice(0, i)} member={m} change={patch => update(i, patch)} />
      </View>)}
      {catalog?.roles.filter(r=>catalog.references?.[r.id]&&members.some(m=>m.roleId===r.id)).map(r=><View key={r.id} style={s.card}>
        <Text style={s.title}>{displayDefinition(catalog,r)} · {catalog.references![r.id].commit?.slice(0,8)}</Text>
        <Text style={s.hint}>{r.persona}{"\n"}Skills：{r.skills.map(v=>v.invocation==="verify"?v.name+"（验收命令 "+v.check+"）":v.name).join("、")||"无"}　MCP：{r.mode==="inherit"?"继承执行器":r.servers.map(v=>v.alias+" ("+(v.tools.join("、")||"已授权工具")+")").join("、")||"无"}</Text>
      </View>)}
      {!!members.length && (target?.manage || !rosterId) && <View style={s.card}>
        <Field label="常驻团队名称" value={name} onChange={setName} placeholder="如 客户端审查组"/>
        <Button disabled={!catalog||busy||!name.trim()} onPress={()=>run(saveRoster)}>{target?.manage && rosterId ? "更新常驻配置" : "保存为常驻团队"}</Button>
      </View>}
      {!!saved && <Text style={s.hint}>{saved}</Text>}
      <View style={s.row}>
        {!gitTeam && !workflow && <Button disabled={busy || members.length >= 48} onPress={() => setMembers([...members, {
          title: "", instruction: "", providerId, needs: [], write: false,
        }])}>添加任务</Button>}
        {!target?.manage && !!members.length && <Button kind="primary" disabled={busy || outdated || !projectId || !goal.trim() || !providerId ||
          (!!workflow && (!members[0]?.scope?.trim() || !members[0]?.verify?.trim())) ||
          members.some(m => !m.title.trim() || !m.instruction.trim() || !m.providerId)}
          onPress={() => run(approve)}>批准并运行</Button>}
      </View>
      {!!stage && <Button kind="ghost" disabled={busy} onPress={() => { setStage(undefined); setDraft(false); setMembers([]); setWorkflow(undefined); setGoal(""); }}>返回审批页</Button>}
      {(!!members.length || !!stage) && <Button disabled={busy} kind="ghost" onPress={() => {
        if (!discard) { confirm(true); return; }
        setWorkflow(undefined); setRepairs(0);
        if (stage) {
          void run(async () => {
            await client.call("team.control", { id: stage.id, action: "archive", revision: stage.revision });
            setStage(undefined); setMembers([]); setGoal(""); setDraft(false); confirm(false);
          });
          return;
        }
        setTodo(undefined); setMembers([]); setGoal(""); setSource(undefined); setFeedback(""); setName(""); setDraft(false); confirm(false);
      }}>{discard ? "确认放弃草稿" : "放弃本次计划"}</Button>}
      <ErrorText error={error} />
      {!target?.manage && !!members.length && <Text style={s.hint}>全部成员提交后，负责人将自动汇总并交给你验收。</Text>}
    </> : team.staged ? <View style={s.card}>
      <Text style={s.title}>等待审批 · {team.goal}</Text>
      {team.pendingDecision && <Text style={s.hint}>负责人建议放弃本次计划并归档，请确认。</Text>}
      {team.members.length > 1 && <TeamGraph members={team.members} />}
      <View style={s.row}>
        <Button kind="primary" disabled={busy} onPress={() => editStage(team)}>审查和编辑计划</Button>
        <Button onPress={() => team.captainTaskId && open({ id: team.captainTaskId, projectId: team.projectId })}>返回对话修改</Button>
        <Button disabled={busy} onPress={() => discard ? control({ action: "archive" }) : confirm(true)}>
          {discard ? "确认放弃并归档" : "放弃本次计划"}</Button>
      </View>
    </View> : <><TeamConsole key={team.id} client={client} team={team} snapshot={snapshot} open={open} busy={busy} act={control} />
      {!team.rosterId && <Button onPress={()=>{editStage(team);setStage(undefined);choose(undefined);setName(team.name||"");more(true);}}>复用此计划并保存为常驻团队</Button>}</>}
  </ScrollView></RolesContext.Provider>;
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
