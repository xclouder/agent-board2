import { useState, useEffect } from "react";
import { View, Text, ScrollView, StyleSheet, Platform } from "react-native";
import {
  accountRequest,
  type AccountInfo,
  type RegistrationStatus,
  type AccountHostStatus,
  type AccountLogin,
  type SharedCatalog,
  type Params,
} from "@agentboard2/protocol";
import { Button, Dialog, Field, ErrorText, palette as p } from "./ui";
import { desktopBridge } from "./connectionStorage";
import { OrganizationPanel } from "./OrganizationPanel";
import { copyChatText } from "./chatWorkspaceClipboard";
import { discover } from "./useAccount";
import type { useFleet } from "./useFleet";
type Fleet = ReturnType<typeof useFleet>;
type Pending = { name: string; id: string; fingerprint: string; sync: boolean };
const problem = (e: unknown) => (e instanceof Error ? e.message : String(e));

const deployment = `请帮我部署 AgentBoard2 多设备互联服务。先询问服务器 SSH 地址、端口、用户名、可用的密钥或 SSH Agent、域名、DNS 和权限。需要输入密码时让我在本机终端操作，不要在聊天中索取私钥或密码。
使用与客户端匹配的 https://github.com/xclouder/agent-board2 版本，核对 ACCOUNTS.md 和 relay/README.md。先检查已有服务、端口和数据，说明计划并备份后再变更，保留已有账号库和主机数据。
部署账号服务和 Relay，配置 HTTPS、WSS、反向代理、独立持久化目录、开机启动和备份。新部署启用 approval 注册审批。验证 POST /api/v1/info（JSON 空对象）、/admin 和 WebSocket 连接。
返回客户端要填的 HTTPS 地址、管理入口、验证结果与回滚步骤。若尚未初始化，请告诉我如何在安全终端查看一次性初始化凭证。不要代建管理员或把凭证写入聊天及日志。`;

