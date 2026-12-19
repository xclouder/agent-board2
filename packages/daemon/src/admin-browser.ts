// Served as a self-contained browser entry point in both the Node and bundled builds.
export function adminBrowser() {
  type User = {
    id?: string;
    name: string;
    email: string;
    admin: number;
    pending: number;
    disabled: number;
    devices: number;
  };
  type Org = { revision:number; sources:{scope:string;location:string;ref?:string}[]; id: string; name: string; owner: string };
  type Log = { at: number; actor: string; event: string; target: string };
  type State = {
    registrations: import("@agentboard2/protocol").RegistrationRequest[];
    actor: string;
    users: User[];
    orgs: Org[];
    members: { org: string; member: string }[];
    hosts: number;
    online: number;
    events: Log[];
    registration: string;
    relay: string;
    days: number;
    bootstrap?: boolean;
  };
  const app = document.getElementById("app")!;
  const pages = ["系统概览", "用户管理", "组织管理", "系统设置", "操作审计"];
  const glyphs = [
    "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
    "M15 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M12 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M16 4q6 3 0 6M18 14q4 1 4 6",
    "M3 21V4l12-2v19M15 9h6v12H2M7 7h1M11 7h1M7 11h1M11 11h1M7 15h1M11 15h1",
    "M3 6h5m4 0h9M3 12h11m4 0h3M3 18h4m4 0h10M12 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0M18 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0M11 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
    "M5 3h14v18H5zM9 8h6M9 12h6M9 16h4",
    "M3 4h18v6H3zM3 14h18v6H3zM7 7h1M7 17h1",
    "M20 12a8 8 0 1 1-3-6L20 9M20 3v6h-6",
    "M10 4H4v16h6M9 12h12M16 7l5 5-5 5",
  ];
  const icon = (n: number) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${glyphs[n]}"/></svg>`;
  const brand = '<div class="brand"><b>A</b> AgentBoard2</div>';
  const h = (value: unknown) =>
    String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  let state: State,
    page = 0,
    rootProof = "",
    activation = "",
    query = "";
  const policies: Record<string, string> = { approval: "管理员审批", invite: "邀请注册", closed: "关闭注册", open: "开放注册" };
  const btn = (title: string, action: string, id = "", kind = "") =>
    `<button type="button" class="${kind}" data-act="${action}" data-id="${h(id)}">${title}</button>`;
  const field = (label: string, name: string, type = "text", value = "", attrs = "required") =>
    `<label>${label}<input name="${name}" type="${type}" value="${h(value)}" ${attrs}></label>`;
  const password = () =>
    field(
      "设置密码（至少 12 位）",
      "password",
      "password",
      "",
      "required minlength=12 maxlength=256 autocomplete=new-password",
    ) + field("确认密码", "repeat", "password");
  const alert = '<div role="alert"></div>';
  const title = (name: string, sub: string, actions = "") =>
    `<header><div><h1>${name}</h1><p>${sub}</p></div><div class="row">${actions}</div></header>`;
  const badge = (text: string, cls = "") => `<span class="badge ${cls}">${h(text)}</span>`;
  const user = (u: User) =>
    `<div class="row"><i>${h(Array.from(u.name)[0])}</i><div><strong>${h(u.name)}</strong><small>${h(u.email)}</small></div></div>`;
  const member = (o: Org, u: User) =>
    !!u.id && (o.owner === u.id || state.members.some((m) => m.org === o.id && m.member === u.id));
  const group = (id: string) => state.orgs.find((o) => o.id === id)!;
  const list = (o: Org) => state.users.filter((u) => member(o, u));
  const owner = (o: Org) => state.users.find((u) => u.id === o.owner)!;
  const table = (labels: string[], rows: string[]) =>
    `<div class="scroll"><table><thead><tr>${labels.map((l) => "<th>" + l + "</th>").join("")}</tr></thead><tbody>${rows.join("") || `<tr><td class="empty" colspan="${labels.length}">暂无记录</td></tr>`}</tbody></table></div>`;
  const logs = (rows: Log[]) =>
    table(
      ["时间", "操作人", "操作", "对象"],
      rows.map(
        (v) =>
          `<tr><td>${new Date(v.at).toLocaleString("zh-CN", { hour12: false })}</td><td>${h(v.actor)}</td><td>${h(v.event)}</td><td>${h(v.target) || "—"}</td></tr>`,
      ),
    );
  async function api<T = Record<string, string>>(action: string, data: Record<string, string> = {}): Promise<T> {
    const res = await fetch("/admin/api", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-AB2-Admin": "1" },
      body: JSON.stringify({ ...data, action }),
    });
    const value = await res.json();
    if (res.status === 401) {
      rootProof = "";
      await refresh();
    }
    if (!res.ok) throw Error(value.error || "请求失败");
    return value;
  }
  function screen(heading: string, desc: string, op: string, content: string, submit: string) {
    app.innerHTML = `<div class="auth"><section>${brand}<small class="eyebrow">管理控制台</small><h1>${heading}</h1><p>${desc}</p><form data-op="${op}">${content}${alert}<button class="primary">${submit}</button></form></section></div>`;
  }
  const search = () => `<input type="search" aria-label="搜索" placeholder="搜索名称或邮箱" value="${h(query)}">`;
  const matches = (...fields: string[]) => fields.join(" ").toLowerCase().includes(query.toLowerCase());
  function rows() {
    if (page === 1)
      return table(
        ["用户", "身份", "状态", "所属组织", "登录设备", "操作"],
        state.users
          .filter((u) => matches(u.email, u.name))
          .map(
            (u) => `<tr>
    <td>${user(u)}</td><td>${u.admin ? "系统管理员" : "普通用户"}</td>
    <td>${u.disabled ? badge("已停用", "grey") : u.pending ? badge("待激活", "amber") : badge("正常", "green")}</td>
    <td>${
      state.orgs
        .filter((o) => member(o, u))
        .map((o) => badge(o.name))
        .join(" ") || "—"
    }</td><td>${u.devices}</td>
    <td>${u.admin ? "—" : (u.disabled ? "" : btn(u.pending ? "重发激活链接" : "重置凭证", "link", u.email, "link")) + btn(u.disabled ? "启用" : "停用", u.disabled ? "enable" : "disable", u.email, u.disabled ? "link" : "link danger")}</td></tr>`,
          ),
      );
    if (page === 2)
      return table(
        ["组织名称", "所有者", "成员数", "操作"],
        state.orgs
          .filter((o) => matches(o.name, owner(o).email, owner(o).name))
          .map(
            (o) => `<tr>
    <td><strong>${h(o.name)}</strong></td><td>${user(owner(o))}</td><td>${list(o).length} 人</td>
    <td>${btn("Git 来源", "git", o.id, "link")}${btn("管理成员", "members", o.id, "link")}${btn("编辑", "edit", o.id, "link")}${btn("解散", "dissolve", o.id, "link danger")}</td></tr>`,
          ),
      );
    return logs(state.events.filter((v) => matches(v.event, v.actor, v.target)));
  }
  function body() {
    const queue = state.registrations.length ? `<section class="reviews"><header><h2>注册审批 · ${state.registrations.length}</h2><p>邮箱由申请人填写，请核实身份后再通过。</p></header>
      ${state.registrations.map(r => `<div class="row"><div><b>${h(r.name)}</b> · ${h(r.email)}
        <p>${h(new Date(r.created).toLocaleString())}　${h(r.note)}</p></div>
        ${btn("通过","approve-request",r.id,"primary")}${btn("拒绝","reject-request",r.id)}</div>`).join("")}</section>` : "";
    const createUser = btn("＋ 创建用户", "create-user", "", "primary"),
      createOrg = btn("＋ 创建组织", "create-org");
    if (page === 0) {
      const cards = [
        ["用户总数", state.users.length, "待激活 " + state.users.filter((u) => u.pending).length, 1],
        ["组织总数", state.orgs.length, "管理组织与成员", 2],
        ["在线主机", state.online, "已绑定 " + state.hosts, 5],
        ["注册策略", policies[state.registration], "客户端会话 " + state.days + " 天", 3],
      ];
      return (
        title(pages[0], "管理账号、组织和服务访问策略", createOrg + createUser) +
        `<div class="cards">${cards.map(([k, v, d, i]) => `<section><div class="row">${icon(Number(i))}${k}</div><b>${v}</b><small>${d}</small></section>`).join("")}</div>
    ${queue}<section><header><h2>最近操作</h2>${btn("全部记录 →", "page", "4", "link")}</header>${logs(state.events.slice(0, 7))}</section>`
      );
    }
    if (page === 3) {
      return (
        title(pages[3], "更改会影响整台账号服务器。已有登录的有效期保持不变。") +
        `<section class="prefs"><form data-op="settings"><h2>注册与登录</h2><label>注册策略<select name="registration">${Object.keys(
          policies,
        )
          .map((k) => `<option value="${k}" ${k === state.registration ? "selected" : ""}>${policies[k]}</option>`)
          .join("")}</select></label>
    ${field("客户端会话有效天数", "days", "number", String(state.days), "required min=1 max=90")}
    <p>管理员网页会话固定为 30 分钟。登录只需邮箱和密码。</p>
    <h2>连接服务</h2>${field("Relay 地址", "relay", "url", state.relay)}<p>仅填写可信的 WSS 地址。更换后在线主机与客户端会重新连接。</p>
    <div><button class="primary">保存设置</button></div></form></section>`
      );
    }
    return (
      title(
        pages[page],
        page === 1
          ? "创建用户并发送一次性激活链接"
          : page === 2
            ? "维护组织归属和成员，主机与任务仅本人可用"
            : "最近 200 条管理操作",
        page === 1 ? createUser : page === 2 ? createOrg : "",
      ) + (page === 1 ? queue : "") + `<section><header>${search()}</header><div id="rows">${rows()}</div></section>`
    );
  }
  function render() {
    if (!state.actor) {
      if (state.bootstrap)
        screen(
          "初始化管理员",
          "使用服务器终端提供的 30 分钟一次性凭证登录。",
          "root",
          field("临时账号", "email", "text", "root", "readonly") + field("管理员初始化凭证", "proof", "password"),
          "登录 root",
        );
      else
        screen(
          "管理员登录",
          "仅系统管理员可访问。",
          "login",
          field("邮箱", "email", "email") +
            field("密码", "password", "password"),
          "登录管理后台",
        );
      return;
    }
    app.innerHTML = `<div class="shell"><aside>${brand}<small>管理控制台</small><nav>${pages.map((p, i) => btn(icon(i) + p, "page", String(i), page === i ? "active" : "")).join("")}</nav><footer>${btn(icon(7) + "退出登录", "logout")}</footer></aside>
   <article><div class="top">${badge("● 账号服务在线", "green")}<div class="row">${btn(icon(6) + "刷新", "refresh", "", "link")}<strong>${h(state.actor)}</strong></div></div>
   <div class="content">${alert}<div id="notice" role="status"></div>${body()}</div></article></div>`;
  }
  async function refresh(note = "") {
    state = await api<State>("state");
    render();
    const notice = document.getElementById("notice");
    if (notice) notice.textContent = note;
  }

  function dialog(heading: string, op: string, content: string, submit: string, id = "", danger = false) {
    app.querySelector("dialog")?.remove();
    const d = document.createElement("dialog");
    d.innerHTML = `<header><h2>${heading}</h2>${btn("关闭", "close", "", "link")}</header><form data-op="${op}" data-id="${h(id)}">${content}${alert}${submit ? `<button class="${danger ? "destructive" : "primary"}">${submit}</button>` : ""}</form>`;
    app.appendChild(d);
    d.onclose = () => d.remove();
    d.showModal();
  }
  const picker = (label: string, users: User[]) =>
    `<label>${label}<select name="email" required><option value="">请选择用户</option>${users.map((u) => `<option value="${h(u.email)}">${h(u.name)} · ${h(u.email)}</option>`).join("")}</select></label>`;
  function repositories(id:string) {
    const o=group(id);
    dialog(h(o.name)+" · Git 来源","git-source",
      '<input type="hidden" name="revision" value="'+o.revision+'">'+
      '<p>客户端确认来源后，从仓库读取 roles/*.json 和 teams/*.json。凭据仅在执行主机配置。</p>'+
      o.sources.map(s=>`<div class="member"><div><b>@${h(s.scope)} · ${h(s.ref || "HEAD")}</b><p>${h(s.location)}</p></div>${btn("撤下","git-drop",id+":"+s.scope,"link danger")}</div>`).join("")+
      field("命名空间（与 agentboard.yaml 一致）","scope")+
      field("Git 仓库地址","location")+field("分支或标签（默认 HEAD）","ref","text","","maxlength=200"),
      "保存来源",id);
  }
  function members(id: string) {
    const o = group(id),
      choices = state.users.filter((u) => !u.disabled && !member(o, u));
    dialog(
      h(o.name) + " · 成员管理",
      "add",
      list(o)
        .map(
          (u) =>
            `<div class="member">${user(u)}${o.owner === u.id ? badge("所有者") : btn("移除", "remove", u.email, "link danger")}</div>`,
        )
        .join("") + (choices.length ? picker("添加成员", choices) : "<p>没有可添加的用户</p>"),
      choices.length ? "添加成员" : "",
      id,
    );
  }
  async function click(action: string, id: string) {
    const active = state.users?.filter((u) => !u.disabled);
    if (action === "close") app.querySelector("dialog")?.close();
    if (action === "refresh") await refresh("已刷新");
    if (action === "logout") {
      await api("logout");
      page = 0;
      query = "";
      await refresh();
    }
    if (action === "page") {
      page = Number(id);
      query = "";
      render();
    }
    if (action === "approve-request" || action === "reject-request") {
      const request = state.registrations.find(r => r.id === id)!;
      const approve = action === "approve-request";
      dialog(approve ? "通过注册申请" : "拒绝注册申请", "review-registration",
        `<p>${h(request.name)} · ${h(request.email)}</p><input type="hidden" name="decision" value="${approve ? "approved" : "rejected"}">` +
        (approve ? `<label>同时加入组织（可选）<select name="org"><option value="">仅个人空间</option>
        ${state.orgs.map(o => `<option value="${h(o.id)}">${h(o.name)}</option>`).join("")}</select></label>`
        : field("拒绝原因（申请人可见）","reason","text","","maxlength=200")),
        approve ? "确认通过" : "确认拒绝", id, !approve);
    }
    if (action === "create-user")
      dialog(
        "创建用户",
        action,
        field("姓名", "name", "text", "", "required maxlength=80") +
          field("邮箱", "email", "email") +
          "<p>创建后请将一次性激活链接私下交给本人。用户自行设置密码。</p>",
        "生成激活链接",
      );
    if (action === "create-org")
      dialog("创建组织", action, field("组织名称", "name") + picker("组织所有者", active), "创建组织");
    if(action==="git") repositories(id);
    if(action==="git-drop"){
      const [org,scope]=id.split(":");
      if(confirm("确认撤下 @"+scope+"？新任务将无法使用该来源。")){
        await api(action,{id:org,scope,revision:String(group(org).revision)});
        await refresh();
        repositories(org);
      }
    }
    if (action === "members") members(id);
    if (action === "edit")
      dialog(
        "编辑组织",
        "rename",
        field("组织名称", "name", "text", group(id).name) + btn("移交所有权", "transfer", id),
        "保存名称",
        id,
      );
    if (action === "transfer")
      dialog(
        "移交组织",
        action,
        picker(
          "新所有者",
          active.filter((u) => u.id !== group(id).owner),
        ) + "<p>原所有者将保留成员身份，旧邀请码失效。</p>",
        "确认移交",
        id,
        true,
      );
    if (action === "dissolve")
      dialog(
        "解散组织",
        action,
        "<p>将删除组织配置与成员关系，个人空间数据保留。此操作不可撤销。</p>" +
          field("输入组织名称 " + h(group(id).name), "confirm"),
        "确认解散",
        id,
        true,
      );
    if (action === "remove") {
      const orgId = app.querySelector("dialog form")!.getAttribute("data-id")!;
      dialog(
        "移除成员",
        action,
        field("移除后将无法引用组织配置", "email", "email", id, "readonly"),
        "确认移除",
        orgId,
        true,
      );
    }
    if (["enable", "disable", "link"].includes(action)) {
      const u = state.users.find((u) => u.email === id)!;
      const label =
        action === "link"
          ? u.pending
            ? "重发激活链接"
            : "生成重置链接"
          : action === "enable"
            ? "启用用户"
            : "停用用户";
      dialog(
        label,
        action,
        field("用户", "email", "email", id, "readonly") +
          (action === "disable"
            ? "<p>撤销登录会话并停止远程访问，保留个人数据。</p>"
            : action === "link"
              ? "<p>旧链接将立即失效。重置密码后会注销该用户的所有会话，并需在各主机重新开启远程访问。</p>"
              : ""),
        label,
        "",
        action === "disable",
      );
    }
    if (action === "copy") {
      const el = app.querySelector("input[name=address]") as HTMLInputElement;
      el.select();
      await navigator.clipboard.writeText(el.value);
      app.querySelector("dialog [role=alert]")!.textContent = "已复制";
    }
  }
  async function submit(form: HTMLFormElement) {
    const op = form.dataset.op!,
      id = form.dataset.id || "";
    const data: Record<string,string>={};
    new FormData(form).forEach((v,k)=>{data[k]=String(v)});
    if ("repeat" in data && data.repeat !== data.password) throw Error("两次输入的密码不一致");
    delete data.repeat;
    if (op === "root") {
      await api(op, data);
      rootProof = data.proof;
      screen(
        "创建首个管理员",
        "创建后 root 入口将关闭，今后请使用自己的账号登录。",
        "bootstrap",
        field("姓名", "name") + field("邮箱", "email", "email") + password(),
        "创建管理员",
      );
      return;
    }
    if (op === "activate") data.link = activation;
    if (op === "bootstrap") data.proof = rootProof;
    if (op === "settings" && !confirm("确认更新全局注册策略、会话有效期和 Relay 地址？")) return;
    if(op==="git-source" && group(id).sources.some(s=>s.scope===data.scope.trim()) && !confirm("确认替换同名 Git 来源？"))return;
    const result = await api(op, { ...data, id });
    rootProof = "";
    if (op === "activate") {
      activation = "";
      app.innerHTML = `<div class="auth"><section>${brand}<h1>账号已就绪</h1><p>请在 AgentBoard2 客户端填写以下账号服务器地址并登录。</p><code>${h(location.origin)}</code></section></div>`;
      return;
    }
    await refresh(op === "login" ? "" : "已保存");
    if (result.link) {
      dialog(
        result.pending ? "发送激活链接" : "发送重置链接",
        "",
        field(
          "链接仅显示一次，30 分钟内有效",
          "address",
          "text",
          location.origin + "/admin/activate#" + result.link,
          "readonly",
        ) +
          btn("复制链接", "copy", "", "primary") +
          "<p>请通过可信渠道交给对应用户。关闭后如需重新获取，请重新签发。</p>",
        "",
      );
    } else if (op === "git-source") repositories(id);
    else if (op === "add" || op === "remove") members(id);
  }
  let busy = false;
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    busy = true;
    try {
      await fn();
    } catch (e) {
      const el = app.querySelector("dialog [role=alert]") || app.querySelector("[role=alert]") || app;
      el.textContent = e instanceof Error ? e.message : "请求失败";
    } finally {
      busy = false;
    }
  }
  app.addEventListener("click", (event) => {
    const b = (event.target as Element).closest<HTMLButtonElement>("button[data-act]");
    if (b) void run(() => click(b.dataset.act!, b.dataset.id!));
  });
  app.addEventListener("submit", (e) => {
    e.preventDefault();
    void run(() => submit(e.target as HTMLFormElement));
  });
  app.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.type === "search") {
      query = el.value;
      document.getElementById("rows")!.innerHTML = rows();
    }
  });
  void run(async () => {
    if (location.pathname === "/admin/activate") {
      activation = location.hash.slice(1);
      history.replaceState(null, "", "/admin/activate");
      const link = await api("inspect-link", { link: activation });
      screen(
        link.pending ? "激活账号" : "重置密码",
        h(link.email),
        "activate",
        password() + (link.pending ? "" : "<p>重置后将退出所有设备。请在各主机重新开启远程访问，本地数据保留。</p>"),
        "确认并保存",
      );
    } else await refresh();
  });
}
