# B4.2B — 支付宝沙箱预检

2026-12-05：本页保留支付宝路线的历史预检；本机准备通过，但既有自定义公钥缺少配套私钥且原用途未明，按 Owner 要求保持原样。支付宝未接通。**当前 B4.2B 已采用专用 PayPal Sandbox 并完成配置与连通工程验收，见 [PayPal 说明](paypal/README.md)。** 没有运行外部支付、退款或真实资金操作。

此目录是隔离的商家侧预检工具。桌面应用不引入此目录的依赖、不持有商家私钥；没有支付页面、订单库、付款工具或退款 API。沿用既有授权合同，正式对话购买入口留在 B4.3A。

后续决定：Owner 已选择 PayPal Sandbox 作为本批专用沙箱。当前支付宝工具及 11 项离线测试保留为已完成的原提供方预检，**不是 PayPal 实现或通过证据**；不继续改动支付宝已有密钥或并行扩展两条支付链。PayPal 的新测试资源、8 项专项测试、真实 OAuth/只读查单与模拟回调证据单独记录。以下“未完成项”仅针对已保留的支付宝路线，执行顺序以 [03](../../docs/refoundation/03-CURRENT-PLAN.md) 的最新检查点为准。

## 已完成

- 固定官方 `alipay-sdk@4.14.0` 和其 HTTP 客户端 `urllib@4.9.2`，独立 package-lock，安装时禁用生命周期脚本。未修改桌面 package.json。npm audit 当前报告 0 个已知漏洞；SDK 的间接依赖 crypto-js 有停止维护提示，不能据此宣称依赖经过完整安全审计。
- 公共配置只允许沙箱标识和精确网关；无配置保持关闭，缺公钥、混用应用公钥/支付宝公钥、错误 Secret 引用和密钥不配对均拒绝。SDK v2/v3 地址都显式覆盖，私钥只从既有 SecretStore 读取。
- 实际检查 SDK 后发现 HTTP 层默认会跟随跳转。通过 SDK 提供的 dispatcher 接口逐跳检查，仅放行当前应用在沙箱网关的 `alipay.trade.query`；生产地址、其它域和付款方法在发送前拒绝。
- 预检只查一个从未创建的随机测试订单，不下单、不退款、不开收银台、不读取真实买方账户。强制响应验签；错误输出不保留 SDK 原始报文、签名 URL、账号或私钥。
- 通知签名复用官方 SDK，并核对应用/卖方。这仅验证签名来源，不代表订单/金额/授权/交付已经验收；不会生成 B4.2A 的付款成功回执。
- `paymentReady` 始终为 false，账号归属及实名始终为未验证；回调地址配置后仍标未验证，不把查单成功或测试账号当金融 KYC。
- 本地私钥复用 `FileSecretStore` + Electron safeStorage；系统加密不可用时停止，禁止回退明文。无窗口 worker 使用独立 userData，不碰正式桌面配置。`--prepare-key` 只生成本机密钥，已有密钥原样复用，不上传、不轮换外部应用的加签设置。

## 运行

在本目录运行：

```powershell
npm ci --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org
npm test
node preflight.cjs
```

没有配置时返回 `awaiting_sandbox_configuration`，不会联网。公共配置模板为 `config.example.json`；实际公共配置位于工作树 `build/local-services/payment-sandbox/alipay/config.json`（已被 gitignore 排除）。模板中的占位符不能通过预检。

实际控制台应用 ID 确认后，由开发者运行 `node preflight.cjs --prepare-key <沙箱APPID>`，只得到本地公钥文件；私钥留在加密 SecretStore。配置应用公钥属于外部凭据设置，须在控制台核对已有配置和归属，不盲目覆盖其它用途的密钥。买方桌面不读取这里的私钥。

配置完整、账号归属已核对后，才可运行 `node preflight.cjs --probe`。它只进行一次签名查单；`ACQ.TRADE_NOT_EXIST` 是预期测试结果之一。即使得到有效签名，也不能推出卖方归属、网页支付/退款权限、买方登录或回调可达。v2 查单与网页支付使用同一协议；SDK 已推荐 v3，v3 在实际沙箱的支持需独立核验，本批不并行开发。

## 本次证据和未完成项

11 项本机测试通过，包括真实 SDK 加签/验签代码配合完全断网的 MockAgent、密钥错配、伪造回执、错误商家、生产重定向和跳到付款 API。MockAgent 返回的响应由临时测试密钥签名，绝非支付宝真实响应。

使用占位应用 ID `2021000000000001` 验证 OS 加密、再次打开解密及公钥不变；存储中无明文私钥。此 ID 未在控制台创建或配置。受限执行环境中 Windows 系统加密不可用，经执行工具自动审批在正常用户环境下完成同一隔离检查；没有降低加密要求。

本次登录后续验核对了官方沙箱应用、沙箱网关、测试买卖账号和商家 ID 对应关系；控制台列有电脑网站支付。系统默认密钥未启用不等于自定义密钥未启用，不能据初始分区误判整个应用未配置。现有两组公钥通过本地 RSA 校验；实际账户详情仅存忽略目录，不进入产品文案或源码。

观察记录在 `build/local-services/payment-sandbox/alipay/observed-console-config.json`，**不是活动配置**；未创建 `config.json`。本次检查确认既有 SecretStore 无对应私钥，预检在网络请求前返回 `secret_unavailable`，普通 CLI 继续显示待配置。没有解密、导出或复用其它项目私钥。`console-config-check.json` 保存指纹和验证结果。

Owner 已明确选择“用途不确定，保留现有密钥”；禁止以本机 `--prepare-key` 生成的新密钥替换现有外部加签配置。下一步取得专用沙箱凭据，或在找到原私钥后先确认原用途与使用授权；需要时提供本机文件路径，不在对话粘贴私钥。

外部门完成情况：

- [x] Owner 私下登录；实际应用、沙箱网关、测试买卖账号存在，商家 ID 对应关系已查看。
- [ ] 资源用途及兔机米使用授权明确，获得对应沙箱私钥；现有密钥按 Owner 要求保持原样。
- [ ] 同一沙箱应用的 APPID、应用公钥、支付宝公钥、卖方 ID 与测试账户一致，完成真实签名只读探测。
- [ ] 网页支付、查单、退款实际权限及完整零真实资金路径；通知与浏览器回调可达性。
- [ ] 接入外部写动作前，落实商家订单权威、事务幂等及本机单写者先持久化；写失败、丢失/损坏/旧备份只查原单。
- [ ] 正式 Electron 购买/交付（B4.3A），退款及对账（B4.3B）。

不借用 cultureBIZ 等其它项目的商家凭据，不把开发账号的个人实名当兔机米用户的金融实名凭证。生产主体/地区仍未定。

控制台未设置的“应用网关地址”“授权回调地址”与支付 `notify_url` / `return_url` 含义不同；本次不以控制台这两个字段推断支付回调配置或可达性。账号存在、商家编号一致、控制台产品支持列表分别不代表资源已授权、金融实名或接口实测通过。

来源：[官方 SDK](https://github.com/alipay/alipay-sdk-nodejs-all)、[官方沙箱配置说明](https://open.alipay.com/paymentServicer/paymentProvider.htm)、[官方沙箱控制台](https://open.alipay.com/develop/sandbox/app)。本次已完成登录后的只读控制台核验。完整计划以 [03](../../docs/refoundation/03-CURRENT-PLAN.md) 为准。
