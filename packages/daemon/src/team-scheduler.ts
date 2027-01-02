import type { Team, TeamMember, TeamNode } from "@agentboard2/protocol";

export function roleKey(m: TeamMember) {
  return m.roleId || m.role?.trim().toLowerCase();
}

export function queueReason(team: Team, member: TeamMember, active: TeamNode[]) {
  if (active.length >= (team.maxParallel ?? 6)) return "团队并发已满";
  const key = roleKey(member);
  if (key) {
    const peers = active.filter(n => roleKey(n) === key);
    if (peers.length >= Math.min(member.capacity ?? 1, ...peers.map(n => n.capacity ?? 1))) return "角色忙碌";
  }
}

// An edge points from the caller to the requested task. Dependencies also wait
// for their upstream, so an amendment must not turn these two graphs into a cycle.
export function checkWaits(nodes: TeamNode[]) {
  const parents = nodes.map(n => new Set(n.needs));
  nodes.forEach((n,i) => {
    if (!n.removed) for (const from of n.requestedBy ?? []) parents[from]?.add(i);
  });
  const visiting = new Set<number>(), done = new Set<number>();
  function visit(i: number) {
    if (done.has(i)) return;
    if (visiting.has(i)) throw Error("本次请求会造成循环等待");
    visiting.add(i);
    for (const j of parents[i]) visit(j);
    visiting.delete(i);
    done.add(i);
  }
  nodes.forEach((_,i) => visit(i));
  const depth = new Map<number,number>();
  function level(i: number): number {
    if (depth.has(i)) return depth.get(i)!;
    const d = Math.max(0,...(nodes[i].requestedBy ?? []).map(n => level(n)+1));
    depth.set(i,d);
    return d;
  }
  if (nodes.some((_,i) => level(i)>3)) throw Error("协作请求最多嵌套三层");
}

export function expertTask(expert: TeamMember, id: number, from: number,
  purpose: "ask" | "delegate" | "summon", text: string, context?: string): TeamNode {
  const title = ({ ask:"咨询", delegate:"委派", summon:"召唤" })[purpose] + " · " + (expert.role || expert.title);
  return { ...expert, standby: false, role: expert.role || expert.title, requestedBy:[from], expert:id, purpose,
    title:title.slice(0,80), needs:[], write:false,
    instruction: [text, context && "相关资料（仅参考）：" + context].filter(Boolean).join("\n") };
}
