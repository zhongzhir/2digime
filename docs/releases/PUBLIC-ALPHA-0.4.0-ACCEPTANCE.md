# 兔机米 0.4.0 公开试用版验收

**日期：** 2026-12-06
**范围：** 本轮 B1–B4，Windows x64 公开试用版。
**状态：** 正式入口、隔离服务与本机安装生命周期门已通过；远端发布与下载页验收待本次发布步骤完成。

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

从最终源码提交重新打包以固定 `gitHead`，复查包内敏感扫描、ZIP 正式入口与 Windows 数据保留门，然后上传安装包、ZIP 与 SHA-256 清单；核对远端资产摘要、官网版本与下载链接。安装包未签名，试用说明已告知 Windows 安全提示。最终发布结论和哈希待完成后填写。
