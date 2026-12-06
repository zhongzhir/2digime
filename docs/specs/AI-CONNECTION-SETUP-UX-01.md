# AI CONNECTION SETUP UX 01

**状态：** `implemented / automated_acceptance_passed / pending_owner_review`
**日期：** 2026-12-06
**权威关系：** 从属于 `AGENTS.md` 与 `docs/refoundation/00–03`。Owner 于 2026-12-06 直接要求实施，并补充要求一并完成 Anthropic 适配。

## 1. 用户问题

普通用户已经拥有有效 API Key，却仍需自行判断协议、Base URL 和模型 API 标识。实际体验中，用户把智谱 Anthropic 地址及官网展示模型名填入“自定义服务”，页面只返回笼统错误；改为 OpenAI Chat Completions 地址及准确模型标识后才成功。

产品必须把协议和推荐参数收回连接器，而不是继续要求用户调试。

## 2. 用户主链

用户选择服务商、粘贴 API Key、选择或接受推荐模型，点击一次“连接并保存”。系统先验证候选配置，成功后才保存并切换 Runtime；失败时保留此前可用连接。

## 3. 实现范围

- 预设：DeepSeek、智谱标准 API、Anthropic、其他 OpenAI 兼容服务、其他 Anthropic 兼容服务。
- 协议：`openai-chat-completions`、`anthropic-messages`。
- 一个当前连接；不建设模型市场、云端密钥托管或多模型自动路由。
- 智谱 Coding Plan 不作为正式预设；自建应用预设使用标准 API。
- OpenAI Responses 不在本项范围。

## 4. 连接器合同

连接器由主进程的同一目录驱动，Renderer 只投影，不写品牌条件分支。

```ts
type AiConnectorDefinition = {
  id: string;
  label: string;
  protocol: 'openai-chat-completions' | 'anthropic-messages';
  providerId: 'openai-compatible' | 'anthropic-compatible';
  baseUrl: string;
  model: string;
  models: string[];
  custom: boolean;
};
```

密钥仍只进入现有 Secret Store；`providerPreset/protocol/baseUrl/model` 写入现有非敏感配置，不新增第二 Store。

## 5. 保存语义

1. 表单值先作为内存中的候选配置发起真实协议请求。
2. 验证成功后才写密钥与配置，并通知 Runtime 切换。
3. 验证失败不覆盖当前配置、当前密钥或 Gemini 搜索密钥。
4. 已保存密钥不回填 Renderer；修改模型时可复用同一凭证槽位。

## 6. 错误恢复

| 类别 | 用户提示方向 |
|---|---|
| 401/403 | API Key 无效或无权使用该服务 |
| 400 | 模型、协议或账户权限不匹配 |
| 404/405 | 协议与服务地址不匹配 |
| 429 | 请求过于频繁或额度不足 |
| 5xx | 服务商暂时不可用 |
| 网络/超时 | 检查网络与服务地址 |
| 2xx 非法响应 | 返回格式与所选协议不匹配 |

错误分类以 HTTP 状态和响应合同为准，不用品牌关键词路由。

## 7. 验收

- [x] 预设自动填入 Base URL 与推荐模型。
- [x] “保存”和“测试连接”合并为“连接并保存”。
- [x] 验证成功后才保存；失败不覆盖旧连接，重启仍读取旧连接。
- [x] 成功摘要显示服务商、模型与“开始对话”。
- [x] OpenAI 与 Anthropic 普通响应、流式文本、用量解析通过测试。
- [x] Anthropic system、工具定义、工具调用与工具结果完成协议转换。
- [x] 结构化错误覆盖鉴权、模型/协议、限流、服务端、网络、超时和非法响应。
- [x] 现有托管 AI、机构服务、Gemini 搜索与 OpenAI-compatible 配置保持兼容。
- [x] Electron 正式入口覆盖连接成功、失败不覆盖、Anthropic 预设、重启持久化及 200% 缩放可达。

## 8. 外部约束

- [智谱 Coding Plan 常见问题](https://docs.bigmodel.cn/cn/coding-plan/faq.md)
- [智谱 Coding Plan 快速开始](https://docs.bigmodel.cn/cn/coding-plan/quick-start.md)
- [Anthropic 模型弃用与当前状态](https://docs.anthropic.com/en/docs/about-claude/model-deprecations)
