import { CanvasEditor,CanvasExecution } from "./TeamCanvas";
import { Definitions,resolveMembers } from "./TaskPreview";
import { fixedSteps, bindProfile, designTeam, modes, roleChoices } from "./teamPlanning";
import { defaultDesignerPrompt, type WorkflowDesigner, splitTeamPlan, teamMember, type TeamMode } from "@agentboard2/protocol";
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
import { errorAfterTeamRefresh } from "./teamRefresh";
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
  const [draft, setDraft] = useState(!target?.id);
  const [legacy,showLegacy]=useState(!!target?.profile);
  const [editingCanvas,editCanvas]=useState(target?.manage?target.rosterId||"":undefined);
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
  const [mode, setMode] = useState<TeamMode>("temporary");
  const [projectRoles, setProjectRoles] = useState<TeamMember[]>([]);
  const [auto, setAuto] = useState(false);
  const [editing, setEditing] = useState<number>();
  const choices = roleChoices(projectRoles,catalog);
  useEffect(()=>{
    let current=true;
    setProjectRoles([]);
    if (projectId) void client.call("team.library",{projectId}).then(data=>{
      if(current) setProjectRoles(data.projectRoles ?? []);
    }).catch(e=>{ if(current)setError(reason(e)); });
    return ()=>{current=false;};
  },[client,projectId,draft]);
  function coordinator():TeamMember {
    return {title:"协调任务",role:"协调者",providerId,needs:[],write:false,
      instruction:"分析目标，按需召唤专家。收齐证据后交付综合结论。"};
  }
  const converted=useRef<{base:TeamMember[]; pool:TeamMember[]}|undefined>(undefined);
  function changeMode(next:TeamMode) {
    if (mode===next) return;
    setAuto(false);setEditing(undefined);setMode(next);allow(false);
    if (next==="autonomous") {
      if (members.length) {
        const pool=[coordinator(),...members.map(asExpert)];
        converted.current={base:members,pool};
        setMembers(pool);
      }
    } else if (mode==="autonomous") {
      setMembers(converted.current?.pool===members ? converted.current.base : members.map(m=>({...m,standby:false})));
      converted.current=undefined;
    }
  }
  function asExpert(m:TeamMember):TeamMember {
    return {roleId:m.roleId,role:m.role||m.title,providerId:m.providerId,model:m.model,effort:m.effort,
      title:m.role||m.title,instruction:m.persona||m.instruction,persona:m.persona,policy:m.policy,
      capacity:m.capacity,group:m.group,resource:m.resource,needs:[],standby:true,write:false};
  }
  const groups=[...new Set(choices.flatMap(m=>m.group?[m.group]:[]))];
  function addGroup(group:string) {
    const base=mode==="autonomous" && !members.length ? [coordinator()] : members;
    const key=(m:TeamMember)=>m.roleId || (m.role||m.title).trim().toLowerCase();
    const present=new Set(base.filter((m,i)=>m.standby || (mode==="autonomous" && i>0)).map(key));
    const extra=choices.filter(m=>m.group===group && !present.has(key(m))).map(asExpert);
    if (base.length+extra.length>48) {setError("成员超出 48 人上限，请单独选择");return;}
    setMembers([...base,...extra]); setEditing(undefined);
  }
  function addExpert(m:TeamMember) {
    const base=mode==="autonomous" && !members.length ? [coordinator()] : members;
    setMembers([...base,asExpert(m)]);setEditing(base.length);
  }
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
    setMode("fixed");setAuto(false);setMembers(crossReview(writer,reviewer));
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
  const key = "agentboard2.teams.v2." + snapshot.host.id;
  const gitTeam = !!rosterId?.startsWith("org:");
  const planData = { mode, rosterId, workflow, taskTitle, executionPrompt, goal, projectId, name, members, captain: { providerId, ...captain },
    maxRepairs: repairs, maxParallel: parallel, sourceTaskId: source };
  function applyPlan(data: Plan, asTemplate = false) {
    if (!asTemplate) {
      choose(data.rosterId); setTaskTitle(data.taskTitle);
      setGoal(data.goal); setProject(data.projectId); setName(data.name ?? ""); setSource(data.sourceTaskId);
    }
    setMode(data.workflow?"fixed":data.mode??"temporary"); setAuto(false);setEditing(undefined);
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
    splitTeamPlan(mode,members);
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
      if(target?.manage && target.rosterId && !data.rosters.some(r=>r.id===target.rosterId)){
        editCanvas(undefined); setError("团队已移除");
      }else if(target?.manage && target.rosterId && !data.rosters.find(r=>r.id===target.rosterId)?.canvas){
        editCanvas(undefined);showLegacy(true);loadRoster(data,target.rosterId);
      }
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
      else if (target?.profile === "delivery") { setMode("fixed"); setMembers(delivery(providerId, goal)); more(true); }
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
    if (!legacy || !loaded || todo || stage || target?.manage || target?.id && !draft) return;
    void AsyncStorage.setItem(key, JSON.stringify({ templates, draft: !rosterId?.startsWith("org:")&&(goal || members.length) ? planData : undefined }))
      .catch(() => setError("本机草稿保存失败"));
  }, [legacy, loaded, mode, workflow, rosterId, taskTitle, templates, goal, members, captain, projectId, providerId, parallel, repairs, name, source, executionPrompt, key]);

  const [designer,setDesigner] = useState<WorkflowDesigner>();
  const [designerDraft,editDesigner] = useState<WorkflowDesigner>();
  const [designerError,designerFail] = useState("");
  useEffect(()=>{
    let current=true;
    setDesigner(undefined); editDesigner(undefined); designerFail("");
    if (mode==="fixed") void client.call("team.designer",{}).then(config=>{
      if(current) setDesigner(config);
    }).catch(e=>{if(current)designerFail(reason(e));});
    return ()=>{current=false;};
  },[mode,client]);
  const fixed = mode==="fixed";
  const plannerId = fixed ? designer?.providerId : providerId;
  const available = providers.some(p=>p.id===plannerId);
  const planning = available && (plannerId==="codex" || plannerId==="antigravity") &&
    !(fixed && (designer?.effort==="persistent" || (plannerId==="antigravity" && designer?.effort)));
  const designerBusy = fixed && (!!designerDraft || !available);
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
        if (!stopped && request === revision.current) {
          setTeams(result);
          setLoadError(undefined);
          setError(errorAfterTeamRefresh);
        }
      } catch (e) {
        if (!stopped && request === revision.current) setLoadError(reason(e));
      }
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
    setEditing(undefined);
    setMembers(rows => rows.filter((_, i) => i !== index).map(m => ({
      ...m, needs: m.needs.filter(n => n !== index).map(n => n > index ? n - 1 : n),
    })));
  }

  async function plan() {
    if (!planning || designerBusy || (plannerId!=="codex" && plannerId!=="antigravity")) return;
    const next=await designTeam({mode,projectId,providerId,goal,choices,members,feedback,enabled:providers.map(p=>p.id)},
      question=>client.call("quick.ask",{providerId:plannerId,model:fixed?designer?.model:captain.model,
        effort:fixed?designer?.effort:undefined,question:fixed?designer!.prompt+"\n"+question:question}));
    setMembers(next); setFeedback("");setEditing(undefined);
    if (auto && !members.length && !stage && !todo && !rosterId && !target?.manage) {
      setAuto(false);
      if (next.some(n=>n.write || n.roleId)) notice("计划涉及写入或角色工具，请核对后批准运行。");
      else await approve(next);
    }
  }

  function editStage(t: Team, profiles:TeamMember[]=[]) {
    applyPlan({ mode:t.mode, goal: t.goal, projectId: t.projectId, captain: t.members.at(-1)!, workflow: t.workflow,
      executionPrompt: t.executionPrompt, maxParallel: t.maxParallel, maxRepairs: t.maxRepairs,
      members: t.mode==="autonomous" && !t.staged
        ? [teamMember.parse(t.members[0]),...(t.experts??[])]
        : [...t.members.slice(0,-1).filter(m=>!m.removed && !m.requestedBy).map(m=>{
            const clean=teamMember.parse({...m,needs:m.needs.filter(i=>!t.members[i].removed && !t.members[i].requestedBy)
              .map(i=>t.members.slice(0,i).filter(n=>!n.removed && !n.requestedBy).length)});
            return t.staged ? bindProfile(clean,profiles) : clean;
          }),...(t.experts??[])] });
    setStage({ id: t.id, revision: t.revision }); confirm(false);
    allow(false); setDraft(true);
  }

  async function approve(rows=members) {
    splitTeamPlan(mode,rows);
    const created = await client.call("team.start", { ...planData,members:rows,todo,orgVersions:organizationVersions(catalog), stagedId: stage?.id, revision: stage?.revision, captainControl });
    setMode("temporary");setAuto(false);setEditing(undefined);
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

  const picked=catalog?.rosters.find(r=>r.id===rosterId);
  if(editingCanvas!==undefined && catalog && snapshot.capabilities?.teamCanvas) return <CanvasEditor
    client={client} db={catalog} roster={catalog.rosters.find(r=>r.id===editingCanvas)} goal={goal}
    close={()=>{editCanvas(undefined);setDraft(true);showLegacy(false);}}
    saved={(next,id)=>{setCatalog(next);choose(id);editCanvas(undefined);showLegacy(false);setDraft(true);browse(false);notice("已保存团队");}} />;
  if(!creating && !overview && team.canvas && team.flow)return <CanvasExecution key={team.id}
    canvas={team.canvas} flow={team.flow} team={team} task={snapshot.tasks.find(task=>task.id===team.members[team.flow!.active]?.taskId)} members={team.members} name={team.name||team.goal} goal={team.goal}
    busy={busy} error={loadError??error} act={control} open={id=>open({id,projectId:team.projectId})} back={()=>browse(true)}/>;
  return <RolesContext.Provider value={catalog?.roles.map(r=>({...r,displayName:displayDefinition(catalog,r)})) ?? []}><ScrollView ref={scroll} style={{ flex: 1, backgroundColor: palette.canvas }} contentContainerStyle={s.page}>
    <View style={s.row}>
      <Text accessibilityRole="header" style={s.heading}>团队协作</Text>
      <View style={{ flex: 1 }} />
      {!stage && !!teams.length && <Button onPress={() => browse(!overview)}>{overview ? "返回团队" : "团队控制台"}</Button>}
      {!stage && !!teams.length && <SettingMenu label="团队记录" value={creating ? "团队记录" : team.goal.slice(0, 22)}
        options={teams.map(t => ({ id: t.id, label: (t.queued ? "待启动" : t.staged ? "待审批" : t.manuallyCompleted ? "手动完成" : labels[t.status]) + " · " + t.goal.slice(0, 36) }))}
        disabled={busy} onSelect={id => { setTodo(undefined); select(id); setDraft(false); browse(false); setError(undefined); }} />}
      {(!creating||overview)&&<Button disabled={busy} onPress={()=>{setDraft(true);browse(false);showLegacy(false);setError(undefined)}}>发起任务</Button>}
      {!stage&&<Button kind="primary" disabled={busy||!catalog||!snapshot.capabilities?.teamCanvas} onPress={()=>{editCanvas("");setError(undefined);}}>＋ 创建团队</Button>}
    </View>
    <ErrorText error={loadError ?? error} />
    {!snapshot.capabilities?.teamCanvas&&<Text style={s.hint}>请更新主机以使用团队画布。</Text>}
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
              <Text style={s.hint}>{project} · {t.name || "团队任务"} · {t.queued ? "待启动" : t.flow?.outcome==="issues"?"带问题结束":t.staged ? "待审批" : t.manuallyCompleted ? "手动完成" : labels[t.status]} · {t.members.filter(m => m.submitted).length}/{t.members.filter(m => !m.removed).length}
                {t.createdAt ? " · " + new Date(t.createdAt).toLocaleString() : ""}</Text>
            </View>
            <Button onPress={() => { setTodo(undefined); select(t.id); setDraft(false); browse(false); }}>查看团队</Button>
          </View>)}
      </View>)}
    </> : creating && !legacy && !stage ? <View style={s.card}>
      <Text style={s.title}>选择团队</Text>
      {!!saved&&<Text style={s.hint}>{saved}</Text>}
      {catalog&&<Definitions mode="team" db={catalog} value={rosterId||""} choose={id=>{choose(id);notice("");}}/>}
      {!!picked?.canvas&&<Button onPress={()=>editCanvas(picked.id)}>{catalog?.references?.[picked.id]?"查看团队":"编辑团队"}</Button>}
      <SettingMenu label="项目" value={projects.find(p=>p.id===projectId)?.label||"选择项目"} options={projects} onSelect={setProject}/>
      <Field label="目标与验收要求" value={goal} onChange={setGoal} multiline placeholder="想做什么？希望得到什么结果？"/>
      <Button kind="primary" disabled={busy||!goal.trim()||!picked||!projectId} onPress={()=>run(async()=>{
        if(!picked||!catalog)return;
        const created=await client.call("team.start",{...picked,rosterId:picked.id,members:resolveMembers(catalog,picked),orgVersions:organizationVersions(catalog),goal,projectId,taskTitle,todo,sourceTaskId:source});
        revision.current++; setTeams(rows=>[created,...rows.filter(r=>r.id!==created.id)]);
        select(created.id);setDraft(false);setGoal("");setSource(undefined);setTodo(undefined);setTaskTitle(undefined);notice("");
      })}>开始执行</Button>
    </View> : creating ? <>
      <View style={s.card}>
        <View style={s.row}>
          {(Object.keys(modes) as TeamMode[]).filter(k=>k!=="temporary").map(k=><Button key={k} kind={mode===k?"primary":"secondary"}
            disabled={busy||gitTeam||!!workflow||!!stage} onPress={()=>changeMode(k)}>{modes[k].name}</Button>)}
        </View>
        <Text style={s.hint}>{modes[mode].hint}</Text>
        <Text style={s.title}>{target?.manage ? "常驻团队配置" : taskTitle || "团队目标"}</Text>
        {outdated&&<ErrorText error="组织团队已更新或移除，请重新选择团队并检查分工"/>}
        <View style={s.row}>
          <Text style={s.hint}>项目</Text>
          <SettingMenu label="项目" value={projects.find(p => p.id === projectId)?.label ?? "请先添加项目"}
            options={projects} disabled={!!stage || busy || !projects.length} onSelect={id => { setProjectRoles([]); setProject(id); setSource(undefined); }} />
          <Text style={s.hint}>负责人</Text>
          <SettingMenu label="负责人" value={providers.find(p => p.id === providerId)?.label ?? "请选择"}
            options={providers} disabled={busy || gitTeam} onSelect={id => { setProvider(id); configure({}); }} />
        </View>
        {fixed && !stage && !workflow && !gitTeam && <View style={s.card}>
          <View style={s.row}>
            <Text style={s.title}>内置 Agent · 流程设计师</Text>
            {designer && !designerDraft && <Button disabled={busy} onPress={()=>editDesigner(designer)}>设置流程设计师</Button>}
          </View>
          <ErrorText error={designerError}/>
          {designer && <Text style={s.hint}>{[providers.find(p=>p.id===designer.providerId)?.label || designer.providerId,
            designer.model || "默认模型",designer.effort || "默认强度"].join(" · ")}　{available?"":"执行器未启用"}</Text>}
          {designerDraft && <>
            <Text style={s.hint}>适用于这台工程机上新发起的固定流程规划。不会修改负责人和成员，也不随团队分享。</Text>
            <SettingMenu label="设计师执行器" value={providers.find(p=>p.id===designerDraft.providerId)?.label || designerDraft.providerId}
              options={providers} disabled={busy} onSelect={id=>editDesigner({providerId:id,prompt:designerDraft.prompt})}/>
            <TeamRoute key={designerDraft.providerId} client={client} member={designerDraft}
              change={patch=>editDesigner(d=>d && {...d,...patch})}/>
            <Field label="设计师提示词" value={designerDraft.prompt} multiline onChange={prompt=>editDesigner({...designerDraft,prompt})}/>
            <View style={s.row}>
              <Button kind="primary" disabled={busy || !designerDraft.prompt.trim() || designerDraft.prompt.length>4000}
                onPress={()=>run(async()=>{
                  const value=await client.call("team.configureDesigner",designerDraft);
                  setDesigner(value);editDesigner(undefined);
                })}>保存设计师设置</Button>
              <Button disabled={busy} onPress={()=>editDesigner({...designerDraft,prompt:defaultDesignerPrompt})}>恢复默认提示词</Button>
              <Button kind="ghost" disabled={busy} onPress={()=>editDesigner(undefined)}>取消</Button>
            </View>
          </>}
        </View>}
        {target?.manage ? <Text style={s.hint}>在下方设置分工并保存。每次创建任务时单独填写目标。</Text> : <>
        {todo && <Text style={s.hint}>批准后，原待办将更新为团队主任务。</Text>}
        <Field label="目标与验收要求" value={goal} onChange={setGoal} multiline placeholder="例如：从性能和可靠性两个角度审查最近的提交，列出证据和修复建议" />
        <Text style={s.hint}>快速规划使用目标文本，项目会话规划可读取项目。成员共享目录，写入任务串行启动。团队默认沿用主机权限。“只读”通过任务指令要求 Agent 不修改文件，不会限制实际访问权限。</Text>
        {!planning && <Text style={s.hint}>当前设置不支持快速规划，请使用项目会话或手动添加任务。</Text>}
        {!todo && !stage && !!providerId && !members.length && <Button disabled={busy || designerBusy || !goal.trim() || !projectId} onPress={() => run(async () => {
          const task = await client.call("team.plan", { projectId, goal, mode, providerId, model: captain.model, effort:captain.effort });
          await AsyncStorage.setItem(key, JSON.stringify({ templates }));
          open(task);
        })}>{mode==="fixed"?"与流程设计师对话":"在项目会话中规划"}</Button>}
        {stage && mode==="temporary" && <Button kind={captainControl ? "primary" : "secondary"} onPress={() => allow(!captainControl)}>
          {captainControl ? "已允许负责人动态调整只读任务" : "允许负责人动态调整只读任务"}</Button>}
        {!members.length && !todo && !stage && !rosterId && planning && <Button kind={auto?"primary":"ghost"}
          disabled={busy} onPress={()=>setAuto(!auto)}>{auto?"快速规划后自动启动只读任务":"先确认再执行 · 点击开启只读计划自动启动"}</Button>}
        {!members.length && <Button kind="primary" disabled={busy || designerBusy || !planning || !goal.trim() || !projectId}
          onPress={() => run(plan)}>{busy ? "正在规划…" : "生成协作计划"}</Button>}
        </>}
      </View>
      {!workflow && !gitTeam && (mode==="autonomous" || !!members.length) && <View style={s.card}>
        <Text style={s.title}>按需召唤 · 候选专家</Text>
        <Text style={s.hint}>候选人不会提前启动。支持团队工具的成员可发起咨询或委派。首选项目角色，确认运行后保存新角色。</Text>
        <View style={s.row}>
          {groups.length>0 && <SettingMenu label="加入能力小组" value="加入能力小组"
            options={groups.map(g=>({id:g,label:g}))} onSelect={addGroup}/>}
          {choices.length>0 && <SettingMenu label="选择已有角色" value="选择已有角色"
            options={choices.map((m,i)=>({id:String(i),label:(i<projectRoles.length?"项目 · ":"")+m.role+" · "+m.providerId}))}
            disabled={members.length>=47} onSelect={id=>addExpert(choices[Number(id)])}/>}
          <Button disabled={members.length>=47} onPress={()=>addExpert({title:"",instruction:"",providerId,needs:[],write:false})}>新增专家</Button>
        </View>
      </View>}
      {!members.length && mode!=="autonomous" && !gitTeam && <View style={s.card}>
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
          {!members.length && mode!=="autonomous" && <Button onPress={() => { setMode("fixed");setMembers(delivery(providerId, goal)); more(true); }}>质量交付模板</Button>}
          {!!Object.keys(templates).length && <SettingMenu label="加载模板" value="加载模板"
            options={Object.keys(templates).map(k => ({ id: k, label: k }))} onSelect={k => {applyPlan(templates[k], true);setProfile(k);more(true);}} />}
        </View>
        {advanced && <>
          {!target?.manage && !rosterId && <Field label="团队名称（可选）" value={name} onChange={setName} placeholder="默认使用团队目标" />}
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
              splitTeamPlan(mode,parsed.members);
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
      {!!members.length && <TeamGraph members={[...members.filter((m,i)=>!m.standby && (mode!=="autonomous"||i===0)), { providerId, title: "负责人汇总",
        instruction: "", write: false, needs: members.flatMap((m,i)=>!m.standby && (mode!=="autonomous"||i===0)?[i]:[]) }]}
        edit={gitTeam||workflow?undefined:setEditing} toggle={gitTeam||workflow?undefined:(i,n)=>update(i,{needs:members[i].needs.includes(n)?members[i].needs.filter(k=>k!==n):[...members[i].needs,n]})}/>}
      {editing!==undefined && <View style={s.row}><Button onPress={()=>setEditing(undefined)}>显示全部任务和专家</Button>
        {members.map((m,i)=><Button key={i} kind={editing===i?"primary":"ghost"} onPress={()=>setEditing(i)}>{m.title||"未命名"}</Button>)}</View>}
      {members.map((m, i) => editing!==undefined && editing!==i ? null : gitTeam ? (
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
          <Text style={s.title}>{m.standby || (mode==="autonomous" && i>0) ? "候选专家" : "任务 "+(i+1)}</Text>
          {!workflow && (mode!=="autonomous" || i>0 || members.length===1) && <Button kind="ghost" onPress={() => remove(i)}>移除</Button>}
        </View>
        {!workflow && <View style={s.row}>
          <SettingMenu label="角色并发上限" value={"并发 "+(m.capacity??1)} options={Array.from({length:12},(_,i)=>({id:String(i+1),label:String(i+1)}))} onSelect={v=>update(i,{capacity:Number(v)})}/>
          <Field label="独占资源（可选）" value={m.resource??""} onChange={v=>update(i,{resource:v||undefined})} placeholder="如 手机 A"/>
          <Field label="能力小组（可选）" value={m.group??""} onChange={v=>update(i,{group:v||undefined})} placeholder="如 性能分析"/>
        </View>}
        {m.standby || (mode==="autonomous" && i>0) ? <>
          <Field label="专家名称" value={m.role||m.title} onChange={v=>update(i,{role:v,title:v,roleId:undefined})}/>
          <Field multiline label="能力与职责" value={m.instruction} onChange={v=>update(i,{instruction:v,persona:m.roleId?undefined:v.slice(0,2000)})}/>
          <SettingMenu label="执行 Agent" disabled={!!m.roleId} options={providers} value={m.providerId} onSelect={v=>update(i,{providerId:v,model:undefined,effort:undefined})}/>
        </> : <MemberFields fixed={!!workflow} client={client} snapshot={snapshot} nodes={members.slice(0, i)} member={m} change={patch => update(i, patch)} />}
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
        {!gitTeam && !workflow && mode!=="autonomous" && <Button disabled={busy || members.length >= 48} onPress={() => {const next=members.filter(m=>!m.standby);setEditing(next.length);setMembers([...next,{title:"",instruction:"",providerId,needs:[],write:false},...members.filter(m=>m.standby)]);}}>添加任务</Button>}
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
      {team.mode==="autonomous" && team.members.length>1 && <Text style={s.hint}>仅启动第一项协调任务，其余成员为候选专家，按需加入。</Text>}
      <View style={s.row}>
        <Button kind="primary" disabled={busy||team.members.length<2} onPress={() => run(async()=>{
          const library=await client.call("team.library",{projectId:team.projectId});
          setCatalog(library);
          editStage(team,roleChoices(library.projectRoles??[],library));
        })}>审查和编辑计划</Button>
        <Button onPress={() => { const id=team.designerTaskId ?? team.captainTaskId; if(id)open({id,projectId:team.projectId}); }}>返回对话修改</Button>
        <Button disabled={busy} onPress={() => discard ? control({ action: "archive" }) : confirm(true)}>
          {discard ? "确认放弃并归档" : "放弃本次计划"}</Button>
      </View>
    </View> : <><TeamConsole key={team.id} client={client} team={team} snapshot={snapshot} open={open} busy={busy} act={control} />
      {!team.workflow && team.status==="completed" && <Button onPress={()=>run(async()=>{
        applyPlan({mode:"fixed",goal:team.goal,projectId:team.projectId,captain:team.members.at(-1)!,
          members:fixedSteps(team),executionPrompt:team.executionPrompt,maxParallel:team.maxParallel});
        setStage(undefined);allow(false);showLegacy(true);setDraft(true);more(true);
        notice("已将专家回信转为前置步骤。请核对任务中的具体资料，再保存为常驻团队。");
      })}>将本次协作转为固定流程</Button>}
      {!team.rosterId && <Button onPress={()=>{editStage(team);showLegacy(true);setStage(undefined);choose(undefined);setName(team.name||"");more(true);}}>复用此计划并保存为常驻团队</Button>}</>}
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
