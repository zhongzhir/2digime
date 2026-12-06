# 兔机米 0.4.0 公开试用版验收

**日期：** 2026-12-06
**范围：** 本轮 B1–B4，Windows x64 公开试用版。
**状态：** 正式入口、隔离服务、本机安装生命周期、GitHub Release 与正式下载页均已验收；全量旧测试仍未通过。

## 本轮成果

| 范围 | 已确认 | 公开安装版边界 |
|---|---|---|
| 对话与界面 | 单一「对话」入口、会话列表、阅读与输入布局、可见应用版本；正式 Electron 多尺寸和多轮发送通过 | 不把旧「做事」或协作按钮作为假入口 |
| 数字之我 | 整体认知、来源预览、其它 AI/本人文件输入、可校验下载包和隔离恢复；正式 Electron 通过 | 导入材料先作为候选，不能冒充本人已确认事实 |
| 兔机米号、联系人、消息 | 身份合同、开发沙箱号码、在线请求及一对一加密消息在隔离数据库和双正式 Electron 客户端通过 | 生产账号、目录、中继与真实用户准入未开通；普通安装版不开放在线社交服务 |
| 服务购买 | PayPal 专用 Sandbox 的虚拟付款、交付、真实 Webhook 验真、一笔原路退款与两笔交易只读核对通过 | 安装包不包含商家服务或凭据，不开放真实收款、退款、KYC、AI Pay 或数字人民币 |

## 发布前验证

- `npm run build`、`npm run smoke`、`npm run test:model-gate`、`npm run preflight:electron`、`npm run brand:validate`、`node site/check-site.mjs` 通过。
- 本轮 B1/B2/B3.2/B3.3/B4 定向测试：37/38 首轮通过；唯一失败是联系人 Electron 测试使用字符串脚本触发 CSP，改为函数式检查后该用例通过。额外正式产品表面与 Digital Self 五项中，三项首轮通过；另两项仍按旧设置页和帮助入口断言，更新为现行界面后均通过。测试调整未放宽产品数据或付款断言。
- 隔离 Docker + 双正式 Electron 的 `contacts:verify` 和 `messages:verify` 通过；PayPal 商家测试 27/27 通过。真实 Sandbox 交易结果见 [B4.3A](../../institution/payment-sandbox/paypal/B4.3A-STATUS.md) 与 [B4.3B](../../institution/payment-sandbox/paypal/B4.3B-STATUS.md)。没有真实付费。
- 全量 `npm run verify` **没有通过**：构建和 smoke 通过，但旧 Work Runtime/真实模型依赖用例已有多项失败，运行随后停止，未将其记为全量绿。现行产品主链使用 Talk，旧 Work Runtime 不作为用户入口；本轮正式入口与修改范围按上述定向门验收。此残余风险保留，不冒充全库回归通过。
- Windows ZIP 的正式入口 smoke 通过，打包敏感扫描为 0。安装生命周期第一次运行将安装时变化的 GPU 缓存误计为个人资料，停在首次安装后；仅排除 `DawnGraphiteCache` 与 `DawnWebGPUCache` 两类观察到的临时缓存后，完整安装、重装、卸载、保留资料及最终安装通过。校验范围内 2,080 个文件、71,203,458 字节在各阶段摘要一致；最终安装和桌面/开始菜单快捷方式存在。

## 发布门

最终安装包从源码提交 `bc455b1fc5d022ff29dc56be5e9cf5349fa181e6` 打包，包内敏感扫描为 0，ZIP 正式入口与 Windows 数据保留门通过。Tag `v0.4.0-public-alpha.1` 指向该提交；[GitHub Release](https://github.com/zhongzhir/2digime/releases/tag/v0.4.0-public-alpha.1) 已公开发布。

| 公开文件 | SHA-256 | 字节数 |
|---|---|---:|
| `tujimi-0.4.0-public-alpha-win-x64-setup.exe` | `ecb91a25e098b8a42ae9f4d25d3488cc6d1dcfdd1738b889c8a82f7de90b3387` | 88,802,122 |
| `tujimi-0.4.0-public-alpha-win-x64.zip` | `c20c43f3f2dfa847a5043993374f825fe8912bae589f54ffe6334f1ce7932e8d` | 122,822,546 |

远端资产摘要与本机包一致，`SHA256SUMS.txt` 的文件名与远端资产一致。[官网正式下载页](https://2digime.com/download/) 已显示该 tag、两条文件链接与上述摘要；过时的「与兔机米」使用指引已改为当前「对话」入口。站点源码在 `7edfb0f4fa7c5767f73d08bfb3236bb261031d81`，正式站部署工作流 `47618006529` 通过；公网回读确认版本、链接、摘要存在且旧文案不存在。GitHub Pages 灾备预览先有两次部署失败，第三次运行 `47617990663` 成功；正式站走独立部署工作流，不依赖灾备预览作为用户下载入口。

安装包未签名，试用说明已告知 Windows 安全提示。生产账号、真实付款、KYC、AI Pay 和数字人民币均未开放；全量 `npm run verify` 的旧测试失败如上保留。
