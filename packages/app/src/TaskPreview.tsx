import { modes as teamModes } from "./teamPlanning";
import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Catalog, Role, Roster } from "@agentboard2/protocol";
import { ComposerIcon } from "./ComposerIcons";
import { TeamGraph } from "./TeamGraph";
import { Field, palette as p } from "./ui";

export type Mode = "agent" | "role" | "team";
const modes = [
  ["agent","直接执行","bot"], ["role","使用角色","user"], ["team","团队协作","fork"],
] as const;

function origin(db: Catalog, id: string) {
  const ref = db.references?.[id];
  if (!ref) return db.origins?.[id]?.name || "个人";
  return db.sources.some(source => source.id === ref.id) ? "个人 · @" + ref.scope : "组织 · " + ref.name;
}

export function ModeTabs({mode, change}: {mode:Mode; change(value:Mode):void}) {
  return <View style={s.tabs}>{modes.map(([id,label,icon]) =>
    <Pressable key={id} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{selected:id===mode}}
      onPress={()=>change(id)} style={[s.tab,id===mode && s.on]}>
      <ComposerIcon name={icon} color={id===mode?p.accent:p.secondary}/>
      <Text style={{fontSize:13,color:id===mode?p.accent:p.secondary}}>{label}</Text>
    </Pressable>)}</View>;
}

