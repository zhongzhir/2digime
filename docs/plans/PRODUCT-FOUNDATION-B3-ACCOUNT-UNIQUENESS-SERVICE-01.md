# PRODUCT-FOUNDATION-B3-ACCOUNT-UNIQUENESS-SERVICE-01

**状态：** `B3.2B_SERVICE_GATE_COMPLETE / B3.2C_EXTERNAL_SYNTHETIC_GATE_PASS / OWNER_ACCEPTANCE_PENDING / PRODUCTION_NOT_OPENED`
**日期：** 2026-12-05
**上位计划：** [`PRODUCT-FOUNDATION-NEXT-01.md`](./PRODUCT-FOUNDATION-NEXT-01.md)
**前置合同：** [`PRODUCT-FOUNDATION-B3-IDENTITY-LAYERS-01.md`](./PRODUCT-FOUNDATION-B3-IDENTITY-LAYERS-01.md)

## 1. 决策摘要

B3.2 采用“认证与兔机米号分离”的两层结构：

```text
成熟 OIDC / CIAM
  只回答：当前是谁在登录、是否完成了相应认证
          ↓ 短时访问令牌
既有 Relay 边界内的薄身份登记能力 + 事务型 PostgreSQL
  只回答：某个全品牌唯一兔机米号当前属于哪个兔机米账号、绑定哪个 Subject
          ↓ 服务签名回执
桌面客户端 IdentityLayers
  只投影：已核验服务回执；本机永远不是唯一性权威
```

具体裁决：

1. **不把 OIDC `sub`、身份供应商 username、邮箱、手机号或本机 `Subject ID` 当兔机米号。** 这些标识的生命周期、可见性和迁移语义不同。
2. **登录认证优先接成熟服务，不自研密码、短信验证码、邮箱验证、MFA 或找回。** 现有 Auth0 Native/OIDC 开发门继续用于合成身份和协议开发；中国内地生产候选优先评估阿里云 IDaaS CIAM 内地域实例。
3. **兔机米号登记是很薄的产品差异层，不另建第二套网络 runtime。** 它复用既有 Relay 服务边界，并由同地域事务型 PostgreSQL 的唯一约束解决并发抢注；客户端、本机文件和 Relay 内存都不得裁定唯一性。
4. **兔机米号属于兔机米账号，不等同于某一次 Subject Package。** 数字之我恢复到新 Subject 后，用户通过强认证与明确确认把号码重新绑定到新 Subject，旧绑定同时撤销。
5. **客户端只有在核验服务签名回执后才能显示“已开通”。** 无回执、回执过期、签名错误、issuer/audience 不匹配或服务不可达时，不能由缓存或本机字段伪造成功。
6. **本轮只完成选型和安全评审。** 没有创建外部 CIAM、数据库或付费资源，没有接受新第三方条款，没有开通任何兔机米号，也没有进入好友和消息。

## 2. Build-vs-Integrate Gate

| 能力 | 市场成熟度 | 决策 |
|---|---|---|
| 注册、登录、MFA、邮箱/短信验证、账号找回 | 成熟 | 接入 OIDC/CIAM；禁止自研 |
| Native App 授权码 + PKCE、state、nonce、issuer/sub 校验 | 成熟，仓库已有适配器与外部门证据 | 复用 `openid-client` 与现有 OIDC 适配层；消费账号语义与机构身份语义分开 |
| 全品牌兔机米号、改号冷却、冻结、Subject 重绑定 | 产品自身规则 | 只实现薄登记域；不把规则塞进 IdP username |
| 并发唯一性、事务、审计、备份 | 成熟 | 使用托管 PostgreSQL/成熟数据库能力；不写本机唯一性表 |
| 短信、邮件投递 | 成熟且涉及资质、模板与费用 | 由 CIAM/其合规连接器提供；B3.2 首批不启用 |
| 实名/KYC | 持牌/专业能力 | 留到 B4；登录或手机号验证不得显示为金融实名 |

Build-vs-Integrate 结论：`PASS_WITH_THIN_PRODUCT_REGISTRY`。新增代码仅允许包含兔机米号领域规则、服务适配器、可验证回执、Subject 绑定与用户可导出的审计投影。

## 3. 服务候选对比

