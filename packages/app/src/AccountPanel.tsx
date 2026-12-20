import { useState, useEffect } from "react";
import { View, Text, ScrollView, StyleSheet, Platform } from "react-native";
import {
  accountRequest,
  type AccountInfo,
  type RegistrationStatus,
  type AccountHostStatus,
  type AccountLogin,
  type AccountLoginQr,
  type Params,
} from "@agentboard2/protocol";
import { Button, Field, ErrorText, palette as p } from "./ui";
import { AccountLoginQrCard, AccountQrScanner } from "./AccountQrLogin";
import { desktopBridge } from "./connectionStorage";
import { PersonalConfigs } from "./PersonalConfigs";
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

export function AccountPanel({
  fleet,
  server,
  address,
  close,
}: {
  fleet: Fleet;
  server: string;
  address(value: string): void;
  close(): void;
}) {
  const { account } = fleet;
  const { session, directory: user } = account;
  const local = fleet.connectedClient("local");
  const { application } = account;
  const [showLogin, setShowLogin] = useState(false);
  const [status, setStatus] = useState<RegistrationStatus>();
  const [note, setNote] = useState("");
  const [instructions, expand] = useState(false);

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
  const [code, enter] = useState("");
  const [pending, inspect] = useState<Pending>();

  const [refreshId, reloadConfigs] = useState(0);
  const [danger, ask] = useState<{ label: string; run: () => Promise<void> }>();
  const [tab, choose] = useState("hosts");
  const [scanningQr, setScanningQr] = useState(false);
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
  const localHost = user?.hosts.find(
    (h) => h.id === host?.id || h.publicKey === host?.publicKey || h.id === fleet.localHost?.id,
  );
  useEffect(() => {
    if (!local || !host?.bound || tab !== "hosts" || busy) return;
    let live = true;
    const timer = setInterval(() => {
      void local
        .call("account.host", { op: "status" })
        .then((h) => {
          if (live) setHost(h);
        })
        .catch((e) => {
          if (live) fail(problem(e));
        });
    }, 3000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [local, host?.bound, tab, busy]);
  async function mutate(op: string, payload: unknown = {}) {
    await account.request(op, payload);
    await account.refresh();
  }
  function reset() {
    setNote("");
    setPass("");
    confirm("");
    setProof("");
    fail("");
    show("");
    inspect(undefined);
    ask(undefined);
    enter("");
    choose("hosts");
    configure(false);
    setScanningQr(false);
  }
  async function redeemQrLogin(payload: { server: string; code: string }) {
    const discovered = await discover(payload.server);
    const result = await accountRequest<AccountLogin>(payload.server, "login-qr-redeem", {
      code: payload.code,
      device: device.trim() || (Platform.OS === "android" ? "Android" : "桌面客户端"),
    });
    address(payload.server);
    reset();
    setShowLogin(false);
    setStatus(undefined);
    if (!(await account.login(payload.server, discovered.relay, result)))
      show("系统安全存储不可用，本次登录仅在当前窗口有效");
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
      const result = await accountRequest<{ receipt: string }>(server, "apply", {
        email,
        name,
        password,
        device,
        note: note.trim(),
      });
      reset();
      setShowLogin(false);
      setStatus({ state: "pending" });
      if (!(await account.remember({ server, email, receipt: result.receipt })))
        show("无法安全保存申请进度，获批后请直接使用邮箱和密码登录。");
      return;
    }
    const result = await accountRequest<AccountLogin>(server, register ? "register" : "login", {
      name,
      email,
      password,
      ...(register && proof ? { proof } : {}),
      device,
    });
    reset();
    setShowLogin(false);
    setStatus(undefined);
    if (!(await account.login(server, info.relay, result))) show("系统安全存储不可用，本次登录仅在当前窗口有效");
  }
  async function approve(value: string, id: string, finish = false) {
    await mutate("approve", { id, code: value });
    if (host?.code === value || finish) await hostOp({ op: "finish" });
    enter("");
    inspect(undefined);
    configure(false);
    show("授权成功。其他设备登录同一账号后即可访问已上线的主机。");
  }
  async function bind(replaceId?: string) {
    if (!session || !user) return;
    const b = await hostOp({ op: "begin", replaceId, name: hostName, email: user.email, server: session.server, sync: false });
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
    <View style={{ flex: 1 }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={[s.page, !session && { maxWidth: 660 }]}
        keyboardShouldPersistTaps="handled"
      >
        {title !== "多设备互联" && <Text accessibilityRole="header" style={s.heading}>{title}</Text>}
        {!session ? (
          scanningQr ? (
            <AccountQrScanner
              busy={busy}
              onScan={async (payload) => {
                if (busy) return;
                wait(true);
                fail("");
                show("");
                try {
                  await redeemQrLogin(payload);
                } finally {
                  wait(false);
                }
              }}
              onCancel={() => setScanningQr(false)}
            />
          ) : application && !showLogin ? (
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
          ) : !info ? (
            <>
              <View style={s.box}>
                <Text style={s.title}>本机使用无需登录</Text>
                <Text style={s.note}>
                  在「能力库」添加本地目录或 Git 仓库即可。需要从其他设备访问本机时，再连接账号服务器。
                </Text>
              </View>
              <Field label="账号服务器地址" value={server} onChange={address} placeholder="https://ab.example.com" />
              <Text style={s.note}>请连接可信的服务器。切换账号保留本机项目、任务和会话，远程访问需单独授权。</Text>
              <View style={s.row}>
                {action("连接服务器", connect, true)}
                {Platform.OS === "android" && (
                  <Button disabled={busy} onPress={() => { fail(""); show(""); setScanningQr(true); }}>
                    扫码直接登录
                  </Button>
                )}
              </View>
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
                  <Text style={s.note}>管理员通过后才能登录。</Text>
                </>
              ) : register ? (
                <Field label="登录设备名称" value={device} onChange={setDevice} />
              ) : null}
              {register && ["invite", "bootstrap"].includes(info.registration) && (
                <Field
                  secret
                  label={info.registration === "bootstrap" ? "管理员初始化凭证" : "邀请码"}
                  value={proof}
                  onChange={setProof}
                />
              )}
              {!register && <Text style={s.note}>忘记密码？请联系服务器管理员获取重置链接。</Text>}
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
              {!register && Platform.OS === "android" && (
                <Button kind="ghost" disabled={busy} onPress={() => { fail(""); show(""); setScanningQr(true); }}>
                  扫码直接登录
                </Button>
              )}
            </>
          )
        ) : (
          <>
            <View style={s.row}>
              <View style={{ flex: 1, minWidth: 185 }}>
                <Text style={s.title}>{user?.name} · 个人空间</Text>
                <Text selectable style={s.note}>
                  {user?.email}　{session.server}
                </Text>
              </View>
              {action("刷新", async () => {
                await account.refresh();
                reloadConfigs(id=>id+1);
                if (local) await hostOp({ op: "status" });
              })}
              {action("切换账号", async () => {
                address(session.server);
                await account.logout();
                reset();
                setEmail("");
                found(undefined);
                signup(false);
              })}
              {action("退出账号", async () => {
                await account.logout();
                reset();
                found(undefined);
              })}
            </View>
            {host?.bound && <Text style={s.note}>切换或退出账号后，{host.email} 仍可远程访问本机，包括后续新建的任务。可在「我的主机」解除绑定。</Text>}
            {user && (
              <>
                <View style={s.row}>
                  {[
                    ["hosts", "我的主机"],
                    ["configs", "个人配置"],
                    ["organizations", "组织空间"],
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
                {tab === "organizations" && <OrganizationPanel key={user.workspace.id} fleet={fleet} />}
                {tab === "hosts" && (
                  <>
                    <View style={s.box}>
                      <Text style={s.title}>新建任务和项目的首选机器</Text>
                      {user.preferredHostId === undefined ? (
                        <Text style={s.note}>升级账号服务器后可设置首选机器。</Text>
                      ) : (
                        <>
                          <Text style={s.note}>本机在线时优先使用本机。其他设备按此账号的设置选择，首选机器不可用时自动选择在线机器。</Text>
                          <View style={s.row}>
                            {action("自动选择", () => mutate("preferred-host", { id: null }), user.preferredHostId === null)}
                            {user.hosts.filter(h => h.enabled || h.id === user.preferredHostId).map(h => (
                              <Button key={h.id} disabled={busy || !h.enabled}
                                kind={h.id === user.preferredHostId ? "primary" : "secondary"}
                                onPress={() => void run(() => mutate("preferred-host", { id: h.id }))}>
                                {h.name + (!h.enabled ? "（停用）" : h.online ? "" : "（离线）")}
                              </Button>
                            ))}
                          </View>
                        </>
                      )}
                    </View>
                    {local && host && (
                      <View style={s.box}>
                        {startup !== null &&
                          action((startup ? "✓ " : "") + "登录系统时启动 AgentBoard2", async () => {
                            setStartup(await desktopBridge!.loginStart!(!startup));
                          })}
                        <Text style={s.title}>
                          {host.bound ? "本机已绑定 · " + host.name : host.differentOwner ? "其他账号正在申请绑定" : host.code ? "等待主机授权" : "本机未开启远程访问"}
                        </Text>
                        <Text style={s.note}>登录、切换或退出账号都使用同一份本机看板。个人和组织能力库随账号切换。</Text>
                        {host.legacyBoard && <Text style={s.note}>旧版个人空间数据库已保留，旧任务未自动合并。旧版远程授权不会用于本机看板。</Text>}
                        {host.differentOwner ? (
                          <>
                            <Text style={s.note}>原账号 {host.email} · {host.server}。当前账号尚未获得远程访问权限。</Text>
                            {host.id && sensitive("转移远程访问",
                              `将撤销 ${host.email} 的远程权限，并授权 ${user.email}（${session.server}）访问本机所有项目、会话和任务，执行命令。转移前会自动备份。`,
                              () => bind(host.id))}
                            {sensitive(host.bound ? "解除原账号绑定" : "取消原账号注册",
                              "本机会断开原账号的远程连接，项目和任务保留。当前账号不会自动获得访问权限。",
                              async () => { await hostOp({ op: host.bound ? "unlink" : "cancel" }); await account.refresh(); })}
                          </>
                        ) : host.bound || host.code ? (
                          <>
                            <Text style={s.note}>
                              {host.email}　{host.server}　
                              {localHost && !localHost.enabled
                                ? "远程访问已停用"
                                : host.issue
                                  ? "远程连接异常"
                                  : host.online
                                    ? "远程访问在线"
                                    : "等待远程连接"}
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
                            {localHost &&
                              action(localHost.enabled ? "停用" : "启用", () =>
                                mutate(localHost.enabled ? "disable" : "enable", { id: localHost.id }),
                              )}
                            {(!localHost || localHost.enabled) && <ErrorText error={host.issue} />}
                            {sensitive(
                              host.bound ? "解除本机绑定" : "取消注册",
                              "将停止本机远程访问，项目、任务和会话继续保留。",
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
                              。该账号的其他设备将能访问本机所有项目、任务和会话，并可执行命令。绑定前自动备份。
                            </Text>
                            {action("确认开启", bind, true)}
                            <Button onPress={() => configure(false)}>取消</Button>
                          </>
                        ) : (
                          <>
                            <Text style={s.note}>
                              开启后，你可以在其他设备上访问本机项目、查看会话和执行任务。仅限同一账号，组织成员和管理员无法访问。关闭远程访问不影响角色和团队同步。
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
                    {user.hosts
                      .filter((h) => h.id !== localHost?.id)
                      .map((h) => (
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
                              "解绑 " + h.name + " 后需在主机上重新注册。项目和任务会保留。",
                              async () => {
                                await mutate("remove", { id: h.id });
                              },
                            )}
                          </View>
                        </View>
                      ))}
                    {Platform.OS !== "android" && (
                      <AccountLoginQrCard
                        server={session.server}
                        sessionCount={user.sessions.length}
                        disabled={busy}
                        requestQr={() => account.request<AccountLoginQr>("login-qr")}
                        cancelQr={() => account.request("login-qr-cancel").then(() => undefined)}
                        refreshAccount={() => account.refresh()}
                        onLoggedIn={show}
                      />
                    )}
                    {local && (
                      <View style={s.box}>
                        <Text style={s.title}>本机数据备份</Text>
                        <Text style={s.note}>在本机备份看板和主机数据并校验，备份不会上传到账号服务器。</Text>
                        {action("备份本机数据", async () =>
                          show("备份已验证　" + (await local.call("account.host", { op: "backup" })).backup),
                        )}
                      </View>
                    )}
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
                            {pending.name} · 指纹 {pending.fingerprint}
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
                    <Text style={s.note}>退出登录不会停用已绑定的主机。</Text>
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
                  <PersonalConfigs key={user.workspace.id} user={user} local={local} refreshId={refreshId}
                    action={action} sensitive={sensitive} publish={catalog=>mutate("publish",{catalog,revision:user.revision})}/>
                )}
              </>
            )}
          </>
        )}
      </ScrollView>
      {danger || busy || notice || error || account.error ? (
        <View style={s.feedback}>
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
        </View>
      ) : null}
    </View>
  );
}
const s = StyleSheet.create({
  page: { width: "100%", maxWidth: 960, alignSelf: "center", padding: 2, gap: 16 },
  heading: { fontWeight: "700", fontSize: 24, color: p.ink },
  feedback: { width: "100%", maxWidth: 960, alignSelf: "center", paddingHorizontal: 24, paddingVertical: 12, gap: 8 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  box: { gap: 12, padding: 15, borderWidth: 1, borderColor: p.edge, borderRadius: 14, backgroundColor: p.paper },
  step: { fontSize: 13, color: p.accent, fontWeight: "600", lineHeight: 21 },
  title: { color: p.ink, fontWeight: "700", fontSize: 16 },
  note: { color: p.secondary, fontSize: 13, lineHeight: 20 },
});
