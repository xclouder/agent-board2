import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Catalog, Params, SharedCatalog, TeamAccess } from "@agentboard2/protocol";
import type { useFleet } from "./useFleet";
import { SettingMenu } from "./ProviderSettings";
import { Button, ErrorText, palette as p } from "./ui";

export type TeamHost = { fleet: ReturnType<typeof useFleet>; hostKey: string };
const levels = { off: "关闭", shared: "仅共享配置", manage: "允许远程管理" };
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function TeamHostBar({ fleet, hostKey, select }: TeamHost & { select(key: string): void }) {
  const machine = fleet.machines.find((m) => m.key === hostKey);
  const local = hostKey === "local";
  const access = hostKey.startsWith("owner:") ? "manage" : machine?.snapshot?.capabilities?.teamAccess;
  const [pending, setPending] = useState<TeamAccess>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const offline = machine?.status !== "online";
  const client = fleet.connectedClient("local");
  async function apply() {
    if (!local || !pending || !client) return;
    setBusy(true);
    try {
      await client.call("team.access", { access: pending });
      setPending(undefined);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={s.bar}>
      <View style={s.row}>
        <Text style={s.title}>工程机</Text>
        <SettingMenu
          label="切换工程机"
          align="start"
          disabled={busy}
          value={machine ? machine.name + (local ? " · 本机" : "") : "请选择机器"}
          options={fleet.machines.map((m) => ({
            id: m.key,
            label: m.name + (m.key === "local" ? " · 本机" : "") + (m.status === "online" ? "" : " · 离线"),
          }))}
          onSelect={(id) => {
            setPending(undefined);
            setError("");
            if (id !== hostKey) select(id);
          }}
        />
        <Text style={[s.hint, { flex: 1 }]}>
          {offline
            ? "机器离线，请重新连接或切换机器"
            : !access
              ? "请更新工程机上的 AgentBoard2"
              : local
                ? "配置和任务保存在所选机器"
                : access === "manage"
                  ? "远程管理 · 目录和凭据使用工程机环境"
                  : access === "shared"
                    ? "仅可读取共享项。切换到目标机器后，选择「从其他机器导入」。"
                    : "请在工程机上打开团队管理，允许远程管理"}
        </Text>
        {local && access && !offline && (
          <>
            <Text style={s.hint}>Relay 权限</Text>
            <SettingMenu
              label="团队共享权限"
              value={levels[access]}
              disabled={busy}
              options={Object.entries(levels).map(([id, label]) => ({ id, label }))}
              onSelect={(id) => {
                setError("");
                setPending(id === access ? undefined : (id as TeamAccess));
              }}
            />
          </>
        )}
      </View>
      {local && pending && (
        <View style={s.row}>
          <Text style={[s.hint, { flex: 1 }]}>
            {pending === "off"
              ? "停止远程访问，已导入的副本仍保留。"
              : "所有已授权的 Relay 客户端（含群组）" +
                (pending === "shared"
                  ? "可读取标为共享的角色和团队，含提示词。"
                  : "可读写整个能力库、角色和团队，配置工具并启动任务。仅对可信设备开启。")}
          </Text>
          <Button disabled={busy} onPress={() => setPending(undefined)}>
            取消
          </Button>
          <Button disabled={busy || offline} kind="primary" onPress={apply}>
            确认{levels[pending]}
          </Button>
        </View>
      )}
      <ErrorText error={error} />
    </View>
  );
}

type ImportProps = TeamHost & {
  db: Catalog;
  section: string;
  busy: boolean;
  save(change: Params<"team.manage">["change"], after?: () => void): void;
};
export function SharedPicker({ fleet, hostKey, db, section, busy, save }: ImportProps) {
  const [open, toggle] = useState(false);
  const [key, select] = useState("");
  const [data, set] = useState<SharedCatalog>();
  const [error, fail] = useState("");
  const [loading, wait] = useState(false);
  const [notice, show] = useState("");
  const target = fleet.machines.find((m) => m.key === hostKey);
  const sources = fleet.machines.filter(
    (m) =>
      m.status === "online" &&
      m.snapshot &&
      m.snapshot.host.id !== target?.snapshot?.host.id &&
      (m.key === "local" || m.key.startsWith("owner:") || ["shared", "manage"].includes(m.snapshot.capabilities?.teamAccess ?? "")),
  );
  const source = sources.find((m) => m.key === key);
  async function load(id: string) {
    const client = fleet.connectedClient(id);
    if (!client) return;
    select(id);
    set(undefined);
    fail("");
    show("");
    wait(true);
    try {
      set(await client.call("team.shared", {}));
    } catch (e) {
      fail(message(e));
    } finally {
      wait(false);
    }
  }
  const items = section === "roles" ? data?.roles : data?.rosters;
  return (
    <View style={s.box}>
      <View style={s.row}>
        <Text style={[s.title, { flex: 1 }]}>跨机器共享</Text>
        <Button onPress={() => toggle(!open)}>{open ? "收起" : "从其他机器导入"}</Button>
      </View>
      {open && (
        <>
          <Text style={s.hint}>
            远程来源需开启共享权限。导入到 {target?.name} 后独立使用，更新时重新导入。编辑副本会断开来源关联。
          </Text>
          <Text style={s.hint}>
            常驻团队会同时导入或更新所引用的角色。Skill、MCP 仅传递引用，请在目标机器的能力管理中配置。
          </Text>
          {sources.length ? (
            <View style={s.row}>
              <SettingMenu
                label="共享来源"
                align="start"
                disabled={loading || busy}
                value={source?.name ?? "选择来源机器"}
                options={sources.map((m) => ({ id: m.key, label: m.name }))}
                onSelect={load}
              />
              {source && (
                <Button disabled={loading || busy} onPress={() => load(key)}>
                  刷新来源
                </Button>
              )}
            </View>
          ) : (
            <Text style={s.hint}>暂无其他可用来源，请检查连接和共享权限。</Text>
          )}
          <ErrorText error={error} />
          {!!notice && <Text style={s.title}>{notice}</Text>}
          {loading && <Text style={s.hint}>读取中…</Text>}
          {source?.snapshot &&
            items &&
            (!items.length ? (
              <Text style={s.hint}>暂无共享项</Text>
            ) : (
              items.map((item) => {
                const roster = "members" in item ? item : undefined;
                const roles = data!.roles.filter((r) =>
                  roster ? roster.members.some((m) => m.roleId === r.id) : r.id === item.id,
                );
                const host = source.snapshot!.host;
                const bundle = [...roles, ...(roster ? [roster] : [])];
                const changed = bundle.filter((r) => {
                  const existing = ("members" in r ? db.rosters : db.roles).find((v) => v.id === r.id);
                  return (
                    !existing ||
                    db.origins?.[r.id]?.host !== host.id ||
                    JSON.stringify({ ...existing, shared: true }) !== JSON.stringify(r)
                  );
                });
                const updates = changed.filter((r) => db.origins?.[r.id]?.host === host.id);
                return (
                  <View key={item.id} style={s.row}>
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text style={s.title}>{item.name}</Text>
                      <Text style={s.hint}>
                        {roles.map((r) => r.name + " · " + r.providerId).join("、") || "内置分工"}
                      </Text>
                      {!!updates.length && <Text style={s.hint}>将更新 {updates.map((r) => r.name).join("、")}</Text>}
                    </View>
                    <Button
                      disabled={busy || loading || !changed.length}
                      onPress={() =>
                        save({ op: "importShared", host: host.id, name: host.name, config: { roles, roster } }, () =>
                          show("已导入 " + item.name + "，请检查目标机器上的角色依赖。"),
                        )
                      }
                    >
                      {!changed.length ? "已导入" : updates.length ? "确认更新" : "导入"}
                    </Button>
                  </View>
                );
              })
            ))}
        </>
      )}
    </View>
  );
}
const s = StyleSheet.create({
  bar: {
    backgroundColor: p.paper,
    paddingHorizontal: 18,
    paddingVertical: 10,
    gap: 8,
    borderBottomWidth: 1,
    borderColor: p.edge,
  },
  box: { backgroundColor: p.paper, padding: 14, gap: 10, borderWidth: 1, borderColor: p.edge, borderRadius: 12 },
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 },
  title: { fontSize: 14, fontWeight: "600", color: p.ink },
  hint: { fontSize: 12, lineHeight: 18, color: p.secondary },
});