| 候选 | Native OIDC/PKCE | 账号生命周期 | 兔机米号适配 | 数据与退出 | 本轮结论 |
|---|---|---|---|---|---|
| 现有 Auth0 开发租户 | 已由本项目真实验证；适合公共客户端 | 成熟 | username 只在 connection 内唯一，不能承担跨连接、改号冷却和 Subject 重绑定 | 生产面向中国内地前仍需数据驻留、跨境和供应商退出评估 | **保留为开发/协议门**，不用作兔机米号权威 |
| 阿里云 IDaaS CIAM | 官方支持 OIDC/OAuth 2.0；区域和应用需实际复核 | 注册、锁定、禁用、归档、恢复等较完整 | IdP 账号字段仍不能代替产品号；需薄登记层 | 有中国内地 Region 选项；按 MAU/版本计费，开通可能产生费用 | **中国内地生产认证首选候选**；须先取得报价、条款和资源授权 |
| Logto OSS | OIDC、PKCE、Native、Account API 较完整 | 邮箱/手机/用户名、找回、MFA 与连接器可用 | 同样需要独立兔机米号登记层 | 可自托管内地并迁移 PostgreSQL；但需持续安全、备份、升级和值守 | **备选**；只有运维能力门通过才采用，不为省采购费草率自托管 |
| Supabase Auth + PostgreSQL | Auth、PKCE、RLS 与 Postgres 集成快 | 适合快速全球原型 | Postgres 唯一约束适合登记层 | 当前官方区域列表无中国内地；核心数据之外仍有跨区处理说明 | **全球原型备选**；不作为中国内地首发默认 |
| Amazon Cognito | 成熟 OIDC/OAuth 与 Native 流程 | 用户池、MFA、找回成熟 | 固定 username、alias 转移和不可变池配置不符合兔机米号独立生命周期 | 中国区账号、区域、迁移与服务组合复杂度较高 | **暂不选** |

当前选择不是永久绑定：应用只依赖标准 OIDC claims 和兔机米身份登记 HTTP 合同。更换 IdP 时，兔机米账号可新增认证绑定，不改兔机米号，也不重写 Digital Self。

## 4. 首版身份与号码规则

### 4.1 唯一性域

- 主兔机米号在**兔机米全品牌全局唯一**，不按设备、部署或机构租户重复。
- 机构可以以后增加机构内别名，但别名不能替代或修改主兔机米号。
- 一个兔机米账号同一时间只有一个主兔机米号；一个当前 Subject 只能绑定一个主兔机米号。
- 名字仍可重复、可修改，不参与唯一性判断。

### 4.2 首版格式

- 长度 4–20 个字符。
- 首字符为小写英文字母；其余只允许小写英文字母、数字、下划线和连字符。
- 输入先执行 NFKC、去首尾空格和小写化；数据库唯一约束只作用于规范化值。
- 首版不允许中文、全角字符和易混淆 Unicode。中文称呼继续使用可重复的“名字”，避免同形字符冒名和跨端规范化差异。
- `admin`、`support`、`official`、`system`、品牌名、机构名和安全相关词进入保留名单；保留名单由服务端版本化，不在客户端硬编码为权威。

### 4.3 领取、改号、冻结和释放

- 领取：必须有有效账号会话；登记服务从已核验 token 读取账号身份，不接受客户端提交的 `accountId`。
- 改号：首版每 90 天最多一次，滚动 365 天最多两次；高风险账号可以要求再次认证。
- 旧号：改号后进入 180 天冷却，期间不可被他人领取；旧号不自动暴露新号。
- 冻结：当前号继续保留唯一占用，但停止公开查找、连接和新消息；冻结不等于删除。
- 恢复：由成熟账号服务先完成找回，再进行最近一次强认证；仅知道手机号、邮箱、兔机米号或 Subject ID 都不能完成恢复。
- 删除：先提供数据导出和冷静期；法定/安全审计保留与用户可见删除结果分开。号码不得在删除后立即重用。

上述时间是首版安全默认值。后续可根据冒名、误连和恢复数据调整，但调整必须服务端版本化并保留审计，不能静默改变既有用户权益。

## 5. Subject 恢复与重绑定

兔机米号不能永久绑死某个 `Subject ID`，否则 B2 的隔离恢复会让用户丢失网络身份。首版采用：