export function Definitions({db,mode,value,choose}: {
  db:Catalog;mode:Mode;value:string;choose(id:string):void;
}) {
  const [query,search]=useState("");
  const items=mode==="role"?db.roles:db.rosters;
  const list=items.filter(item=>[item.name,origin(db,item.id),db.references?.[item.id]?.scope].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  function card(id:string,name:string,desc:string,source:string) {
    const active=value===id;
    return <Pressable key={id} accessibilityRole="button" accessibilityLabel={name+" · "+source}
      accessibilityState={{selected:active}} onPress={()=>choose(id)}
      style={({pressed})=>[s.card,(pressed||active)&&s.selected]}>
      <View style={s.row}>
        <Text style={[s.bold,{flex:1}]}>{name}</Text>
        <Text style={[s.tag,source.startsWith("组织")&&s.org]}>{source}</Text>
        {active&&<ComposerIcon name="check" color={p.accent}/>}
      </View>
      <Text numberOfLines={2} style={s.hint}>{desc}</Text>
    </Pressable>;
  }
  return <View style={s.stack}>
    {items.length>5 && <Field label="筛选" placeholder="名称、组织或命名空间" value={query} onChange={search}/>}
    {list.map(item=>card(item.id,item.name,"members" in item?
      item.members.map(m=>m.title).join(" · "):[item.providerId,item.model||"默认模型",item.persona].filter(Boolean).join(" · "),origin(db,item.id)))}
    {!list.length && <Text style={s.hint}>{query?"没有匹配的配置":"暂无可用配置，请在「设置 → 能力库」添加或同步来源。"}</Text>}
    {mode==="team"&&card("","临时组队","根据任务目标规划成员和分工","本次任务")}
  </View>;
}

export function resolveMembers(db: Catalog, team: Roster) {
  return team.members.map(member=>{
    const role=db.roles.find(r=>r.id===member.roleId);
    return role?{...member,role:role.name,providerId:role.providerId,model:role.model,effort:role.effort}:member;
  });
}

function line(name:string, text:string) {
  return <View style={[s.row,{alignItems:"flex-start"}]}><Text style={[s.hint,{width:66}]}>{name}</Text>
    <Text selectable style={[s.body,{flex:1}]}>{text}</Text></View>;
}
function roleInfo(r: Role, fields?: ReactNode) {
  const tools=r.servers.map(v=>v.alias+" ("+(v.tools.join("、")||"已授权工具")+")").join("、");
  return <View key={r.id} style={s.stack}>
    {line("执行器",fields ? r.providerId : [r.providerId,r.model||"默认模型",r.effort].filter(Boolean).join(" · "))}
    {fields}
    {line("审批",r.manual?"手动审批":"沿用主机审批")}
    {!!r.persona && line("职责",r.persona)}
    {line("技能",r.skills.map(v=>v.name+(v.invocation==="verify"?"（验收命令 "+v.check+"）":"")).join("、")||"无")}
    {line("MCP",r.mode==="inherit"?"沿用执行器配置":r.mode==="extend"?"沿用执行器配置"+(tools?"，追加 "+tools:""):tools||"无")}
  </View>;
}

export function TaskPreview({db,mode,value,agent,project,roleFields}:{
  db?:Catalog;mode:Mode;value:string;agent:string;project:string;roleFields?:ReactNode;
}) {
  const role=mode==="role"?db?.roles.find(r=>r.id===value):undefined;
  const team=mode==="team"?db?.rosters.find(t=>t.id===value):undefined;
  const item=role||team;
  const ref=db?.references?.[value];
  const members=team&&db?resolveMembers(db,team):[];
  const steps=members.filter((m,i)=>team?.mode==="autonomous"?i===0:!m.standby);
  return <View style={s.preview}>
    <Text accessibilityRole="header" style={s.title}>{mode==="team"?"团队分工":mode==="role"?"角色预览":"执行预览"}</Text>
    {mode==="agent"?<>{line("执行器",agent)}{line("工作目录",project||"主机默认任务目录")}</>:
      !item||!db?<Text style={s.hint}>{mode==="team"&&!value?"进入团队计划后可添加成员、设置依赖和审批分工。":"选择左侧配置后可查看执行详情。"}</Text>:
      <>
        <View style={s.row}><Text style={[s.bold,{flex:1}]}>{item.name}</Text><Text style={s.tag}>{origin(db,item.id)}</Text></View>
        {ref && <Text style={s.hint}>@{ref.scope} · {ref.commit?.slice(0,8)} · 只读</Text>}
        {role && roleInfo(role,roleFields)}
        {team && <>
          <Text style={s.hint}>{teamModes[team.mode??"temporary"].name} · {steps.length} 项任务 · {members.length-steps.length} 名候选专家　·　并行上限 {team.maxParallel}　·　最多修复 {team.maxRepairs} 次</Text>
          {team.workflow && line("交叉评审", (team.workflow.trackMR ? "允许推送并创建或更新 MR" : "仅本地") +
            " · 阻断至 " + team.workflow.threshold + (team.workflow.resume ? " · 原会话修复" : " · 新会话修复"))}
          <TeamGraph key={team.id} compact members={[...steps,{...team.captain,title:"负责人汇总",write:false,needs:steps.map((_,i)=>i),instruction:"核对成员交付并汇总结果。"}]}/>
          {line("负责人",team.captain.providerId+" · "+(team.captain.model||"默认模型"))}
          {!!team.executionPrompt && line("执行要求",team.executionPrompt)}
          {members.map((m,i)=><View key={i} style={s.card}>
            <Text style={s.bold}>{i<steps.length?"T"+(i+1):"候选专家"} · {m.title}　{m.write?"可写":"只读"}</Text>
            <Text style={s.body}>{m.instruction}</Text>
            {!!m.verify && line("验收",m.verify)}
            {line("执行", [m.role||m.providerId,m.model,m.policy==="manual"?"手动审批":""].filter(Boolean).join(" · "))}
          </View>)}
          {db.roles.filter(r=>members.some(m=>m.roleId===r.id)).map(r=><View key={r.id} style={s.card}><Text style={s.bold}>{r.name}</Text>{roleInfo(r)}</View>)}
        </>}
        {ref && <Text style={s.hint}>启动时核对 Git 版本。配置变化后需重新确认。</Text>}
      </>}
  </View>;
}

const s=StyleSheet.create({
  tabs:{flexDirection:"row",padding:4,gap:3,borderRadius:10,backgroundColor:"#e9edf7"},
  tab:{flex:1,flexDirection:"row",alignItems:"center",justifyContent:"center",gap:6,paddingVertical:10,borderRadius:8},
  on:{backgroundColor:p.paper},
  card:{backgroundColor:p.paper,borderWidth:1,borderColor:p.edge,padding:13,gap:6,borderRadius:10},
  selected:{borderColor:p.accent,backgroundColor:"#f5f5ff"},
  row:{flexDirection:"row",gap:8,alignItems:"center"},
  stack:{gap:10},
  preview:{backgroundColor:p.canvas,padding:16,gap:15,borderRadius:12},
  tag:{fontSize:12,color:"#12765b",backgroundColor:"#e1f7f0",borderRadius:6,padding:5,maxWidth:"60%"},
  org:{color:p.accent,backgroundColor:p.accentSoft},
  title:{fontSize:17,color:p.ink,fontWeight:"700"},
  bold:{fontSize:14,color:p.ink,fontWeight:"600"},
  body:{fontSize:13,color:p.ink,lineHeight:20},
  hint:{fontSize:13,color:p.secondary,lineHeight:20},
});
