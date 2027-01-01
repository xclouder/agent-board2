# 面板插件

桌面客户端在「设置 → 插件管理」中注册本机目录。插件初次添加时停用，启用后立即出现在「全局看板」下方。停用会终止正在刷新的 Worker，停止后台同步。移除会清除注册和设置，保留插件目录与已创建的任务。配置保存在 daemon 数据目录的 `panel-plugins.json`，与 Provider 插件独立。

## Cordis 双端插件

参见 [TAPD 缺陷面板](plugins/tapd)。最小插件目录中放入以下三个文件。桌面端和本机 daemon 需要同时支持 Cordis 面板。

**agentboard-plugin.json**

```json
{
  "manifestVersion": 1, "id": "hello", "name": "问候", "version": "1.0.0",
  "cordis": { "host": "host.mjs", "watch": [] },
  "contributes": { "panels": [{ "id": "main", "title": "问候", "client": "client.mjs" }] }
}
```

**host.mjs**

```js
export default {
  name: "hello-host", inject: ["panel"],
  apply(ctx) {
    ctx.provide("panel:refresh", () => ({
      data: { count: ctx.panel.linkedKeys.length }, items: [],
    }));
  },
};
```

**client.mjs**

```js
export default {
  name: "hello-client", inject: ["panel"],
  apply(ctx) {
    const { root } = ctx.panel;
    ctx.provide("panel:render", ({ content }) => {
      root.textContent = content ? "已关联 " + content.data.count + " 个任务" : "正在同步…";
    });
  },
};
```

桌面端约每两秒检查本机清单和入口。打开的面板在新客户端模块完成挂载和首次渲染后再替换旧版。语法、依赖或首次渲染错误会显示在面板上，修正后保存即可重试。每个客户端入口使用单文件 ESM。可用 `ctx.effect` 清理监听器和定时器，用 `ctx.provide("panel:snapshot", () => state)` 在换版时传递临时状态。下一版通过 `ctx.panel.session` 读取。跨次打开时请使用偏好消息。

客户端的 `ctx.panel` 包含 `root`（ShadowRoot）、面板 `id`、`preferences`、`session` 和 `send(message)`。下文的状态和操作消息同样适用。使用 `textContent` 展示远程文本。沙箱没有本机客户端、存储或直接网络访问权限。

主机的 `ctx.panel` 包含 `settings` 和 `linkedKeys`。修改主机入口或 `watch` 中列出的相对路径会使旧结果失效，打开的面板重新同步。失败时原列表可供查看，禁止从旧结果创建新任务。新版优先使用 `cordis.host` 和面板的 `client`，可同时提供 `main` 和 `entry` 兼容旧版。

## 工作台入口

面板会自动注册导航项。在 `contributes` 中加入 `ui` 数组可以提供额外的工作台入口。以下示例使用 [TAPD 清单](plugins/tapd/agentboard-plugin.json) 的字段。

```json
{
  "ui": [
    {
      "slot": "task.badges",
      "label": "TAPD 状态与优先级"
    },
    {
      "slot": "task.contextMenu",
      "label": "关联 TAPD 缺陷"
    },
    {
      "slot": "chat.header",
      "label": "TAPD 工单"
    },
    {
      "slot": "workspace.panels",
      "label": "TAPD 工单详情"
    },
    {
      "slot": "composer.toolbar",
      "label": "引用 TAPD 单"
    },
    {
      "slot": "settings.sections",
      "label": "TAPD 设置"
    }
  ]
}
```

每个位置最多声明一次，可选 `order` 控制初始顺序。桌面端会检测清单变化并更新这些入口。插件停用时入口一起卸载。宿主负责渲染原生控件，插件的客户端代码只在自己的面板沙箱运行。

- `task.badges` 和 `chat.header` 展示已关联来源。条目顶层的 `priority` 是可选字符串，最多 80 字符。搭配 `workspace.panels` 可展开详情。
- `task.contextMenu` 还需要 `tasks: true`。从任务右键菜单选择未关联的条目，本机接口 `plugin.link` 校验插件、来源、重复绑定、缓存时效与代码版本。手动关联的任务保留标题和描述，解除关联保留任务和会话。
- `composer.toolbar` 提供搜索和引用，追加标题及链接到草稿。`message.actions` 可引用当前任务的来源链接。
- `board.toolbar` 按插件 ID 筛选看板。`settings.sections` 在插件管理页提供该插件的设置入口。

## 传统 HTML 面板

目录中放入以下两个文件。在「插件管理」添加并启用该目录即可查看面板。

**agentboard-plugin.json**

```json
{
  "manifestVersion": 1,
  "id": "greeting",
  "name": "问候",
  "version": "1.0.0",
  "contributes": {
    "panels": [{ "id": "main", "title": "问候", "entry": "panel.html" }],
    "settings": [{ "key": "name", "title": "名字", "type": "string", "default": "开发者" }]
  }
}
```