1. 兔机米账号持有稳定的服务侧 `account_id`；可绑定一个或多个经过验证的 OIDC `issuer + sub`。
2. 兔机米号绑定 `account_id`，而不是把 OIDC `sub` 直接公开。
3. 当前网络可达性再绑定一个 `Subject ID + Subject 公钥/Endpoint 摘要`。
4. 用户恢复数字之我后，用成熟 IdP 完成最近一次强认证，并在新 Subject 上明确确认绑定。
5. 登记服务用单个事务完成“撤销旧 Subject 绑定 + 建立新绑定 + 版本加一”，返回新签名回执。
6. 旧设备再次上线时，因绑定版本落后而不能继续代表该兔机米号；其本地 Digital Self 仍属于用户，不被远程删除。

这使“账号找回”“兔机米号连续性”“本地 Subject 所有权”和“数字之我可迁移”相互独立。

## 6. 最小服务数据与合同

### 6.1 服务端最小数据

| 数据 | 用途 | 不得包含 |
|---|---|---|
| `accounts`：随机 `account_id`、状态、时间戳 | 稳定账号壳与冻结 | Digital Self、对话、文件、真实姓名 |
| `auth_bindings`：issuer、subject 的加密/受控映射、验证时间 | 更换或增加登录身份 | 密码、OTP、IdP refresh token 明文 |
| `handle_leases`：规范化号、显示值、状态、冷却、版本 | 全局唯一、改号和冻结 | 电话、邮箱 |
| `subject_bindings`：Subject ID、公钥/Endpoint 摘要、版本 | 当前网络主体绑定 | Subject Package 内容 |
| `identity_audit`：动作、结果、actor、时间、风险原因 | 安全审计与用户导出 | Secret、完整 token、敏感原文 |

手机号和邮箱原则上由成熟 CIAM 保存和验证；兔机米登记服务只接收最小的认证结果和稳定绑定，不复制原值。实名认证仍不在 B3。

### 6.2 数据库机械门

- `normalized_handle` 必须有数据库级唯一约束，不能用“先查询再插入”。
- 当前 `account_id`、当前 `subject_id` 各有唯一约束。
- 领取、改号、冻结、重绑定均在单个事务内完成，并要求幂等键。
- 所有状态变更带单调递增 `version`；更新使用 compare-and-swap/`If-Match`，拒绝迟到写覆盖。
- 备份、恢复演练、迁移导出和密钥轮换是上线门，不以云服务默认配置代替验收。

### 6.3 客户端可验证回执

服务成功后返回短期可验证 JWS/JWT 回执，最少包含：

```text
iss, aud, jti, iat, exp
account_id
handle, normalized_handle
status = active | frozen
subject_id
binding_version
operation = claim | rename | freeze | recover | rebind
```

客户端必须校验签名、算法白名单、`iss`、`aud`、时间、Subject、状态和版本。离线缓存只可显示“上次核验”，不可执行抢注、改号、重绑定或把过期回执写成在线有效。

## 7. 威胁模型与安全控制

| 威胁 | 主要后果 | 必须控制 |
|---|---|---|
| 并发抢注/重放 | 同号多主、重复变更 | 数据库唯一约束、事务、幂等键、nonce/jti、审计 |
| Unicode 同形冒名 | 用户误连、诈骗 | 首版 ASCII 规范、保留词、精确号展示、对象二次确认 |
| 账号枚举 | 电话/邮箱和账号存在性泄露 | B3 不开放电话/邮箱查找；注册/找回统一响应、速率限制和风控 |
| OAuth 回调截获 | 账号接管 | 系统浏览器、Authorization Code + PKCE S256、state、nonce、精确 loopback 回调、无客户端 secret |
| token/refresh token 泄露 | 长期冒用 | OS SecretStore、最小 scope、短 access token、refresh rotation、登出/撤销、日志脱敏 |
| 客户端伪造“已开通” | 假身份、误连 | 服务签名回执；客户端不持签名私钥；无回执保持 `not_opened` |
| 恢复渠道被劫持 | 号码和关系被盗 | IdP 找回 + 最近强认证 + 风险通知；不能仅凭公开标识找回 |
| 旧设备继续代表新绑定 | 双主、消息泄露 | 绑定版本、旧绑定即时撤销、Endpoint/key 轮换、安全通知 |
| 内部管理员滥用 | 定向接管、隐私泄露 | 最小权限、双人高风险操作、不可篡改审计、用户通知和周期复核 |
| IdP/云服务退出 | 登录中断、账号锁死 | 多认证绑定、标准 OIDC、账号与号码分离、可导出登记和审计、演练迁移 |

