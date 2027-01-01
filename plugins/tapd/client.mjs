// This module runs in an opaque-origin Cordis panel. Only static markup goes
// through innerHTML. TAPD titles and all other remote text use textContent.
const markup = `<style>
* { box-sizing:border-box }
section { margin:0; color:#1b2134; font:14px/1.55 system-ui,"Microsoft YaHei",sans-serif; height:100vh; display:flex; flex-direction:column; gap:14px }
button, #search, summary { font:inherit; color:inherit; border:1px solid #dce1ed; background:white; padding:7px 12px; border-radius:8px; min-width:0 }
button, summary { cursor:pointer }
button:hover { background:#f2f2ff }
button:disabled { opacity:.55; cursor:wait }
:focus-visible { outline:2px solid #6466df; outline-offset:2px }
header, nav, .filters, .meta, .row { display:flex; align-items:center; gap:10px; flex-wrap:wrap }
header { color:#526077; font-size:13px; gap:6px 14px }
strong { color:#1b2134 }
nav { justify-content:space-between }
#tabs { display:flex; gap:3px; border:1px solid #e1e5ef; padding:3px; background:white; border-radius:10px }
#tabs button { font-size:13px; padding:6px 11px; border:none; color:#526077 }
#tabs button[aria-pressed=true] { background:#eeedff; color:#4444bc; font-weight:600 }
#search { width:208px }
#iteration { position:relative; min-width:0 }
summary { width:min(200px,44vw); display:flex; align-items:center; gap:8px; list-style:none }
summary span { flex:1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
summary::after { content:""; width:6px; height:6px; border:solid currentColor; border-width:0 1.5px 1.5px 0; transform:rotate(45deg); margin-top:-3px }
details[open] summary { border-color:#6466df; color:#4444bc }
#options { position:absolute; z-index:1; top:calc(100% + 5px); right:0; width:min(340px,96vw); max-height:min(320px,50vh); overflow:auto;
  background:white; border:1px solid #dce1ed; border-radius:10px; box-shadow:0 6px 20px #202b511c; padding:5px }
#options label, #options button { display:flex; align-items:center; gap:9px; padding:7px 10px; cursor:pointer; border-radius:6px; overflow-wrap:anywhere }
#options label:hover { background:#f2f2ff }
#options input { accent-color:#4a49c7; margin:0; flex:none; width:15px; height:15px }
#options button { width:100%; border:none; justify-content:space-between; color:#4444bc }
#options button[aria-pressed=true] { background:#eeedff }
#warning { color:#89530a; background:#fff5db; padding:8px 12px; border-radius:8px }
#rows { flex:1; overflow:auto; border:1px solid #e1e5ef; border-radius:12px; background:white; scrollbar-gutter:stable }
.row { padding:16px 18px; gap:12px; border-bottom:1px solid #edf0f6 }
.row:hover { background:#fafaff }
.copy { flex:1; min-width:min(100%,260px) }
.title { font-weight:600; overflow-wrap:anywhere; margin-bottom:6px }
.meta { font-size:12px; color:#64718a; gap:4px 11px }
.tag { padding:2px 7px; border-radius:5px; background:#eef3ff; color:#3656a9 }
.hot { background:#ffeded; color:#aa3745 }
.closed { background:#e6f6ee; color:#217758 }
.link { padding:1px 0; color:#4a49c7; font-variant-numeric:tabular-nums; border:none; background:transparent }
.link:hover { text-decoration:underline }
.start { color:white; background:#4a49c7; border-color:#4a49c7 }
.start:hover { background:#3939ad }
.action { font-size:13px; min-width:94px; font-weight:500 }
.empty { display:grid; place-content:center; height:100%; color:#65718a; text-align:center; padding:20px }
@media(max-width:740px){ #options { left:0; right:auto } .filters { width:100% } #search { flex:1; width:0 } .row { padding:12px } }
</style>
<section>
<header id="summary" aria-live="polite"></header>
<nav>
<div id="tabs" role="group" aria-label="缺陷范围"></div>
<div class="filters">
<details id="iteration">
  <summary aria-label="筛选迭代"><span id="selection">所有迭代</span></summary>
  <div id="options" role="group" aria-label="选择一个或多个迭代"></div>
</details>
<input id="search" type="search" aria-label="搜索缺陷" placeholder="搜索标题、单号或状态">
</div>
</nav>
<div id="warning" hidden></div>
<main id="rows" aria-live="polite"><div class="empty">正在获取缺陷…</div></main>
</section>`;

