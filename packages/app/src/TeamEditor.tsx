import { useContext, createContext, useState } from "react";
import { Text, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import type { TeamMember, Task, TeamNode, Snapshot, Results } from "@agentboard2/protocol";
import { SettingMenu } from "./ProviderSettings";
import { Button, ErrorText, Field, palette } from "./ui";

export const RolesContext = createContext<(import("@agentboard2/protocol").Role&{displayName?:string})[]>([]);
const kinds = { work: "普通任务", requirements: "需求审查", implementation: "实现", verification: "验证",
  review: "独立审查", repair: "修复", integration: "集成" };
const row = { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 } as const;
export const routeLabel = (m: TeamMember, task?: Task) => [
  task?.providerId ?? m.providerId, task?.selectedOptions?.model || m.model || "默认模型", m.effort,
].filter(Boolean).join(" / ");

type Route = Pick<TeamMember, "model" | "providerId" | "effort">;
export function TeamRoute({ client, member, change }: {
  client: BoardClient; member: Route; change(value: Partial<Route>): void;
}) {
  const [catalog, set] = useState<Results["provider.models"]>();
  const [error, fail] = useState<string>();
  const [loading, wait] = useState(false);
  const model = member.model;
  const levels = model && catalog?.settings?.[model]?.efforts;
  return <>
    <View style={row}>
      <Button disabled={loading} onPress={async () => {
        wait(true); fail(undefined);
        try { set(await client.call("provider.models", { providerId: member.providerId, refresh: !!catalog })); }
        catch { fail("模型目录不可用，可手动填写模型 ID"); }
        finally { wait(false); }
      }}>{loading ? "读取中…" : catalog ? "刷新模型" : "读取可用模型"}</Button>
      {!!catalog?.choices.length && <SettingMenu label="选择模型" value={model || "默认模型"}
        options={[{ id: "", label: "默认模型" }, ...catalog.choices]} onSelect={id => change({ model: id || undefined, effort: undefined })} />}
      {!!levels && levels.length > 0 && <SettingMenu label="推理强度" value={member.effort || "默认强度"}
        options={["", ...levels].map(id => ({ id, label: id || "默认强度" }))} onSelect={id => change({ effort: id || undefined })} />}
    </View>
    <ErrorText error={error} />
    {!catalog?.choices.length && <Field label="模型 ID（可选）" value={model ?? ""} placeholder="使用 Agent 默认模型"
      onChange={v => change({ model: v.trim() || undefined, effort: undefined })} />}
    {!!model && !levels?.length && <Field label="推理强度 ID（可选）" value={member.effort ?? ""} onChange={effort => change({ effort: effort || undefined })} />}
  </>;
}

export function MemberFields({ member: m, change, client, snapshot, nodes, fixed }: {
  fixed?: boolean;
  member: TeamMember; change(value: Partial<TeamMember>): void; nodes: TeamNode[]; client: BoardClient; snapshot: Snapshot;
}) {
  const roles = useContext(RolesContext);
  const roleManual = roles.find(r => r.id === m.roleId)?.manual;
  const [advanced, toggle] = useState(!!m.persona || !!m.model || !!m.role || !!m.pool);
  const providers = snapshot.providers.filter(p => p.enabled).map(p => ({ id: p.id, label: p.name }));
  return <>
    <View style={row}>
      {!!(roles.length || m.roleId) && <SettingMenu label="绑定角色" value={m.roleId ? roles.find(r=>r.id===m.roleId)?.displayName||roles.find(r=>r.id===m.roleId)?.name || "角色已移除" : "自定义成员"}
        options={[{id:"",label:"自定义成员"},...roles.map(r=>({id:r.id,label:r.displayName??r.name}))]} onSelect={id=>{
          const r=roles.find(v=>v.id===id);
          change(r ? {roleId:id,role:r.name,providerId:r.providerId,model:r.model,effort:r.effort,policy:r.manual?"manual":"inherit",
            title:m.title||r.name, persona:undefined, pool:false} : {roleId:undefined,role:undefined});
        }}/>}
      <SettingMenu label="执行 Agent" disabled={!!m.roleId} options={providers} value={providers.find(p => p.id === m.providerId)?.label ?? m.providerId}
        onSelect={providerId => change({ providerId, model: undefined, effort: undefined })} />
      <Button disabled={fixed} kind={m.write ? "primary" : "secondary"} onPress={() => change({ write: !m.write })}>{m.write ? "允许写入" : "只读"}</Button>
      <SettingMenu disabled={fixed} label="交付类型" value={kinds[m.kind ?? "work"]} options={Object.entries(kinds).map(([id, label]) => ({ id, label }))}
        onSelect={id => change({ kind: id as TeamMember["kind"], write: ["implementation", "repair"].includes(id) })} />
      <Button kind="ghost" onPress={() => toggle(!advanced)}>角色与模型</Button>
    </View>
    {m.roleId && <Text style={{color:palette.secondary}}>继承角色的提示词、技能和 MCP 策略。此处的调整仅作用于本次分工。</Text>}
    <Field label="角色或任务名" value={m.title} onChange={title => change({ title })} />
    <Field label="职责与交付物" value={m.instruction} multiline onChange={instruction => change({ instruction })} />
    {advanced && <>
      <Field label="成员名称（相同名称串行领任务）" value={m.role ?? ""} onChange={role => change({ role: role || undefined })} />
      <Field label="角色提示词" value={m.persona ?? ""} onChange={persona => change({ persona })} />
      <Button disabled={fixed} kind={m.pool ? "primary" : "secondary"} onPress={() => change({ pool: !m.pool })}>{m.pool ? "共享池自动领取" : "固定指派"}</Button>
      <TeamRoute key={m.providerId} client={client} member={m} change={change} />
      <View style={row}>
        <Button disabled={roleManual} kind={roleManual || m.policy === "manual" ? "primary" : "secondary"}
          onPress={() => change({ policy: m.policy === "manual" ? "inherit" : "manual" })}>
          {roleManual ? "手动审批（角色设置）" : m.policy === "manual" ? "手动审批" : "沿用主机权限"}</Button>
        <Text style={{ color: palette.secondary }}>备用 Agent</Text>
        <SettingMenu label="备用 Agent" options={[{ id: "", label: "不切换" }, ...providers]}
          value={m.fallback?.providerId ?? "不切换"} onSelect={id => change({ fallback: id ? { providerId: id } : undefined })} />
      </View>
      {m.fallback && <TeamRoute key={"fallback-" + m.fallback.providerId} client={client} member={m.fallback}
        change={patch => change({ fallback: { ...m.fallback!, ...patch } })} />}
    </>}
    {m.kind && m.kind !== "work" && <>
      <Field label="覆盖目标（逐行复制目标原文，留空按验收标准匹配）" multiline value={m.coverage ?? ""} onChange={coverage => change({ coverage })} />
      <Field label="验收标准（每行一项）" multiline value={m.acceptance ?? ""} onChange={acceptance => change({ acceptance })} />
      {m.write && <>
        {!fixed && <Field label="允许修改的相对路径（每行一个目录或文件）" multiline value={m.scope ?? ""} onChange={scope => change({ scope })} />}
        <Field label="禁止修改的路径" value={m.exclude ?? ""} onChange={exclude => change({ exclude })} />
      </>}
      {(!fixed || !m.write) && <Field label="验证命令（每行一条）" multiline value={m.verify ?? ""} onChange={verify => change({ verify })} />}
    </>}
    {!fixed && !!nodes.length && <View style={row}><Text style={{ color: palette.secondary }}>等待以下任务提交</Text>
      {nodes.map((prev, n) => !prev.removed && <Button key={n} kind={m.needs.includes(n) ? "primary" : "secondary"}
        onPress={() => change({ needs: m.needs.includes(n) ? m.needs.filter(x => x !== n) : [...m.needs, n] })}>
        {n + 1} · {prev.title.slice(0, 14)}</Button>)}</View>}
  </>;
}

export function crossReview(writer: string, reviewer: string): TeamMember[] {
  return [
    { kind: "implementation", title: "开发与修复", providerId: writer, needs: [], write: true,
      instruction: "按团队目标实现功能，运行验证命令并提交变更清单。", acceptance: "实现本次目标且验证通过" },
    { kind: "verification", title: "独立验证", providerId: writer, needs: [0], write: false,
      instruction: "复跑实现者报告的验证命令，核对本次变更和回归风险。失败时提供证据并暂停。", acceptance: "功能和回归验证通过" },
    { kind: "review", title: "交叉评审", providerId: reviewer, needs: [1], write: false,
      instruction: "根据团队目标审查变更，提供可复现的分级问题，复核历史问题。", acceptance: "无未解决的阻断问题" },
  ];
}

export function delivery(providerId: string, goal: string): TeamMember[] {
  return (["requirements", "implementation", "verification", "review", "integration"] as const).map((kind, i) => ({
    kind, title: kinds[kind], providerId, needs: i ? [i - 1] : [], write: i === 1,
    instruction: ["界定目标、约束与验收条件。", "先复现或编写失败测试，再按范围实现。", "独立验证实现和回归测试。",
      "根据目标逐条独立审查，列出阻断问题。", "汇总通过的验收证据，检查交付完整性。"][i],
    acceptance: goal || "满足团队目标",
  }));
}
