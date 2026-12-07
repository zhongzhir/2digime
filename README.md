# 2digime（兔机米）

[English](README.md) · [中文](README.zh-CN.md)

**兔机米（2digime）是属于你的数字之我，也是正在成长的超级助手。**

你只需要告诉兔机米想做什么。  
它会利用大模型本身的能力，以及可以获得的 Agent、Skill 和工具帮助你完成任务。  
随着使用，它会逐步理解你、代表你，并最终连接其他数字主体和外部能力。

> **Public Alpha** · early-stage · open source · **Windows x64**  
> Not production-ready. Not a claim of market completeness.

### Download and start (Windows x64)

**Prefer the Windows Installer; ZIP portable is secondary.**

1. From [GitHub Releases](https://github.com/zhongzhir/2digime/releases/tag/v0.1.0-public-alpha.1) download:  
   - **Preferred:** [`tujimi-0.1.0-public-alpha-win-x64-setup.exe`](https://github.com/zhongzhir/2digime/releases/download/v0.1.0-public-alpha.1/tujimi-0.1.0-public-alpha-win-x64-setup.exe) (Installer; validated identity: `兔机米-0.1.0-public-alpha-win-x64-setup.exe`)  
   - **Secondary:** [`tujimi-0.1.0-public-alpha-win-x64.zip`](https://github.com/zhongzhir/2digime/releases/download/v0.1.0-public-alpha.1/tujimi-0.1.0-public-alpha-win-x64.zip) (Portable; validated identity: `兔机米-0.1.0-public-alpha-win-x64.zip`)  
2. Installer: double-click to install, then open **兔机米** from Desktop or Start Menu. ZIP: unzip and run `兔机米.exe`.  
3. You can browse **与兔机米** first; if AI is not connected, sending a message shows a notice with **连接 AI** to open Settings.  
4. Connect a supported AI in **设置**, then tell it what you want done.  
5. For local files, use **添加文件 / 添加文件夹**.

Trial notes for ordinary users: [PUBLIC-ALPHA.md](PUBLIC-ALPHA.md)

**Installer SHA256:** `7cb6c4c6d340c624cf35b4b06dc3fb34bd04c654cd2469b81f5793ebe905a492`  
**Portable ZIP SHA256:** `05cd3c0798e3ec413cd722faa66a3050bfb3e928c369e336bacfbf9ec26d15b7`

The Windows package is **not code-signed**. Windows may show an unknown-publisher warning. Continue only if you obtained the file from this project’s official Releases and you trust that source.

---

## What this Public Alpha verifies

- Natural conversation
- Digital Self basics and persistence
- Multiple conversations
- Files / folders as real work material
- The model completing ordinary tasks directly
- Calling specialist capability when needed
- Windows x64 packaged use
- Minimum content discovery beside Talk (recipient-side selection, not a central feed product)

## Product direction

- **Digital Self**
- **Super Assistant**
- **Digital Subject Network**

Current Public Alpha focuses on Digital Self + Super Assistant usability. It does **not** claim: L5 proactive digital butler, complete automatic capability discovery, full video / comic / digital-human generation, complete Computer Use, or a mass Digital Subject Network product.

---

## Belonging to you · Getting things done · Connecting with the world

These are one subject, not three products.

### Belonging to you

There is one Digital Self: a living record of how 2digime currently understands you. It learns from talk and from real work. Each understanding has a source. You can open **数字之我**, see it, correct it, or delete it. What you state explicitly has the highest authority.

### Getting things done

You do not need to assemble an AI toolchain first. Talk is the everyday entry. Doing happens inside the same conversation — not a second app or a “turn this into a task” workflow.

### Connecting with the world

Long-term, every 2digime can be an intelligent network node that belongs to a real person. Selection should stay with your Digital Self, not a central platform. This Alpha includes a **minimum** content loop (neutral directory → your 2digime decides). The public Web is the default eligible universe; discovery uses mature Search and standard feeds/sitemaps/page metadata. It does **not** ship a full content feed product, follow/subscribe graph, marketplace, or payments.

---

## 一起建设真正属于人的数字之我

我们热情邀请开发者、研究者、设计者与内容生产者共同建设 2digime。正如 2digime.com 的[《个人 AI 助理产业研究报告》](https://2digime.com/news/personal-ai-assistant-industry-report-2026/)所分析的，个人 AI 的竞争最终不只是谁能完成更多任务，而是谁掌握一个人的长期上下文、授权关系与代理权。当 AI 越来越了解我们的工作、关系、兴趣和目标，也越来越能够代替我们行动时，最重要的问题会变成：这个数字代理究竟属于谁？我们希望答案不是某个平台、某一家模型公司或某个不可迁移的账户，而是用户本人。数字之我应当默认私有、平台中立、可解释、可纠正、可撤销、可审计、可迁移；它可以自由调用当下最合适的模型、Agent、Skill 与工具，却不会因此失去人的主体性。

如果你是开发者，欢迎贡献更可靠的本地数据层、跨模型连接、Agent 与工具适配、权限和审计、数据迁移、内容发现、多媒体消费、移动端、安全测试与无障碍体验。我们尤其需要能够把复杂技术变成普通人真正可控体验的伙伴，而不是再造一个把用户锁在中心平台里的万能助手。无论是一处小修复、一项标准兼容、一个新的专业能力，还是对产品原则的严肃挑战，都可能帮助个人在 AI 世界中保有自己的位置。

如果你是作者、媒体、播客、视频创作者、艺术家、教育者或独立网站经营者，也诚挚邀请你把适合公开传播的内容发布到开放网络，并在尊重版权、授权、付费和隐私边界的前提下，让 AI 可以发现和理解它。清晰的原文页面、RSS/Atom、sitemap、canonical、schema.org、oEmbed、Media RSS 和稳定的内容说明，都能帮助个人 Agent 把真正相关的作品带给合适的人。随着个人 Agent 生态扩大并逐渐成熟，它们可能形成一个不同于传统搜索和信息流的新内容消费市场：选择权由每个人自己的算法掌握，生产者凭质量、价值与可信来源触达读者，并通过订阅、购买、授权、赞助或新的 Agent 交易方式获得更多收益。让我们一起建设一个既增强 AI 能力、又把控制权和长期价值还给人的开放生态。

---

## Content Providers

The public Web is 2digime’s default discoverable content range. Personal selection happens on the recipient's own 2digime rather than through a centralized user-profile ranking system.

If you already publish in the open, you usually do not need a 2digime account, tags, or a proprietary API. RSS / Atom with feed autodiscovery, canonical URLs, sitemap, OpenGraph, and schema.org help machines find you more reliably. For video, audio, and images, prefer Media RSS, JSON Feed attachments, schema.org media objects, and oEmbed. This Public Alpha does not offer a self-serve publish API or supplier portal. Closed catalogs, DRM, and login walls are not scraped.

See: [Providing Content to 2digime Users](CONTENT-SUPPLIERS.md) · [Website: Content suppliers](https://zhongzhir.github.io/2digime/suppliers/)

---

## Why 2digime

- **Digital Self** — identity, memory, and corrections stay yours, on your machine.  
- **AI Capability / Super Assistant** — integrate mature models and agents; do not reinvent them.  
- **Digital Subject Network** — candidates can come from the network; personal selection stays local.

---

## Architecture principles

- **AI First** — language understanding and tool choice belong to the model, not a keyword router.  
- **Build-vs-Integrate** — prefer mature agents, tools, and services.  
- **Local-first / user-owned** — keys and Digital Self stay on the user’s computer.  
- **Open source** — [Apache-2.0](LICENSE).

---

## Feedback

The most useful Public Alpha reports are real successes, failures, waiting time, confusion, and moments that still need too much manual work. Please use [GitHub Issues](https://github.com/zhongzhir/2digime/issues).

---

## Repository (developers)

```
src/           domain
electron/      desktop shell
relay-service/ optional relay (service, not a ranking authority)
trial/         short note bundled into the Windows ZIP
docs/refoundation/  product constitution and current plan
```

Build from source (developers only — not required to try a release ZIP):

```bash
npm install
npm run build
npm run build:packaged   # Windows x64 ZIP
```

---

*2digime / 兔机米 — belonging to you · getting things done · connecting with the world. Public Alpha; not production-ready.*