function node(tag, text, cls) {
  const element = document.createElement(tag)
  element.textContent = text
  if (cls) element.className = cls
  return element
}
function button(text, action, cls) {
  const item = node("button", text, cls)
  item.onclick = action
  return item
}

const iterationKey = data => data.iterationId ?? data.iteration;

export function selectionFor(saved, workspace, options, stale) {
  const values = saved[workspace];
  if (!Array.isArray(values)) return [];
  const valid = values.filter(id => options.has(id));
  if (!stale) {
    if (valid.length) saved[workspace] = valid;
    else delete saved[workspace];
  }
  return valid;
}

export function groupsFor(items, selected, linked) {
  const scoped = selected.size ? items.filter(item => selected.has(iterationKey(item.data))) : items;
  const current = scoped.filter(item => !item.hidden);
  return {
    "待处理": current.filter(item => !["closed", "resolved", "已关闭", "已解决"].includes(item.status)),
    "全部": current,
    "已关联": scoped.filter(item => linked.has(item.key)),
  };
}

function mount(ctx) {
  const panel = ctx.panel;
  const { root, session } = panel;
  root.innerHTML = markup;
  const el = id => root.getElementById(id);
  let state = {}, filter = session?.filter ?? "待处理";
  let selections = {}, previousOptions;
  const selected = new Set();
  try {
    const saved = JSON.parse(panel.preferences || "null");
    if (saved && typeof saved === "object" && !Array.isArray(saved)) selections = saved;
  } catch { /* Ignore malformed preferences from an older installation. */ }
  function sendPreferences() {
    panel.send({ type: "preferences", value: Object.keys(selections).length ? JSON.stringify(selections) : null });
  }
  function saveSelection() {
    const { workspace } = state.content.data
    if (selected.size) selections[workspace] = [...selected]
    else delete selections[workspace]
    sendPreferences()
  }
  function renderIterations(data, items) {
    const names = new Map(data.iterationOptions?.map(i => [i.id, i.name]) ?? data.iterations.map(name => [name, name]))
    for (const { data:d } of items) names.set(iterationKey(d), d.iteration)
    const before = JSON.stringify(selections[data.workspace])
    selected.clear()
    for (const id of selectionFor(selections, data.workspace, names, state.content.stale)) selected.add(id)
    if (before !== JSON.stringify(selections[data.workspace])) sendPreferences()
    const labels = [...selected].map(id => names.get(id))
    el("selection").textContent = labels.length > 1 ? "已选 " + labels.length + " 个迭代" : labels[0] || "所有迭代"
    el("selection").title = labels.join("、")
    const options = el("options")
    const signature = JSON.stringify([...names])
    // Keep keyboard focus and scroll position while filtering or receiving task updates.
    if (signature !== previousOptions) {
      previousOptions = signature
      const reset = button("所有迭代", () => { selected.clear(); saveSelection(); applyFilter() })
      reset.append(node("span"))
      options.replaceChildren(reset)
      const unique = new Set(names.values()).size === names.size
      for (const [id, name] of names) {
        const input = document.createElement("input")
        input.type = "checkbox"
        input.value = id
        input.onchange = () => {
          input.checked ? selected.add(id) : selected.delete(id)
          saveSelection()
          applyFilter()
        }
        const label = document.createElement("label")
        label.append(input, node("span", unique ? name : name + " · " + id))
        options.append(label)
      }
    }
    options.firstChild.setAttribute("aria-pressed", String(!selected.size))
    options.firstChild.lastChild.textContent = selected.size ? "清除筛选" : "✓"
    for (const input of options.querySelectorAll("input")) input.checked = selected.has(input.value)
  }
  function applyFilter() {
    render()
    el("rows").scrollTop = 0
  }
  const status = { new:"新建", planning:"规划中", in_progress:"处理中", closed:"已关闭", resolved:"已解决", reopened:"重新打开" }
  function render() {
    const { content, links, error, loading, starting } = state
    if (!content) {
      el("rows").replaceChildren(node("div", error ? "同步失败，请检查登录与插件设置" : "正在获取缺陷…", "empty"))
      return
    }
    const { items, data } = content
    const linked = new Map((links || []).map(t => [t.key, t.stage]))
    renderIterations(data, items)
    const groups = groupsFor(items, selected, linked)
    el("summary").replaceChildren(node("strong", data.owner || "我的缺陷"), node("span", "项目 " + data.workspace),
      node("span", data.iterations.length + " 个当前迭代"), node("span", "每 5 分钟同步"))
    const warning = [content.stale && error ? "同步失败，当前显示上次同步的结果。" : "", data.warning].filter(Boolean).join(" ")
    el("warning").hidden = !warning
    el("warning").textContent = warning
    el("tabs").replaceChildren(...Object.entries(groups).map(([key, list]) => {
      const b = button(key + "  " + list.length, () => { filter = key; render(); el("rows").scrollTop = 0 })
      b.setAttribute("aria-pressed", String(key === filter))
      return b
    }))
    const keyword = el("search").value.trim().toLowerCase()
    const visible = groups[filter].filter(({ data:d, status:s }) =>
      [d.title,d.id,s,status[s]].join(" ").toLowerCase().includes(keyword))
    const rows = visible.map(item => {
      const { key, data:d } = item
      const row = node("article", "", "row")
      const copy = node("div", "", "copy")
      const meta = node("div", "", "meta")
      const link = button(item.label, () => panel.send({ type:"external", key }), "link")
      link.title = "打开 TAPD · " + d.id
      meta.append(link, node("span", status[item.status] || item.status, "tag" + (item.status === "closed" ? " closed" : "")),
        node("span", d.priority, "tag" + (/高|紧急|严重/.test(d.priority) ? " hot" : "")),
        node("span", d.iteration), node("span", d.modified.slice(0,16)))
      if (item.hidden) meta.append(node("span", "已移出当前范围"))
      copy.append(node("div", d.title, "title"), meta)
      row.append(copy)
      const stage = linked.get(key)
      const start = button(stage ? "打开任务" : starting === key ? "启动中…" : "开始排查",
        () => panel.send({ type:"task", key, background: !stage }), "action" + (stage ? "" : " start"))
      start.disabled = Boolean(starting || (!stage && (content.stale || loading || error)))
      if (stage) row.append(node("span", stage, "tag"))
      row.append(start)
      return row
    })
    el("rows").replaceChildren(...rows)
    if (!rows.length) el("rows").append(node("div", !data.iterations.length && filter !== "已关联" ?
      "没有进行中的迭代，可在插件设置指定迭代 ID" : "当前范围没有匹配的缺陷", "empty"))
  }
  el("search").oninput = applyFilter
  root.addEventListener("click", e => {
    if (!el("iteration").contains(e.target)) el("iteration").open = false
  })
  root.addEventListener("keydown", e => {
    if (e.key === "Escape" && el("iteration").open) {
      el("iteration").open = false
      el("iteration").querySelector("summary").focus()
    }
  })

  el("search").value = session?.search ?? "";
  ctx.provide("panel:snapshot", () => ({ filter, search: el("search").value, scroll: el("rows").scrollTop }));
  ctx.provide("panel:render", next => {
    state = next;
    render();
  });
  ctx.effect(() => {
    const frame = requestAnimationFrame(() => { el("rows").scrollTop = session?.scroll ?? 0; });
    return () => {
      cancelAnimationFrame(frame);
      root.replaceChildren();
    };
  });
}

export default { name: "tapd-bugs", inject: ["panel"], apply: mount };