export function AccountPanel({ fleet, close }: { fleet: Fleet; close(): void }) {
  const { account } = fleet;
  const { session, directory: user } = account;
  const local = fleet.connectedClient("local");
  const { application } = account;
  const [showLogin, setShowLogin] = useState(false);
  const [status, setStatus] = useState<RegistrationStatus>();
  const [note, setNote] = useState("");
  const [instructions, expand] = useState(false);
  const [rejecting, reject] = useState("");
  const [reason, setReason] = useState("");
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
    setHost(undefined);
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
    setNote("");
    reject("");
    setReason("");
    setPass("");
    confirm("");
    setProof("");
    fail("");
    show("");
    inspect(undefined);
    preview(undefined);
    ask(undefined);
    enter("");
    toggle(false);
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
  async function check() {
    if (!application) return;
    const result = await accountRequest<RegistrationStatus>(application.server, "registration-status", {
      receipt: application.receipt,
    });
    setStatus(result);
    if (result.state === "pending") show("申请仍在等待管理员处理");
  }
  async function backToLogin() {
    if (!application) return;
    const data = await discover(application.server);
    reset();
    address(application.server);
    setEmail(application.email);
    found(data);
    signup(data.registration === "bootstrap");
    setShowLogin(true);
  }
  async function login() {
    if (!info) return;
    if (register && password !== repeat) throw Error("两次输入的密码不一致");
    if (register && info.registration === "approval") {
      const result = await accountRequest<{ receipt: string; recovery: string }>(server, "apply", {
        email,
        name,
        password,
        device,
        note: note.trim(),
      });
      reset();
      setShowLogin(false);
      setStatus({ state: "pending" });
      setRecovery(result.recovery);
      if (!(await account.remember({ server, email, receipt: result.receipt })))
        show("无法安全保存申请进度，请保存恢复密钥，获批后直接登录。");
      return;
    }
    const result = await accountRequest<AccountLogin>(server, register ? "register" : "login", {
      name,
      email,
      password,
      proof,
      device,
    });
    reset();
    setShowLogin(false);
    setStatus(undefined);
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
  const title = session
    ? "多设备互联"
    : application
      ? "注册申请"
      : !info
        ? "多设备互联"
        : info.registration === "bootstrap"
          ? "初始化服务器"
          : register
            ? "注册新账号"
            : "登录账号";
  return (
    <Dialog
      title={title}
      close={() => {
        if (!busy && !recovery) close();
      }}
      maxWidth={tab === "organizations" ? 880 : 630}
    >
      <ScrollView
        style={{ flexShrink: 1 }}
        contentContainerStyle={{ gap: 14, paddingBottom: 12 }}
        keyboardShouldPersistTaps="handled"
      >
        {!!recovery && (
          <View style={s.box}>
            <Text style={s.title}>保存恢复密钥</Text>
            <Text style={s.note}>
              仅显示一次，请保存在密码管理器中。{application && !showLogin ? "获批后首次登录" : "换设备登录"}
              时需要使用。
            </Text>
            <Text selectable style={s.step}>
              {recovery}
            </Text>
            <Button onPress={() => setRecovery("")}>已保存</Button>
          </View>
        )}
        {!session ? (
          application && !showLogin ? (
            <>
              <View style={s.box}>
                <Text style={s.title}>
                  {status?.state === "approved"
                    ? "申请已通过"
                    : status?.state === "rejected"
                      ? "申请已拒绝"
                      : status
                        ? "等待管理员审批"
                        : "已提交注册申请"}
                </Text>
                <Text selectable style={s.note}>
                  {application.email}　{application.server}
                </Text>
                {!!status?.reason && <Text style={s.note}>拒绝原因　{status.reason}</Text>}
                <Text style={s.note}>申请及审批结果各保留 7 天。等待期间可继续使用本地工作台。</Text>
              </View>
              {!recovery && (
                <>
                  {(!status || status.state === "pending") && action("检查审批状态", check, true)}
                  {action(
                    status?.state === "approved" ? "前往登录" : "返回登录",
                    backToLogin,
                    status?.state === "approved",
                  )}
                  <Button onPress={close}>继续本地使用</Button>
                  {sensitive("清除本机申请记录", "清除后无法再查询审批进度，服务器上的申请仍然有效。", async () => {
                    await account.remember();
                    reset();
                    found(undefined);
                    setStatus(undefined);
                  })}
                </>
              )}
            </>
          ) : !info ? (
            <>
              <View style={s.box}>
                <Text style={s.title}>本机使用无需登录</Text>
                <Text style={s.note}>
                  在「能力管理」添加本地目录或 Git 仓库即可。需要从其他设备访问本机时，再连接账号服务器。
                </Text>
              </View>
              <Field label="账号服务器地址" value={server} onChange={address} placeholder="https://ab.example.com" />
              <Text style={s.note}>请连接可信的服务器。登录后使用独立个人空间，原本地数据保留。</Text>
              {action("连接服务器", connect, true)}
              <View style={s.box}>
                <Text style={s.title}>还没有服务器？</Text>
                <Text style={s.note}>把部署提示词交给你的 Agent，它会询问 SSH 连接信息并协助部署。</Text>
                {action("复制部署提示词", async () => {
                  try {
                    if (await copyChatText(deployment)) show("已复制，请粘贴给你的 Agent");
                  } catch {
                    expand(true);
                    show("请选中提示词手动复制");
                  }
                })}
                <Button kind="ghost" onPress={() => expand(!instructions)}>
                  {instructions ? "收起提示词" : "查看提示词"}
                </Button>
                {instructions && (
                  <Text selectable style={s.note}>
                    {deployment}
                  </Text>
                )}
              </View>
              <Button kind="ghost" onPress={close}>
                继续本地使用
              </Button>
            </>
          ) : (
            <>
              <View style={s.box}>
                <Text selectable style={s.title}>
                  {server}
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
              {application && (
                <Button
                  kind="ghost"
                  onPress={() => {
                    reset();
                    setShowLogin(false);
                  }}
                >
                  查看已有申请
                </Button>
              )}
              {info.registration === "bootstrap" && (
                <View style={s.box}>
                  <Text style={s.title}>首次部署 · 创建管理员</Text>
                  <Text style={s.note}>
                    请使用部署者提供的管理员初始化凭证。
                    {info.bootstrapExpiresAt
                      ? "有效至 " + new Date(info.bootstrapExpiresAt).toLocaleString() + "。"
                      : ""}
                    凭证遗失或过期时，请部署者在服务器上执行 admin bootstrap 重新签发。
                  </Text>
                </View>
              )}
              {register && <Field label="用户名" value={name} onChange={setName} />}
              <Field label="邮箱" value={email} onChange={setEmail} />
              <Field label="密码" value={password} onChange={setPass} secret placeholder="至少 12 位" />
              {register && <Field label="确认密码" value={repeat} onChange={confirm} secret />}
              {register && info.registration === "approval" ? (
                <>
                  <Field label="申请说明（选填）" value={note} onChange={setNote} />
                  <Text style={s.note}>管理员通过后才能登录。请保存提交后显示的恢复密钥。</Text>
                </>
              ) : (
                <Field label="登录设备名称" value={device} onChange={setDevice} />
              )}
              {(!register || ["invite", "bootstrap"].includes(info.registration)) && (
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
              {action(
                !register
                  ? "登录"
                  : info.registration === "approval"
                    ? "提交注册申请"
                    : info.registration === "bootstrap"
                      ? "授权并创建管理员"
                      : "创建账号",
                login,
                true,
              )}
              {info.registration === "closed" && <Text style={s.note}>服务器已关闭注册，请联系管理员。</Text>}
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
              {action("切换账号", async () => {
                address(session.server);
                await account.logout();
                reset();
                setRecovery("");
                setEmail("");
                found(undefined);
                signup(false);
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
                    ["configs", "个人配置"],
                    ["organizations", "组织空间"],
                    ["devices", "登录设备"],
                    ...(user.admin &&
                    user.registrations &&
                    (user.registration === "approval" || user.registrations.length)
                      ? [["reviews", "注册审批 (" + user.registrations.length + ")"]]
                      : []),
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
                {tab === "reviews" && user.admin && (
                  <>
                    <Text style={s.note}>
                      {user.registrations?.length
                        ? "邮箱由申请人填写，请核实身份后审批。通过后仅创建个人空间，可在 Web 后台安排加入组织。"
                        : "暂无待审批申请"}
                    </Text>
                    {user.registrations?.map((r) => (
                      <View style={s.box} key={r.id}>
                        <Text selectable style={s.title}>
                          {r.name} · {r.email}
                        </Text>
                        <Text style={s.note}>
                          {new Date(r.created).toLocaleString()}　{r.note}
                        </Text>
                        {rejecting === r.id ? (
                          <>
                            <Field label="拒绝原因（申请人可见）" value={reason} onChange={setReason} />
                            {action("确认拒绝", async () => {
                              await mutate("review-registration", {
                                id: r.id,
                                decision: "rejected",
                                reason: reason.trim(),
                              });
                              reject("");
                            })}
                            <Button onPress={() => reject("")}>取消</Button>
                          </>
                        ) : (
                          <View style={s.row}>
                            {sensitive("通过", "确认通过 " + r.email + " 的注册申请？", () =>
                              mutate("review-registration", { id: r.id, decision: "approved" }),
                            )}
                            <Button
                              onPress={() => {
                                reject(r.id);
                                setReason("");
                              }}
                            >
                              拒绝
                            </Button>
                          </View>
                        )}
                      </View>
                    ))}
                  </>
                )}
                {tab === "organizations" && <OrganizationPanel key={user.workspace.id} fleet={fleet} />}
                {tab === "hosts" && (
                  <>
                    {local && host && (
                      <View style={s.box}>
                        {startup !== null &&
                          action((startup ? "✓ " : "") + "登录系统时启动 AgentBoard2", async () => {
                            setStartup(await desktopBridge!.loginStart!(!startup));
                          })}
                        <Text style={s.title}>
                          {host.bound ? "本机已绑定 · " + host.name : host.code ? "等待主机授权" : "本机未开启远程访问"}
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
                              "将停止本机账号连接，个人空间内的任务和配置继续保留。",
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
                              。仅本人已验证的客户端可访问此个人空间的工程、管理团队并运行命令。绑定前自动备份。
                            </Text>
                            <Button onPress={() => toggle(!sync)}>{sync ? "✓ " : ""}自动接收账号角色和团队</Button>
                            {sync && (
                              <Text style={s.note}>
                                信任此服务器后开启。导入提示词与执行配置，保留本地同名项，不会自动运行任务。
                              </Text>
                            )}
                            {action("确认开启", bind, true)}
                            <Button onPress={() => configure(false)}>取消</Button>
                          </>
                        ) : (
                          <>
                            <Text style={s.note}>
                              个人空间独立保存工程、会话和角色。退出登录可返回原本地空间。只有登录同一账号的设备可以远程访问，组织管理员和成员均无权访问。
                            </Text>
                            <View style={s.row}>
                              <Button onPress={close}>暂不开启</Button>
                              <Button kind="primary" onPress={() => configure(true)}>
                                开启个人远程访问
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
                        <Text style={s.note}>仅本人 · 个人空间</Text>
                        <View style={s.row}>
                          {action(h.enabled ? "停用" : "启用", () =>
                            mutate(h.enabled ? "disable" : "enable", { id: h.id }),
                          )}
                          {sensitive(
                            "解绑",
                            "解绑 " + h.name + " 后需在主机上重新注册。工程和任务会保留。",
                            async () => {
                              await mutate("remove", { id: h.id });
                              if (host?.id === h.id) await hostOp({ op: "unlink" });
                            },
                          )}
                        </View>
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
                      (!user.registration || user.registration === "invite") &&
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
                      action("预览上传当前个人空间配置", async () => {
                        const { roles, rosters, references } = await local.call("team.library", {});
                        preview({
                          roles: roles.filter((r) => !references?.[r.id]),
                          rosters: rosters.filter((t) => !references?.[t.id]),
                        });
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
