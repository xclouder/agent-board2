import { useState } from "react";
import { Text, View, StyleSheet } from "react-native";
import type {
  AccountDirectory,
  Catalog,
  Organization,
  OrganizationChange,
  RoleConfig,
  Roster,
  Role,
} from "@agentboard2/protocol";
import type { useFleet } from "./useFleet";
import { RoleEditor } from "./LibraryPanel";
import { MemberFields, RolesContext, TeamRoute } from "./TeamEditor";
import { SettingMenu } from "./ProviderSettings";
import { Button, ErrorText, Field, palette } from "./ui";

type Draft = Omit<Roster, "id"> & { id?: string };
type Editor = { revision: number } & ({ role: RoleConfig; db: Catalog } | { team: Draft } | { view: Role | Roster });
export function OrganizationConfigs({ org, fleet }: { org: Organization; fleet: ReturnType<typeof useFleet> }) {
  const { account } = fleet;
  const client = fleet.connectedClient("local");
  const snapshot = fleet.machines.find((m) => m.key === "local")?.snapshot;
  const [editor, edit] = useState<Editor>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [notice, show] = useState("");
  const [expanded, expand] = useState(false);
  const [remove, ask] = useState(false);
  if (!org.catalog) return <Text style={s.note}>请升级账号服务以使用组织角色和团队。</Text>;
  const { roles, rosters } = org.catalog;
  const providers = snapshot?.providers.filter((p) => p.enabled).map((p) => ({ id: p.id, label: p.name })) ?? [];
  const providerId = providers.find((p) => p.id === "codex")?.id ?? providers[0]?.id ?? "codex";
  const revision = org.revision;
  const stale = editor && editor.revision !== revision;
  const close = () => {
    expand(false);
    edit(undefined);
    ask(false);
    fail("");
  };
  async function run(fn: () => Promise<void>) {
    wait(true);
    show("");
    fail("");
    try {
      await fn();
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      wait(false);
    }
  }
  function save(change: OrganizationChange) {
    if (!editor || stale) return;
    void run(async () => {
      await account.request("org-config", { id: org.id, revision: editor.revision, change });
      close();
      await account.refresh();
      show(change.op === "remove" ? "已从组织移除，保留个人副本" : "已保存到组织空间");
    });
  }
  function start(item?: Role | Roster, team = false) {
    if (!client) return;
    show("");
    ask(false);
    if (item && "members" in item) edit({ revision, team: item });
    else if (team)
      edit({ revision, team: { name: "", captain: { providerId }, maxParallel: 4, maxRepairs: 1, members: [] } });
    else
      void run(async () =>
        edit({
          revision,
          db: await client.call("team.library", {}),
          role: item ?? { name: "", providerId, persona: "", manual: true, mode: "inherit", skills: [], servers: [] },
        }),
      );
  }
  function dependencies(item: Role | Roster) {
    return "members" in item ? roles.filter((r) => item.members.some((m) => m.roleId === r.id)) : [item];
  }
  async function copy(item: Role | Roster) {
    if (!client) return;
    const fresh = await account.request<AccountDirectory>("directory");
    if (fresh.organizations.find((o) => o.id === org.id)?.revision !== revision)
      throw Error("组织权限或配置已变化，请刷新");
    const db = await client.call("team.library", {});
    const host = "org:" + org.id;
    function named<T extends Role | Roster>(v: T, list: (Role | Roster)[], length: number) {
      const old = list.find((r) => r.id === v.id);
      if (old && db.origins?.[old.id]?.host !== host) throw Error("个人副本已编辑，未覆盖 " + old.name);
      if (!list.some((r) => r.name === v.name && r.id !== v.id)) return v;
      const suffix = " · " + org.name.slice(0, 20) + " " + org.id.slice(0, 6);
      return { ...v, name: v.name.slice(0, length - suffix.length) + suffix };
    }
    await client.call("team.manage", {
      revision: db.revision,
      change: {
        op: "importShared",
        host,
        name: "组织 · " + org.name,
        config: {
          roles: dependencies(item).map((r) => named(r, db.roles, 80)),
          roster: "members" in item ? named(item, db.rosters, 100) : undefined,
        },
      },
    });
    close();
    show("已导入个人空间，请在角色管理中检查能力和执行器。");
  }
  const team = editor && "team" in editor ? editor.team : undefined;
  function patch(change: Partial<Draft>) {
    if (team && editor) edit({ revision: editor.revision, team: { ...team, ...change } });
  }
  const view = editor && "view" in editor ? editor.view : undefined;
  return (
    <View style={s.section}>
      <Text style={s.title}>
        组织角色 {roles.length}　·　常驻团队 {rosters.length}
      </Text>
      {!editor && (
        <>
          <Text style={s.note}>
            {org.owner
              ? "保存后对组织成员可见。请勿填写密钥和私有路径。"
              : "选择角色或团队查看详情，确认后导入个人空间。"}
          </Text>
          {org.owner && client && snapshot && (
            <View style={s.row}>
              <Button disabled={busy} onPress={() => start()}>
                新建组织角色
              </Button>
              <Button disabled={busy} onPress={() => start(undefined, true)}>
                新建组织团队
              </Button>
            </View>
          )}
          {[...roles, ...rosters].map((v) => (
            <View key={v.id} style={s.row}>
              <View style={{ flex: 1 }}>
                <Text style={s.title}>{v.name}</Text>
                <Text style={s.note}>
                  {"members" in v
                    ? "团队 · " + v.members.length + " 项分工"
                    : "角色 · " + v.providerId + " · " + v.skills.length + " Skills · " + v.servers.length + " MCP"}
                </Text>
              </View>
              <Button
                disabled={busy}
                onPress={() => {
                  show("");
                  ask(false);
                  edit({ revision, view: v });
                }}
              >
                查看配置
              </Button>
              {org.owner && client && snapshot && (
                <Button disabled={busy} onPress={() => start(v)}>
                  编辑
                </Button>
              )}
            </View>
          ))}
        </>
      )}
      {editor && (
        <Text style={s.note}>
          {org.name} · 组织配置　{stale ? "版本已变化，请取消并重新打开。" : ""}
        </Text>
      )}
      {editor && "role" in editor && client && snapshot && (
        <RoleEditor
          organization
          fleet={fleet}
          hostKey="local"
          section="roles"
          snapshot={snapshot}
          client={client}
          projectId=""
          busy={busy || !!stale}
          db={editor.db}
          role={editor.role}
          edit={(role) => (role ? edit({ ...editor, role }) : close())}
          save={(c) => {
            if (c.op === "role") save(c);
          }}
        />
      )}
      {team && client && snapshot && (
        <RolesContext.Provider value={roles}>
          <Field label="组织团队名称" value={team.name} onChange={(name) => patch({ name })} />
          <SettingMenu
            label="负责人执行器"
            value={team.captain.providerId}
            options={providers}
            onSelect={(providerId) => patch({ captain: { providerId } })}
          />
          <TeamRoute
            key={team.captain.providerId}
            member={team.captain}
            client={client}
            change={(v) => patch({ captain: { ...team.captain, ...v } })}
          />
          <View style={s.row}>
            {(["maxParallel", "maxRepairs"] as const).map((k) => (
              <SettingMenu
                key={k}
                label={k === "maxParallel" ? "最大并行数" : "最大修复次数"}
                value={String(team[k])}
                options={Array.from({ length: k === "maxParallel" ? 12 : 6 }, (_, i) => {
                  const id = String(i + (k === "maxParallel" ? 1 : 0));
                  return { id, label: id };
                })}
                onSelect={(v) => patch({ [k]: Number(v) })}
              />
            ))}
          </View>
          <Field
            multiline
            label="团队执行指令"
            value={team.executionPrompt ?? ""}
            onChange={(executionPrompt) => patch({ executionPrompt })}
          />
          {team.members.map((m, i) => (
            <View key={i} style={s.section}>
              <Text style={s.title}>分工 {i + 1}</Text>
              <MemberFields
                member={m}
                client={client}
                snapshot={snapshot}
                nodes={team.members.slice(0, i)}
                change={(v) => patch({ members: team.members.map((r, n) => (n === i ? { ...r, ...v } : r)) })}
              />
              <Button
                onPress={() =>
                  patch({
                    members: team.members
                      .filter((_, n) => n !== i)
                      .map((r) => ({ ...r, needs: r.needs.filter((n) => n !== i).map((n) => (n > i ? n - 1 : n)) })),
                  })
                }
              >
                移除分工
              </Button>
            </View>
          ))}
          <View style={s.row}>
            <Button
              disabled={team.members.length >= 48}
              onPress={() =>
                patch({
                  members: [...team.members, { providerId, needs: [], write: false, title: "", instruction: "" }],
                })
              }
            >
              添加分工
            </Button>
            <Button
              kind="primary"
              disabled={busy || !!stale || !team.name.trim() || !team.members.length}
              onPress={() => save({ op: "roster", roster: team })}
            >
              保存组织团队
            </Button>
          </View>
        </RolesContext.Provider>
      )}
      {view && (
        <>
          <Text style={s.title}>{view.name}</Text>
          {"members" in view && (
            <Text selectable style={s.note}>
              负责人 {view.captain.providerId} · 并行 {view.maxParallel} · 修复 {view.maxRepairs} 次{"\n"}
              {view.executionPrompt}
              {"\n"}
              {view.members
                .map(
                  (m, i) =>
                    i +
                    1 +
                    ". " +
                    m.title +
                    " · " +
                    (roles.find((r) => r.id === m.roleId)?.name ?? m.providerId) +
                    (m.write ? " · 可写" : " · 只读") +
                    "\n" +
                    m.instruction +
                    (m.needs.length ? "\n前置分工 " + m.needs.map((n) => n + 1).join("、") : "") +
                    (m.verify ? "\n验证命令 " + m.verify : "") +
                    (m.persona ? "\n提示词 " + m.persona : ""),
                )
                .join("\n")}
            </Text>
          )}
          {dependencies(view).map((r) => (
            <Text key={r.id} style={s.note} selectable>
              {r.name} · {r.providerId} · {r.model || "默认模型"}
              {"\n"}
              {r.persona}
              {r.skills.length > 0 ? "\nSkills · " + r.skills.map((v) => v.name + "@" + v.range).join("、") : ""}
              {r.servers.length > 0 ? "\nMCP · " + r.servers.map((v) => v.alias + " (" + v.name + ")").join("、") : ""}
            </Text>
          ))}
          <Text style={s.note}>
            请审查完整配置。导入会更新同来源的未编辑副本及依赖角色，同名个人配置会保留。不会自动执行。
          </Text>
          <Button kind="ghost" onPress={() => expand(!expanded)}>
            {expanded ? "收起完整配置" : "展开完整配置"}
          </Button>
          {expanded && (
            <Text selectable style={s.note}>
              {JSON.stringify("members" in view ? { roster: view, roles: dependencies(view) } : view, null, 2)}
            </Text>
          )}
          <View style={s.row}>
            {client && (
              <Button disabled={busy || !!stale} kind="primary" onPress={() => run(() => copy(view))}>
                导入个人空间
              </Button>
            )}
            {org.owner && (
              <Button
                disabled={busy || !!stale}
                onPress={() => (remove ? save({ op: "remove", id: view.id }) : ask(true))}
              >
                {remove ? "确认从组织移除" : "从组织移除"}
              </Button>
            )}
          </View>
        </>
      )}
      {editor && (!("role" in editor) || !client || !snapshot) && (
        <Button disabled={busy} onPress={close}>
          取消
        </Button>
      )}
      {!!notice && <Text style={s.note}>{notice}</Text>}
      <ErrorText error={error} />
    </View>
  );
}
const s = StyleSheet.create({
  section: { gap: 10, backgroundColor: palette.paper, borderRadius: 10, padding: 12 },
  title: { color: palette.ink, fontWeight: "600", fontSize: 15 },
  note: { color: palette.secondary, fontSize: 13, lineHeight: 20 },
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
});
