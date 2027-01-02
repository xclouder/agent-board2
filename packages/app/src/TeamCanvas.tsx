import { useState } from "react";
import { View, Text, TextInput, StyleSheet, Modal, useWindowDimensions } from "react-native";
import {
  beginCanvas,
  advanceCanvas,
  validateCanvas,
  conditions,
  edgeLabel,
  reachable,
  type TeamCanvas,
  type TeamMember,
  type Handoff,
  type Team,
  type Task,
  type Roster,
  type Params,
  type CanvasRun,
  type Catalog,
  type CanvasAction,
} from "@agentboard2/protocol";
import type { BoardClient } from "@agentboard2/client";
import { rememberLibrary } from "./libraryCache";
import { resolveMembers } from "./TaskPreview";
import { Button, Field, ErrorText, palette as p } from "./ui";
import { CanvasGraph, place, type PickItem } from "./CanvasGraph";
import { SettingMenu } from "./ProviderSettings";

const empty: TeamCanvas = {
  positions: [],
  start: 0,
  edges: [],
  end: { x: 452, y: 412 },
  conclusion: "总结交付结果、验证证据和遗留风险。",
};
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
type Props = {
  client: BoardClient;
  db: Catalog;
  roster?: Roster;
  close(): void;
  saved(db: Catalog, id: string): void;
  useAfter?: boolean;
  goal?: string;
};
export function CanvasEditor({ client, db, roster, close, saved, useAfter, goal }: Props) {
  const compact = useWindowDimensions().width < 940;
  const [name, rename] = useState(roster?.name || "");
  const [c, set] = useState(roster?.canvas ?? empty);
  const [members, update] = useState<TeamMember[]>(() => (roster ? resolveMembers(db, roster) : []));
  const [selected, select] = useState<PickItem>();
  const [error, fail] = useState("");
  const [query, search] = useState("");
  const [busy, lock] = useState(false);
  const [trial, test] = useState<CanvasRun>();
  const [confirm, ask] = useState(false);
  const [changed, dirty] = useState(false);
  const readonly = !!roster && !!db.references?.[roster.id];
  const i = selected && "node" in selected ? selected.node : -2;
  const j = selected && "edge" in selected ? selected.edge : -1;
  const m = members[i],
    e = c.edges[j],
    role = db.roles.find((r) => r.id === m?.roleId);
  const roles = db.roles.filter((r) => r.name.toLowerCase().includes(query.trim().toLowerCase()));
  const title = (index: number) => members[index]?.title || "交付结论";
  function change(data: Partial<TeamCanvas>) {
    dirty(true);
    set({ ...c, ...data });
    fail("");
    ask(false);
  }
  function patch(data: Partial<TeamMember>) {
    dirty(true);
    update(members.map((row, k) => (i === k ? { ...row, ...data } : row)));
    fail("");
    ask(false);
  }
  function edge(data: Partial<Handoff>) {
    change({ edges: c.edges.map((row, k) => (j === k ? { ...row, ...data } : row)) });
  }
  function remove() {
    const remap = (v: number) => (v > i ? v - 1 : v);
    change({
      start: c.start === i ? 0 : remap(c.start),
      positions: c.positions.filter((_, k) => k !== i),
      edges: c.edges
        .filter((x) => x.from !== i && x.to !== i)
        .map((x) => ({ ...x, from: remap(x.from), to: remap(x.to) })),
    });
    update(members.filter((_, k) => k !== i));
    select(undefined);
  }
  function link(from: number, to: number) {
    const old = c.edges.findIndex((e) => e.from === from && e.to === to);
    if (old >= 0) {
      select({ edge: old });
      return;
    }
    const back = reachable(
      c.edges.filter((e) => e.limit === undefined),
      to,
    ).has(from);
    const parallel = c.edges.some((e) => e.from === from);
    const edges = c.edges.map((e) =>
      e.from === from && e.when === "done" && e.to === -1 && back ? { ...e, when: "pass" as const } : e,
    );
    edges.push({
      from,
      to,
      when: back ? "issues" : parallel && to === -1 ? "pass" : parallel ? "custom" : "done",
      limit: back ? 3 : undefined,
    });
    change({ edges });
    select({ edge: edges.length - 1 });
  }
  async function submit(simulate: boolean) {
    try {
      fail("");
      ask(false);
      if (!simulate && !name.trim()) throw Error("请填写团队名称");
      validateCanvas(c, members);
      if (members.some((m) => !db.roles.some((r) => r.id === m.roleId))) throw Error("有角色已移除，请重新添加");
      if (simulate) {
        test(beginCanvas(c, goal || ""));
        return;
      }
      lock(true);
      const next = await client.call("team.manage", {
        revision: db.revision,
        change: {
          op: "roster",
          roster: {
            id: roster?.id,
            shared: roster?.shared,
            name: name.trim(),
            canvas: c,
            mode: "fixed",
            members,
            captain: { providerId: members[c.start].providerId },
            maxParallel: 1,
            maxRepairs: 0,
          },
        },
      });
      rememberLibrary(client, next);
      saved(next, next.rosters.find((r) => r.name === name.trim())!.id);
    } catch (err) {
      fail(message(err));
    } finally {
      lock(false);
    }
  }
  function exit() {
    if (!busy) {
      if (trial) test(undefined);
      else if (readonly || confirm || !changed) close();
      else ask(true);
    }
  }
  const inspector = m ? (
    <>
      <Text style={s.heading}>{m.role}</Text>
      <Field label="任务名称" value={m.title} onChange={(title) => patch({ title: title.slice(0, 80) })} />
      <Field
        label="角色职责"
        placeholder="描述这个角色在团队中要做的事和交付物"
        multiline
        value={m.instruction}
        onChange={(instruction) => patch({ instruction: instruction.slice(0, 4000) })}
      />
      <View style={s.row}>
        {[false, true].map((write) => (
          <Button
            key={String(write)}
            kind={m.write === write ? "primary" : "secondary"}
            onPress={() => patch({ write })}
          >
            {write ? "可写" : "只读"}
          </Button>
        ))}
      </View>
      <Text style={s.note}>
        {m.providerId} · {m.model || "默认模型"}
        {"\n"}Skills　{role?.skills.map((x) => x.name).join("、") || "无"}
        {"\n"}继承角色的执行器、技能与 MCP 配置。只读由任务提示词约束，实际权限沿用主机设置。
      </Text>
      <Button disabled={c.start === i} onPress={() => change({ start: i })}>
        {c.start === i ? "起点角色" : "设为起点"}
      </Button>
      <SettingMenu
        label="添加交接"
        value="添加交接 →"
        options={[
          ...members.map((m, k) => ({ id: String(k), label: m.title })).filter((x) => +x.id !== i),
          { id: "-1", label: "交付结论" },
        ]}
        onSelect={(id) => link(i, +id)}
      />
      <Button onPress={remove}>移除节点</Button>
    </>
  ) : e ? (
    <>
      <Text style={s.heading}>{e.limit !== undefined ? "退回规则" : "交接条件"}</Text>
      <Text style={s.note}>
        {title(e.from)}　→　{title(e.to)}
      </Text>
      <Text style={s.bold}>何时交接</Text>
      <SettingMenu
        label="何时交接"
        value={conditions[e.when]}
        options={Object.entries(conditions)
          .filter(([id]) => e.to >= 0 || id !== "issues")
          .map(([id, label]) => ({ id, label }))}
        onSelect={(id) =>
          edge({ when: id as Handoff["when"], rule: undefined, ...(id === "issues" && { limit: e.limit ?? 3 }) })
        }
      />
      {e.when === "custom" && (
        <Field
          label="交接条件"
          multiline
          placeholder="例如，回归测试全部通过"
          value={e.rule || ""}
          onChange={(rule) => edge({ rule: rule.slice(0, 200) })}
        />
      )}
      <Text style={s.hint}>
        {e.when === "mr"
          ? "收到 MR 或 PR 链接才会继续。缺少链接时暂停，允许手动补充。"
          : e.when === "issues"
            ? "退回时附带问题清单与修改建议。"
            : e.when === "pass"
              ? "评审通过时才继续。"
              : e.when === "custom"
                ? "由上游角色根据结果判断，无法判断时暂停并请你选择。"
                : "提交报告后自动交接。"}
      </Text>
      {e.to >= 0 && (
        <Button onPress={() => edge({ limit: e.limit === undefined ? 3 : undefined })}>
          {e.limit === undefined ? "设为退回连线" : "改为普通交接"}
        </Button>
      )}
      {e.limit !== undefined && (
        <>
          <Text style={s.bold}>最多退回次数</Text>
          <View style={s.row}>
            <Button label="减少次数" disabled={!e.limit} onPress={() => edge({ limit: e.limit! - 1 })}>
              −
            </Button>
            <Text style={s.heading}>{e.limit}</Text>
            <Button label="增加次数" disabled={e.limit >= 99} onPress={() => edge({ limit: e.limit! + 1 })}>
              ＋
            </Button>
          </View>
          <Text style={s.note}>首次执行不计入。每次实际退回计 1 次，达到上限仍有问题将暂停，请你决定下一步。</Text>
        </>
      )}
      <Button
        onPress={() => {
          change({ edges: c.edges.filter((_, k) => k !== j) });
          select(undefined);
        }}
      >
        删除连线
      </Button>
    </>
  ) : i === -1 ? (
    <>
      <Text style={s.heading}>交付结论</Text>
      <Field
        label="结论要求"
        multiline
        value={c.conclusion}
        onChange={(conclusion) => change({ conclusion: conclusion.slice(0, 500) })}
      />
      <Text style={s.note}>最后一个角色按要求给出结论，任务自动结束。</Text>
    </>
  ) : !compact ? (
    <>
      <Text style={s.heading}>编排团队</Text>
      <Text style={s.hint}>
        1　拖入角色，填写职责。{"\n\n"}2　从角色右侧拉出连线，设置交接条件。{"\n\n"}3　将最后一步连接到「交付结论」。
      </Text>
      <Text style={s.note}>反向连线默认最多退回 3 次。试运行可以验证每一种结果。</Text>
    </>
  ) : null;
  return (
    <Modal visible onRequestClose={exit}>
      {trial ? (
        <CanvasExecution
          canvas={c}
          flow={trial}
          members={members}
          name={name || "未命名团队"}
          back={() => test(undefined)}
          simulate={test}
          goal={goal}
        />
      ) : (
        <View style={s.page}>
          <View style={s.bar}>
            <Button kind="ghost" disabled={busy} onPress={exit}>
              {useAfter ? "← 执行设置" : "← 返回"}
            </Button>
            <TextInput
              accessibilityLabel="团队名称"
              editable={!readonly}
              style={s.name}
              maxLength={100}
              value={name}
              placeholder="填写团队名称"
              onChangeText={(v) => {
                dirty(true);
                rename(v);
                ask(false);
              }}
            />
            <Button disabled={busy} onPress={() => submit(true)}>
              试运行
            </Button>
            {!readonly && (
              <Button loading={busy} kind="primary" onPress={() => submit(false)}>
                {useAfter ? "保存并使用" : "保存团队"}
              </Button>
            )}
          </View>
          {confirm && (
            <View style={s.bar}>
              <Text style={s.bold}>放弃本次编辑？</Text>
              <Button onPress={() => ask(false)}>继续编辑</Button>
              <Button onPress={close}>放弃编辑</Button>
            </View>
          )}
          {!!error && <Text style={s.error}>{error}</Text>}
          <CanvasGraph
            compact={compact}
            canvas={c}
            members={members}
            selected={selected}
            select={select}
            sidebar={
              readonly ? (
                <Text style={s.note}>只读团队 · 可试运行</Text>
              ) : (
                <>
                  <Text style={s.heading}>角色库　{roles.length}</Text>
                  <TextInput
                    accessibilityLabel="搜索已有角色"
                    placeholder="搜索已有角色"
                    value={query}
                    onChangeText={search}
                    style={s.search}
                  />
                  {!roles.length && <Text style={s.hint}>{query ? "无匹配角色" : "请先在能力库创建角色。"}</Text>}
                </>
              )
            }
            inspect={readonly ? <Text style={s.note}>{m?.instruction || c.conclusion}</Text> : inspector}
            edit={
              readonly || busy
                ? undefined
                : {
                    roles,
                    link,
                    add(r, pos) {
                      const n = members.length;
                      if (n >= 48) {
                        fail("最多添加 48 个节点");
                        return;
                      }
                      update([
                        ...members,
                        {
                          roleId: r.id,
                          role: r.name,
                          providerId: r.providerId,
                          model: r.model,
                          effort: r.effort,
                          title: r.name.slice(0, 80),
                          instruction: "",
                          write: false,
                          needs: [],
                        },
                      ]);
                      change({
                        positions: [...c.positions, pos || place(n)],
                        ...(!pos && n >= 2 && { end: { ...place(n), y: place(n).y + 297 } }),
                      });
                      select({ node: n });
                    },
                    move(index, pos) {
                      change(
                        index === -1 ? { end: pos } : { positions: c.positions.map((a, k) => (k === index ? pos : a)) },
                      );
                    },
                    tidy() {
                      const last = place(Math.max(0, members.length - 1));
                      change({ positions: members.map((_, i) => place(i)), end: { x: last.x, y: last.y + 297 } });
                    },
                  }
            }
          />
        </View>
      )}
    </Modal>
  );
}

