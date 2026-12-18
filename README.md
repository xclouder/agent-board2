# AgentBoard2

AgentBoard2 在一个桌面看板里管理多台机器上的 Agent 任务。每台机器安装自己的 Provider CLI，daemon 在机器上运行 Agent 并保存任务和会话。

## 账号模式（可选）

打开「账号与主机」，首先填写自建账号服务器地址。检测成功后自动显示 Relay 地址，再注册或登录。默认仅作为客户端，工程机需显式确认绑定。绑定前自动创建备份，保留本地数据和旧配对。[部署、无界面主机注册与回滚](ACCOUNTS.md)

## 能力库、角色和团队

桌面端「能力管理」可订阅 Git、本地目录、Codex 全局和项目能力。先同步，再批准引用。在「角色管理」绑定技能和 MCP，在「团队管理」保存可复用的分工。单个角色也可以独立执行任务。仓库示例、版本规则与权限限制见[能力库指南](CAPABILITIES.md)。

在「新建任务 → 执行设置」选定工程机和项目，然后选择单个 Agent、角色或团队。团队执行可选择常驻配置或临时组队，审批前可调整本次计划。本机和已开放远程管理的工程机在全局看板上按目标展示一张主卡，点卡片进入控制台。成员会话、依赖和负责人汇总仍然保留。

