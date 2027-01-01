# Cordis 插件与热更新

## 试用本地插件

在 daemon 数据目录（默认 `~/.agentboard2`，也可用 `AGENTBOARD2_HOME` 或 CLI 的 `--home` 指定）创建 `summary.mjs`。只加载可信代码。插件运行在 daemon 进程中，可以访问本机文件、网络、任务和会话。不要把密钥写进配置、命令结果或错误消息。

```js
export default {
  name: "summary",
  inject: ["board"],
  apply(ctx, config) {
    let changes = 0;
    ctx.on("board/update", () => { changes++; });
    ctx.provide("command:summary", () => {
      const { tasks } = ctx.board.snapshot();
      return { label: config.label, tasks: tasks.length, changes };
    });
  },
};
```

将下面的 `cordis` 字段合并到同一目录的 `settings.json`。保留已有的 `plugins`、`port` 等字段。路径相对于数据目录解析，也可以用绝对路径。

```json
{
  "cordis": [
    { "entry": "summary.mjs", "config": { "label": "本机任务" } }
  ]
}
```

桌面端本机主空间的「设置 → 插件管理 → Cordis 热更新」显示当前版本、插件和加载错误，也可以手动重新加载。在仓库根目录可执行以下命令。使用独立数据目录时，在 `daemon` 前加 `--home <目录>`。

```sh
npm run cli -- daemon plugins
npm run cli -- daemon call summary
```

把 `label` 改成其他文字，或修改 `summary.mjs` 中的返回值。保存后稍等约一秒，再次调用 `summary` 即可看到变化。将条目的 `enabled` 设为 `false` 或从数组移除即可卸载。主机只读取本机配置，插件状态、重载和命令只接受本机主空间直连请求。

- `daemon plugins` 显示当前版本序号 `revision`、Cordis 插件名、自定义 Provider ID 和最近一次加载错误。
- `daemon reload` 立即重新读取入口和配置，重新挂载 Cordis 插件。可用于手动重试。内容没有变化的 Provider 保留原实例。
- `daemon call <name> [json]` 调用插件提供的 `command:<name>`。回调的参数为 JSON 输入（省略时为 `{}`）和连接的 `AbortSignal`。请校验输入并返回可序列化的结果。

## 生命周期

- 每个 daemon 有自己的 Cordis 上下文。数据存储、主机身份、网络连接、任务会话、终端和调度器由常驻宿主管理。业务插件通过 `inject` 使用服务，类型见 [Services](packages/daemon/src/rpc/plugin.ts)。自定义插件也可通过 `ctx.provide` 暴露服务，依赖方排在提供方之后。内置网络 RPC 在加载本地插件之前完成注册。
- `ctx.on("board/update", callback)` 接收看板快照。不要在回调中无条件修改看板。Cordis 会在卸载时清除监听器和服务。用 `ctx.effect(() => { const id = setInterval(tick, 1000); return () => clearInterval(id); })` 管理计时器等资源。不要在模块顶层启动后台任务。
- 写入文件后，daemon 合并短时间内的变更，串行校验候选版本。修改 Cordis 配置或入口会整体重建业务插件，插件局部变量会重置。新请求切换到新版，旧请求结束后再释放旧上下文。加载期间两版可能短暂共存，初始化和清理应可重复执行。宿主无法撤回插件自行写入的文件或发出的网络请求。
- 配置解析、导入、依赖注入或插件初始化失败时，保留正在运行的版本。修复后保存文件会再次尝试。首次启动没有可回退的版本，需要修正报错后再启动。
- 原有 `plugins` 数组继续使用默认导出 [ProviderPlugin](packages/providers/src/index.ts) 的模块。替换同 ID 的 Provider 会使探测和模型缓存失效。进行中的回合由旧实现完成，下轮使用新实现并传入原会话 ID。新版需要兼容旧会话。移除 Provider 会保留历史，恢复配置后才能继续使用该 Provider。
- 运行时监视 `settings.json` 和明确列出的入口文件。多文件插件应打包成单个入口，避免 Node 缓存依赖模块。例如 `npx esbuild src/summary.ts --bundle --platform=node --format=esm --outfile=summary.mjs --watch`。为避免读取中间状态，推荐用临时文件写完后替换入口。

## 开发内置逻辑

```sh
npm run dev:daemon -- --home ./.dev-board --port 0
npm run cli -- --home ./.dev-board daemon plugins
```

第一条命令在前台启动独立 daemon，第二条在另一个终端执行。`--port 0` 使用空闲端口。修改 [RPC 目录](packages/daemon/src/rpc/index.ts) 及它导入的本地业务模块，esbuild 会跟踪依赖并在构建成功后更新入口。新增 RPC 需同时在协议中声明输入和结果，并按需设置版本、鉴权与远程访问规则。

常驻宿主、数据库、协议、外部包、内置 Provider、监听地址和主机名称的修改需要重新构建并重启对应进程。已打包的桌面端和独立 daemon 仍能热更本地 Cordis 插件与自定义 Provider。

## 客户端