## 8. 合规检查（中国内地首发假设）

**结论：** `PROCEED_WITH_CONDITIONS`。可以继续合成数据、开发租户和本机/隔离服务合同开发；条件未满足前，不开放真实用户注册、即时通讯或生产兔机米号。

### 8.1 适用重点

1. 兔机米号、账号 ID、设备/网络日志、邮箱和手机号均属于个人信息处理范围；应公开处理规则、明确目的、最小必要、保存期限、用户权利和安全措施。
2. 若使用境外 Auth0、Supabase 或其它境外处理者服务中国内地用户，必须先评估《个人信息保护法》第 38、39 条及现行数据出境规则；不能因为用户量小就省略告知、单独同意和境外接收方约束。
3. 当兔机米向用户提供**即时通讯或信息发布**时，《互联网用户账号信息管理规定》第九条要求基于手机号、身份证件号或统一社会信用代码等方式进行真实身份信息认证。这里的“真实身份信息认证”与 B4 金融 KYC 不是同一个产品状态，界面必须继续分开。
4. 账号名称、头像、简介和变更需要平台规则、核验、申诉、冒名处置与安全制度；不能只做“唯一字符串数据库”。
5. 上线前应完成供应商 DPA/委托处理边界、个人信息保护影响评估、账号与隐私规则、删除/导出/更正流程、事件响应、备份恢复、访问控制和周期合规审计。涉及未满 14 周岁用户、敏感个人信息或跨境时另加专门门。

### 8.2 生产前审批

| 项目 | 负责人/审批 | 当前状态 |
|---|---|---|
| 中国内地 CIAM Region、版本、报价、短信/邮件费用 | Owner + 采购/财务 | 未授权/未开通 |
| 个人信息处理规则、账号规则、服务协议、隐私政策 | Owner + 中国律师 | 未完成 |
| 委托处理与数据驻留/跨境机制 | 隐私/法务 + 安全 | 未完成 |
| 即时通讯上线前真实身份信息认证方案 | 法务/合规 + CIAM 供应商 | 未完成 |
| 数据库、密钥、审计、备份恢复与渗透测试 | 安全负责人 | 未完成 |
| 真实用户 Beta 与生产发布 | Owner 独立授权 | 未授权 |

本节是产品与工程合规检查，不代替正式法律意见。

## 9. B3.2 实施顺序

1. [x] 抽出消费账号 OIDC 配置与会话语义，复用现有 `OpenIdClientAdapter` 的 PKCE/校验能力，但不把机构身份记录冒充消费账号。
2. [x] 冻结登记 HTTP v1 命令、签名回执 schema、稳定错误语义与身份审计导出 v1；导出不含 token、Secret、联系方式、Digital Self、对话或文件，也不能作为在线权威导入。
3. [x] 增加 Relay 可调用的登记 HTTP client adapter；请求体不含 `account_id`，服务结果必须先核验签名才可进入 `IdentityLayers`。
4. [x] 在既有 Relay 服务边界实现生产 registry adapter；生产只接受事务型 PostgreSQL，文件/内存 adapter 仅可用于测试且必须明显标记 `non_authoritative`。
5. [x] 用本机标准 OIDC provider + 隔离 PostgreSQL 完成并发门：至少 100 个并发领取同一规范化号，只有一个成功；重放不产生第二次变更。
6. [ ] 用现有 Owner 控制 Auth0 合成账号完成外部开发门；不使用真实联系方式，不创建付费资源。
7. [x] 完成领取、冻结、恢复、改号、旧号冷却和 Subject 恢复重绑定的服务级验收后，才把“领取兔机米号”接到正式 UI。
8. [ ] 中国内地生产 CIAM/数据库必须在 Owner 授权和合规条件满足后单独开通；开发结果不得自动部署。

## 10. 验收门

