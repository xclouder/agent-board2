import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { matchesGitSource, orgSource, type Organization, type OrgSource, type AccountDirectory } from "@agentboard2/protocol";
import { Button, ErrorText, Field, palette as p } from "./ui";
import { SettingMenu } from "./ProviderSettings";
import type { useFleet } from "./useFleet";
type Fleet = ReturnType<typeof useFleet>;
export function OrganizationPanel({ fleet }: { fleet: Fleet }) {
  const { account } = fleet;
  const admin = account.directory?.admin;
  const orgs = account.directory?.organizations ?? [];
  const [selected, select] = useState("");
  const org = orgs.find((o) => o.id === selected) ?? orgs[0];
  const [adding, toggle] = useState(false);
  const [name, rename] = useState("");
  const [code, enter] = useState("");
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  async function submit(join: boolean) {
    wait(true);
    fail("");
    try {
      const result = await account.request<{ id: string }>(
        join ? "org-join" : "org-create",
        join ? { code } : { name },
      );
      await account.refresh();
      select(result.id);
      toggle(false);
      enter("");
      rename("");
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <Text style={s.note}>组织可定义角色、常驻团队和能力来源。个人配置独立保存，主机、工程和任务仅本人可访问。</Text>
      {org && (
        <View style={s.row}>
          <View style={{ flex: 1 }}>
            <SettingMenu
              label="切换组织"
              align="start"
              options={orgs.map((o) => ({ id: o.id, label: o.name }))}
              value={org.name}
              onSelect={select}
            />
          </View>
          <Button onPress={() => toggle(!adding)}>{adding ? "收起" : admin ? "创建或加入组织" : "加入其他组织"}</Button>
        </View>
      )}
      {(!org || adding) && (
        <>
          {admin && (
            <View style={s.row}>
              <View style={{ flex: 1 }}>
                <Field label="新组织名称" value={name} onChange={rename} />
              </View>
              <Button disabled={busy || !name.trim()} onPress={() => submit(false)}>
                创建组织
              </Button>
            </View>
          )}
          <View style={s.row}>
            <View style={{ flex: 1 }}>
              <Field label="组织邀请码" value={code} onChange={enter} />
            </View>
            <Button disabled={busy || !code.trim()} onPress={() => submit(true)}>
              加入组织
            </Button>
          </View>
        </>
      )}
      <ErrorText error={error} />
      {org && <Library key={org.id} org={org} fleet={fleet} />}
    </>
  );
}
function Library({ org, fleet }: { org: Organization; fleet: Fleet }) {
  const { account } = fleet;
  const local = fleet.connectedClient("local");
  const [available, set] = useState<OrgSource[]>([]);
  const [error, fail] = useState("");
  const [notice, show] = useState("");
  const [busy, wait] = useState(false);
  const [confirm, ask] = useState<{ label: string; run: () => Promise<void> }>();
  const [invite, setInvite] = useState("");
  async function run(fn: () => Promise<void>) {
    wait(true);
    fail("");
    show("");
    try {
      await fn();
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      wait(false);
    }
  }
  async function mutate(op: string, body: object = {}) {
    await account.request(op, { id: org.id, revision: org.revision, ...body });
    await account.refresh();
  }
  useEffect(() => {
    ask(undefined);
  }, [org.revision]);
  const label = (v: OrgSource) => (v.scope ? "@" + v.scope + " · " : "") + (v.ref || "HEAD") + "\n" + v.location;
  async function subscribe(source: OrgSource) {
    if (!local) return;
    const directory = await account.request<AccountDirectory>("directory");
    const current = directory.organizations.find((item) => item.id === org.id);
    if (
      !current ||
      current.revision !== org.revision ||
      !current.sources.some((s) => s.location === source.location && s.ref === source.ref)
    )
      throw Error("成员权限或来源已变更，请刷新");
    const db = await local.call("team.library", {});
    const old = db.sources.find(item => matchesGitSource(source,item)) ?? db.sources.find(item => item.scope === source.scope);
    if (old && (old.kind !== "git" || old.location !== source.location || old.ref !== source.ref))
      throw Error("个人空间已有不同的同名来源，未覆盖");
    const scanned = await local.call("team.manage", {
      revision: db.revision,
      change: {
        op: "sync",
        source: { ...orgSource.parse(source), organizationId: old ? old.organizationId : org.id, id: old?.id },
      },
    });
    const currentSource = scanned.sources.find(s=>matchesGitSource(source,s));
    const issue = currentSource && scanned.gitIssues?.[currentSource.id];
    const count = (items: {id:string}[]) => items.filter(item => {
      const ref = scanned.references?.[item.id];
      return ref?.id===org.id && ref.scope===currentSource?.scope;
    }).length;
    show(issue ? "Git 配置不可用 · " + issue : "扫描完成 · @" + currentSource?.scope + " · " + count(scanned.roles) + " 个角色 · " + count(scanned.rosters) + " 个团队。请在能力管理中批准需要的版本。");
  }
  return (
    <View style={s.box}>
      <Text style={s.title}>
        {org.name} · {org.owner ? "所有者" : "成员"} · {org.sources.length} 个来源
      </Text>
      <Text style={s.note}>角色和团队由 Git 仓库中的 roles/*.json 和 teams/*.json 定义。首次扫描后可在角色管理和团队管理中查看，启动前会重新检查版本。请先在能力管理中批准所需的技能和工具。</Text>
      <Text style={s.title}>成员与能力库</Text>
      {org.owner ? (
        <>
          <Button
            disabled={busy}
            onPress={() =>
              run(async () => setInvite((await account.request<{ code: string }>("org-invite", { id: org.id })).code))
            }
          >
            生成组织邀请码
          </Button>
          {!!invite && (
            <Text selectable style={s.title}>
              {invite}　10 分钟内有效，仅限一次
            </Text>
          )}
          {org.members.map((m) => (
            <View key={m.id} style={s.row}>
              <Text style={[s.note, { flex: 1 }]}>
                {m.name} · {m.id.slice(0, 8)}
              </Text>
              <Button
                disabled={busy}
                onPress={() =>
                  ask({
                    label: "移除 " + m.name + " 的访问权限？该成员将不能再引用组织配置。",
                    run: () => mutate("org-remove", { member: m.id }),
                  })
                }
              >
                移除成员
              </Button>
            </View>
          ))}
          {local && (
            <Button
              disabled={busy}
              onPress={() =>
                run(async () => {
                  const db = await local.call("team.library", {});
                  const sources = db.sources
                    .filter((s) => !s.organizationId)
                    .flatMap(({ kind, scope, location, ref }) => {
                      const parsed = orgSource.safeParse({ kind, scope, location, ref });
                      return parsed.success ? [parsed.data] : [];
                    });
                  set(sources);
                  if (!sources.length) show("请先在个人能力管理中订阅不含凭据的 Git 仓库。");
                })
              }
            >
              选择本机 Git 来源
            </Button>
          )}
          {available.map((v) => (
            <View key={v.scope} style={s.row}>
              <Text style={[s.note, { flex: 1 }]}>{label(v)}</Text>
              <Button
                disabled={busy}
                onPress={() =>
                  ask({
                    label: "将下列来源发布给组织成员？命名空间由执行主机从仓库自动识别。\n" + label(v),
                    run: async () => {
                      await mutate("org-source", { source: v });
                      set([]);
                    },
                  })
                }
              >
                发布到组织
              </Button>
            </View>
          ))}
        </>
      ) : (
        <Button
          disabled={busy}
          onPress={() =>
            ask({ label: "退出后新任务不能再引用组织配置，已有执行记录保留。", run: () => mutate("org-leave") })
          }
        >
          退出组织
        </Button>
      )}
      {org.sources.map((v) => (
        <View key={v.location+"#"+(v.ref||"")} style={s.row}>
          <Text selectable style={[s.note, { flex: 1 }]}>
            {label(v)}
          </Text>
          {local && (
            <Button
              disabled={busy}
              onPress={() =>
                ask({
                  label: "使用本机 Git 凭据扫描此来源？不会自动安装或批准工具。\n" + label(v),
                  run: () => subscribe(v),
                })
              }
            >
              扫描并审查版本
            </Button>
          )}
          {org.owner && (
            <Button
              disabled={busy}
              onPress={() =>
                ask({ label: "停止向组织发布以下来源？\n" + label(v), run: () => mutate("org-drop", { source: v }) })
              }
            >
              撤下
            </Button>
          )}
        </View>
      ))}
      {confirm && (
        <>
          <Text style={s.note}>{confirm.label}</Text>
          <View style={s.row}>
            <Button onPress={() => ask(undefined)}>取消</Button>
            <Button
              disabled={busy}
              kind="primary"
              onPress={() => {
                ask(undefined);
                void run(confirm.run);
              }}
            >
              确认
            </Button>
          </View>
        </>
      )}
      {!!notice && <Text style={s.note}>{notice}</Text>}
      <ErrorText error={error} />
    </View>
  );
}
const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" },
  title: { color: p.ink, fontSize: 15, fontWeight: "600" },
  note: { color: p.secondary, fontSize: 13, lineHeight: 20 },
  box: { backgroundColor: p.canvas, borderRadius: 12, padding: 12, gap: 10 },
});
