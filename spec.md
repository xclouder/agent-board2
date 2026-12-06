# AgentBoard2 第一期规格

AgentBoard2 在一处管理多台机器上的编码 Agent。用户可以按机器和项目浏览对话，也可以在全局看板创建、执行和审核任务。

## 技术架构

- 使用 npm workspaces 和 TypeScript。daemon 运行在 Node.js 上。桌面端使用 Expo、React Native Web 和 Electron。CLI 使用 Commander。桌面端和 CLI 使用同一个 WebSocket 客户端。
- daemon 是项目、Provider 配置、任务和会话的权威来源，负责启动本机 Agent CLI，把任务和会话保存在本机 SQLite 中，并向客户端推送更新。关闭客户端后 daemon 继续运行。
- 连接支持本机直连和自托管 relay。根目录 `relay/` 是可单独构建及部署的 Elixir 服务，直接复用官方 Paseo Relay，沿用其 WebSocket 路由、控制和数据连接协议。客户端和 daemon 复用与之兼容的加密传输。部署和产品配置使用 AgentBoard2 命名，保留上游许可证、版权声明及协议常量。
- 每个 daemon 持久化其机器标识。项目归属单台机器。即使两台机器检出了同一个 Git 仓库，也各自注册为独立项目。桌面端将连接的机器和项目显示在左栏，使用机器标识和资源 ID 定位任务。

## Provider 和会话

- 首发随产品提供 Codex、Antigravity、Cursor、CodeBuddy。Codex 使用 `codex app-server`，其余使用各自的 ACP 启动命令。使用 daemon 主机上的 CLI 安装及登录状态。
- 每台机器可以设置 Provider 是否启用、可执行命令、参数和环境变量。插件在 daemon 上注册适配器，可由可信的本机配置加载额外的 JavaScript 模块。
- Provider 适配器统一创建或恢复会话、执行一轮输入、返回文本和错误。任务绑定 Provider 和可恢复的原生会话 ID。审核退回和用户追问沿用原对话。
- 任务的默认工作目录是项目目录。可以为任务指定属于该 Git 仓库的已有 worktree。工作目录在 daemon 主机上校验。

## 任务和看板

| 阶段 | 进入条件 | 下一步 |
| --- | --- | --- |
| 待办 | 用户在选定项目下创建 Task | 用户选择 Provider 后启动 |
| 执行中 | 用户启动、重试或提交反馈 | Agent 明确提交成果后送审 |
| 待审核 | 当前执行轮明确提交了可审核成果 | 用户验收或填写反馈继续处理 |
| 已完成 | 用户验收 | 保留成果和会话 |

- 待办任务可以先创建，之后再启动。普通 Agent 回复、工具调用、等待用户输入和轮次结束都维持执行中状态。出错或 daemon 重启后，保留已记录的历史并允许在原会话重试。
- 送审由当前执行轮的显式提交信号触发。daemon 校验信号并持久化成果。每个任务同时最多运行一轮。只有客户端的主动验收操作能进入已完成状态。
- 全局看板有待办、执行中、待审核、已完成四列，支持按左栏的机器或项目查看。待办卡片打开任务详情，已启动的卡片打开对应会话。断线时客户端保留该机器最近收到的快照并显示连接状态，恢复连接后重新同步。

## 验收

- 两台 daemon 可分别注册同一仓库，桌面端显示两份独立项目并汇总任务。
- 任务可以创建、延后启动、对话、明确送审、退回原会话继续执行和验收。普通回复单独验证。
- CLI 可单独启动 daemon，通过同一接口管理任务和项目并获取对话。
- 官方 relay 的协议测试及 AgentBoard2 的端到端连接测试通过。跨 relay 的会话须使用端到端加密。
- 验证 Provider 适配协议、持久化及重连、桌面端交互、类型检查和构建。

## Android 客户端

- 复用 Expo 应用与加密 Relay 客户端。窄屏使用项目菜单和四阶段切换栏，保留创建、发送指令、回复和验收能力。Android 的配对信息存入系统安全存储。
- 发布可侧载的 APK。验收时安装该 APK，从 Android 通过实际 Relay 配对 Windows PC 的 daemon，向 PC 上的 Agent 发任务，检查生成的文件，再从 Android 验收并验证重新打开后能恢复连接。

## 项目聊天、设置与更新

- 选中项目后打开其聊天工作区。会话可以独立于任务创建，已执行的任务仍能从全局看板定位到关联会话。多页签、历史恢复、输入和协议事件将按 AgentBoard 的对应行为验证。
- Windows 桌面进程注册 `Ctrl+Shift+I`，收到快捷键时恢复窗口并打开新建任务，优先保留当前项目。
- Settings 包含机器范围内的 Provider 检测、开关、启动配置和账号操作。daemon 在执行主机探测 Provider 并保存账号。Android 使用相同的项目会话和 Provider 服务。
- Windows 和 Android 发布版本为 `0.0.1`。Windows 使用 GitHub Release 的安装器、更新清单和 blockmap，Android 检查 `android-v` 标签的 APK Release，发现新版时打开下载页。
