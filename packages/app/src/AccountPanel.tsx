import { useState, useEffect } from "react";
import { View, Text, ScrollView, StyleSheet, Platform } from "react-native";
import {
  accountRequest,
  type AccountInfo,
  type AccountHostStatus,
  type AccountLogin,
  type SharedCatalog,
  type Params,
} from "@agentboard2/protocol";
import { Button, Dialog, Field, ErrorText, palette as p } from "./ui";
import { desktopBridge } from "./connectionStorage";
import { discover } from "./useAccount";
import type { useFleet } from "./useFleet";
type Fleet = ReturnType<typeof useFleet>;
type Pending = { name: string; id: string; fingerprint: string; sync: boolean };
const problem = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function AccountPanel({ fleet, close }: { fleet: Fleet; close(): void }) {
  const { account } = fleet;
  const { session, directory: user } = account;
  const local = fleet.connectedClient("local");
  const [server, address] = useState("");
  const [info, found] = useState<AccountInfo>();
  const [register, signup] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPass] = useState("");
  const [repeat, confirm] = useState("");
  const [device, setDevice] = useState(
    Platform.OS === "android" ? "Android" : (fleet.machines.find((m) => m.key === "local")?.name ?? "桌面客户端"),
  );
  const [proof, setProof] = useState("");
  const [recovery, setRecovery] = useState("");
  const [notice, show] = useState("");
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [host, setHost] = useState<AccountHostStatus>();
  const [setup, configure] = useState(false);
  const [hostName, rename] = useState("");
  const [startup, setStartup] = useState<boolean | null>(null);
  useEffect(() => {
    void desktopBridge
      ?.loginStart?.()
      .then(setStartup)
      .catch(() => {});
  }, []);
  const [sync, toggle] = useState(false);
  const [code, enter] = useState("");
  const [pending, inspect] = useState<Pending>();
  const [grant, share] = useState("");
  const [member, invite] = useState("");
  const [publish, preview] = useState<SharedCatalog>();
  const [danger, ask] = useState<{ label: string; run: () => Promise<void> }>();
  const [tab, choose] = useState("hosts");
  async function run(action: () => Promise<void>) {
    if (busy) return;
    wait(true);
    fail("");
    show("");
    try {
      await action();
    } catch (e) {
      fail(problem(e));
    } finally {
      wait(false);
    }
  }
  function action(label: string, fn: () => Promise<void>, primary = false) {
    return (
      <Button disabled={busy} kind={primary ? "primary" : "secondary"} onPress={() => void run(fn)}>
        {label}
      </Button>
    );
  }
  function sensitive(label: string, detail: string, fn: () => Promise<void>) {
    return (
      <Button disabled={busy} onPress={() => ask({ label: detail, run: fn })}>
        {label}
      </Button>
    );
  }
  async function hostOp(input: Params<"account.host">) {
    if (!local) throw Error("本机服务尚未连接");
    const result = await local.call("account.host", input);
    setHost(result);
    return result;
  }
  useEffect(() => {
    let live = true;
    if (local)
      void local
        .call("account.host", { op: "status" })
        .then((h) => {
          if (live) {
            setHost(h);
            rename(h.name);
          }
        })
        .catch(() => {});
    return () => {
      live = false;
    };
  }, [local]);
  async function mutate(op: string, payload: unknown = {}) {
    await account.request(op, payload);
    await account.refresh();
  }
  function reset() {
    setPass("");
    confirm("");
    setProof("");
    fail("");
    show("");
    inspect(undefined);
    preview(undefined);
    ask(undefined);
    enter("");
    share("");
    choose("hosts");
    configure(false);
  }
  async function connect() {
    let normalized = server.trim().replace(/\/+$/, "");
    try {
      const url = new URL(normalized);
      if (url.pathname !== "/" || url.username || url.password || url.search || url.hash) throw Error();
      normalized = url.origin;
    } catch {
      throw Error("请填写完整服务器地址，如 https://ab.example.com");
    }

    const data = await discover(normalized);
    address(normalized);
    found(data);
    signup(data.registration === "bootstrap");
  }
  async function login() {
    if (!info) return;
    if (register && password !== repeat) throw Error("两次输入的密码不一致");
    const result = await accountRequest<AccountLogin>(server, register ? "register" : "login", {
      name,
      email,
      password,
      proof,
      device,
    });
    reset();
    setRecovery(result.recovery ?? "");
    if (!(await account.login(server, info.relay, result))) show("系统安全存储不可用，本次登录仅在当前窗口有效");
  }
  async function approve(value: string, id: string, finish = false) {
    await mutate("approve", { id, code: value });
    if (host?.code === value || finish) await hostOp({ op: "finish" });
    enter("");
    inspect(undefined);
    configure(false);
    show("授权成功，主机连接后将自动显示");
  }
  async function bind() {
    if (!session || !user) return;
    const b = await hostOp({ op: "begin", name: hostName, email: user.email, server: session.server, sync });
    if (!b.code) throw Error("主机未返回授权码");
    const check = await account.request<Pending>("inspect", { code: b.code });
    if (check.fingerprint !== b.fingerprint || check.name !== b.name || check.sync !== b.sync)
      throw Error("主机信息不一致");
    await approve(b.code, check.id, true);
  }
  const title = !session ? (!info ? "连接账号服务器" : register ? "创建账号" : "登录账号") : "账号与主机";
  return (
    <Dialog
      title={title}
      close={() => {
        if (!busy && !recovery) close();
      }}
      maxWidth={630}
    >
      <ScrollView
        style={{ flexShrink: 1 }}
        contentContainerStyle={{ gap: 14, paddingBottom: 12 }}
        keyboardShouldPersistTaps="handled"
      >
        {!session ? (
          !info ? (
            <>
              <Text style={s.step}>账号模式　·　1 / 2</Text>
              <Field label="账号服务器地址" value={server} onChange={address} placeholder="https://ab.example.com" />
              <Text style={s.note}>
                支持自建部署。请填写可信的账号服务地址，系统会自动发现 Relay。此步骤不会更改本机配对。
              </Text>
              {action("检测并继续", connect, true)}
              <Button kind="ghost" onPress={close}>
                继续使用本地模式
              </Button>
            </>
          ) : (
            <>
              <Text style={s.step}>账号模式　·　2 / 2</Text>
              <View style={s.box}>
                <Text selectable style={s.title}>
                  {server}
                </Text>
                <Text selectable style={s.note}>
                  Relay　{info.relay}
                </Text>
                <Button
                  kind="ghost"
                  onPress={() => {
                    reset();
                    found(undefined);
                  }}
                >
                  更换服务器
                </Button>
              </View>
              {register && <Field label="用户名" value={name} onChange={setName} />}
              <Field label="邮箱" value={email} onChange={setEmail} />
              <Field label="密码" value={password} onChange={setPass} secret placeholder="至少 12 位" />
              {register && <Field label="确认密码" value={repeat} onChange={confirm} secret />}
              <Field label="登录设备名称" value={device} onChange={setDevice} />
              {(!register || info.registration !== "open") && (
                <Field
                  secret
                  label={
                    register
                      ? info.registration === "bootstrap"
                        ? "管理员初始化凭证"
                        : "邀请码"
                      : "设备验证码或恢复密钥"
                  }
                  value={proof}
                  onChange={setProof}
                />
              )}
              {!register && (
                <Text style={s.note}>在已登录设备的「登录设备」中生成一次性验证码，或使用注册时保存的恢复密钥。</Text>
              )}
              {action(register ? "创建账号" : "登录", login, true)}
              {!["closed", "bootstrap"].includes(info.registration) && (
                <Button
                  kind="ghost"
                  onPress={() => {
                    reset();
                    signup(!register);
                  }}
                >
                  {register ? "使用已有账号" : "注册新账号"}
                </Button>
              )}
            </>
          )
        ) : (
          <>
            {!!recovery && (
              <View style={s.box}>
                <Text style={s.title}>保存恢复密钥</Text>
                <Text style={s.note}>换设备登录时可使用。仅显示一次，请保存在密码管理器中。</Text>
                <Text selectable style={s.step}>
                  {recovery}
                </Text>
                <Button onPress={() => setRecovery("")}>已保存</Button>
              </View>
            )}
            <View style={s.row}>
              <View style={{ flex: 1 }}>
                <Text style={s.title}>{user?.name} · 个人空间</Text>
                <Text selectable style={s.note}>
                  {user?.email}　{session.server}
                </Text>
              </View>
              {action("刷新", async () => {
                await account.refresh();
                if (local) await hostOp({ op: "status" });
              })}
              {action("退出账号", async () => {
                await account.logout();
                setRecovery("");
                reset();
                found(undefined);
              })}
            </View>
            {user && (
              <>
                <View style={s.row}>
                  {[
                    ["hosts", "我的主机"],
                    ["configs", "账号配置"],
                    ["devices", "登录设备"],
                  ].map(([key, label]) => (
                    <Button
                      key={key}
                      kind={tab === key ? "primary" : "secondary"}
                      onPress={() => {
                        choose(key);
                        ask(undefined);
                        show("");
                        fail("");
                      }}
                    >
                      {label}
                    </Button>
                  ))}
                </View>
                {tab === "hosts" && (
                  <>
                    {local && host && (
                      <View style={s.box}>
                        {startup !== null &&
                          action((startup ? "✓ " : "") + "登录系统时启动 AgentBoard2", async () => {
                            setStartup(await desktopBridge!.loginStart!(!startup));
                          })}
                        <Text style={s.title}>
                          {host.bound
                            ? "本机已绑定 · " + host.name
                            : host.code
                              ? "等待主机授权"
                              : "本机仅作为账号客户端"}
                        </Text>
                        {host.bound || host.code ? (
                          <>
                            <Text style={s.note}>
                              {host.email}　{host.server}　{host.online ? "在线" : "连接中"}
                            </Text>
                            {host.code && (
                              <>
                                <Text selectable style={s.step}>
                                  {host.code} · 指纹 {host.fingerprint}
                                </Text>
                                {host.server === session.server &&
                                  host.email === user.email &&
                                  action("完成本机授权", async () => {
                                    const v = await account.request<Pending>("inspect", { code: host.code });
                                    if (v.fingerprint !== host.fingerprint) throw Error("指纹不一致");
                                    await approve(host.code!, v.id);
                                  })}
                                {action("检查授权结果", async () => {
                                  await hostOp({ op: "finish" });
                                })}
                              </>
                            )}
                            <Text selectable style={s.note}>
                              绑定前备份　{host.backup}
                            </Text>
                            <ErrorText error={host.issue} />
                            {sensitive(
                              host.bound ? "解除本机绑定" : "取消注册",
                              "将停止本机账号连接，保留本地任务、配置及原有配对。",
                              async () => {
                                await hostOp({ op: host.bound ? "unlink" : "cancel" });
                                await account.refresh();
                                configure(false);
                              },
                            )}
                          </>
                        ) : setup ? (
                          <>
                            <Field label="主机名称" value={hostName} onChange={rename} />
                            <Text style={s.note}>
                              绑定给 {user.email}
                              。该账号的已验证客户端可访问本机工程、管理团队并运行命令。其他原有访问权限不变。绑定前自动备份。
                            </Text>
                            <Button onPress={() => toggle(!sync)}>{sync ? "✓ " : ""}自动接收账号角色和团队</Button>
                            {sync && (
                              <Text style={s.note}>
                                信任此服务器后开启。导入提示词与执行配置，保留本地同名项，不会自动运行任务。
                              </Text>
                            )}
                            {action("确认注册主机", bind, true)}
                            <Button onPress={() => configure(false)}>取消</Button>
                          </>
                        ) : (
                          <>
                            <Text style={s.note}>登录账号不会自动开放远程访问。已有的配对和本地任务保持不变。</Text>
                            <View style={s.row}>
                              <Button onPress={close}>仅作为客户端</Button>
                              <Button kind="primary" onPress={() => configure(true)}>
                                设置主机
                              </Button>
                            </View>
                          </>
                        )}
                      </View>
                    )}
                    {user.hosts.map((h) => (
                      <View key={h.id} style={s.box}>
                        <View style={s.row}>
                          <Text style={[s.title, { flex: 1 }]}>{h.name}</Text>
                          <Text style={s.step}>{!h.enabled ? "停用" : h.online ? "在线" : "离线"}</Text>
                        </View>
                        {h.owner ? (
                          <>
                            <Text style={s.note}>
                              {h.members.length ? "共享给 " + h.members.join("、") : "仅本人可通过账号访问"}
                            </Text>
                            <View style={s.row}>
                              {action(h.enabled ? "停用" : "启用", () =>
                                mutate(h.enabled ? "disable" : "enable", { id: h.id }),
                              )}
                              <Button
                                onPress={() => {
                                  share(grant === h.id ? "" : h.id);
                                  invite("");
                                }}
                              >
                                访问权限
                              </Button>
                              {sensitive(
                                "解绑",
                                "解绑 " + h.name + " 后需在主机上重新注册。工程和任务会保留。",
                                async () => {
                                  await mutate("remove", { id: h.id });
                                  if (host?.id === h.id) await hostOp({ op: "unlink" });
                                },
                              )}
                            </View>
                            {grant === h.id && (
                              <>
                                <Field label="授权已注册账号" value={member} onChange={invite} placeholder="成员邮箱" />
                                {sensitive(
                                  "授权访问",
                                  "允许 " + member + " 访问 " + h.name + " 的工程、会话及命令执行。请核实账号归属。",
                                  async () => {
                                    await mutate("grant", { id: h.id, email: member });
                                    invite("");
                                  },
                                )}
                                {h.members.map((m) => (
                                  <Button key={m} onPress={() => run(() => mutate("ungrant", { id: h.id, email: m }))}>
                                    撤销 {m}
                                  </Button>
                                ))}
                              </>
                            )}
                          </>
                        ) : (
                          <Text style={s.note}>其他账号授权</Text>
                        )}
                      </View>
                    ))}
                    <View style={s.box}>
                      <Text style={s.title}>绑定无界面主机</Text>
                      <Field
                        label="主机授权码"
                        value={code}
                        onChange={(v) => {
                          enter(v);
                          inspect(undefined);
                        }}
                      />
                      {action("检查主机", async () => inspect(await account.request<Pending>("inspect", { code })))}
                      {pending && (
                        <>
                          <Text style={s.note}>
                            {pending.name} · 指纹 {pending.fingerprint} · {pending.sync ? "同步配置" : "不同步配置"}
                            。请与主机终端核对。
                          </Text>
                          {action("确认绑定", () => approve(code, pending.id), true)}
                        </>
                      )}
                    </View>
                  </>
                )}
                {tab === "devices" && (
                  <>
                    <Text style={s.note}>验证码和邀请码 10 分钟内一次有效。退出登录不会停用已绑定的主机。</Text>
                    {action("生成设备验证码", async () =>
                      show("设备验证码　" + (await account.request<{ code: string }>("login-code")).code),
                    )}
                    {user.admin &&
                      action("生成邀请码", async () =>
                        show("邀请码　" + (await account.request<{ code: string }>("invite")).code),
                      )}
                    {user.sessions.map((d) => (
                      <View style={s.row} key={d.id}>
                        <Text style={[s.title, { flex: 1 }]}>
                          {d.name} · {new Date(d.created).toLocaleDateString()}
                        </Text>
                        {d.current ? (
                          <Text style={s.note}>当前设备</Text>
                        ) : (
                          action("撤销登录", () => mutate("revoke", { id: d.id }))
                        )}
                      </View>
                    ))}
                  </>
                )}
                {tab === "configs" && (
                  <View style={s.box}>
                    <Text style={s.title}>个人配置 · 版本 {user.revision}</Text>
                    <Text style={s.note}>角色　{user.catalog.roles.map((r) => r.name).join("、") || "暂无"}</Text>
                    <Text style={s.note}>团队　{user.catalog.rosters.map((r) => r.name).join("、") || "暂无"}</Text>
                    <Text style={s.note}>
                      选择同步的主机会自动接收。仅上传你确认的配置，包括提示词和能力引用。请先检查文本中是否包含密钥。
                    </Text>
                    {host?.bound && (
                      <Text style={s.note}>
                        本机自动接收　
                        {host.sync
                          ? "已开启 · " + (host.synced === undefined ? "等待同步" : "版本 " + host.synced)
                          : "已关闭"}
                      </Text>
                    )}
                    {host?.bound &&
                      host.email === user.email &&
                      host.server === session.server &&
                      sensitive(
                        host.sync ? "暂停自动接收" : "开启自动接收",
                        host.sync
                          ? "已同步的配置保留在本机。"
                          : "信任此账号服务的角色和团队指令。系统会在开启前备份，保留已编辑的本地配置。",
                        async () => {
                          await hostOp({ op: "sync", enabled: !host.sync });
                        },
                      )}
                    {local &&
                      action("预览迁移本机配置", async () => {
                        const { roles, rosters } = await local.call("team.library", {});
                        preview({ roles, rosters });
                      })}
                    {publish && (
                      <>
                        <Text style={s.note}>
                          本机角色　{publish.roles.map((r) => r.name).join("、") || "无"}
                          {"\n"}本机团队　{publish.rosters.map((t) => t.name).join("、") || "无"}
                        </Text>
                        {sensitive(
                          "合并到个人空间",
                          "同 ID 的账号配置将更新，其他配置保留。已开启同步的主机会接收更新。",
                          async () => {
                            const combine = <T extends { id: string }>(a: T[], b: T[]) =>
                              Array.from(new Map([...a, ...b].map((v) => [v.id, v])).values());
                            const catalog = {
                              roles: combine(user.catalog.roles, publish.roles),
                              rosters: combine(user.catalog.rosters, publish.rosters),
                            };
                            await mutate("publish", { catalog, revision: user.revision });
                            preview(undefined);
                            show("账号配置已更新");
                          },
                        )}
                      </>
                    )}
                    {local &&
                      action("备份本机数据", async () =>
                        show("备份已验证　" + (await local.call("account.host", { op: "backup" })).backup),
                      )}
                  </View>
                )}
              </>
            )}
          </>
        )}
      </ScrollView>
      {danger && (
        <View style={s.box}>
          <Text style={s.note}>{danger.label}</Text>
          <View style={s.row}>
            <Button onPress={() => ask(undefined)}>取消</Button>
            {action(
              "确认",
              async () => {
                ask(undefined);
                await danger.run();
              },
              true,
            )}
          </View>
        </View>
      )}
      {busy && <Text style={s.note}>处理中…</Text>}
      {!!notice && (
        <Text selectable style={s.step}>
          {notice}
        </Text>
      )}
      <ErrorText error={error || account.error} />
    </Dialog>
  );
}
const s = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  box: { gap: 12, padding: 15, borderWidth: 1, borderColor: p.edge, borderRadius: 12, backgroundColor: p.canvas },
  step: { fontSize: 13, color: p.accent, fontWeight: "600", lineHeight: 21 },
  title: { color: p.ink, fontWeight: "700", fontSize: 16 },
  note: { color: p.secondary, fontSize: 13, lineHeight: 20 },
});