每个窗口各自创建 [ClientRuntime](packages/app/src/client/runtime.ts)，桌面主窗口、独立快速问答窗口和 Android 客户端各自拥有 Cordis 上下文。Relay 只负责转发。客户端的内置插件按 [features.tsx](packages/app/src/client/features.tsx) 中的顺序提供服务，通过 `requires` 声明依赖。工作台通过 `useFeature("chat")` 等接口取得组件和 Hook。设置页、导航页和侧栏按钮由插件注册，卸载时随所属 fiber 清理。

例如，在 `builtins` 数组的 `workbench` 之前加入下面的插件，并从 `react-native` 引入 `Text`。新增导航页会自动参与桌面后退和手机抽屉导航。

```tsx
feature("online", {}, {
  requires: ["fleet"],
  pages: [{
    id: "online", label: "在线主机", icon: "computer",
    View: ({ fleet }) => <Text>{fleet.machines.filter(m => m.status === "online").length} 台在线</Text>,
  }],
}),
```

- 通过 `npm run dev --workspace @agentboard2/app` 启动 Expo 开发客户端。修改内置插件时使用 Metro Fast Refresh。若修改了 React Hook 顺序或模块无法局部替换，Expo 可能重新载入整个应用。
- 桌面「设置 → 插件管理 → 客户端 Cordis」显示当前插件和版本。手动重载会重新挂载当前包内的插件，切换成功后释放上一版。依赖缺失、插件初始化失败或入口重复时保留上一版。已发布的客户端更新内置模块代码需要重新打包。
- [面板插件](PANEL_PLUGINS.md) 支持在已打包的桌面端修改本地文件。客户端代码在受限 iframe 中创建独立 Cordis 上下文，主机代码在单次同步的 Node Worker 中创建上下文。面板不直接访问工作台服务。Android 和普通 Web 页面没有本地目录安装入口。
- 执行 `npm run build` 后运行 `npm run test:cordis`，用模拟 TAPD 数据验证桌面热更新、错误恢复和创建任务。无需登录 TAPD。

## 客户端插槽

每个功能可以声明自己的区域，其他插件通过 `ctx.slots.register` 提供组件。区域的参数见 [SlotProps](packages/app/src/client/slots.ts)，渲染和错误隔离见 [Slot](packages/app/src/client/Slot.tsx)。例如在 `board` 之后注册一枚可排序的任务徽标，直接复用卡片已有数据。

```tsx
feature("attachment-count", {}, {
  requires: ["board"],
  setup(ctx) {
    ctx.slots.register("task.badges", {
      id: "attachments", label: "附件数量", order: 20,
      select: ({ task }) => !!task.draftAttachmentCount,
      component: ({ task }) => <Text>附件 {task.draftAttachmentCount}</Text>,
    })
  },
}),
```

| 类型 | 选用规则 | 示例 |
| --- | --- | --- |
| `single` | 选用用户指定的可用实现，否则取优先级最高的组件 | `board.card`、`composer.input` |
| `list` | 展示所有匹配项，先看用户排序，再按 `order` 升序 | `sidebar.items`、`task.contextMenu`、`composer.toolbar` |
| `keyed` | 匹配 `entryKey`，同键取优先级最高的组件 | `settings.pages`、`chat.view`、`layout.main` |
| `chain` | 按用户排序与优先级选择一个通过 `select` 的渲染器 | `message.content` |
| `hoc` | 按列表顺序从外到内包裹原内容，组件需渲染 `children` | `message.wrap` |

同一区域内的 ID 必须唯一。用稳定的 ID 保存顺序和可见性。组件的 `select` 应是无副作用的同步函数。默认内容通过 `children` 传入，缺少替换组件时保留默认内容。渲染器订阅注册表，插件卸载会自动移除它注册的条目。

自定义子区域可以在 `client/` 下扩展类型，在拥有该区域的 `feature` 中使用 `declares: { "review.tools": ["list", "审核工具"] }`，并在对应组件内渲染 `<Slot name="review.tools" value={{ task }} />`。可选依赖通过下面的方式等待区域出现，重载时自动重新注册。

```tsx
import type { Task } from "@agentboard2/protocol"
import type { Context } from "@deepseek-ai/cordis"
import { Text } from "react-native"

declare module "./slots" {
  interface SlotProps { "review.tools": { task: Task } }
}

export function setup(ctx: Context) {
  ctx.slots.inject("review.tools", child => {
    child.slots.register("review.tools", {
      id: "summary", label: "任务标题",
      component: ({ task }) => <Text>{task.title}</Text>,
    })
  })
}
```

「设置 → 界面布局」读取当前插槽目录。桌面端可拖动条目，触屏设备也可用上下箭头。选择预设会替换当前预览，保存后生效。布局保存在当前客户端的本地存储，按工作区和项目隔离。关闭「仅当前项目」后保存，可移除该项目的单独配置。导出只包含显示偏好。导入会校验版本、数值范围、颜色和位置，缺失插件的条目暂不显示。窄窗口自动将会话详情移到底部。

只有随客户端构建的可信代码可以注册任意 React 组件。可在运行时安装的本地插件使用[清单声明的工作台入口](PANEL_PLUGINS.md#工作台入口)。