- [x] 认证与兔机米号权威分离；没有把 IdP username 或本机 Subject ID 当主号。
- [x] 全品牌唯一、格式、改号、冷却、冻结、恢复和 Subject 重绑定规则已冻结。
- [x] Build-vs-Integrate、供应商对比、威胁模型、数据最小化、迁移和合规门已完成。
- [x] 明确中国内地即时通讯前的真实身份信息认证要求与金融 KYC 不同。
- [x] 外部 Auth0 开发 CIAM 已获授权并创建；数据库仅为本机临时 PostgreSQL，生产数据库未创建。
- [x] 100 并发抢注、幂等、冻结/恢复、改号冷却与 Subject 重绑定真实服务门通过。
- [x] 客户端代码只凭已核验服务回执投影 `active/frozen`，且冻结不可搜索、离线/过期回执降级为 `last_verified`；正式调用链因尚无真实回执继续显示 `not_opened`。
- [ ] Owner 在正式 Electron 入口完成人工验收。

因此本文件关闭 **B3.2 选型/安全评审、B3.2A 客户端合同与 B3.2B Relay/PostgreSQL 真实服务门**，不关闭外部账号接入、生产数据库、正式 UI 或“开通兔机米号”。下一项是 B3.2C 外部 CIAM 开发沙箱与真实开通入口，必须先取得 Owner 对外部资源和条款的单独授权。

**2026-12-04 覆盖说明：** 上段为 B3.2B 时点结论。Owner 此后已授权无付费外部开发资源；正式开通入口、本机合成 OIDC 与 Auth0 外部开通/重启技术门均已通过，见 [03 当前计划](../refoundation/03-CURRENT-PLAN.md)。实际已通过的外部会话使用 Owner 已批准的 Google 登录，不把它记为合成账号；上述第 6 项外部合成门和 Owner 最终验收仍未关闭。新增只读重新核验入口已通过取消/迟到结果隔离、恢复原号码、当前 Subject 验证和正式 Electron 门；真实 OS 浏览器派发也通过。独立合成账号已由 Owner 创建，但 Auth0 记录密码错误、尚无成功登录；桌面等待超时后已清理，须在 Owner 处理测试凭据后启动新会话。生产服务、真实用户与即时通讯仍不因此获得开放授权。

**2026-12-05 外部门覆盖说明：** 新合成对照账号已独立注册和再次登录成功，随后完成正式 Electron 开通、只读重新核验与重启恢复；实际登记的认证 subject 摘要与已核实合成身份一致。两个 OS 浏览器回调与最终界面已检查，号码持续标注开发沙箱，数据库只有 1 账号/1 号码/1 当前 Subject 绑定/1 次领取变更。外部合成技术门已通过，Owner 最终体验确认仍待完成；旧账号密码原因不冒充已查明，生产开放和付费仍未执行。

## 11. 主要依据

- OpenID Connect Core 对 `issuer + sub`、claims 和验证边界的定义：<https://openid.net/specs/openid-connect-core-1_0.html>
- OAuth 2.0 for Native Apps（系统浏览器、PKCE、loopback redirect）：<https://www.rfc-editor.org/rfc/rfc8252>
- NIST SP 800-63-4（identity proofing、authentication 与 federation 分层）：<https://pages.nist.gov/800-63-4/>
- 阿里云 IDaaS 对 OIDC/OAuth 2.0、PKCE 和 Native App 的支持说明：<https://help.aliyun.com/en/idaas/eiam/user-guide/description-of-eiam-s-support-for-oidc-and-oauth-2-0-protocols>
- 阿里云 IDaaS CIAM 部署与计费说明：<https://help.aliyun.com/zh/idaas/ciam/support/deployment-and-charging-issues>
- Logto Native/SPA 公共客户端与 PKCE：<https://docs.logto.io/integrate-logto/application-data-structure>
- Logto OSS 部署边界：<https://docs.logto.io/logto-oss/get-started-with-oss>
- Supabase 可用区域与数据驻留说明：<https://supabase.com/docs/guides/platform/regions>
- Supabase 数据驻留与传输 FAQ：<https://supabase.com/legal/privacy-resources/data-residency-and-transfers-faq>
- Amazon Cognito 用户名/alias 生命周期说明：<https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-settings-attributes.html>
- 《中华人民共和国个人信息保护法》：<https://www.cac.gov.cn/2021-08/20/c_1631050028355286.htm>
- 《促进和规范数据跨境流动规定》：<https://www.cac.gov.cn/2024-03/22/c_1712776611775634.htm>
- 《网络数据安全管理条例》：<https://app.www.gov.cn/govdata/gov/202409/30/520076/article.html>
- 《互联网用户账号信息管理规定》：<https://www.cac.gov.cn/2022-06/26/c_1657868775042841.htm>
