# 面板插件

桌面客户端在「设置 → 插件管理」中注册本机目录。插件初次添加时停用，启用后立即出现在「全局看板」下方。停用会终止正在刷新的 Worker，停止后台同步。移除会清除注册和设置，保留插件目录与已创建的任务。配置保存在 daemon 数据目录的 `panel-plugins.json`，与 Provider 插件独立。

## 最小示例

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

- 省略 `main` 时，宿主把设置作为 `content.data`。声明入口后仅传递 Worker 返回的 JSON，请过滤凭据。HTML 和脚本入口均须位于插件目录内，每个入口不超过 1 MB。每次刷新启动新 Worker，超时为 110 秒。
- 如需一键启动任务，在清单顶层声明 `"tasks": true`，在设置声明类型为 `project` 的 `projectId` 和类型为 `provider` 的 `providerId`。项目必选，Agent 留空使用本机默认可用项。任务按插件 ID 和条目 key 去重。条目应提供稳定的字符串 key、标题、排查提示、标签、状态和 HTTPS 链接。
- 打开面板时加载数据，可手动刷新。成功结果缓存 5 分钟。有已关联任务时，关闭面板后 daemon 仍会检查更新。通过 `linkedKeys` 查询移出常规列表的条目并标记 `hidden: true`，可以继续同步且禁止新建。未返回的条目保留旧信息。同步保留手动修改的标题或描述，不重发对话、不改变任务阶段。
- 在清单顶层声明 `"cachePreview": true` 可在缓存过期或服务重启后先显示 24 小时内的列表，再后台刷新。`content.stale` 为真时仍可打开关联任务，禁止新建。预览保存在 daemon 数据目录，条目 `description` 会替换为 `label`，其余字段（包括所有 `data`）会写入本地文件。仅在允许本机存储这些数据时启用。保存设置、停用或移除插件时清除预览。
- HTML 在仅允许脚本的沙盒 iframe 渲染。脚本与样式须内联，图片用 data URI。使用 `textContent` 显示外部数据。消息端口通过 `{type:"agentboard", panel}` 传入。宿主发送 `{type:"state", content, links, loading, starting, error}`，其中 links 包含本插件关联任务的 key 和阶段 stage。点击按钮时可用 `port.postMessage({type:"task", key})` 创建并启动或打开任务。`port.postMessage({type:"task", key, background:true})` 在后台启动并停留在面板，已关联时也不会跳转。`external` 打开条目网址，`settings` 打开设置，`refresh` 请求刷新。
- 桌面端在初始 `agentboard` 消息的 `preferences` 字段传入本机保存的面板偏好，未保存时为 `null`。用 `port.postMessage({type:"preferences", value:JSON.stringify(filters)})` 保存字符串（最多 65536 个 UTF-16 代码单元），传 `value:null` 清除。偏好按插件 ID 和面板 ID 隔离，保存在桌面端本地存储中，请勿保存凭据。
- 插件管理和面板接口仅允许本机直连。已创建的任务与普通看板任务具有相同的可见范围。Worker 用于隔离执行耗时，仍能访问本机文件和网络。注册目录就地加载，更新目录内容等同于更新可信代码。
