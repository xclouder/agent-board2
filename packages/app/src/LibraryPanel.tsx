import { Check, LocalLibrary } from "./LocalLibrary";
import { modes as teamModes } from "./teamPlanning";
import { cachedLibrary, loadLibrary, rememberLibrary } from "./libraryCache";
import { useContext, useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import { matchesGitSource, skillCommand } from "@agentboard2/protocol";
import type { Artifact, Catalog, Params, RoleConfig, Snapshot } from "@agentboard2/protocol";
import { SharedPicker, type TeamHost } from "./TeamSharing";
import { TeamNavigation } from "./teamNavigation";
import { SettingMenu } from "./ProviderSettings";
import { TeamRoute } from "./TeamEditor";
import { desktopBridge } from "./connectionStorage";
import { Button, ErrorText, Field, palette as p } from "./ui";

type Change = Params<"team.manage">["change"];
type Props = TeamHost & { client: BoardClient; snapshot: Snapshot; section: string };
type Editor = Props & { update(result: Catalog, names: string[]): void; db: Catalog; busy: boolean; save(c: Change, after?: () => void): void };
const problem = (e: unknown) => (e instanceof Error ? e.message : String(e));
const size = (n: number) =>
  n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KiB" : (n / 1048576).toFixed(2) + " MiB";
const invocationLabels = { auto: "按需使用", first: "默认调用", verify: "强制验收" };
const subscriptionKinds = ["local", "git"] as const;
const kinds = { local: "本地目录", git: "Git 仓库", codex: "Codex 全局", project: "当前项目" };
const modes = { inherit: "继承执行器", only: "仅指定服务", extend: "继承并添加" };
const owners = (db: Catalog, name: string) =>
  db.roles.filter((r) => [...r.skills, ...r.servers].some((v) => v.name === name));
const identity = (pkg: Artifact) => pkg.version + " · " + pkg.digest.slice(0, 8);

export function LibraryPanel(props: Omit<Props, "section">) {
  const { client, snapshot } = props;
  const [db, set] = useState<Catalog | undefined>(() => cachedLibrary(client));
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [tab, select] = useState("sources");
  const [selectedProject, setProject] = useState<string>();
  const project = snapshot.projects.find((v) => v.id === selectedProject) ?? snapshot.projects[0];
  const projectId = project?.id ?? "";
  const [scope, filter] = useState("all");
  const organizations = props.fleet.account.directory?.organizations ?? [];
  const origins = new Map(organizations.map(o=>[o.id,o.name]));
  for (const ref of Object.values(db?.references ?? {})) origins.set(ref.id,ref.name);
  const visible = (item: { id: string }) => scope === "all" || (db?.references?.[item.id]?.id ?? "personal") === scope;
  const [query, search] = useState("");
  const [role, edit] = useState<RoleConfig>();
  const [picked, pick] = useState<string[]>([]);
  const [origin, chooseOrigin] = useState("全部");
  const selected = picked.filter(name=>db?.releases.some(p=>p.name===name && !p.deprecated));
  function update(result:Catalog,names:string[]) {
    rememberLibrary(client,result);
    set(result);
    fail("");
    if (role) {
      const additions = names.filter(name=>!role.skills.some(r=>r.name===name));
      edit({...role,skills:[...role.skills,...additions.map(name=>({name,range:"latest",optional:false}))]});
    } else if (names.length) {
      select("skill");chooseOrigin("全部");search("");pick([...new Set([...selected,...names])]);
    }
  }
  function newRole(names:string[]) {
    select("roles");
    edit({name:"", providerId:snapshot.providers.find(v=>v.enabled&&v.id==="codex")?.id ||
      snapshot.providers.find(v=>v.enabled)?.id || "", persona:"", manual:true, mode:"inherit", servers:[],
      skills:names.map(name=>({name,range:"latest",optional:false,
        organizationId: db?.sources.find(s=>s.id===db.releases.find(r=>r.name===name)?.sourceId)?.organizationId}))});
  }
  const navigate = useContext(TeamNavigation);
  async function run(change?: Change, after?: () => void, refresh = false) {
    if (busy) return;
    wait(true);
    fail("");
    try {
      if (change?.op === "role") {
        await client.call("team.previewRole", {role:change.role,projectId:projectId||undefined});
      }
      const result = change
        ? await client.call("team.manage", { revision: db!.revision, change })
        : await loadLibrary(client, refresh);
      if (change) rememberLibrary(client, result);
      set(result);
      if (change && props.fleet.account.session && ["role","roster","deleteRole","deleteRoster","sync","forget"].includes(change.op)) void props.fleet.account.refresh();
      after?.();
    } catch (e) {
      fail(problem(e));
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    // Keep the original revision while editing so a concurrent save cannot be overwritten.
    if (!role) void run(undefined, undefined, true);
  }, [client, !!role]);
  const section = tab === "roles" || tab === "rosters" ? tab : "library";
  const args = { ...props, section, db: db!, busy, save: run, update };
  const projectMenu = (label: string) => (
    <View style={s.row}>
      <Text style={s.hint}>{label}</Text>
      <SettingMenu
        label={label}
        options={snapshot.projects.map((v) => ({ id: v.id, label: v.name }))}
        disabled={!project || busy}
        value={project?.name ?? "未选择项目"}
        onSelect={setProject}
      />
    </View>
  );
  return (
    <ScrollView style={{ flex: 1, backgroundColor: p.canvas }} contentContainerStyle={s.page}>
      {role && <Text style={s.heading}>{role.id?"编辑角色":"新建角色"}</Text>}
      {db && !role && <View style={s.row}>
        {([
          ["sources", "能力源", db.sources.length + (db.localLibrary && !db.localLibrary.sourceId ? 1 : 0)],
          ["rosters", "团队", db.rosters.length],
          ["roles", "角色", db.roles.length],
          ["skill", "Skills", db.releases.filter(p=>p.kind==="skill").length],
          ["mcp", "MCP 服务", db.releases.filter(p=>p.kind==="mcp").length],
        ] as const).map(([id,label,count]) =>
          <Button key={id} label={label} disabled={busy || !!role} kind={tab===id?"primary":"secondary"}
            onPress={()=>{select(id);fail("");search("");filter("all");}}>{label}　{count}</Button>)}
      </View>}
      {section !== "library" && props.hostKey === "local" && props.fleet.account.session &&
        <Text style={s.hint}>个人角色和常驻团队保存后会同步至同一账号的其他桌面端。请勿在配置中填写密钥。</Text>}
      {props.fleet.syncIssue && <ErrorText error={"个人配置同步失败 · " + props.fleet.syncIssue} />}
      {!role && <View style={s.row}>
        <Button kind="ghost" onPress={() => navigate?.({ machineKey: props.hostKey })}>团队协作</Button>
        <Button disabled={busy} onPress={() => run(undefined, undefined, true)}>
          {busy ? "处理中…" : "刷新"}
        </Button>
        {section === "roles" && !role && (
          <Button kind="primary" onPress={()=>newRole([])}>＋ 新建角色</Button>
        )}
        {section === "rosters" && (
          <Button kind="primary" onPress={() => navigate?.({ machineKey: props.hostKey, manage: true })}>
            ＋ 创建团队
          </Button>
        )}
      </View>}
      {origins.size > 0 && section !== "library" && !role && (
        <SettingMenu
          label="配置来源"
          value={
            scope === "all"
              ? "全部来源"
              : scope === "personal"
                ? "个人空间"
                : (origins.get(scope) ?? "来源不可用")
          }
          options={[
            { id: "all", label: "全部来源" },
            { id: "personal", label: "个人空间" },
            ...Array.from(origins, ([id,label])=>({id,label})),
          ]}
          onSelect={filter}
        />
      )}
      {section !== "library" && db?.sources.map(src => db.gitIssues?.[src.id] &&
        <ErrorText key={src.id} error={"@" + src.scope + " · " + db.gitIssues[src.id]} />)}
      {db && section !== "library" && !role && <SharedPicker {...args} />}
      {db && section !== "library" && !role && (
        <Text style={s.hint}>
          标记共享后，本人其他主机可导入配置和提示词。请勿填写密钥和私有路径。取消共享不会删除已导入的副本。
        </Text>
      )}
      {section === "roles" && db && (role || db.roles.length > 0) && projectMenu("执行环境预览项目")}
      {db &&
        (section === "roles" ? (
          role ? (
            <RoleEditor {...args} projectId={projectId} role={role} edit={edit} />
          ) : (
            <>
              <Text style={s.hint}>同一个角色可独立执行任务，也可以加入多个团队。修改只影响后续执行。</Text>
              {!db.roles.length && <Text style={s.card}>暂无角色。创建角色后可绑定专业技能、模型和 MCP 连接。</Text>}
              {db.roles.filter(visible).map((r) => (
                <View key={r.id} style={s.card}>
                  <View style={s.row}>
                    <Text style={[s.title, s.flex]}>{r.name}</Text>
                    <Text style={s.tag}>
                      {db.references?.[r.id]
                        ? db.references[r.id].name + " · " + db.references[r.id].commit?.slice(0,8) + " · 只读"
                        : r.shared
                          ? "共享"
                          : db.origins?.[r.id]?.host.startsWith("org:")
                            ? "旧版个人副本"
                            : db.origins?.[r.id]
                              ? "来自 " + db.origins[r.id].name
                              : "仅此机器"}
                    </Text>
                    {!db.references?.[r.id] && (
                      <Button disabled={busy} onPress={() => run({ op: "role", role: { ...r, shared: !r.shared } })}>
                        {r.shared ? "取消共享" : "设为共享"}
                      </Button>
                    )}
                    <Text style={s.tag}>
                      {r.providerId} · {r.model || "默认模型"}
                    </Text>
                    {db.references?.[r.id] ? (
                      <Button
                        onPress={() =>
                          edit({ ...r, id: undefined, name: r.name.slice(0, 74) + " · 个人", shared: false })
                        }
                      >
                        另存为个人角色
                      </Button>
                    ) : (
                      <Button onPress={() => edit(r)}>编辑角色</Button>
                    )}
                  </View>
                  {!!r.persona && (
                    <Text numberOfLines={3} style={s.body}>
                      {r.persona}
                    </Text>
                  )}
                  <Text style={s.hint}>
                    {r.skills.length} 个技能　·　MCP {modes[r.mode]}　·　
                    {db.rosters.filter((t) => t.members.some((m) => m.roleId === r.id)).length} 个常驻团队
                  </Text>
                  {!snapshot.providers.some((provider) => provider.enabled && provider.id === r.providerId) && (
                    <ErrorText error={"主机未启用执行器 " + r.providerId} />
                  )}
                  <Health client={client} role={r} projectId={projectId} revision={db.revision} />
                </View>
              ))}
            </>
          )
        ) : section === "rosters" ? (
          <>
            <Text style={s.hint}>将角色拖入画布，设置职责与交接条件。保存后可以反复使用。</Text>
            {!db.rosters.length && <Text style={s.card}>还没有团队。点击「创建团队」开始。</Text>}
            {db.rosters.filter(visible).map((t) => (
              <View key={t.id} style={s.card}>
                <View style={s.row}>
                  <Text style={[s.title, s.flex]}>{t.name}</Text>
                  <Text style={s.tag}>
                    {db.references?.[t.id]
                      ? db.references[t.id].name + " · " + db.references[t.id].commit?.slice(0,8) + " · 只读"
                      : t.shared
                        ? "共享"
                        : db.origins?.[t.id]?.host.startsWith("org:")
                          ? "旧版个人副本"
                          : db.origins?.[t.id]
                            ? "来自 " + db.origins[t.id].name
                            : "仅此机器"}
                  </Text>
                  {!db.references?.[t.id] && (
                    <>
                      <Button
                        disabled={busy}
                        onPress={() => run({ op: "roster", roster: { ...t, shared: !t.shared } })}
                      >
                        {t.shared ? "取消共享" : "设为共享"}
                      </Button>
                      <Button onPress={() => navigate?.({ machineKey: props.hostKey, manage: true, rosterId: t.id })}>管理配置</Button>
                    </>
                  )}
                  <Button kind="primary" onPress={() => navigate?.({ machineKey: props.hostKey, rosterId: t.id })}>
                    创建任务
                  </Button>
                </View>
                <Text style={s.hint}>
                  {t.canvas?"画布团队 · "+t.members.length+" 个角色 · "+t.canvas.edges.length+" 条交接":teamModes[t.mode??"temporary"].name+" · 负责人 "+t.captain.providerId+" · "+t.members.length+" 个节点 · 并行上限 "+t.maxParallel}
                </Text>
                <View style={s.row}>
                  {t.members.map((m, i) => (
                    <Text style={s.tag} key={i}>
                      {m.standby || (t.mode==="autonomous" && i>0)?"候选专家":"T"+(i+1)}　{db.roles.find((r) => r.id === m.roleId)?.name || m.role || m.title}
                    </Text>
                  ))}
                </View>
                {t.members.some((m) => m.roleId && !db.roles.some((r) => r.id === m.roleId)) && (
                  <ErrorText error="角色引用失效，请在管理配置中重新绑定" />
                )}
                {!db.references?.[t.id] && (
                  <Remove label="移除常驻团队，保留执行记录" run={() => run({ op: "deleteRoster", id: t.id })} />
                )}
              </View>
            ))}
          </>
        ) : (
          <>
            {(tab==="sources" || tab==="skill") && <LocalLibrary {...args}/>}
            {tab === "sources" ? (
              <Sources {...args} select={select} />
            ) : (
              <>
                <Field label="搜索能力" value={query} onChange={search} placeholder="名称、命名空间或说明" />
                {tab === "skill" && <View style={s.row}>
                  {["全部","本地库","已订阅"].map(v=><Button key={v} onPress={()=>chooseOrigin(v)}
                    kind={origin===v?"primary":"secondary"}>{v}</Button>)}
                  <Text style={[s.flex,s.hint]}>已选 {selected.length} 项</Text>
                  {!!selected.length && <Button onPress={()=>pick([])}>清空</Button>}
                  <Button disabled={selected.length>64||busy} kind="primary" onPress={()=>newRole(selected)}>
                    {selected.length?"用所选 Skill 创建角色":"新建角色"}
                  </Button>
                </View>}
                {tab === "mcp" && (
                  <View style={s.card}>
                    <Text style={s.title}>项目连接映射</Text>
                    {projectMenu("映射项目")}
                    <Bindings key={projectId} {...args} projectId={projectId} />
                  </View>
                )}
                <Text style={s.hint}>同步能力源后自动启用最新技能和工具，无需手动批准。已启动的任务保留原版本。</Text>
                {db.sources.flatMap((source) =>
                  [...source.packages, ...db.releases.filter((r) => r.sourceId === source.id && r.missing)]
                    .filter(
                      (pkg) =>
                        pkg.kind === tab &&
                        (tab!=="skill" || origin==="全部" || (origin==="本地库")===(source.id===db.localLibrary?.sourceId)) &&
                        (pkg.name + " " + pkg.description).toLowerCase().includes(query.toLowerCase()),
                    )
                    .map((pkg) => <PackageCard key={source.id + pkg.name} {...args} pkg={pkg} sourceId={source.id}
                      checked={selected.includes(pkg.name)}
                      togglePick={()=>pick(selected.includes(pkg.name)?selected.filter(n=>n!==pkg.name):[...selected,pkg.name])}/>),
                )}
                {!db.sources.some((src) => src.packages.some((pkg) => pkg.kind === tab)) && (
                  <Button onPress={() => select("sources")}>添加或同步能力源</Button>
                )}
              </>
            )}
          </>
        ))}
      {!!error && <ErrorText error={error} />}
    </ScrollView>
  );
}

function Remove({ label, run, detail }: { label: string; run(): void; detail?: string }) {
  const [confirm, ask] = useState(false);
  return (
    <View style={s.row}>
      <Button
        kind="ghost"
        onPress={() => {
          if (confirm) run();
          ask(!confirm);
        }}
      >
        {confirm ? "确认" + label : label}
      </Button>
      {confirm && <Button onPress={() => ask(false)}>取消</Button>}
      {confirm && detail && <Text style={s.hint}>{detail}</Text>}
    </View>
  );
}

function Sources({ hostKey, fleet, db, busy, save, select }: Editor & { select(v: string): void }) {
  const [draft, set] = useState<{ kind: (typeof subscriptionKinds)[number]; location: string; ref?: string }>({
    kind: "git",
    location: "",
  });
  const [open, toggle] = useState(!db.sources.some(s=>s.id!==db.localLibrary?.sourceId));
  const [details, inspect] = useState<{ sourceId: string; kind: "roles" | "teams" }>();
  const { kind, location, ref } = draft;
  return (
    <>
      <View style={s.row}>
        <Text style={[s.hint, s.flex]}>
          已缓存的技能快照 {size(db.storage.bytes)}　·　可回收 {size(db.storage.unused)}
        </Text>
        <Button disabled={busy || !db.storage.unused} onPress={() => save({ op: "clean" })}>
          清理缓存
        </Button>
        <Button kind="primary" onPress={() => toggle(!open)}>
          {open ? "收起" : "＋ 添加能力源"}
        </Button>
      </View>
      {open && (
        <View style={s.card}>
          <Text style={s.title}>订阅能力源</Text>
          <View style={s.row}>
            {subscriptionKinds.map((id) => (
              <Button
                key={id}
                kind={id === kind ? "primary" : "secondary"}
                onPress={() => set({ kind: id, location: "" })}
              >
                {kinds[id]}
              </Button>
            ))}
          </View>
          <Field
            label={kind === "git" ? "Git 仓库地址" : "目录路径"}
            value={location}
            onChange={(location) => set({ ...draft, location })}
          />
          {kind === "git" && (
            <Field label="分支或标签（默认 HEAD）" value={ref ?? ""} onChange={(ref) => set({ ...draft, ref })} />
          )}
          <Text style={s.hint}>
            命名空间从能力源自动读取。根目录 agentboard.yaml 可声明 namespace: android，也可在包中声明 @android/包名。
          </Text>
          <Text style={s.hint}>
            {kind === "git"
              ? "支持 SSH、HTTPS 和主机 Git。角色和团队从 roles/*.json、teams/*.json 读取。登录后远程仓库地址和分支会同步到个人账号。使用主机的 Git 凭据，地址中请勿包含令牌。"
              : "请填写主机路径。递归发现 SKILL.md、mcp.yaml 和 mcp.json，不修改原目录。"}
          </Text>
          <View style={s.row}>
            {hostKey === "local" && desktopBridge && kind === "local" && (
              <Button
                onPress={async () => {
                  const location = await desktopBridge?.pickFolder();
                  if (location) set({ ...draft, location });
                }}
              >
                浏览目录
              </Button>
            )}
            <Button
              disabled={busy || !location.trim()}
              kind="primary"
              onPress={() => save({ op: "sync", source: draft }, () => toggle(false))}
            >
              扫描并订阅
            </Button>
          </View>
        </View>
      )}
      {db.organizationSources?.map(({ organization, ...repo }) => {
        const existing = db.sources.find(v=>matchesGitSource(repo,v)) ?? db.sources.find(v=>v.scope===repo.scope);
        const matching = existing && matchesGitSource(repo,existing);
        return (
          <View style={s.card} key={organization.id + repo.location + "#" + (repo.ref || "")}>
            <View style={s.row}>
              <Text style={[s.flex, s.title]}>
                {organization.name} · {matching ? "@" + existing.scope : "扫描后自动识别命名空间"}
              </Text>
              <Button
                disabled={busy || (!!existing && !matching)}
                onPress={() =>
                  save({
                    op: "sync",
                    source: {
                      ...repo,
                      id: existing?.id,
                      organizationId: existing ? existing.organizationId : organization.id,
                    },
                  })
                }
              >
                扫描组织来源
              </Button>
            </View>
            <Text selectable style={s.body}>
              {repo.location} · {repo.ref || "HEAD"}
            </Text>
            {existing && !matching && <Text style={s.hint}>本机同名来源不同，请先处理冲突。</Text>}
          </View>
        );
      })}
      {db.sources.filter(src=>src.id!==db.localLibrary?.sourceId).map((src) => {
        // A repository can be visible both personally and through an organization.
        const definitions = <T extends { id: string },>(items: T[]) => {
          const unique = new Map<string, T>();
          for (const item of items) {
            if (db.references?.[item.id]?.scope === src.scope) unique.set(item.id.split(":").at(-1)!, item);
          }
          return [...unique.values()];
        };
        const roles = definitions(db.roles);
        const teams = definitions(db.rosters);
        const active = details?.sourceId === src.id ? details.kind : undefined;
        const showDefinitions = (kind: "roles" | "teams") =>
          inspect(active === kind ? undefined : { sourceId: src.id, kind });
        const count = src.packages.filter((v) => v.kind === "skill").length;
        const updates = src.packages.filter((p) =>
          db.releases.some((r) => r.name === p.name && r.digest !== p.digest),
        ).length;
        return (
          <View key={src.id} style={s.card}>
            <View style={s.row}>
              <Text style={[s.title, s.flex]}>@{src.scope}</Text>
              <Text style={s.tag}>{kinds[src.kind]}</Text>
              {!!db.gitIssues?.[src.id] && <Text style={s.hint}>Git 配置不可用 · {db.gitIssues[src.id]}</Text>}
              <Text style={s.hint}>
                {
                  { manifest: "清单声明", package: "包名声明", builtin: "自动生成", legacy: "沿用原命名空间" }[
                    src.scopeOrigin ?? "legacy"
                  ]
                }
              </Text>
              <Button disabled={busy} onPress={() => save({ op: "sync", source: src })}>
                同步
              </Button>
            </View>
            <Text selectable style={s.body}>
              {src.location || src.projectId || "Codex"} {src.ref} {src.commit?.slice(0, 10)}
            </Text>
            <View style={s.row}>
              <Button onPress={() => select("skill")}>{count} Skills</Button>
              <Button onPress={() => select("mcp")}>{src.packages.length - count} MCP</Button>
              {src.kind === "git" && <>
                <Button kind={active === "teams" ? "primary" : "secondary"} disabled={!teams.length}
                  onPress={() => showDefinitions("teams")}>{teams.length} {teams.length === 1 ? "Team" : "Teams"}</Button>
                <Button kind={active === "roles" ? "primary" : "secondary"} disabled={!roles.length}
                  onPress={() => showDefinitions("roles")}>{roles.length} {roles.length === 1 ? "Role" : "Roles"}</Button>
              </>}
              <Text style={s.hint}>
                {updates} 项有变化　·　{new Date(src.updatedAt).toLocaleString()}
              </Text>
            </View>
            {active === "teams" && teams.map(team => (
              <View key={team.id} style={s.sub}>
                <View style={s.row}>
                  <Text style={[s.body, s.flex]}>{team.name}</Text>
                  <Text style={s.tag}>{team.members.length} 名成员</Text>
                </View>
                <Text style={s.hint}>{team.members.map(member =>
                  roles.find(role => role.id === member.roleId)?.name || member.role || member.title
                ).join(" · ")}</Text>
              </View>
            ))}
            {active === "roles" && roles.map(role => (
              <View key={role.id} style={s.sub}>
                <View style={s.row}>
                  <Text style={[s.body, s.flex]}>{role.name}</Text>
                  <Text style={s.tag}>{role.providerId} · {role.model || "默认模型"}</Text>
                </View>
                {!!role.persona && <Text style={s.hint}>{role.persona}</Text>}
                {!!role.skills.length && <Text selectable style={s.hint}>{role.skills.map(skill => skill.name).join(" · ")}</Text>}
              </View>
            ))}
            <Remove label="取消订阅" run={() => save({ op: "forget", id: src.id })}
              detail={hostKey === "local" && !src.organizationId && fleet.account.directory?.catalog.gitSources?.some(repo => matchesGitSource(repo, src))
                ? "同时停止此来源的账号同步，其他设备已扫描的副本会保留。" : undefined}
            />
          </View>
        );
      })}
    </>
  );
}

function PackageCard({ db, pkg, sourceId, busy, save, checked, togglePick }: Editor &
  {pkg: Artifact; sourceId: string; checked:boolean; togglePick():void}) {
  const [open, toggle] = useState(false);
  const { name, digest } = pkg;
  const current = db.releases.find((p) => p.name === name);
  const changed = current && digest !== current.digest;
  const roles = owners(db, name);
  const rosterNames = db.rosters
    .filter((t) => t.members.some((m) => roles.some((r) => r.id === m.roleId)))
    .map((t) => t.name);
  const alternatives = db.releases.filter((p) => p.name !== name && p.kind === pkg.kind && !p.deprecated);
  const [replacement, replace] = useState("");
  return (
    <View style={[s.card,pkg.kind==="skill" && {paddingVertical:10,gap:6},checked && {borderColor:p.accent}]}>
      <View style={s.row}>
        {pkg.kind==="skill" && current && !current.deprecated ?
          <Check title={name} checked={checked} toggle={togglePick} hint={pkg.description}/> :
          <Text selectable style={[s.title, s.flex]}>{name}</Text>}
        {pkg.kind==="skill" && <Text style={s.hint}>{pkg.localOrigin==="agent"?"Agent 创建":
          pkg.localOrigin==="import"?"目录导入":pkg.localOrigin?"本地库":"已订阅"}</Text>}
        {pkg.kind==="skill" && <Text style={s.hint}>{pkg.version}　·　{roles.length} 个角色</Text>}
        <Text style={s.tag}>
          {current?.missing
            ? "来源已下架"
            : changed
              ? "有更新"
              : current?.deprecated
                ? "已弃用"
                : current
                  ? "已启用"
                  : "未启用"}
        </Text>
        <Button onPress={() => toggle(!open)}>{open ? "收起" : "查看版本与引用"}</Button>
      </View>
      {!!pkg.description && (pkg.kind!=="skill" || !current || current.deprecated) && (
        <Text numberOfLines={3} style={s.body}>
          {pkg.description}
        </Text>
      )}
      {(open || pkg.kind!=="skill") && <View style={s.row}>
        <Text style={[s.hint, s.flex]}>
          {current && changed ? identity(current) + " → " : ""}
          {identity(pkg)}　·　{roles.length} 个角色
          {pkg.kind === "skill" &&
            pkg.sizes &&
            pkg.additionalBytes !== undefined &&
            "　·　包大小 " +
              size(Object.values(pkg.sizes).reduce((n, v) => n + v, 0)) +
              "　·　预计新增 " +
              size(pkg.additionalBytes)}
        </Text>
      </View>}
      {open && (
        <>
          <Text selectable style={s.body}>
            {pkg.path || "根目录"}　{pkg.commit?.slice(0, 12)}
          </Text>
          {changed && (
            <Text selectable style={s.body}>
              {[
                ...pkg.files.filter((f) => !current.files.includes(f)).map((f) => "＋ " + f),
                ...pkg.files
                  .filter((f) => current.files.includes(f) && current.hashes?.[f] !== pkg.hashes?.[f])
                  .map((f) => "修改 " + f),
                ...current.files.filter((f) => !pkg.files.includes(f)).map((f) => "移除 " + f),
              ].join("\n")}
            </Text>
          )}
          <Text selectable style={s.hint}>
            {pkg.mcp ? JSON.stringify(pkg.mcp, null, 2) : pkg.files.slice(0, 32).join("　")}
          </Text>
          {changed && current?.mcp && (
            <Text selectable style={s.hint}>
              原服务配置 {JSON.stringify(current.mcp)}
            </Text>
          )}
          <Text style={s.hint}>
            必需依赖 {Object.keys(pkg.dependencies).join("、") || "无"}　·　可选{" "}
            {Object.keys(pkg.optionalDependencies).join("、") || "无"}
          </Text>
          <Text style={s.body}>
            角色 {roles.map((r) => r.name).join("、") || "无"}　·　团队 {rosterNames.join("、") || "无"}
          </Text>
          <View style={s.row}>
            {!current?.missing && (
              <Button kind="primary" disabled={busy} onPress={() => save({ op: "select", sourceId, name, digest })}>
                {changed ? "更新到当前版" : current ? "重新同步" : "启用"}
              </Button>
            )}
            {db.history
              .filter((p) => p.name === name)
              .map((p) => (
                <View key={p.digest} style={s.row}>
                  <Button disabled={busy} onPress={() => save({ op: "select", sourceId, name, digest: p.digest })}>
                    切换到 {p.version}
                  </Button>
                  <Remove
                    label={"清除版本 " + p.version}
                    run={() => save({ op: "dropVersion", name, digest: p.digest })}
                  />
                </View>
              ))}
            {current && (
              <Button onPress={() => save({ op: "deprecate", name, value: !current.deprecated })}>
                {current.deprecated ? "恢复使用" : "标记弃用"}
              </Button>
            )}
          </View>
          {current && (
            <>
              <Text style={s.hint}>移除后，缺少必需能力的角色无法执行新任务。已启动任务保留快照。不会删除源文件。</Text>
              {!!alternatives.length && (
                <SettingMenu
                  label="替代包"
                  value={replacement || "不替换"}
                  options={[{ id: "", label: "不替换" }, ...alternatives.map((a) => ({ id: a.name, label: a.name }))]}
                  onSelect={replace}
                />
              )}
              <Remove
                label={replacement ? "替换并移除引用" : "移除引用"}
                run={() => save({ op: "remove", name, force: true, replacement: replacement || undefined })}
              />
            </>
          )}
        </>
      )}
    </View>
  );
}

function Bindings({ db, projectId, save }: Editor & { projectId: string }) {
  const [alias, set] = useState("");
  const choices = db.releases.filter((r) => r.kind === "mcp" && !r.deprecated);
  return (
    <>
      <Text style={s.hint}>角色可以按别名匹配当前项目的连接。原生 MCP 需要使用原服务名。</Text>
      {db.bindings
        .filter((b) => b.projectId === projectId)
        .map((b) => (
          <View key={b.alias} style={s.row}>
            <Text style={s.body}>
              {b.alias} → {b.name}
            </Text>
            <Button onPress={() => save({ op: "bind", projectId, alias: b.alias })}>解除绑定</Button>
          </View>
        ))}
      <Field label="能力别名" value={alias} onChange={set} placeholder="例如 logs" />
      <SettingMenu
        label="绑定服务"
        value="绑定服务"
        disabled={!projectId || !alias || !choices.length}
        options={choices.map((p) => ({ id: p.name, label: p.name }))}
        onSelect={(name) => save({ op: "bind", projectId, alias, name }, () => set(""))}
      />
    </>
  );
}

function Health({
  client,
  role,
  projectId,
  revision,
}: {
  client: BoardClient;
  role: RoleConfig;
  projectId: string;
  revision: number;
}) {
  const [result, set] = useState("");
  const [error, fail] = useState("");
  useEffect(() => {
    let live = true;
    const timer = setTimeout(
      () =>
        void client
          .call("team.previewRole", {
            role: role.id?.startsWith("org:") ? { ...role, id: undefined } : role,
            reference: role.id,
            projectId: projectId || undefined,
          })
          .then((lock) => {
            if (!live) return;
            fail("");
            set(
              [
                ...lock.packages.map(
                  (p) =>
                    p.name +
                    "@" +
                    p.version +
                    (p.nativeName ? " · $" + p.nativeName : "") +
                    (p.kind === "skill"
                      ? " · " + invocationLabels[role.skills.find((r) => r.name === p.name)?.invocation ?? "auto"]
                      : ""),
                ),
                ...lock.warnings,
              ].join("　") || "无需额外依赖",
            );
          })
          .catch((e) => {
            if (live) fail(problem(e));
          }),
      250,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [client, role, projectId, revision]);
  return error ? <ErrorText error={error} /> : <Text style={s.hint}>执行环境预览　{result || "检查中…"}</Text>;
}

function RoleEditor({
  db, hostKey, update,
  client,
  snapshot,
  projectId,
  busy,
  save,
  role: r,
  edit,
}: Editor & { projectId: string; role: RoleConfig; edit(r?: RoleConfig): void }) {
  const change = (patch: Partial<RoleConfig>) => edit({ ...r, ...patch });
  const native = r.providerId === "codex" && r.skillDelivery !== "prompt";
  let invalid = "";
  for (const ref of r.skills) {
    if (!native && ref.invocation && ref.invocation !== "auto")
      invalid = "请先将技能切换为按需使用，或恢复 Codex 原生模式";
    if (ref.invocation === "verify") {
      try {
        skillCommand(ref.check);
      } catch (e) {
        invalid = problem(e);
      }
    }
  }
  const approved = db.releases;
  const ownerOf = (name: string) =>
    db.sources.find((s) => s.id === approved.find((p) => p.name === name)?.sourceId)?.organizationId;
  const [query,search] = useState("");
  const [origin,filter] = useState("全部来源");
  const [advanced,expand] = useState(false);
  const skills = approved.filter(p=>p.kind==="skill" && !p.deprecated &&
    (origin==="全部来源" || (p.sourceId===db.localLibrary?.sourceId)===(origin==="本地库")) &&
    (p.name+" "+p.description).toLowerCase().includes(query.trim().toLowerCase()));
  if(r.skills.length>64) invalid="每个角色最多选择 64 个 Skill";
  const servers = approved.filter((p) => p.kind === "mcp" && !p.deprecated);
  return (
    <>
      <View style={[s.row,{alignItems:"flex-start",gap:16}]}>
      <View style={[s.card,{flexGrow:1,flexBasis:300}]}>
        <Text style={s.title}>角色信息</Text>
        <Field label="角色名称" value={r.name} onChange={(name) => change({ name })} placeholder="例如 客户端开发" />
        <Field label="角色提示词" value={r.persona} multiline onChange={(persona) => change({ persona })} />
        <View style={s.row}>
          <SettingMenu
            label="默认执行器"
            value={r.providerId}
            options={snapshot.providers.filter((p) => p.enabled).map((p) => ({ id: p.id, label: p.name }))}
            onSelect={(providerId) => change({ providerId, model: undefined, effort: undefined, mode: "inherit" })}
          />
          <Button onPress={() => change({ manual: !r.manual })}>{r.manual ? "手动审批" : "沿用主机审批"}</Button>
        </View>
        <TeamRoute key={r.providerId} client={client} member={r} change={change} />
      </View>
      <View style={[s.card,{flexGrow:1.5,flexBasis:390}]}>
        <View style={s.row}>
          <Text style={[s.title,s.flex]}>选择 Skills · 已选 {r.skills.length}</Text>
          <LocalLibrary {...{client,hostKey,db,busy}} update={(catalog,names)=>{
            update(catalog,names);search("");filter("全部来源");
          }} compact/>
        </View>
        <Field label="搜索技能" value={query} onChange={search} placeholder="输入名称、包名或说明"/>
        <View style={s.row}>{["全部来源","本地库","已订阅"].map(v=><Button key={v} kind={v===origin?"primary":"secondary"} onPress={()=>filter(v)}>{v}</Button>)}</View>
        <ScrollView style={{maxHeight:350}} contentContainerStyle={{gap:4}}>
          {!skills.length && <Text style={s.hint}>没有匹配的 Skill，可从目录导入或切换来源。</Text>}
          {skills.map(pkg=>{
            const name=pkg.name, ref=r.skills.find(v=>v.name===name);
            return <View key={name} style={[s.row,{borderRadius:8,padding:9,backgroundColor:ref?p.accentSoft:p.canvas}]}>
              <Check title={name} checked={!!ref} hint={pkg.version+" · "+(pkg.description||"暂无说明")}
                disabled={busy || (!ref && r.skills.length>=64)}
                toggle={()=>change({skills:ref?r.skills.filter(v=>v!==ref):
                  [...r.skills,{name,organizationId:ownerOf(name),range:"latest",optional:false}]})}/>
              {ref && <Button disabled={ref.invocation==="verify"} onPress={()=>change({skills:r.skills.map(v=>v===ref?{...v,optional:!v.optional}:v)})}>
                {ref.optional?"可选":"必需"}</Button>}
            </View>;
          })}
        </ScrollView>
        <Text style={s.hint}>新选择的 Skill 默认为必需。可在下方调整版本和调用方式。</Text>
      </View>
      </View>
      <View style={s.row}>
        <Button onPress={()=>expand(!advanced)}>{advanced?"收起高级设置":"高级设置"}</Button>
        <Text style={s.hint}>技能加载、版本与验收　·　MCP {modes[r.mode]}</Text>
      </View>
      {advanced && <>
      <View style={s.card}>
        <Text style={s.title}>技能加载与版本</Text>
        {r.providerId === "codex" && (
          <View style={s.row}>
            <Button kind={native ? "primary" : "secondary"} onPress={() => change({ skillDelivery: "native" })}>
              原生加载
            </Button>
            <Button kind={!native ? "primary" : "secondary"} onPress={() => change({ skillDelivery: "prompt" })}>
              提示词模式
            </Button>
          </View>
        )}
        <Text style={s.hint}>
          {native
            ? "启动时核对 Codex 技能目录。默认调用在首轮加载，强制验收还会在提交时检查结果。"
            : "仅在提示词中提供文件路径，不保证模型读取。"}
        </Text>
        <Text style={s.hint}>latest 跟随当前已同步版本，也可输入 ^2.0.0 或固定版本。</Text>
        {r.skills.map((ref, i) => {
          const patch = (values: Partial<typeof ref>) =>
            change({ skills: r.skills.map((v, j) => (j === i ? { ...v, ...values } : v)) });
          return (
            <View key={ref.name} style={s.sub}>
              <View style={s.row}>
                <Text style={[s.body, s.flex]}>{ref.name}</Text>
                <Button disabled={ref.invocation === "verify"} onPress={() => patch({ optional: !ref.optional })}>
                  {ref.optional ? "可选" : "必需"}
                </Button>
                <Button onPress={() => change({ skills: r.skills.filter((v) => v !== ref) })}>解除引用</Button>
              </View>
              {(native || (ref.invocation && ref.invocation !== "auto")) && (
                <View style={s.row}>
                  {(Object.keys(invocationLabels) as Array<keyof typeof invocationLabels>).map((invocation) => (
                    <Button
                      key={invocation}
                      kind={(ref.invocation ?? "auto") === invocation ? "primary" : "secondary"}
                      disabled={!native && invocation !== "auto"}
                      onPress={() =>
                        patch({
                          invocation,
                          optional: invocation === "verify" ? false : ref.optional,
                          check: invocation === "verify" ? (ref.check ?? "") : undefined,
                        })
                      }
                    >
                      {invocationLabels[invocation]}
                    </Button>
                  ))}
                </View>
              )}
              {ref.invocation === "verify" && (
                <>
                  <Field
                    label="验收命令（JSON 参数数组）"
                    value={ref.check ?? ""}
                    placeholder={'["node","scripts/check.mjs"]'}
                    onChange={(check) => patch({ check })}
                  />
                  <Text style={s.hint}>
                    每次提交单独批准后在主机项目目录执行，限时 10 分钟。退出码须为 0。不要在共享配置中填写密钥。
                  </Text>
                </>
              )}
              <Field label="版本范围" value={ref.range} onChange={(range) => patch({ range })} />
            </View>
          );
        })}
      </View>
      <View style={s.card}>
        <Text style={s.title}>MCP 服务</Text>
        <View style={s.row}>
          {Object.entries(modes).map(([id, label]) => (
            <Button
              key={id}
              disabled={id !== "inherit" && r.providerId !== "codex"}
              kind={r.mode === id ? "primary" : "secondary"}
              onPress={() => change({ mode: id as RoleConfig["mode"] })}
            >
              {label}
            </Button>
          ))}
        </View>
        {r.mode !== "inherit" && (
          <>
            <Text style={s.hint}>
              限定模式会在启动前检查实际连接；别名冲突或工具清单不一致时阻止执行。授权范围不包括执行器内置工具。
            </Text>
            {r.servers.map((ref, i) => {
              const patch = (values: Partial<typeof ref>) =>
                change({ servers: r.servers.map((v, j) => (j === i ? { ...v, ...values } : v)) });
              return (
                <View key={i} style={s.sub}>
                  <View style={s.row}>
                    <Text style={[s.body, s.flex]}>{ref.name === "$project" ? "按项目匹配" : ref.name}</Text>
                    <Button onPress={() => change({ servers: r.servers.filter((v) => v !== ref) })}>解除引用</Button>
                  </View>
                  <Field label="连接别名" value={ref.alias} onChange={(alias) => patch({ alias })} />
                  <Field
                    label="允许工具（空格分隔，留空继承该连接）"
                    value={ref.tools.join(" ")}
                    onChange={(v) => patch({ tools: v.split(" ") })}
                  />
                </View>
              );
            })}
            <SettingMenu
              label="添加 MCP"
              value="＋ 添加 MCP"
              options={[
                { id: "$project", label: "按项目匹配" },
                ...servers.map((p) => ({ id: p.name, label: p.name })),
              ]}
              onSelect={(name) =>
                change({
                  servers: [
                    ...r.servers,
                    {
                      name,
                      organizationId: name === "$project" ? undefined : ownerOf(name),
                      alias: servers.find((p) => p.name === name)?.native || "role_" + (r.servers.length + 1),
                      tools: [],
                    },
                  ],
                })
              }
            />
          </>
        )}
      </View>
      </>}
      {invalid ? (
        <ErrorText error={invalid} />
      ) : (
        <Health client={client} role={r} projectId={projectId} revision={db.revision} />
      )}
      <View style={s.row}>
        <Button
          disabled={busy || !r.name.trim() || !!invalid}
          kind="primary"
          onPress={() => {
            save(
              { op: "role", role: { ...r, servers: r.servers.map((v) => ({ ...v, tools: v.tools.filter(Boolean) })) } },
              () => edit(),
            );
          }}
        >
          保存角色
        </Button>
        <Button disabled={busy} onPress={() => edit()}>取消</Button>
        {r.id && (
          <Remove label="删除角色" run={() => save({ op: "deleteRole", id: r.id! }, () => edit())} />
        )}
      </View>
    </>
  );
}

const s = StyleSheet.create({
  page: { width: "100%", maxWidth: 960, alignSelf: "center", padding: 2, gap: 16 },
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 },
  flex: { flex: 1, minWidth: 120 },
  heading: { fontWeight: "700", fontSize: 24, color: p.ink },
  title: { fontSize: 17, fontWeight: "700", color: p.ink },
  hint: { fontSize: 13, lineHeight: 20, color: p.secondary },
  body: { fontSize: 14, lineHeight: 22, color: p.ink },
  card: { backgroundColor: p.paper, padding: 18, borderWidth: 1, borderColor: p.edge, borderRadius: 14, gap: 12 },
  sub: { backgroundColor: p.canvas, borderRadius: 10, padding: 12, gap: 8 },
  tag: {
    fontSize: 12,
    fontWeight: "600",
    color: p.accent,
    backgroundColor: p.accentSoft,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 6,
  },
});
