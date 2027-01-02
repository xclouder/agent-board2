import { teamMember, type Team, requests, splitTeamPlan, type Catalog, type TeamMember, type TeamMode } from "@agentboard2/protocol";

export const modes: Record<TeamMode, {name:string; hint:string}> = {
  fixed:{name:"固定流程",hint:"描述必须经过的步骤。按依赖和验收结果派发，执行方法交给成员。"},
  temporary:{name:"临时组队",hint:"输入目标，由规划助手分工。运行时可增补成员、调整任务，满意后保存为团队。"},
  autonomous:{name:"自主协作",hint:"先启动一名协调者。专家只在收到请求后加入，独立会话完成后自动回信。"},
};

export function roleChoices(project:TeamMember[], catalog?:Catalog) {
  const roles = (catalog?.roles ?? []).map((r):TeamMember => ({
    roleId:r.id, role:r.name, title:r.name, providerId:r.providerId, model:r.model, effort:r.effort,
    write:false, needs:[], instruction:r.persona?.slice(0,1200) || r.name,
  }));
  return [...project.flatMap(m => {
    const bound = roles.find(r => r.roleId === m.roleId);
    return m.roleId ? bound ? [{...m,...bound}] : [] : [m];
  }), ...roles.filter(r=>!project.some(m=>m.roleId===r.roleId))];
}

export function bindProfile(m: TeamMember, choices:TeamMember[]):TeamMember {
  if (!m.role || m.roleId) return m;
  const match = choices.find(r=>r.role?.trim().toLowerCase() === m.role?.trim().toLowerCase());
  if (!match) return m;
  return {...m, role:match.role, roleId:match.roleId, providerId:match.providerId, model:match.model,
    effort:match.effort, persona:match.roleId ? undefined : match.persona, policy:match.policy,
    resource:match.resource, capacity:match.capacity, group:match.group};
}

// A requester's next turn consumed the expert reply. Replay that relation as
// a prerequisite and discard session IDs, transcripts and progress.
export function fixedSteps(team:Team) {
  const nodes=team.members.slice(0,-1);
  const result:TeamMember[]=[];
  const mapped=new Map<number,number>(), visiting=new Set<number>();
  function add(i:number):number {
    if (mapped.has(i)) return mapped.get(i)!;
    if (visiting.has(i)) throw Error("存在循环等待，无法保存");
    visiting.add(i);
    const m=nodes[i];
    const incoming=[...m.needs,...nodes.flatMap((n,j)=>n.requestedBy?.includes(i)?[j]:[])];
    const needs=[...new Set(incoming.filter(j=>!nodes[j].removed).map(add))];
    const step=teamMember.parse({...m,needs,standby:false});
    const pos=result.push(step)-1;
    mapped.set(i,pos);
    visiting.delete(i);
    return pos;
  }
  nodes.forEach((m,i)=>{if(!m.removed)add(i);});
  if (result.length>48) throw Error("超过固定流程 48 个步骤上限");
  splitTeamPlan("fixed",result);
  return result;
}

export async function designTeam(input:{
  mode:TeamMode; projectId:string; goal:string; providerId:string; feedback:string;
  choices:TeamMember[]; members:TeamMember[]; enabled:string[];
}, ask:(question:string)=>Promise<string>) {
  const {mode,goal,projectId,providerId,choices,members,feedback} = input;
  const prompt = [
    "你是团队流程设计师。仅生成 JSON 数组，不执行任务。每项包含 title、role、persona、instruction、write 布尔值和 needs 整数数组。不要生成脚本或最终汇总。",
    "按职责优先复用以下角色的准确名称，不匹配就创建角色名并提供通用 persona，不要包含本次目标、凭据和路径。",
    JSON.stringify(choices.slice(0,80).map(m=>[m.role,m.group,m.instruction.slice(0,100)])),
    mode==="autonomous" ? "第一项是主协调者，负责分析并按需召唤专家。之后列出候选专家及能力，均只读，所有 needs 为空。" :
      "生成 1 到 12 个任务，needs 从 0 开始，只能依赖更早任务。需要修改文件必须标记 write=true。"+modes[mode].hint,
    feedback && "按反馈修订："+feedback+"，当前分工："+JSON.stringify(members),
    "用户目标："+goal,
  ].filter(Boolean).join("\n");
  let correction="";
  for (let attempt=0;attempt<3;attempt++) {
    const answer=await ask(prompt+correction);
    try {
      const rows:unknown=JSON.parse(answer.slice(answer.indexOf("["),answer.lastIndexOf("]")+1));
      if (!Array.isArray(rows)) throw Error("缺少任务列表");
      const plan=requests["team.start"].parse({projectId,goal,mode,captain:{providerId},
        members:rows.map((m,i)=>{
          const old=members.find(n=>n.title===m.title);
          return bindProfile({providerId,role:m.role || m.title,persona:m.persona,...old,
            title:m.title,instruction:m.instruction,needs:m.needs,write:m.write,
            standby:mode==="autonomous" && i>0},choices);
        })});
      splitTeamPlan(mode,plan.members);
      for (const m of plan.members) if(!input.enabled.includes(m.providerId)) throw Error(m.providerId+" 未启用");
      return plan.members;
    } catch (e) {
      const reason=(e instanceof Error?e.message:String(e)).slice(0,400);
      if (attempt===2) throw Error("计划未通过校验，请补充目标或角色约束后重试。"+reason);
      correction="\n上次配置："+answer.slice(0,6000)+"\n请修正错误并重新输出完整数组："+reason;
    }
  }
  throw Error("规划失败");
}
