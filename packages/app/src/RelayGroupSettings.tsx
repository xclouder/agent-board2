import * as Clipboard from "expo-clipboard";
import { useState, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { GroupView, useRelayGroups } from "./useRelayGroups";
import { Button, ErrorText, Field, palette } from "./ui";

type Groups = ReturnType<typeof useRelayGroups>;
const roleLabel = { owner: "管理员", host: "主机", viewer: "客户端" };
const time = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function RelayGroupSettings({ groups, canCreate, authorized, renderCode }: {
  groups: Groups; canCreate: boolean; authorized: boolean; renderCode(link: string): ReactNode;
}) {
  const [name, setName] = useState("");
  const [creationKey, setCreationKey] = useState("");
  const [reauthorizing, setReauthorizing] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const needsKey = !authorized || reauthorizing;
  async function create() {
    setBusy(true);
    setError(undefined);
    try {
      await groups.create(name.trim(), needsKey ? creationKey : undefined);
      setName("");
      setCreationKey("");
      setReauthorizing(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }
  return <View style={style.section}>
    <Text accessibilityRole="header" style={style.title}>设备组</Text>
    {groups.groups.map((group) => <GroupCard key={group.key} group={group} groups={groups} renderCode={renderCode} />)}
    {canCreate && <>
      <Field label="设备组名称" value={name} onChange={setName} />
      {needsKey && <Field label="Relay 创组密钥" value={creationKey} onChange={setCreationKey} secret />}
      <View style={style.row}><Button disabled={busy || !groups.ready || !name.trim() || name.trim().length > 80 ||
        (needsKey && (creationKey.length < 16 || creationKey.length > 256))}
        onPress={() => void create()}>创建设备组</Button>
        {authorized && error && !reauthorizing && <Button disabled={busy}
          onPress={() => setReauthorizing(true)}>重新输入创组密钥</Button>}
      </View>
    </>}
    <ErrorText error={error ?? groups.storageError} />
  </View>;
}

function GroupCard({ group, groups, renderCode }: { group: GroupView; groups: Groups; renderCode(link: string): ReactNode }) {
  const { directory, session } = group;
  const owner = session.role === "owner" && !group.revoked;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState<{ label: string; action: () => Promise<unknown> }>();
  const [shared, setShared] = useState<Awaited<ReturnType<Groups["invite"]>>>();
  const [copied, setCopied] = useState(false);
  const [showCode, setShowCode] = useState(false);
  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try {
      await action();
      setPending(undefined);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }
  const showInvite = async (role: "host" | "viewer") => {
    setShared(await groups.invite(group, role, 86_400));
    setCopied(false);
    setShowCode(false);
  };
  const exitLabel = session.role === "owner" ? "解散设备组" : "退出设备组";
  return <View style={style.card}>
    <Text style={style.title}>{directory?.name ?? session.name}</Text>
    <ErrorText error={group.revoked ? "设备组访问权限已撤销" : group.error} />
    {directory?.members.map(({ memberId, name, role, host }) => <View key={memberId} style={style.member}>
      <Text style={style.memberName}>{name}{memberId === session.memberId ? "（本设备）" : ""}</Text>
      <Text style={style.hint}>{host ? (host.online ? "主机在线" : "主机离线") : roleLabel[role]}</Text>
      {owner && memberId !== session.memberId && <Button disabled={busy} onPress={() =>
        setPending({ label: `移除 ${name}`, action: () => groups.removeMember(group, memberId) })}>移除成员</Button>}
    </View>)}
    {owner && <>
      <View style={style.row}>
        <Button disabled={busy} onPress={() => void run(() => showInvite("viewer"))}>邀请客户端</Button>
        <Button disabled={busy} onPress={() => void run(() => showInvite("host"))}>邀请主机</Button>
      </View>
      {shared && <View style={style.section}>
        <Text style={style.hint}>{roleLabel[shared.role]}邀请仅限一次 · {time.format(new Date(shared.expiresAt))} 到期</Text>
        <View style={style.row}>
          <Button disabled={busy} onPress={() => void run(async () => {
            if (!await Clipboard.setStringAsync(shared.link)) throw new Error("无法复制设备组邀请");
            setCopied(true);
          })}>{copied ? "已复制邀请" : "复制组邀请链接"}</Button>
          <Button disabled={busy} onPress={() => setShowCode(!showCode)}>{showCode ? "隐藏邀请二维码" : "显示邀请二维码"}</Button>
        </View>
        {showCode && renderCode(shared.link)}
      </View>}
      {directory?.invites.map(({ inviteId, role, expiresAt }) => <View key={inviteId} style={style.member}>
        <Text style={style.memberName}>{roleLabel[role]}邀请 · {time.format(new Date(expiresAt))} 到期</Text>
        <Button disabled={busy} onPress={() => setPending({
          label: "撤销组邀请", action: async () => {
            await groups.revokeInvite(group, inviteId);
            if (shared?.inviteId === inviteId) setShared(undefined);
          },
        })}>撤销邀请</Button>
      </View>)}
    </>}
    <View style={style.row}>
      {!pending && <Button disabled={busy} onPress={() => setPending({ label: exitLabel, action: () => groups.leave(group) })}>{exitLabel}</Button>}
      {pending && <>
        <Button kind="primary" disabled={busy} onPress={() => void run(pending.action)}>确认{pending.label}</Button>
        <Button disabled={busy} onPress={() => setPending(undefined)}>取消</Button>
      </>}
    </View>
    <ErrorText error={error} />
  </View>;
}

const style = StyleSheet.create({
  section: { gap: 8 },
  title: { color: palette.ink, fontWeight: "600" },
  card: { gap: 8, borderTopColor: palette.edge, borderTopWidth: 1, paddingTop: 8 },
  row: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  member: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, minHeight: 28 },
  memberName: { color: palette.ink, flexGrow: 1 },
  hint: { color: palette.muted, fontSize: 13 },
});
