import { useEffect, useState, type ReactNode } from "react";
import { Text, View, StyleSheet } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import {
  matchesGitSource,
  portableGitSource,
  type AccountDirectory,
  type Catalog,
  type SharedCatalog,
  type PersonalGitSource,
} from "@agentboard2/protocol";
import { ErrorText, palette as p } from "./ui";

type Props = {
  user: AccountDirectory;
  local?: BoardClient;
  refreshId: number;
  action(label: string, fn: () => Promise<void>, primary?: boolean): ReactNode;
  sensitive(label: string, detail: string, fn: () => Promise<void>): ReactNode;
  publish(config: SharedCatalog): Promise<void>;
};
function combine<T extends { id: string }>(remote: T[], local: T[]) {
  return Array.from(new Map([...remote, ...local].map((v) => [v.id, v])).values());
}
export function PersonalConfigs({ user, local, refreshId, action, sensitive, publish }: Props) {
  const [db, set] = useState<Catalog>();
  const [error, fail] = useState("");
  const [preview, show] = useState(false);
  useEffect(() => {
    let active = true;
    set(undefined);
    fail("");
    show(false);
    if (local)
      void local
        .call("team.library", {})
        .then((data) => {
          if (active) set(data);
        })
        .catch((e) => {
          if (active) fail(e instanceof Error ? e.message : String(e));
        });
    return () => {
      active = false;
    };
  }, [local, user.revision, refreshId]);

  const { catalog } = user;
  const pending = (item: { id: string }) => !db?.references?.[item.id] && !db?.origins?.[item.id];
  const roles = db?.roles.filter(pending) ?? [];
  const teams = db?.rosters.filter(pending) ?? [];
  const legacy = roles.length + teams.length;
  const git = catalog.gitSources ?? [];
  const localSources = db?.sources.filter((s) => !s.organizationId) ?? [];
  const localOnly = localSources.filter((s) => !git.some((repo) => matchesGitSource(repo, s)));
  const problem = error || db?.syncIssue;
  const status = !local
    ? "账号已保存"
    : problem
      ? "同步异常"
      : !db
        ? "正在检查"
        : legacy
          ? "有本机配置待合并"
          : "已同步";
  const setGit = (gitSources: PersonalGitSource[]) => publish({ ...catalog, gitSources });
  return (
    <>
      <View style={s.card}>
        <View style={s.row}>
          <Text style={[s.title, s.flex]}>个人角色与团队</Text>
          <Text style={s.status}>{status}</Text>
        </View>
        <Text style={s.note}>保存后自动同步到同一账号的其他桌面端，无需开启远程访问。</Text>
        <View style={s.row}>
          {[
            { label: "角色", items: catalog.roles },
            { label: "常驻团队", items: catalog.rosters },
          ].map(({ label, items }) => (
            <View key={label} style={[s.item, s.flex]}>
              <Text style={s.name}>
                {label} · {items.length}
              </Text>
              <Text style={s.note}>{items.map((v) => v.name).join("、") || "暂无"}</Text>
            </View>
          ))}
        </View>
        <ErrorText error={problem} />
        {!!legacy && (
          <View style={s.item}>
            <Text style={s.name}>发现 {legacy} 项仅保存在本机的配置</Text>
            {!preview ? (
              action("预览待合并配置", async () => show(true))
            ) : (
              <>
                {!!roles.length && <Text style={s.note}>角色　{roles.map((r) => r.name).join("、")}</Text>}
                {!!teams.length && <Text style={s.note}>团队　{teams.map((t) => t.name).join("、")}</Text>}
                {sensitive(
                  "合并到个人空间",
                  "同 ID 的账号配置将以本机内容更新，其他配置保留。请确认提示词和验证命令中没有密钥。",
                  async () => {
                    await publish({
                      ...catalog,
                      roles: combine(catalog.roles, roles),
                      rosters: combine(catalog.rosters, teams),
                    });
                    show(false);
                  },
                )}
                {action("收起预览", async () => show(false))}
              </>
            )}
          </View>
        )}
      </View>
      <View style={s.card}>
        <Text style={s.title}>个人 Git 来源 · {git.length}</Text>
        <Text style={s.note}>
          {user.supportsPersonalGit
            ? "在「能力管理」订阅的远程 Git 地址和分支会自动同步。首次在新设备扫描后，可使用仓库中的角色和团队。技能与工具需在本机批准。"
            : "请升级账号服务器以同步个人 Git 来源。"}
        </Text>
        {git.map((repo) => {
          const src = localSources.find((v) => matchesGitSource(repo, v));
          const issue = src && db?.gitIssues?.[src.id];
          const fromRepo = (item: { id: string }) => src && db?.references?.[item.id]?.id === src.id;
          const state = !local
            ? "账号已保存"
            : error
              ? "检查失败"
              : !db
                ? "正在检查"
                : !src
                  ? "待本机扫描"
                  : issue
                    ? "读取失败"
                    : "已同步";
          return (
            <View key={repo.id} style={s.item}>
              <View style={s.row}>
                <Text selectable style={[s.name, s.flex]}>
                  {src ? "@" + src.scope + " · " : ""}
                  {repo.ref || "HEAD"}
                </Text>
                <Text style={s.status}>{state}</Text>
              </View>
              <Text selectable style={s.note}>
                {repo.location}
              </Text>
              {src && db && !issue && (
                <Text style={s.note}>
                  {db.rosters.filter(fromRepo).length} 个团队　·　{db.roles.filter(fromRepo).length} 个角色　·　
                  {src.packages.filter((pkg) => pkg.kind === "skill").length} 个技能
                </Text>
              )}
              <ErrorText error={issue} />
              <View style={s.row}>
                {local &&
                  db &&
                  (!src || issue) &&
                  action(
                    src ? "重新扫描" : "扫描到本机",
                    async () => {
                      const result = await local.call("team.manage", {
                        revision: db.revision,
                        change: {
                          op: "sync",
                          source: { kind: "git", location: repo.location, ref: repo.ref, id: src?.id },
                        },
                      });
                      set(result);
                    },
                    true,
                  )}
                {sensitive(
                  "停止同步",
                  "从个人账号移除 " + repo.location + " 的订阅。已扫描的本机来源、工具和任务记录都会保留。",
                  () => setGit(git.filter((v) => v.id !== repo.id)),
                )}
              </View>
            </View>
          );
        })}
        {!git.length && <Text style={s.note}>暂无已同步的 Git 来源</Text>}
      </View>
      {!!localOnly.length && (
        <View style={s.card}>
          <Text style={s.title}>仅此设备 · {localOnly.length}</Text>
          {localOnly.map((src) => {
            const repo = portableGitSource(src);
            return (
              <View key={src.id} style={s.item}>
                <View style={s.row}>
                  <Text style={[s.name, s.flex]}>
                    @{src.scope} · {src.kind === "git" ? "Git 仓库" : "本机来源"}
                  </Text>
                  {repo &&
                    user.supportsPersonalGit &&
                    sensitive("同步到账号", "将 " + repo.location + " 和版本引用同步给同一账号的设备。", () =>
                      setGit([...git, repo]),
                    )}
                </View>
                <Text selectable style={s.note}>
                  {src.location} {src.ref}
                </Text>
                <ErrorText error={db?.gitIssues?.[src.id]} />
              </View>
            );
          })}
        </View>
      )}
      <Text style={s.note}>组织来源在「组织空间」管理。工程、会话、本地目录和 Git 凭据始终保留在本机。</Text>
    </>
  );
}
const s = StyleSheet.create({
  card: { backgroundColor: p.paper, padding: 16, gap: 12, borderWidth: 1, borderColor: p.edge, borderRadius: 14 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" },
  item: { backgroundColor: p.canvas, padding: 12, borderRadius: 10, gap: 8 },
  flex: { flex: 1, minWidth: 160 },
  title: { color: p.ink, fontSize: 16, fontWeight: "700" },
  name: { color: p.ink, fontSize: 14, fontWeight: "600" },
  note: { color: p.secondary, fontSize: 13, lineHeight: 20 },
  status: {
    color: p.accent,
    backgroundColor: p.accentSoft,
    borderRadius: 6,
    fontSize: 12,
    fontWeight: "600",
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
});
