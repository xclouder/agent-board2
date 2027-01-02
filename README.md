# AgentBoard2

AgentBoard2 在一个桌面看板里管理多台机器上的 Agent 任务。每台机器安装自己的 Provider CLI，daemon 在机器上运行 Agent 并保存任务和会话。

## 个人空间与组织

单机使用无需登录，可以直接添加本地目录或 Git 能力源。多设备互联支持复制部署提示词、首次初始化和注册审批。远程使用请在「多设备互联」填写自建账号服务器地址，登录后在工程机上显式绑定个人主机。个人和组织都可以定义角色、常驻团队和能力来源。成员可直接引用组织角色与团队，主机与任务仅属于个人。新版停止使用配对和设备组，升级前请确保可直接操作工程机，参见[部署、备份与回滚](ACCOUNTS.md)。

## 能力库、角色和团队

桌面端「能力管理」可订阅 Git、本地目录、Codex 全局和项目能力。先同步，再批准引用。在「角色管理」绑定技能和 MCP，在「团队管理」保存可复用的分工。单个角色也可以独立执行任务。仓库示例、版本规则与权限限制见[能力库指南](CAPABILITIES.md)。

在「新建任务 → 执行设置」选定工程机和项目，然后选择单个 Agent、角色或团队。选中团队后可以直接开始执行或加入待办。本机和已开放远程管理的工程机在全局看板上按目标展示一张主卡，点卡片进入控制台。画布团队在卡片中展示当前进度，打开后可以查看交接记录与角色会话。

