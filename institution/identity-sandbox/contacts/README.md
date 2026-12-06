# B3.3B / B3.4 本机开发与验收

此服务只使用合成账号、本机回环地址和 Docker PostgreSQL。不是生产账号服务，不产生付费。复用已有身份登记表和 Relay 文件队列；联系人关系仍属于各自主体包的 `collaboration/peers.json`。

在当前源码工作树执行 `npm run build` 后：

- `npm run contacts:verify`：真实 PostgreSQL、HTTP、标准 OIDC 和两个正式模式 Electron 客户端的端到端验收。使用隔离 userData，结束时关闭应用和服务，停止数据库容器；保留本次开发卷以便检查恢复。
- `npm run messages:verify`：1 对 1 消息的真实双端验收，包含离线/重启补收、回执、幂等、旧连接隔离、未读和正式窗口。独立使用 `b34-gate-*` 目录与 43241–43244 回环端口；可追加 `-- --core-only` 跳过界面门。开发证据输出至 `build/evidence/product-foundation-b3-4/`。
- `node institution/identity-sandbox/contacts/run-verify.cjs --core-only`：只执行身份绑定、请求、回执、重启与失效验证。
- `npm run contacts:dev`：启动固定本机开发实例。Ctrl+C 停止服务，保留数据库卷、Relay 队列和签名密钥。再次运行同一命令恢复同一实例。

默认开发配置位于已忽略的 `build/local-services/b3-3b/`。数据库 43231、OIDC 43232、Relay 43233、登录回调 43234，均绑定 `127.0.0.1`。`desktop-env.json` 只有桌面端所需的公开配置；`private-config.json` 含开发数据库凭据和私钥，不得提交、发布或复制到桌面安装包。验收脚本使用独立 `b33b-gate-*` 目录及命名卷，不连接生产数据库。

启动隔离桌面端可从同一 PowerShell 会话载入公开配置：

```powershell
$contactDev = Get-Content -Raw -LiteralPath '.\build\local-services\b3-3b\desktop-env.json' | ConvertFrom-Json
$contactDev.PSObject.Properties | ForEach-Object { [Environment]::SetEnvironmentVariable($_.Name, [string]$_.Value, 'Process') }
$env:DIGITALME_V2_USER_DATA = Join-Path (Get-Location) 'build\local-services\b3-3b\desktop-alice'
npm run dev
```

本机 OIDC 的 `devInteractions` 是既有标准库的合成登录夹具，只允许脚本列出的 `synthetic-*` 账号。它不代表已实现生产注册、密码保管或持久 CIAM 会话。身份登记数据库、通信端点绑定、签名公钥和 Relay 待收请求在服务重启后保持；OIDC 临时会话需重新登录。

普通界面不出现数据库地址、公钥或 JSON 交换。登录后登记当前 Subject 的通信端点；输入完整号码，核对昵称与号码，再发送。接收方明确接受后自动返回加密回执。在线配置下，应用可见时每 15 秒同步；消息框打开时每 5 秒同步，也可点刷新。本轮没有系统推送或关闭应用后的后台接收，重新打开后补收。

关键约束：签名目录回执有效 120 秒；请求保存 7 天；查询和收取都需端点持钥证明与防重放 nonce；每端点每路由每分钟至多 60 次，单个待收队列上限 200。冻结、改号、恢复或重新绑定后旧端点授权立即失效。重新登录可以登记当前绑定；同一绑定版本不得直接替换端点密钥。批量发现、跨服务联系人、自动密钥迁移和生产运营不在此批范围内。

证据输出：`build/evidence/product-foundation-b3-3b/result.json` 和正式窗口截图。开发验收不等于 Owner 界面验收或新版安装包发布。

## 1 对 1 消息边界

在线请求被双方接受后才显示「发消息」。仅支持纯文本，单条最多 2000 个 UTF-16 单位、8000 UTF-8 字节；附件和群聊另排。待收邮件保留 7 天，继承队列上限与请求频率限制。已发送表示服务接收，已送达表示对端持久化并签名回执，不表示已读；停止重试不能保证撤回已经被服务接收的内容。

唯一消息事实仍是原 `ui/conversations/index.json` 与会话 `.ndjson` 中的 `peer_*` 行，重试沿用原 Outbox。私信不会作为 AI role 输入或自动形成 Digital Self 事实。双方已有消息保存在各自主体包中；删除联系人后本地历史可读，旧连接未收消息不会在重新添加后进入。消息批量导出和本地删除入口不在本批。

复用既有 X25519/HKDF/AES-GCM 加密及 Ed25519 签名，Relay 只处理密文和路由元数据。本地主体包沿用既有文件保护方式，未新增静态文件加密。此阶段没有双棘轮、前向保密或跨设备自动密钥迁移承诺，也未替代独立安全审查。生产目录/实名条件、CIAM、审计、保留政策和运营门仍按 B3.2 评审执行。