通过 Relay 复用角色和常驻团队时，在来源机器「团队管理 → Relay 权限」选择「仅共享配置」，将角色和团队设为共享。在目标机器选择「从其他机器导入」。远程直接维护工程机需在该机开启「允许远程管理」。详见[跨机器配置共享](CAPABILITIES.md#跨机器配置共享)。

## 团队协作

桌面端左栏打开「团队协作」，选择工程机和项目并填写目标。也可在对应项目会话输入 `/team 审查登录流程` 或 `/agent-teams --profile delivery 实现登录功能`。内置 delivery 模板包含需求、实现、验证、审查和集成，运行前需补齐修改范围和验证命令。自定义分工可保存为命名模板，本机按主机保留草稿。

### 从计划到验收

1. 选择手动编排、快速生成或 Codex 项目规划。快速生成由 Codex 或 Antigravity 根据输入文本拟定；项目规划会打开独立会话，可读项目、接受反馈和修订计划。规划本身可能产生模型费用。
2. 检查指令、角色、Agent、模型、推理强度、权限、备用路由和前置任务，再点「批准并运行」。初始计划最多 48 项，运行期间可扩至 64 项，另有负责人汇总。并发默认 6，上限 12。同名角色串行执行，每项任务有独立会话。共享池可自动匹配空闲角色。
3. 在控制台查看任务进度、成员、Token 和缓存命中率。用量只计入 Provider 实际返回的数据。点击依赖图节点查看上游、下游和会话。成员详情支持留言、重试、转派、接管、修改或移除。移除成员会回收未完成任务并保留依赖。没有可接手角色时可手动转派。移除任务需要先解除下游依赖。
4. 普通任务正式提交或人工验收后解锁下游，每份上游报告最多传递前 4800 字符。负责人汇总后，在汇总会话中人工验收结束团队。来源会话或规划会话会收到摘要。历史团队可按项目和目标查找。
5. 暂停只阻止后续派发。停止全队会中断活动会话，恢复时需说明原因。检查中断成员后按需重试。终止和归档保留文件与会话，移出归档不会自动重新执行。已批准的运行中团队会在守护进程重启后继续调度。

### 协作与权限

- 支持动态工具的 Codex 项目规划会话提供 14 个团队工具。普通 Codex 成员仅有状态、进展、领取和留言四项。工具身份由主机绑定到当前派发，旧会话不能冒用新派发。审批、停止后的恢复和归档由用户决定。可在审批时授权负责人动态调整已批准 Agent 上的只读任务。
- 其他 Agent 也可以用文本协议。单独一行写 `[TEAM_TO:2] 请核对接口` 给 T2 留言，每个发送会话最多 30 条。使用原始任务编号，最后的汇总编号会随计划扩展自动映射。并行任务可在末行写 `[TEAM_WAIT]` 等待回复。不要等待依赖自己的下游。留言不会打断当前回合。
- 团队共享项目目录。调度器对同一项目的团队写入任务串行派发，手动操作和外部进程不受该锁限制。Codex 只读任务默认手动审批，其他 Agent 的权限取决于各自 Provider。备用路由只针对尚未开始执行的路由失败。
- 质量任务按行填写验收条件。实现和修复任务还需要写权限、相对路径范围和验证命令。成员按提示在正式提交前输出一行 `[TEAM_RESULT]` 加 JSON，含 verdict、checks、commands、paths、findings。覆盖目标按行与目标原文匹配，留空时使用验收标准。系统核对申报路径、逐条证据、命令和未解决问题，不会自行执行报告中的命令。验收报告不能替代文件系统隔离或独立测试。
- 审查或验证提出明确问题时，如果能定位唯一的上游实现任务，可按配置自动生成修复，重跑审查直接依赖的独立验证，再重新审查。默认关闭，每个审查节点最多 5 轮。证据缺失、归属不明确或超过轮次时阻止下游，等待人工处理。

### 命令行和验证

使用 CLI 的 `team list`、`team plan <projectId> "<goal>"`、`team start <plan-file>` 和 `team control <id> <action>`。start 代表人工批准。JSON 中 needs 从 0 开始，控制命令的 `--task` 从 1 开始。示例计划如下。

```json
{
  "projectId": "替换为本机项目 ID",
  "goal": "核对登录错误处理",
  "captain": { "providerId": "codex" },
  "members": [
    { "title": "接口审查", "instruction": "核对 401 响应", "providerId": "codex", "write": false, "needs": [] },
    { "title": "回归清单", "instruction": "根据审查结果整理用例", "providerId": "codex", "write": false, "needs": [0] }
  ]
}
```

参考 [dsh-agent-teams](https://github.com/NanmiCoder/dsh-agent-teams) 的协作流程，采用 AgentBoard2 原生面板、任务会话和本机存储。修改后运行 `npm run build` 和 `node tests/teams-desktop.mjs`，在隔离的临时项目中验证桌面流程。

## 面板插件

桌面端在「设置 → 插件管理」添加本地插件目录，填写插件设置并启用。面板入口位于「全局看板」下方。请只启用可信目录，插件的 Node.js 后台代码拥有本机用户权限。详见[面板插件开发与任务同步](PANEL_PLUGINS.md)。

## 本地运行

使用 Node.js 22.13+ LTS 或 24.3+。在仓库根目录运行以下命令。

```sh
npm ci
npm run build
npm run desktop
```

桌面端首次连接时启动本机 daemon。也可以在独立终端启动。

```sh
npm run cli -- daemon start --name "My workstation"
npm run cli -- board
npm run cli -- project add /path/to/repo --name "My project"
```

CLI 输出 JSON。用 `npm run cli -- --help` 查看任务、对话和 Provider 命令。运行 `npm run package:desktop` 构建 Windows x64 安装器，产物放在 `packages/desktop/release/<版本>/`。

从左侧选择项目进入会话页签。独立对话保存在项目的会话历史中。在「会话历史 → 导入 CLI 会话」选取当前工作区的原生对话，客户端会打开已有记录并沿用该会话继续。由内置终端发起的对话可以在终端退出后选取原生会话并切回原页签。全局看板跟踪四个任务阶段，启动任务后可以从卡片回到该任务的会话。在 Windows 按 `Ctrl+Shift+I` 唤回应用并快速创建待办，当前项目会自动选中。未关联项目的待办默认在主机数据目录下的 `task-workspace` 执行。启动前可以编辑项目、工作区和执行设置。

在桌面端选中 Agent 回复中的文字，点击浮窗或右键菜单里的「侧边聊天中提问」。相邻窗格会打开独立会话，并把选区填入输入框，补充问题后再发送。主聊天的草稿和附件会保留。Codex 可以继承到所选回复为止的历史，其他支持分叉的 Agent 在空闲时复制完整会话。无法分叉时，侧边聊天仅引用选区。悬停在提问按钮上可查看将带入的上下文。

## A2UI 表单和动态卡片

在默认 Codex 会话的输入框旁选择回复方式。电脑和 Android 共用当前会话的设置，空闲时可以切换。新会话默认使用「自动选择」。

| 回复方式 | 行为 |
| --- | --- |
| 普通回复 | 使用文字和 Markdown，屏蔽本轮新增的 A2UI 卡片和表单。正常的权限审批和 Codex 原生提问仍然可用。 |
| 自动选择 | 简单问题直接回答，需要收集参数或展示数据时由模型决定是否使用表单或图表。 |
| 交互式 UI | 优先用卡片、表格、图表展示结果，需要选择时优先用表单。工具不可用时仍可用文字回答。 |

例如，选择「交互式 UI」后直接输入：

> 帮我配置一次构建。平台可以选 Android 或 PC，分支由我填，模块可以多选。确认后只展示配置，不执行构建。

AgentBoard2 通过 Codex 的应用上下文传递偏好，原始消息保持不变。默认通过进程参数注册本地 MCP 服务 `agentboard2_ui`，不修改全局 Codex 配置。自定义 Codex 启动参数时，如果命令支持追加 `-c`，可在 Provider 环境变量中设置 `AGENTBOARD2_A2UI=1` 启用。需要支持 `turn/start.additionalContext` 的 Codex 版本。

### 工具接口

工具参数示例：

```json
{"title":"构建参数","fields":[{"id":"platform","label":"平台","options":["Android","PC"]},{"id":"branch","label":"分支"},{"id":"modules","label":"模块","options":["引擎","资源"],"multiple":true}]}
```

每次接受 1–12 个字段，字段 ID 以英文字母开头，后续可用字母、数字和下划线。文本、单选必填。选项为 2–20 个不同的字符串。多选返回数组，允许空选，可用于从已知文件列表中选择路径。桌面端用官方 A2UI 渲染器，Android 原生支持同一份 A2UI 1.0 表单描述中的 TextField、ChoicePicker 和 CheckBox。逐题模式将多选拆成多个是非题。请勿填写凭据。命令和文件审批仍走原有流程。

在主会话使用 `show_ui` 展示以下卡片。每次 `update_ui` 使用同一 surfaceId 提交完整快照。运行中按工具调用逐次刷新，结束后最后一版随对话保存。调用 `close_ui` 并传入 `{"surfaceId":"build"}` 可将卡片收为关闭记录。每轮最多 12 张，ID 仅在本轮生效，历史卡片不会重新触发操作。

```json
{
  "surfaceId":"build","title":"构建概览",
  "components":[
    {"component":"Text","text":"等待选择构建模块"},
    {"component":"Progress","label":"准备进度","percent":20},
    {"component":"Metric","label":"缓存命中率","value":"78%"},
    {"component":"BarChart","label":"耗时","unit":"s","points":[{"label":"引擎","value":12},{"label":"资源","value":5}]},
    {"component":"PieChart","label":"模块分布","points":[{"label":"核心","value":3},{"label":"应用","value":2}]},
    {"component":"DonutChart","label":"缓存命中","points":[{"label":"命中","value":78},{"label":"未命中","value":22}]},
    {"component":"LineChart","label":"耗时趋势","unit":"s","points":[{"label":"周一","value":12},{"label":"周二","value":8},{"label":"周三","value":10}]},
    {"component":"Table","columns":["模块","耗时"],"rows":[["引擎","12"],["资源","5"]]},
    {"component":"Diff","label":"查看配置变更","patch":"-cache=false\n+cache=true"}
  ]
}
```

每张图表接受 1–24 个数据点，可选填单位 `unit`。饼图和环形图使用非负数自动计算占比，点击扇区或图例高亮分类。折线图按输入顺序连线，支持负数，点击对应列查看精确值，窄屏可横向滑动。选中状态仅在本地显示。

流程图 `FlowChart` 默认从上到下排列（`TB`），设置 `direction: "LR"` 可从左到右排列。`nodes` 包含 1–40 个节点，`id` 唯一，`label` 最多 64 个字符，`kind` 可选 `start`、`process`（默认）、`decision` 或 `end`。`edges` 最多 80 条，`from` 和 `to` 引用节点 ID，分支标签 `label` 最多 32 个字符。可使用分支、汇合和循环。点击预览打开完整流程图，支持 50%–200% 缩放、滚动和点选节点高亮相连路径。

```json
{
  "surfaceId": "release", "title": "发布检查",
  "components": [{
    "component": "FlowChart", "label": "构建与发布",
    "nodes": [
      {"id":"start", "label":"提交代码", "kind":"start"},
      {"id":"check", "label":"测试通过？", "kind":"decision"},
      {"id":"deploy", "label":"发布新版本", "kind":"end"},
      {"id":"fix", "label":"修复问题"}
    ],
    "edges": [
      {"from":"start", "to":"check"},
      {"from":"check", "to":"deploy", "label":"是"},
      {"from":"check", "to":"fix", "label":"否"},
      {"from":"fix", "to":"check", "label":"重试"}
    ]
  }]
}
```

时序图 `SequenceDiagram` 按 `participants` 顺序从左到右排列 1–12 个参与方，名称不可重复。`messages` 按时间顺序包含 1–80 步，`from` 和 `to` 使用参与方名称，可以相同。请求默认画实线，响应设置 `kind: "response"` 画虚线。点击卡片的「放大查看」可单独打开完整时序图，支持缩放和滚动。

```json
{
  "surfaceId": "sync", "title": "同步流程",
  "components": [{
    "component": "SequenceDiagram", "label": "状态查询",
    "participants": ["客户端", "主机"],
    "messages": [
      {"from":"客户端", "to":"主机", "label":"请求最新状态"},
      {"from":"主机", "to":"主机", "label":"读取缓存"},
      {"from":"主机", "to":"客户端", "label":"返回状态", "kind":"response"}
    ]
  }]
}
```

卡片使用 AgentBoard2 自定义组件，每张最多 16 个组件、序列化后最多 16384 个字符。可点击表头排序，展开 Diff 查看内容。卡片只显示数据，需用户决策时配合 `request_ui_input`。桌面端在「聊天设置」、Android 在会话菜单可关闭「A2UI 交互界面」，显示文本摘要并逐题回答。也可在当前表单选择「逐题回答」。切换模式可能丢失未提交内容。历史记录保留已提交的问答。若要禁用工具注册，启动 daemon 前设置环境变量 `AGENTBOARD2_A2UI=0`。自定义启动参数的 Provider 不自动注册工具。

## Android

在配置好 Android SDK 和 JDK 的机器上运行 `npm run build:android`，得到 `artifacts/AgentBoard2-android-<版本>.apk`。默认同时包含 arm64-v8a 和 x86_64，支持主流 Android 真机和 x86_64 模拟器。开发构建使用调试证书。发布构建通过 `AGENTBOARD2_ANDROID_KEYSTORE`、`AGENTBOARD2_ANDROID_STORE_PASSWORD` 和 `AGENTBOARD2_ANDROID_KEY_ALIAS` 指定签名凭据。后续发布使用同一签名，并递增 `packages/app/app.json` 的 Android `versionCode`。

安装后在 Android 点「连接远程机器」，扫描主机的配对二维码或粘贴配对链接。也可以直接打开 `agentboard2://pair` 配对链接，再确认连接。Android 将连接凭据存入系统安全存储。

### Android 调试与诊断

复现问题后进入「设置 → 调试与诊断」，选择对应主机，点击「检测连接」。手机到 Relay 的 HTTP 探测、主机到 Relay 的最近一次 WebSocket 心跳和完整 RPC 往返是独立样本，不能直接相减计算 Relay 内部排队时间。主机处理耗时从收到完整请求算到准备响应。

手机保留最近 24 小时内最多 1,500 条事件。可查看连接、重连、请求耗时、超时和 JS 异常。Android 11 及以上在下次启动时还会尝试读取系统提供的崩溃、无响应和低内存退出记录。只记录预设字段，不收集请求参数、响应正文、原始异常文本、文件路径和凭据。

报告只在点击「发送到主机」后通过现有连接发出，包含所选主机的事件和应用级记录。主机离线或尚未升级时可「复制报告」。新版 Daemon 会把报告保存到数据目录下的 `diagnostics/android-*.json`（默认 `~/.agentboard2/diagnostics/`），保留最近 10 份。手机上的「清空」会删除本机所有主机的诊断记录，不影响已经发送的文件。

排查超时时，查看对应事件的 `host` 字段。Daemon 按随机请求标识关联本次进程最近 4,096 个请求中 24 小时内的记录。有 `host.outcome` 说明主机在报告生成前已准备回复，只有接收时间而无结果说明当时还在处理。缺少 `host` 也可能是主机重启或记录过期，不能单凭这一点判断丢包。

## macOS daemon

Mac 可以只安装主机服务，无需桌面端、源码或系统 Node.js。安装器按架构选择 Apple Silicon 或 Intel 包，校验 SHA-256 后注册当前用户的 LaunchAgent。用登录桌面的普通用户运行，勿用 sudo。先把示例地址换成实际 Relay 地址。

```sh
(set -e
  script=$(mktemp)
  trap 'rm -f "$script"' EXIT
  curl -fsSL https://github.com/xclouder/agent-board2/releases/latest/download/install-agentboard2-daemon.sh -o "$script"
  /bin/sh "$script" --relay wss://relay.example.com --name "Mac"
)
```

服务安装后立即启动，之后随用户登录启动。可用 `--public-relay` 指定客户端使用的地址。省略 `--relay` 时沿用已保存配置，首次未配置时仅在本机运行。要更换地址，重新运行安装命令即可。需要使用的 Provider CLI 仍需在 Mac 上安装和登录，服务会保留安装时的 PATH。

```sh
export PATH="$HOME/.local/bin:$PATH"
agentboard2-daemon status
agentboard2-daemon pair --qr         # 用手机扫码，或用 pair --link 获取配对链接
agentboard2-daemon group join ~/host-invite.txt
agentboard2-daemon cli provider detect
agentboard2-daemon logs -f
agentboard2-daemon restart           # 也支持 stop 和 start
agentboard2-daemon update            # 更新到最新正式版，会重启服务
```

二维码和链接包含访问凭据，请勿公开。服务使用 `~/.agentboard2` 保存身份、配对、项目和任务，日志位于 `~/.agentboard2/daemon.log`。升级前请先等待运行中的任务完成。不要与其他 daemon 共用正在使用的数据目录。

离线安装时，将同一版本的安装脚本和对应架构的压缩包放在一起，在该目录运行以下命令（替换文件名中的架构和版本号）。安装包未经 Apple 公证。

```sh
/bin/sh install-agentboard2-daemon.sh --archive "AgentBoard2-daemon-macos-arm64-<版本号>.tgz" --relay wss://relay.example.com
```

开发者在仓库根目录执行 `npm run package:daemon:mac` 即可生成两种架构的压缩包与安装脚本，输出位于 `artifacts/`。

## 连接远程机器

1. 用 [Relay npm 包](relay/README.md) 安装独立服务，或用 Docker 部署。公网使用 `wss://`。
2. 在主机的 Windows 客户端打开「设置 → Relay」，填写地址并保存。客户端会重启本机 daemon。若内网和外网使用不同地址，在「客户端访问地址」中填手机和其他电脑能访问的地址。
3. 等待显示「Relay 已连接」，复制配对链接或显示二维码。在其他 Windows 客户端打开或粘贴该链接。在 Android 可打开或粘贴链接，也可以从「连接远程机器」扫码。

独立运行的 daemon 可以用 `npm run cli -- daemon start --relay wss://relay.example.com` 启动，并用 `npm run --silent cli -- daemon pair --link` 输出配对链接。原有配对 JSON 仍可导入。CLI 的 `--pair <file>` 接受保存为文件的配对链接或 JSON。链接和二维码含连接凭据，请仅发给需要访问主机的人。

默认数据目录为用户目录下的 `.agentboard2`，可用环境变量 `AGENTBOARD2_HOME` 修改。常用的本机启动选项可以写入数据目录的 `settings.json`，包括 `name`、`port`、`relay`、`publicRelay`。项目、任务和对话保存在同目录的 SQLite 文件 `board.db`。daemon 默认监听本机回环地址 127.0.0.1:8765。

### Relay 设备组

在[单节点 Relay](relay/README.md#device-groups) 上启用设备组后，到 Windows 的「设置 → Relay」输入运营者提供的创组密钥并创建设备组。本机自动加入并保存该 Relay 的创组权限。之后在同一台电脑上创建更多组时，只需填写组名。管理员可以生成两种邀请。

- **邀请主机**用于把另一台运行 daemon 的机器加入组。在那台机器配置同一个 Relay 后，打开邀请链接，或在「连接远程机器」中粘贴。
- **邀请客户端**用于从手机或电脑访问组内主机。扫一次组二维码或打开邀请链接，组内在线主机会自动出现在看板侧栏，设备组设置里也能看到离线主机。发出邀请的主机关机后，其他在线主机仍可连接。

应用生成的邀请有效期为 24 小时，每条邀请可使用一次。可以撤销尚未使用的邀请，也可以移除已加入的成员以收回访问权限。单机配对链接继续可用。

无桌面界面的主机可用 `npm run --silent cli -- daemon group join <邀请文件>` 加入。文件里保存完整的主机邀请链接。运行 `npm run cli -- daemon group --help` 查看创建组、生成邀请及退出命令。

## 配置 Provider

先在 daemon 主机安装相应 CLI。客户端的「设置 → Provider」按机器检测 CLI 和聊天协议，支持启停、默认 Provider、启动参数、环境变量与登录管理。默认启用 Codex、Antigravity、Cursor 和 CodeBuddy。目录也包含 Claude Code、OpenCode、Copilot CLI、Gemini CLI 等，可以按需启用。Codex 和 Claude Code 支持独立登录目录，Cursor 使用主机登录，Windows 可保存和切换 `agy` 的共享登录。每个 Provider 的功能取决于其 CLI 版本及协议支持。

Pi 的 Chat 通过 [pi-acp](https://github.com/svkozak/pi-acp#readme) 连接 Pi RPC，终端直接运行 `pi`。在 daemon 主机运行 `npm install -g @earendil-works/pi-coding-agent pi-acp`，打开 `pi` 并用 `/login` 配置模型账号，然后在「设置 → Provider」启用 Pi 并重新检测。Pi 终端和 Chat 共用主机上的 Pi 会话。Pi 默认直接执行内置工具，Chat 会显示 Pi 发出的审批请求。

Antigravity 的 Chat 可单独选择 Google 个人账号、Gemini Enterprise、Gemini API Key 或 Google Agent Platform。Google 浏览器登录通过 `agy` 运行，登录链接和验证状态由发起客户端处理。API Key 加密保存在 daemon 主机，Agent Platform 使用主机的应用默认凭据。内置终端继续使用 `agy` 自身的账号设置。

```sh
npm run cli -- provider set codex /path/to/provider.json
npm run cli -- provider detect
```

自定义 Provider 模块通过 `settings.json` 的 `plugins` 数组加载。路径可相对于 daemon 数据目录。模块默认导出 `ProviderPlugin`，接口定义见 [Provider SDK](packages/providers/src/index.ts)。首次送审和退回后的再次送审都需要当轮的显式提交信号，Provider 需要返回最终助手文本才能识别该信号。

## 追问与验收

- 在「待审核」任务里直接发送消息即可追问。收到正常回复后，任务会回到「待审核」。
- 要求修改时，输入反馈后点「退回继续执行」。命令行可用 `task message <taskId> <text> --revise`。
- 「等待继续」表示当前没有正在执行的回合。确认成果后，清空输入框并处理完排队消息，即可点「手动验收完成」，也可以用 `task finish <taskId> --waiting`。已完成的任务保留会话记录，不能再发送消息。

## 客户端与 daemon 版本

Windows 安装器包含本机 daemon。应用按内置 daemon 的构建校验连接并在旧 daemon 空闲后替换。Android APK 可独立发布。连接远程主机时，Relay 的路由与加密传输继续使用现有 v2；认证完成前，客户端与 daemon 协商各自支持的业务协议范围，并选用最高共同版本。

当前业务协议支持 1–2。协议 1 提供基础对话，协议 2 增加消息队列、增量分页、结构化提问和会话操作。没有共同版本时，客户端提示需要更新的端。应用更新检查单独显示 GitHub 发布版本。新增可选字段或方法放进对应的协议版本，变更最低兼容版本时应同步验证新旧客户端组合。

## 应用更新

「设置 → 应用更新」可手动检查。Windows 和 Android 检测到新版本后会在后台下载安装包，完成后提示用户确认安装。Windows 读取 GitHub 上 `v<版本>` 的正式发行记录，下载并验证安装包后重启安装。将安装器、同名 `.blockmap` 和 `latest.yml` 放在同一发行记录。Android 从 `android-v<版本>` 下载 APK，点击「安装更新」打开 Android 系统安装界面。首次安装时，系统可能要求允许 AgentBoard2 安装应用。将 Android 发行记录标记为预发行可以让仓库首页继续显示常规桌面版本。

## 验证

```sh
npm run typecheck
npm test
npm run build
npm run test:desktop
```

部署 relay 后，将 `AGENTBOARD2_TEST_RELAY` 设为测试服务的 WebSocket 地址再运行 `npm test` 和 `npm run test:desktop`。这会验证真实 relay 上的加密配对和跨机器看板。桌面端用实际 Electron 窗口验证交互。可将 `AGENTBOARD2_TEST_DESKTOP` 指向已打包的可执行文件。Provider 的自动化测试使用讲对应协议的 CLI 测试进程。

用 `npm run test:android` 验证 APK。设置 `AGENTBOARD2_TEST_RELAY` 为测试 PC 能访问的 Relay 地址，设置 `AGENTBOARD2_TEST_ANDROID_RELAY` 为 Android 能访问的同一 Relay 地址。测试需要已连接的 ADB 设备以及能处理请求的 Codex CLI，任务在临时 Git 目录中运行。如果 Codex 发出权限请求，可以在 Android 会话里审阅和处理。连接了多个 ADB 设备时，通过 `AGENTBOARD2_TEST_ANDROID_SERIAL` 指定设备。专用模拟器可设置 `AGENTBOARD2_TEST_RESET_ANDROID=1` 清空测试应用的存储后重跑。

[一期规格](spec.md) · [第三方代码归属](THIRD_PARTY.md)