type ExecutionProps = {
  canvas: TeamCanvas;
  flow: CanvasRun;
  members: TeamMember[];
  name: string;
  goal?: string;
  back(): void;
  simulate?(r: CanvasRun): void;
  team?: Team;
  task?: Task;
  busy?: boolean;
  error?: string;
  act?(action: Omit<Params<"team.control">, "id">): void;
  open?(taskId: string): void;
};
export function CanvasExecution({
  canvas: c,
  flow: r,
  members,
  name,
  goal,
  back,
  simulate,
  team,
  task,
  busy,
  error,
  act,
  open,
}: ExecutionProps) {
  const compact = useWindowDimensions().width < 940;
  const [url, type] = useState("");
  const [problem, fail] = useState("");
  const [selected, select] = useState<PickItem>();
  const [cancel, ask] = useState(false);
  const current = team?.members[r.active];
  const active = members[r.active];
  const exits = c.edges.flatMap((e, i) => (e.from === r.active ? [{ e, i }] : []));
  const closed = !!r.outcome || team?.status === "cancelled";
  const mock = "https://example.com/demo/merge_requests/42";
  function step(input: Parameters<typeof advanceCanvas>[2]) {
    try {
      fail("");
      simulate?.(advanceCanvas(c, r, input));
    } catch (e) {
      fail(message(e));
    }
  }
  function command(action: CanvasAction, index?: number, text?: string) {
    if (simulate) step({ action, index, text });
    else act?.({ action, index, text });
  }
  const row = selected && "node" in selected ? team?.members[selected.node] : undefined;
  const selectedEdge = selected && "edge" in selected ? c.edges[selected.edge] : undefined;
  const idle = task?.stage === "running" && !task.active;
  function status() {
    if (r.outcome === "issues") return "带遗留问题结束";
    if (r.outcome) return "交付结论";
    if (closed) return "已终止";
    if (r.waiting) return { mr: "等待 MR 链接", limit: "已达退回上限", choice: "选择交接" }[r.waiting];
    if (team?.queued) return "待启动";
    if (team?.status === "paused") return "已暂停";
    if (simulate) return "模拟执行";
    if (task?.permission) return "等待授权";
    if (current?.error) return "需要处理";
    return idle ? "等待继续" : "执行中";
  }
  return (
    <View style={s.page}>
      <View style={s.bar}>
        <Button onPress={back}>{simulate ? "← 返回编辑" : "← 团队记录"}</Button>
        <Text style={[s.heading, { flex: 1 }]} numberOfLines={1}>
          {simulate ? "试运行 · " : ""}
          {name}
        </Text>
        {simulate ? (
          <Button
            onPress={() => {
              simulate(beginCanvas(c, goal || ""));
              type("");
              fail("");
              select(undefined);
            }}
          >
            重新试运行
          </Button>
        ) : !closed ? (
          <>
            <Button disabled={busy} onPress={() => ask(!cancel)}>
              {cancel ? "暂不终止" : "终止"}
            </Button>
            {cancel && (
              <Button disabled={busy} onPress={() => act?.({ action: "cancel" })}>
                确认终止
              </Button>
            )}
            {!r.waiting && (
              <Button
                kind="primary"
                disabled={busy}
                onPress={() =>
                  act?.({
                    action: team?.status === "running" ? "pause" : "resume",
                    text: team?.frozen ? "用户恢复执行" : undefined,
                  })
                }
              >
                {team?.queued ? "开始执行" : team?.status === "running" ? "暂停调度" : "继续执行"}
              </Button>
            )}
          </>
        ) : (
          <Button disabled={busy} onPress={() => act?.({ action: team?.archived ? "restore" : "archive" })}>
            {team?.archived ? "移出归档" : "归档"}
          </Button>
        )}
      </View>
      {!!(error || problem) && <Text style={s.error}>{error || problem}</Text>}
      <CanvasGraph
        compact={compact}
        canvas={c}
        members={members}
        selected={selected}
        select={select}
        flow={r}
        sidebar={
          <>
            <Text style={s.heading}>交接记录</Text>
            {!!goal && (
              <Text selectable style={s.note}>
                {goal}
              </Text>
            )}
            {!r.history.length && <Text style={s.hint}>尚未发生交接</Text>}
            {[...r.history].reverse().map((item, k) => {
              const edge = c.edges[item.edge];
              return (
                <View style={s.entry} key={k}>
                  <Text style={s.bold}>
                    {r.history.length - k}　{members[item.node].title} → {members[edge.to]?.title || "交付结论"}
                  </Text>
                  <Text style={s.tone}>{edgeLabel(edge)}</Text>
                  <Text selectable numberOfLines={4} style={s.hint}>
                    {item.report}
                  </Text>
                  {item.taskId && open && <Button onPress={() => open(item.taskId!)}>查看会话</Button>}
                </View>
              );
            })}
          </>
        }
        inspect={
          <>
            {simulate && <Text style={s.note}>仅模拟交接，不调用 Agent、不修改项目。选择本步结果继续。</Text>}
            <Text style={s.heading}>{status()}</Text>
            {!!active && !closed && (
              <>
                <Text style={s.bold}>
                  {active.role === active.title ? active.title : active.role + " · " + active.title}
                </Text>
                <Text style={s.hint}>{active.instruction}</Text>
              </>
            )}
            {r.mr && (
              <Text style={s.tone} selectable>
                {r.mr}
              </Text>
            )}
            {c.edges.map(
              (e, i) =>
                e.limit !== undefined && (
                  <Text key={i} style={s.hint}>
                    {members[e.from].title} → {members[e.to].title}　已退回 {r.counts[i] || 0} / {e.limit} 次
                  </Text>
                ),
            )}
            {!!r.report && (
              <>
                <Text style={s.bold}>
                  {r.outcome === "issues" ? "遗留问题" : r.outcome ? "最终报告" : r.waiting ? "本步报告" : "上一步报告"}
                </Text>
                <Text selectable style={s.note}>
                  {r.report}
                </Text>
              </>
            )}
            {!closed &&
              (r.waiting === "mr" ? (
                <>
                  <Field label="MR 链接" placeholder="https://…" value={url} onChange={type} />
                  {simulate && <Button onPress={() => type(mock)}>填入示例链接</Button>}
                  <Button
                    disabled={busy || !url.trim()}
                    kind="primary"
                    onPress={() => command("supplyMR", undefined, url)}
                  >
                    补充并继续
                  </Button>
                </>
              ) : r.waiting === "limit" ? (
                <>
                  <Button disabled={busy} kind="primary" onPress={() => command("allowReturn")}>
                    本次再退回 1 次
                  </Button>
                  <Button disabled={busy} onPress={() => command("finishIssues")}>
                    保留问题并结束
                  </Button>
                </>
              ) : r.waiting === "choice" ? (
                exits.map(({ e, i }) => (
                  <Button key={i} disabled={busy} onPress={() => command("chooseRoute", i)}>
                    {edgeLabel(e)} → {members[e.to]?.title || "交付结论"}
                  </Button>
                ))
              ) : simulate ? (
                <>
                  {exits.map(({ e, i }) => (
                    <Button
                      key={i}
                      kind={e.limit === undefined ? "primary" : "secondary"}
                      onPress={() =>
                        step({
                          report:
                            (e.when === "mr"
                              ? "已提交 " + (r.mr || mock)
                              : e.when === "issues"
                                ? "发现问题：缺少异常分支测试，请补充验证。"
                                : e.to === -1
                                  ? "模拟结论：交付完成，验证通过。"
                                  : "已完成：" + active.title) +
                            "\n[HANDOFF:" +
                            (i + 1) +
                            "]",
                        })
                      }
                    >
                      {e.when === "mr" ? "已提供 MR 链接" : edgeLabel(e)}
                    </Button>
                  ))}
                  {exits.some((x) => x.e.when === "mr") && !r.mr && (
                    <Button onPress={() => step({ report: "已提交修改，缺少链接" })}>未提供 MR 链接</Button>
                  )}
                </>
              ) : (
                <>
                  {!!current?.error && <ErrorText error={current.error} />}
                  <Text style={s.hint}>{current?.activity || current?.waitingFor}</Text>
                  {!!current?.taskId && <Button onPress={() => open?.(current.taskId!)}>打开当前会话</Button>}
                  {team?.status === "running" && (idle || current?.error) && (
                    <Button disabled={busy} onPress={() => act?.({ action: "retry", index: r.active })}>
                      继续或重试
                    </Button>
                  )}
                </>
              ))}
            {row && (
              <>
                <Text style={s.bold}>{row.title}</Text>
                <Text selectable style={s.note}>
                  {row.evidence || row.instruction}
                </Text>
                {row.taskId && <Button onPress={() => open?.(row.taskId!)}>打开节点会话</Button>}
              </>
            )}
            {selectedEdge && (
              <Text style={s.note}>
                {edgeLabel(selectedEdge)} → {members[selectedEdge.to]?.title || "交付结论"}
              </Text>
            )}
          </>
        }
      />
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: "white", minHeight: 0 },
  bar: {
    paddingHorizontal: 16,
    paddingVertical: 11,
    gap: 10,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    borderBottomWidth: 1,
    borderColor: p.edge,
  },
  name: { flex: 1, minWidth: 120, fontWeight: "700", fontSize: 17, color: p.ink, padding: 8 },
  search: { borderWidth: 1, borderColor: p.edge, borderRadius: 8, padding: 10, fontSize: 13, color: p.ink },
  heading: { fontSize: 17, fontWeight: "700", color: p.ink },
  bold: { fontSize: 14, fontWeight: "600", color: p.ink },
  row: { flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" },
  hint: { fontSize: 13, lineHeight: 21, color: p.secondary },
  note: { fontSize: 13, lineHeight: 21, color: p.secondary, backgroundColor: p.canvas, borderRadius: 10, padding: 12 },
  tone: { fontSize: 13, lineHeight: 19, color: p.accent },
  entry: { gap: 6, paddingVertical: 10, borderTopWidth: 1, borderColor: p.edge },
  error: { color: p.danger, fontSize: 14, backgroundColor: p.errorBg, padding: 10 },
});
