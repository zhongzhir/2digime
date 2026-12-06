# B4.2B — PayPal Sandbox 配置与连通验收

后续 B4.3A/B 的正式沙箱购买、退款及交易级对账已另行验收；以下是 B4.2B 当时的历史记录，最新状态见 [购买记录](B4.3A-STATUS.md) 和 [退款与对账记录](B4.3B-STATUS.md)。

2026-12-05：**工程验收通过，范围为专用沙箱配置、认证、只读查单、权限声明和通知可达。** 未发生真实付款，也未执行沙箱购买、退款或交付。下一项是 B4.3A 正式桌面购买链；生产主体与地区未定。

## 实际验收

| 门 | 证据与结论 |
|---|---|
| 资源隔离 | 新建 `tujimi-b42b` Sandbox Merchant REST 应用及独立虚拟 Business / Personal 账号；应用只绑定新商家。未复用默认或其它项目资源 |
| 凭据一致 | 控制台绑定关系已核对；Client ID 与密钥通过官方 Sandbox OAuth 认证。实际账号标识只存本机忽略目录 |
| 加密保存 | 复用 `FileSecretStore` 和 Electron `safeStorage`；一次性本机表单导入，独立进程重开后认证成功，无明文回退 |
| API 连接 | 官方 SDK `2.5.0` 认证成功；随机未创建订单的 GET 查询返回认证后的 `404 RESOURCE_NOT_FOUND`，不是付款成功 |
| 网页付款及退款能力 | 控制台支持 PayPal Checkout；实际 OAuth 返回 `payment/authcapture`、payments API 和 Webhook 权限声明。没有执行订单创建、扣款、退款；实际可用性仍须 B4.3 交易验收 |
| 回调可达 | 官方 Webhook Simulator 于北京时间 18:26:17 排队发送；独立本机服务于 18:26:21 收到 `PAYMENT.CAPTURE.COMPLETED` 模拟通知并应答 200 |
| 身份边界 | 虚拟商家编号仅是沙箱标识；金融 KYC、实名状态始终未验证；没有写入 Digital Self / Identity |
| 生产保护 | 固定沙箱源站；拒绝 Live、其它主机、重定向、下单和退款接口。`paymentReady` 始终为 false |

通知是官方模拟器的样例，**不属于本应用的真实订单，未进行签名验真**。只记录通知类型、接收时间、原始字节摘要及签名头是否存在，不存买方资料、凭据或交易内容，不获取通知中的证书/业务链接，不生成付款回执。服务只用于可达性检查，绝不能用作生产 Webhook 处理器。[PayPal 官方模拟通知说明](https://developer.paypal.com/api/rest/webhooks/rest/)

临时公网入口使用免费 Cloudflare Quick Tunnel，仅转发隔离回调端口，不转发凭据导入页或桌面应用。结束后关闭入口与监听器；没有给应用留下指向临时域名的 Webhook 订阅。后续 B4.3 必须注册当次应用 Webhook、验真并核对商家/订单/金额/币种，同时用可信查单兜底。

## 接入边界

这不是新的支付平台、订单库或桌面功能。官方 PayPal SDK 负责认证和查单；本目录只补缺失的沙箱地址约束、凭据保护和测试证据。买方桌面没有本目录依赖、商家密钥或退款能力，B4.2A 仍只接受 synthetic / CNY，未直接开放 PayPal / USD。

`sandbox.cjs` 使用固定版本 Axios 官方 adapter hook 限制最终请求，只放行令牌和本次随机订单 GET，禁用跳转及隐式代理，限制超时和报文大小。SDK 原始异常、令牌、Authorization 均不进入输出。HTTP 认证响应与支付宝 RSA 签名不同，不称为 PayPal 对交易的直接签名证明。

`vault.cjs --import` 只在 127.0.0.1 绑定一次性表单；严格 Host/Origin、随机入口、同源 CSP、无跨域接口、无日志正文。先核对本机 `observed-console-config.json`，保存到既有系统加密 SecretStore；保留已有不同密钥，导入后自动关闭。`--check` / `--probe` 均在独立 Electron userData 中读取，不启动正式桌面。

## 复现

从本目录运行：

```powershell
npm ci --ignore-scripts --no-audit --no-fund --cache ../../../build/evidence/product-foundation-b4-2b/npm-cache
npm test
node vault.cjs --check
node vault.cjs --probe
```

B4.3A 的商家报价签名仍只在隔离沙箱进程内使用。根目录先运行 `npm run build`，再在本目录运行 `node vault.cjs --init-quote-key`；首次生成 P-256 私钥并放入同一 OS 加密 SecretStore，之后只复用，不自动轮换。`build/local-services/payment-sandbox/paypal/merchant-trust.json` 只含买方可固定的公钥和沙箱商家/应用标识。`node vault.cjs --quote-server` 临时启动 127.0.0.1 报价服务，最多 20 次、10 分钟自动关闭；它不读取 PayPal 付款 API，也不创建订单。临时连接地址只在运行时写入忽略目录；终端强制中断后若残留元数据，桌面会拒绝已退出的监听进程。开发模式显式设置 `DIGITALME_PAYPAL_SANDBOX_QUOTE=1` 时，现行 Talk 可调用只报价能力并显示验签卡片。逐笔确认与订单派发尚未完成，不能把报价服务当作可购买入口。

Windows 系统加密需要正常用户环境；受限环境不可用时停止，不将 secret 放进环境变量、命令行或聊天。已有本机配置和凭据无需再次导入。机器迁移不保证 OS 密文可解，应通过授权后的官方凭据重新配置。

`node callback.cjs` 启动一次性的回调可达性探针，20 分钟自动关闭。它只承认指定路由的有界 JSON POST，所有接收内容均保持 `signatureVerified:false`、`financialFactAccepted:false`；不可把返回 200 理解成验签或交易成功。

8 项机械测试覆盖错误配置/密钥、生产地址、其它域、付款/退款请求、重定向、官方 SDK 认证与负向查单、秘密不回显，以及模拟回调不产生金融事实。固定依赖的 npm audit 当前为 0 个已知漏洞，不代表完整安全审计。

本机证据：`build/evidence/product-foundation-b4-2b/paypal-api-probe.json`、`paypal-callback-1.json`、`paypal-closeout.json`、`paypal-tests.tap`；配置与加密存储：`build/local-services/payment-sandbox/paypal/`。均已 gitignore。

官方来源：[Server SDK](https://github.com/paypal/PayPal-TypeScript-Server-SDK)、[Sandbox accounts](https://developer.paypal.com/sandbox-testing/accounts)、[Webhook integration](https://developer.paypal.com/api/rest/webhooks/rest/)、[Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)。
