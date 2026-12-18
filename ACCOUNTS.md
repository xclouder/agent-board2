# 自建账号服务与主机绑定

原来的本地模式、单机配对和 Relay 设备组可以继续使用。登录账号不会上传已有数据或开放本机。用户在「账号与主机」首先输入自己信任的 **账号服务器地址**。检测成功后，页面展示实际 Relay 地址，再进入注册或登录。手机只作为客户端。

## 部署

单节点账号进程使用 Node.js 和独立的 SQLite 数据库，现有 Elixir Relay 继续负责 WebSocket 转发。两者可以共用一个 HTTPS 入口，也可分域部署。账号服务不需要 Host 的数据目录。请勿把账号数据库放到 Host 数据目录或代码仓库。

1. 按 [Relay 指南](relay/README.md) 启动 Relay，在反向代理开放 WebSocket。
2. 在开发机使用项目支持的 Node 版本运行 `npm ci`、`npm run bundle:accounts`。将生成的 `dist/account-server.mjs` 复制到服务器。也可在源码目录执行 `npm run build:core` 和 `npm run accounts`。
3. 用专用的低权限系统账号启动。示例使用 Node 24.3 或更新的 24.x，数据库路径需可写，目录仅允许该账号访问。

```sh
export AB2_ACCOUNT_DB=/var/lib/agentboard2/accounts.db
export AB2_RELAY_URL=wss://ab.example.com
export AB2_REGISTRATION=invite
# 首次启动，从密钥管理器注入 AB2_BOOTSTRAP，至少 24 个随机字符。
node account-server.mjs
```

默认监听 127.0.0.1:4080，使用 `AB2_ACCOUNT_BIND` 和 `AB2_ACCOUNT_PORT` 覆盖。首次注册需要初始化凭证，成功后该账号成为管理员，后续重启可移除该环境变量。注册策略为 `invite`（默认）、`open` 或 `closed`（停止新注册）。邀请注册时管理员在「登录设备」生成一次性邀请码。邮箱用作登录名，不验证邮箱归属，请线下核对授权对象。建议私有部署保留邀请注册。

同域部署的 Caddy 示例，假设 Relay 在本机 4000 端口。若已有设备组，请保留其代理规则。

```caddyfile
ab.example.com {
    reverse_proxy /api/v1/* 127.0.0.1:4080
    reverse_proxy /ws 127.0.0.1:4000
    reverse_proxy /groups/v1 127.0.0.1:4000
}
```

分域部署时，将 `AB2_RELAY_URL` 指向 Relay 公网 WSS 地址，账号域名只需代理 `/api/v1/*`。客户端只填 `https://ab.example.com`，不附加 API 路径。明文 HTTP 和 WS 只允许回环调试。代理应保留 Authorization 和 OPTIONS，不记录凭证、请求体或响应体。账号接口最大请求体 2 MiB。对公网入口配置额外的限流和访问控制。用以下命令检查服务发现，输出中应包含 service、relay、registration。

```sh
curl -H 'Content-Type: application/json' -d '{}' https://ab.example.com/api/v1/info
```

## 首次使用

- 在侧栏选择「账号与主机」，输入服务器地址，点击「检测并继续」。核实域名及 Relay 后再输入密码。新账号请离线保存恢复密钥。重新登录需要密码及恢复密钥，或密码及已登录设备生成的 10 分钟一次性验证码。会话有效期 30 天。桌面端使用系统安全存储保护会话，安全存储不可用时仅本次有效。
- 在工程机上选择「设置主机」，填写名称，确认归属。确认注册会先备份，再建立独立的账号连接。桌面安装版在支持的系统上可以选择登录系统时启动。已有配对、CLI 登录、工作目录和运行任务保持原样。
- 其他电脑登录相同账号，选择「仅作为客户端」。主机上线后侧栏会自动出现，一般需要等待一次心跳与目录刷新。客户端退出账号后已绑定的 Daemon 仍可独立工作。
- 在「我的主机」管理授权。主机所有者可以管理团队、查看工程、文件和会话并执行任务。指定成员同样具备远程操作工程和运行命令的能力，团队接口另遵循本机 Relay 权限。请只授权可信账号。授权码、设备会话和主机凭证各自独立。新连接需要单次票据，效期 60 秒。已建立连接定期复核权限，正常情况下约 10 秒内断开已撤销的连接。停用和解绑只影响账号方式，原配对和设备组请分别管理。
- 「账号配置」可预览并合并本机角色和常驻团队。上传需手动确认。同 ID 更新，其他配置保留。同名冲突和过期版本会被拒绝。开启自动接收的主机定期拉取，已手动编辑的本地副本不会被覆盖。暂停同步、退出或解绑均保留本地副本。账号服务能读取上传的提示词、验证命令和能力引用。发布前检查敏感文本。工具安装、MCP 凭据、工程映射和任务历史仍在工程机。账号服务不在线时，本地任务仍可继续。

## 无图形界面的工程机

先启动同版本的本地 daemon。以下命令使用已构建 CLI。自定义数据目录时，在 `host` 前添加 `--home <目录>`。

```sh
node packages/cli/dist/index.js host register --server https://ab.example.com --email me@example.com --name build-mac
node packages/cli/dist/index.js host status
node packages/cli/dist/index.js host unlink --confirm
```

注册命令可加 `--sync` 接收账号配置。终端显示授权码和指纹，在已登录客户端的「我的主机 → 绑定无界面主机」输入授权码，核对指纹再确认。授权码 10 分钟有效。若注册被中断，先检查 status，再视需要取消待处理的绑定。

## 备份与回滚

绑定前自动在 Host 数据目录的同级目录创建独立备份。也可在「账号配置」手动备份或使用以下命令。恢复命令只写入**尚不存在**的新目录，不允许覆盖现用目录。

```sh
node packages/cli/dist/index.js host backup
node packages/cli/dist/index.js host restore <备份目录> <新目录>
```

- 备份包含 SQLite 一致性快照、主机身份、设置、数据目录内的任务文件和能力缓存，附 SHA-256 校验清单。排除运行时锁、连接文件、日志、诊断和账号绑定凭证。外部工程目录、Provider 自己的数据、客户端本地存储和服务器数据库需分别备份。若有外部文件写入，建议空闲时再备份一次。
- **备份包含主机私钥、配对凭证和会话内容**。限制目录权限，妥善加密保存。仅从可信备份恢复。备份校验用于发现损坏。账号数据库应另行使用 SQLite 在线备份或停服后备份。
- 回滚前再备份最新数据，核对旧快照中缺少的新增任务。退出客户端，停止原 daemon 后，将 `AGENTBOARD2_HOME` 指向已验证的新目录，再启动匹配版本。不要同时运行两份相同身份的 Host。保留原目录以便切回。账号连接如需恢复，请撤销旧绑定后重新注册。若只想关闭账号功能，直接退出或解绑即可，无需回滚数据库。