**panel.html**

```html
<h2></h2>
<script>
window.addEventListener("message", event => {
  if (event.source !== parent || event.data?.type !== "agentboard") return
  event.ports[0].onmessage = ({data}) => {
    if (data.content) document.querySelector("h2").textContent = "你好，" + data.content.data.name
  }
})
</script>
```

同一插件可以声明多个面板，面板共用设置和刷新结果。设置类型支持 `string`、`multiline`、`boolean`、`project` 和 `provider`，可用 `description` 补充说明。值使用字符串，开关开启时为 `"true"`。配置为明文，请用文件路径或环境变量引用凭据。

任务插件可添加 `{"key":"modelId","title":"默认模型","type":"string","picker":"model"}`。模型列表跟随 `providerId`，选中具体模型时绑定当前 Agent，切换 Agent 时重置模型。留空沿用 Agent 默认模型，已有任务保持原设置。

声明模型选择器后，可再声明两个 `string` 类型的设置 `modelEffort` 和 `modelSpeed`。宿主按具体模型的能力显示推理强度和 Fast 菜单。`modelEffort` 使用模型返回的推理档位 ID，`modelSpeed` 用 `priority` 开启 Fast、`default` 关闭 Fast。两项留空时均不覆盖 Agent 的设置，切换模型时重置。

## 接入数据与任务

在清单顶层添加 `"main": "main.mjs"`。本机 daemon 启动独立 Node.js Worker，调用入口的具名导出。示例如下。

```js
export async function refresh({settings, linkedKeys}) {
  return {
    data: { count: 1 },
    items: [{
      key: "workspace/42", label: "Issue #42", status: "处理中",
      title: "修复导出", description: "请排查导出文件为空的原因。",
      url: "https://example.org/issues/42", data: { priority: "高" }
    }]
  }
}
```

- 同时省略 `main` 和 `cordis.host` 时，宿主把设置作为 `content.data`。声明入口后仅传递 Worker 返回的 JSON，请过滤凭据。HTML 和脚本入口均须位于插件目录内，每个入口不超过 1 MB。每次刷新启动新 Worker，超时为 110 秒。
- 如需一键启动任务，在清单顶层声明 `"tasks": true`，在设置声明类型为 `project` 的 `projectId` 和类型为 `provider` 的 `providerId`。项目必选，Agent 留空使用本机默认可用项。任务按插件 ID 和条目 key 去重。条目应提供稳定的字符串 key、标题、排查提示、标签、状态和 HTTPS 链接。
- 打开面板时加载数据，可手动刷新。成功结果缓存 5 分钟。有已关联任务时，关闭面板后 daemon 仍会检查更新。通过 `linkedKeys` 查询移出常规列表的条目并标记 `hidden: true`，可以继续同步且禁止新建。未返回的条目保留旧信息。同步保留手动修改的标题或描述，不重发对话、不改变任务阶段。
- 在清单顶层声明 `"cachePreview": true` 可在缓存过期或服务重启后先显示 24 小时内的列表，再后台刷新。`content.stale` 为真时仍可打开关联任务，禁止新建。预览保存在 daemon 数据目录，条目 `description` 会替换为 `label`，其余字段（包括所有 `data`）会写入本地文件。仅在允许本机存储这些数据时启用。保存设置、停用或移除插件时清除预览。
- HTML 在仅允许脚本的沙盒 iframe 渲染。脚本与样式须内联，图片用 data URI。使用 `textContent` 显示外部数据。消息端口通过 `{type:"agentboard", panel}` 传入。宿主发送 `{type:"state", content, links, loading, starting, error}`，其中 links 包含本插件关联任务的 key 和阶段 stage。点击按钮时可用 `port.postMessage({type:"task", key})` 创建并启动或打开任务。`port.postMessage({type:"task", key, background:true})` 在后台启动并停留在面板，已关联时也不会跳转。`external` 打开条目网址，`settings` 打开设置，`refresh` 请求刷新。
- 桌面端在初始 `agentboard` 消息的 `preferences` 字段传入本机保存的面板偏好，未保存时为 `null`。用 `port.postMessage({type:"preferences", value:JSON.stringify(filters)})` 保存字符串（最多 65536 个 UTF-16 代码单元），传 `value:null` 清除。偏好按插件 ID 和面板 ID 隔离，保存在桌面端本地存储中，请勿保存凭据。
- 插件管理和面板接口仅允许本机直连。已创建的任务与普通看板任务具有相同的可见范围。Worker 用于隔离执行耗时，仍能访问本机文件和网络。注册目录就地加载，更新目录内容等同于更新可信代码。