同一账号的不同主机可复用个人角色和常驻团队。加入组织后可按需订阅 [Git 配置源](ACCOUNTS.md#组织角色与常驻团队)，统一管理 Skill、角色和团队。详见[跨机器配置共享](CAPABILITIES.md#跨机器配置共享)。

## 团队协作

在「设置 → 能力库 → 团队」或「新建任务 → 执行设置 → 团队协作」点击「创建团队」。拖入已有角色，填写职责，再从节点右侧的圆点拉线，设置交接条件。最后连到「交付结论」。

**试运行**可以在保存前模拟各种交接结果。它与任务执行共用交接规则，不调用 Agent，不执行工具，也不会创建任务。详见[创建与试运行画布团队](CAPABILITIES.md#创建与试运行画布团队)。

### 已有团队与旧版计划

此前保存的团队仍沿用原有调度规则。以下规划、审批与负责人汇总说明适用于旧版计划。

- **固定流程**。通过「设置流程设计师」为当前工程机指定独立的执行器、模型、推理强度和提示词。设置用于新发起的固定流程对话和快速规划，不随常驻团队分享。默认优先使用 Codex 和执行器默认模型。指定推理强度的 Antigravity 或 Codex 持续模式请用「与流程设计师对话」。负责人和成员的配置单独设置。也可直接添加任务。在图上选中节点，点选前置任务，编辑分工和验收要求。运行中不可跳过或重排已批准的步骤，可以追加只读辅助任务。普通流程无需配置执行脚本。
- **自主协作**。选择协调者与候选专家，可按能力小组加入。只有协调者先执行。需要 TAPD 或 PerfDog 等能力时，通过 `agent_teams_discover` 查询已批准的候选人，再用 `agent_teams_request_help` 发出只读请求。实际工具和权限需要预先在角色或执行器中配置。相同专家、用途、问题和上下文复用同一请求，最多嵌套三层，每次运行最多追加 24 项专家请求。

规划优先按职责匹配项目角色，按名称绑定。新角色在批准后记入项目。控制台中实线表示依赖，虚线表示求助。成员会话相互独立，使用 `agent_teams_context` 共享发现、读取指定任务报告。求助者结束当前回合腾出并发位置，专家提交后自动回信。不要在共享内容中填写密钥。已完成的协作可以转成固定流程，保存前请检查具体任务资料和前置关系。

桌面端打开「团队协作」，选择工程机和项目并填写目标。也可在对应项目会话输入 `/team 审查登录流程` 或 `/agent-teams --profile delivery 实现登录功能`。内置 delivery 模板包含需求、实现、验证、审查和集成，运行前需补齐修改范围和验证命令。自定义分工可保存为命名模板，本机按主机保留草稿。

### MR 交叉评审工作流

在空白团队计划中选择「工作流模板」里的「MR 交叉评审」，也可以在项目会话输入 `/agent-teams --profile mr-review 开发目标`。选择开发、验证和审查 Agent，填写允许修改的相对路径与验证命令。批准前可在各任务中绑定角色、调整模型和验收条件。开发默认优先 Codex，审查优先已启用的 Gemini CLI，其次为 Antigravity。请确认实际模型与权限。

- 「保存工作流模板」将分工与规则保存在本机，可通过「加载模板」复用或更新、删除。也可「保存为常驻团队」，下次在新建任务中选择该团队，填写新目标。
- MR 模式允许开发 Agent 使用工程机已有的 Git 和托管平台工具在专用分支推送并创建或更新同仓库 GitLab MR 或 GitHub PR。需事先配置好相应权限。不会自动合并。选择「仅本地」可在不提交、不推送的情况下运行。权限仍由执行器提供。
- 每轮实现通过后，验证 Agent 独立复跑命令，审查 Agent 对问题分级。默认 P0、P1 触发修复，P2、P3 仅记录。阈值可选 P0 至 P3。默认最多自动修复两轮，可设为 0 至 5。优先退回原开发会话，原任务已验收时改派新会话，也可指定始终开新会话。修复后重新派发独立验证和审查。控制台按问题 ID 展示每轮新增、保留、变级和解决情况。
- 验证失败、报告缺失、审查明确要求人工处理、达到修复上限或同一问题连续两轮修复后仍未解决时，停止自动推进。查看成员错误和会话，补充证据或重试。若代码被外部更新，请同步到本地后从开发会话重新提交，重新验证和审查。
- MR 模式要求实现、验证、审查的 `TEAM_RESULT` 都含 `version`，其中 `url` 是 MR/PR 详情页，`branch` 是源分支，`sha` 是完整提交 ID。守护进程使用 Git 核对 origin 仓库、本地分支和 HEAD、远端源分支以及 MR/PR head 引用，接收报告和人工验收汇总时检查。跨仓库、隐藏 head 引用或无法读取 origin 时不能自动通过。未持续监听平台事件或检查远端 CI 状态。
- 交叉评审的审查节点使用结构化 `findings`，每项填写稳定的 `id`、`severity` 和 `description`，可附 `file`、`line`、`suggestion`。已解决的 ID 要列入 `resolved`，其他上轮问题必须保留。审查结论 `reject` 转人工处理。普通质量交付模板继续使用原有字符串数组协议。

### 从计划到验收

1. 选择手动编排、快速生成或项目会话规划。快速生成由 Codex 或 Antigravity 根据输入文本拟定；项目规划会打开独立会话，可读项目、接受反馈和修订计划。规划本身可能产生模型费用。
2. 检查指令、角色、Agent、模型、推理强度、权限、备用路由和前置任务，再点「批准并运行」。初始计划最多 48 项，运行期间可扩至 64 项，另有负责人汇总。并发默认 6，上限 12。同一团队内角色默认串行，可调至最多 12 路，同一主机上的同名独占资源串行执行，每项任务有独立会话。共享池可自动匹配空闲角色。
3. 在控制台查看任务进度、成员、Token 和缓存命中率。用量只计入 Provider 实际返回的数据。点击依赖图节点查看上游、下游和会话。成员详情支持留言、重试、转派、接管、修改或移除。移除成员会回收未完成任务并保留依赖。没有可接手角色时可手动转派。移除任务需要先解除下游依赖。
4. 普通任务正式提交或人工验收后解锁下游，每份上游报告最多传递前 4800 字符。负责人汇总后，在汇总会话中人工验收结束团队。来源会话或规划会话会收到摘要。历史团队可按项目和目标查找。
5. 暂停只阻止后续派发。停止全队会中断活动会话，恢复时需说明原因。检查中断成员后按需重试。终止和归档保留文件与会话，移出归档不会自动重新执行。已批准的运行中团队会在守护进程重启后继续调度。

### 协作与权限

- Codex 通过动态工具接入，支持 stdio MCP 的 ACP 执行器通过本地桥接接入。工具由会话职责和候选专家配置决定。工具身份由主机绑定到当前派发，旧会话不能冒用新派发。审批、停止后的恢复和归档由用户决定。可在审批时授权负责人动态调整已批准 Agent 上的只读任务。
- 其他 Agent 也可以用文本协议。单独一行写 `[TEAM_TO:2] 请核对接口` 给 T2 留言，每个发送会话最多 30 条。使用原始任务编号，最后的汇总编号会随计划扩展自动映射。并行任务可在末行写 `[TEAM_WAIT]` 等待回复。不要等待依赖自己的下游。留言不会打断当前回合。
- 团队共享项目目录。调度器对同一项目的团队写入任务串行派发，手动操作和外部进程不受该锁限制。项目会话规划、成员执行和负责人汇总默认沿用主机的 Provider 权限设置。成员或角色可显式指定手动审批。“只读”通过任务指令要求 Agent 不修改文件，不会收紧沙箱权限。备用路由只针对尚未开始执行的路由失败。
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

## 界面布局

打开「设置 → 界面布局」，从开发者、项目管理、缺陷排查、极简聊天四种预设开始，也可以自己拖动导航、任务右键菜单和输入工具栏的条目，调整卡片、消息样式、字号、间距和面板位置。进入项目后可选择「仅当前项目」。支持导入和导出布局 JSON。保存后在当前客户端生效。开发者可以通过[客户端插槽](CORDIS.md#客户端插槽)注册组件。

## Cordis 与热更新

daemon 通过 Cordis 组织业务 RPC。修改数据目录的 `settings.json`、自定义 Provider 或 Cordis 插件入口后，daemon 自动加载新版，保留连接和正在执行的回合。开发内置 RPC 时可运行 `npm run dev:daemon -- --home ./.dev-board --port 0`。查看[插件示例、热更新范围与故障排查](CORDIS.md)。

桌面、Web 和 Android 客户端分别创建 Cordis 上下文。看板、项目、会话、团队、设置等由[客户端插件](packages/app/src/client/features.tsx)注册。桌面端支持[本地双端插件](PANEL_PLUGINS.md)，可在「设置 → 插件管理」添加仓库中的 [TAPD 缺陷](plugins/tapd) 目录。已有同名插件请在原目录升级，保留原有设置。修改面板入口后，当前页面自动加载新版本。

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

### 外部应用接入（tktools 等）

先启动本机 AgentBoard2。Windows 安装目录下的 `agentboard2.cmd` 使用应用自带的运行时，无需安装 Node.js。请指定脚本的完整路径，避免命中同目录下的桌面程序。开发时可换成 `node packages/cli/dist/index.js`，macOS 主机包可用 `agentboard2-daemon cli`。默认连接本机主空间，测试时可在 `integration` 前传 `--home <目录>`。

在「设置 → 执行配置」管理本机所有项目共用的配置。每项包括稳定的 Category、显示名称、可选说明和内部执行参数。Category 区分大小写，以英文字母或数字开头，允许点、下划线和连字符，最多 64 个字符。首项为默认，可在列表中更改。删除默认项后使用下一项。没有配置时返回内置的 `default`，优先使用主机默认且可对话的执行器。配置变更只影响新任务。

在安装目录运行以下命令即可接入。先用前两条命令填充项目和执行能力下拉框，再传项目的 `id` 和配置的 `category`。省略 `--category` 使用当前默认值，显式传入不存在的标识会报错。

```powershell
.\agentboard2.cmd integration projects
.\agentboard2.cmd integration execute-configs
.\agentboard2.cmd integration task create --project <项目ID> --category deep --title "Trace 对比" --description "对比 D:/trace/a.trace 和 D:/trace/b.trace 的渲染耗时"
.\agentboard2.cmd integration task status <任务ID>
```

项目列表仅包含 `id`、`name`、`path`，配置列表仅包含 `category`、`name`、可选的 `description` 和 `isDefault`。请勿在公开名称和说明中填写私密信息。集成命令隐藏内部执行参数，原有管理命令仍可用。

程序调用建议用固定命令 `integration task create --stdin`，通过标准输入写入一个 UTF-8 JSON 对象并关闭输入流。不要把用户输入或文件路径拼入 shell 命令。命令行参数和 JSON 两种输入方式互斥。必填字段为 `projectId` 和 `description`，可选字段为 `category`、`title` 和 `todo`。本机执行器需要能读取描述中提到的文件。

```json
{"projectId":"proj_001","category":"deep","title":"Trace 对比","description":"比较 D:/trace/a.trace 和 D:/trace/b.trace\n检查渲染线程","todo":false}
```

默认创建后立即启动。传 `--todo` 或 `"todo":true` 只创建待办。成功时退出码为 0，标准输出为 JSON。创建和查询任务返回相同字段。

```json
{"taskId":"task_123","projectId":"proj_001","category":"deep","status":"running"}
```

状态包括 `todo`（待办）、`running`（执行中）、`permission`（等待授权）、`waiting`（等待继续）、`review`（待审核）、`done`（完成）、`failed`（执行失败）。任务 ID 用于后续查询，报告、错误详情和人工交互留在 AgentBoard2。

命令失败时退出码非 0，标准错误输出形如 `{"error":{"code":"UNKNOWN_CATEGORY","message":"执行配置不存在，请刷新配置列表。"}}`。可按 `code` 处理 `INVALID_INPUT`、`DAEMON_UNAVAILABLE`、`PROJECT_NOT_FOUND`、`UNKNOWN_CATEGORY`、`CONFIG_UNAVAILABLE`、`NO_EXECUTOR`、`TASK_NOT_FOUND` 或 `REQUEST_FAILED`。创建请求中断时先在看板核对任务，避免重复提交。

从左侧选择项目进入会话页签。独立对话保存在项目的会话历史中。在「会话历史 → 导入 CLI 会话」选取当前工作区的原生对话，客户端会打开已有记录并沿用该会话继续。由内置终端发起的对话可以在终端退出后选取原生会话并切回原页签。全局看板跟踪四个任务阶段，启动任务后可以从卡片回到该任务的会话。在 Windows 按 `Ctrl+Shift+I` 唤回应用并快速创建待办，当前项目会自动选中。未关联项目的待办默认在主机数据目录下的 `task-workspace` 执行。启动前可以编辑项目、工作区和执行设置。

在桌面端选中 Agent 回复中的文字，点击浮窗或右键菜单里的「侧边聊天中提问」。相邻窗格会打开独立会话，并把选区填入输入框，补充问题后再发送。主聊天的草稿和附件会保留。Codex 可以继承到所选回复为止的历史，其他支持分叉的 Agent 在空闲时复制完整会话。无法分叉时，侧边聊天仅引用选区。悬停在提问按钮上可查看将带入的上下文。

在桌面端已完成的文字回复下方，点击「导出问答」并选择 PDF、PNG 长图或 HTML。文件会保存到系统下载目录并自动复制，可直接粘贴到聊天窗口。导出只取本轮文字提问、明确标注的关键分析和最终回复，跳过工具调用、执行日志和附件。分享前请检查正文中是否包含敏感信息。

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

「自动选择」和「交互式 UI」模式要求模型优先用 `show_ui` 展示支持的图表。流程图、架构图、模块依赖和数据流都用 `FlowChart`，避免用字符拼图。只有工具不可用或原生组件无法表达所需图表时才回退到 Mermaid。「普通回复」保持原有行为。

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

架构图中每个模块只建一个节点，共用的入口和出口在多条连线中复用同一个 ID。以[双路渲染示例](tests/fixtures/render-architecture.json)为例，打开历史卡片，点选 `Binary Command Buffer` 后选择「追踪上下游」，即可从 Web Game 一直看到 GPU。共享的 UE RHI 会高亮，另一条 WebGL 分支会淡化。选择「只看相邻」可切回直接连接，选择「清除选择」可恢复全图。

状态图 `StateDiagram` 展示状态及事件触发的转换。方向可选 `TB`（默认）或 `LR`。`states` 包含 1–40 个状态，每个状态需要唯一的 `id` 和最多 64 个字符的 `label`。可选的 `initialState` 和 `currentState` 引用状态 ID。`transitions` 最多 80 条，事件标签最多 32 个字符。支持自循环和多条转换，终态不能有出边。放大后点选状态可高亮关联转换。点选不会改变当前状态，可用 `update_ui` 提交新快照更新它。

```json
{
  "surfaceId": "task", "title": "任务进度",
  "components": [{
    "component": "StateDiagram", "label": "任务生命周期",
    "initialState": "idle", "currentState": "run",
    "states": [
      {"id": "idle", "label": "等待"},
      {"id": "run", "label": "运行"},
      {"id": "done", "label": "完成", "final": true}
    ],
    "transitions": [
      {"from": "idle", "to": "run", "label": "启动"},
      {"from": "run", "to": "run", "label": "重试"},
      {"from": "run", "to": "done", "label": "成功"}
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

在 Android 的「多设备互联」填写可信的账号服务地址，登录与工程机相同的账号，选择已绑定的主机。

### 连接诊断

复现问题后进入「设置 → 调试与诊断」，选择对应主机，点击「检测连接」。手机到 Relay 的 HTTP 探测、主机到 Relay 的最近一次 WebSocket 心跳和完整 RPC 往返是独立样本，不能直接相减计算 Relay 内部排队时间。主机处理耗时从收到完整请求算到准备响应。

手机保留最近 24 小时内最多 1,500 条事件。可查看连接、重连、请求耗时、超时和 JS 异常。Android 11 及以上在下次启动时还会尝试读取系统提供的崩溃、无响应和低内存退出记录。只记录预设字段，不收集请求参数、响应正文、原始异常文本、文件路径和凭据。

报告只在点击「发送到主机」后通过现有连接发出，包含所选主机的事件和应用级记录。主机离线或尚未升级时可「复制报告」。新版 Daemon 会把报告保存到数据目录下的 `diagnostics/android-*.json`（默认 `~/.agentboard2/diagnostics/`），保留最近 10 份。手机上的「清空」会删除本机所有主机的诊断记录，不影响已经发送的文件。

排查超时时，查看对应事件的 `host` 字段。Daemon 按随机请求标识关联本次进程最近 4,096 个请求中 24 小时内的记录。有 `host.outcome` 说明主机在报告生成前已准备回复，只有接收时间而无结果说明当时还在处理。缺少 `host` 也可能是主机重启或记录过期，不能单凭这一点判断丢包。

## macOS daemon

Mac 可以只安装主机服务，无需桌面端、源码或系统 Node.js。安装器按架构选择 Apple Silicon 或 Intel 包，校验 SHA-256 后注册当前用户的 LaunchAgent。用登录桌面的普通用户运行，勿用 sudo。

```sh
(set -e
  script=$(mktemp)
  trap 'rm -f "$script"' EXIT
  curl -fsSL https://github.com/xclouder/agent-board2/releases/latest/download/install-agentboard2-daemon.sh -o "$script"
  /bin/sh "$script" --name "Mac"
)
```

服务安装后立即启动，之后随用户登录启动。需要使用的 Provider CLI 仍需在 Mac 上安装和登录，服务会保留安装时的 PATH。

```sh
export PATH="$HOME/.local/bin:$PATH"
agentboard2-daemon status
agentboard2-daemon host register --server https://ab.example.com --email me@example.com --name Mac
agentboard2-daemon host status
agentboard2-daemon cli provider detect
agentboard2-daemon logs -f
agentboard2-daemon restart           # 也支持 stop 和 start
agentboard2-daemon update            # 更新到最新正式版，会重启服务
```

请在已登录客户端确认授权码和指纹。服务使用 `~/.agentboard2` 保存身份、项目和任务，日志位于 `~/.agentboard2/daemon.log`。升级前请先等待运行中的任务完成。不要与其他 daemon 共用正在使用的数据目录。

离线安装时，将同一版本的安装脚本和对应架构的压缩包放在一起，在该目录运行以下命令（替换文件名中的架构和版本号）。安装包未经 Apple 公证。

```sh
/bin/sh install-agentboard2-daemon.sh --archive "AgentBoard2-daemon-macos-arm64-<版本号>.tgz"
```

开发者在仓库根目录执行 `npm run package:daemon:mac` 即可生成两种架构的压缩包与安装脚本，输出位于 `artifacts/`。

## 连接远程机器

[账号服务](ACCOUNTS.md)内置 [Web 管理后台](ACCOUNTS.md#web-管理后台)，可在 `/admin` 初始化管理员、创建账号和管理组织。账号服务负责认证与主机发现，Relay 只转发连接。仅主机所属账号能连接。原本地目录默认为 `~/.agentboard2`，可通过 `AGENTBOARD2_HOME` 修改。桌面端的项目、任务和 Agent 会话始终保存在同一份本机看板。切换账号只更换个人与组织能力库，远程访问归属需要在「设置 → 账号与设备 → 我的主机」中单独确认转移。

## 配置 Provider

先在 daemon 主机安装相应 CLI。客户端的「设置 → Provider」按机器检测 CLI 和聊天协议，支持启停、默认 Provider、启动参数、环境变量与登录管理。默认启用 Codex、Antigravity、Cursor 和 CodeBuddy。目录也包含 Claude Code、OpenCode、Copilot CLI、Gemini CLI 等，可以按需启用。Codex 和 Claude Code 支持独立登录目录，Cursor 使用主机登录，Windows 可保存和切换 `agy` 的共享登录。每个 Provider 的功能取决于其 CLI 版本及协议支持。

Pi 的 Chat 通过 [pi-acp](https://github.com/svkozak/pi-acp#readme) 连接 Pi RPC，终端直接运行 `pi`。在 daemon 主机运行 `npm install -g @earendil-works/pi-coding-agent pi-acp`，打开 `pi` 并用 `/login` 配置模型账号，然后在「设置 → Provider」启用 Pi 并重新检测。Pi 终端和 Chat 共用主机上的 Pi 会话。Pi 默认直接执行内置工具，Chat 会显示 Pi 发出的审批请求。

Antigravity 的 Chat 可单独选择 Google 个人账号、Gemini Enterprise、Gemini API Key 或 Google Agent Platform。Google 浏览器登录通过 `agy` 运行，登录链接和验证状态由发起客户端处理。API Key 加密保存在 daemon 主机，Agent Platform 使用主机的应用默认凭据。内置终端继续使用 `agy` 自身的账号设置。

```sh
npm run cli -- provider set codex /path/to/provider.json
npm run cli -- provider detect
```

自定义 Provider 模块通过 `settings.json` 的 `plugins` 数组加载。路径可相对于 daemon 数据目录。模块默认导出 `ProviderPlugin`，接口定义见 [Provider SDK](packages/providers/src/index.ts)。首次送审和退回后的再次送审都需要当轮的显式提交信号，Provider 需要返回最终助手文本才能识别该信号。

## Token 看板

在侧边栏打开「Token 看板」。上方显示已启用 Agent 的当前账号额度、用量百分比和重置时间，达到 80% 后高亮提示。打开看板时查询，停留期间每 5 分钟刷新一次，也可手动刷新。套餐额度覆盖账号的全部使用场景。

- Codex 通过 app-server 获取限额。Antigravity 通过 agy 1.1.11 及以上版本的个人 Google 登录查询。
- Claude Code 使用主机上的 OAuth 登录，也支持在同一组 Provider 环境变量中用官方 `ANTHROPIC_BASE_URL` 和 `ANTHROPIC_AUTH_TOKEN` 或 `ANTHROPIC_API_KEY` 配置的 GLM、MiniMax Coding Plan。Cursor 使用 CLI 文件登录。凭据仅由主机向对应服务的固定地址查询额度，客户端只接收结果。系统钥匙串登录、自定义 API 和其他未支持的 Provider 可能没有额度数据。
- 下方统计当前主机列表中保留的任务和会话，包含已归档会话。可按日期、Agent 筛选，或搜索任务、项目、主机。任务卡显示累计值，会话菜单可查看输入、输出和缓存读取明细。
- 只统计 Agent 上报的 Token。按执行主机本地日期保留最近 30 天的分日统计，更早的数据归入累计值。Codex 旧任务会尝试从已验证的会话日志补回累计值，未上报的记录显示为「未上报」。未接入统计的终端活动、快速问答及已删除的任务不单独计入看板。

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

桌面端可运行 `node tests/account-desktop.mjs` 和 `node tests/teams-desktop.mjs`，分别验证账号与组织、跨主机团队配置与会话。设置 `AGENTBOARD2_TEST_RELAY` 为测试 Relay 的 WSS 地址后，`npm test` 会追加远程账号连接测试。Android 真机使用 `npm run test:android`，需要双方可访问同一 WSS 地址、ADB 反向端口转发和独立的未登录测试配置。通过 `AGENTBOARD2_TEST_ANDROID_SERIAL` 指定设备。专用模拟器可设置 `AGENTBOARD2_TEST_RESET_ANDROID=1` 清空测试应用的存储后重跑。

[一期规格](spec.md) · [第三方代码归属](THIRD_PARTY.md)
