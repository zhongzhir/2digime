# Design QA — PRODUCT-FOUNDATION-NEXT-01 / B1–B3.1 complete

**Final result:** `PASSED`
**Date:** 2026-12-03
**Runtime:** native Electron development window, isolated user data

## Source of truth

- Selected direction 1: `C:\Users\46554\.codex\generated_images\01a23adc-b0c6-7ac3-a572-e22d3c77989c\exec-4c6c0a76-320c-49f3-8ea3-598f98077f3b.png`
- Empty-shell capture: `build/evidence/product-foundation-next-01/implementation-chat-final-1920x1080.png`
- Populated captures:
  - `build/evidence/product-foundation-next-01/implementation-chat-populated-1440x900.png`
  - `build/evidence/product-foundation-next-01/implementation-chat-populated-1024x768.png`
  - `build/evidence/product-foundation-next-01/implementation-chat-populated-720x820.png`

## Capture state

- Empty shell: brand-new isolated conversation, sidebar expanded, collapsed, input focused and populated, and narrow-window fallback.
- Populated shell: 10 user turns plus 10 assistant turns sent through the visible composer, a second conversation created and used, then the first conversation restored from history.
- Content-state viewports: 1440 × 900, 1024 × 768 and 720 × 820 at 1× capture density.
- The deterministic Talk substitute avoids an external model call, while the production renderer, Electron main process, IPC, Thread persistence, session index and window lifecycle remain in the path.
- Runtime version observed in UI: `v0.3.1`.

## Full-view comparison

The implementation follows the selected direction: warm neutral surface, left-aligned brand and primary navigation, approximately 240 px session rail on desktop, centered reading column, compact bottom composer, visible product version and a single `对话` entry. The native Windows title/menu area remains outside the product canvas and was not imitated from the concept image.

The populated state keeps the reading column below 900 px, wraps long Chinese content without horizontal overflow, scrolls only the message region, and leaves the composer visible. At 720 px the history list and version yield to a compact `新对话` row; message content begins below it and the composer remains a compact horizontal control.

## Focused regions

1. **Navigation:** `对话` is the selected primary entry; the former `与兔机米` product label is absent from the visible shell.
2. **Session rail:** new conversation, active session, `今天`, overflow action and explicit collapse/expand controls are visible and aligned on desktop; the narrow fallback hides history without hiding the main action.
3. **Reading area:** 20-message content, avatars, persisted turn times, date divider, wrapping and scroll boundaries are mechanically asserted.
4. **Composer:** focus and real text entry work; send, cancel and retry state remain stable; the control is not pushed off-screen at any checked size.
5. **Version:** the UI projects package version `v0.3.1`, not the Electron engine version.
6. **Lifecycle:** new conversation, switching back to history, more than 50 sessions, cancellation and normal Electron exit pass without hanging.

## Iteration history

- **Empty iteration 1 — failed:** downstream `public-trial.css` retained a 1440 px application cap, leaving excessive desktop margins; development boot info surfaced Electron engine `v32.3.3`.
- **Empty iteration 2 — passed:** the desktop shell uses the window, the reading column stays capped, sidebar collapse/restore and input focus work, and the package version is correct.
- **Populated iteration 1 — failed:** the persisted turn timestamp was omitted from `TalkView`, so the implemented date/time treatment could never render.
- **Populated iteration 2 — failed:** the Electron test copy changed the document base, breaking the dynamically assigned brand avatar; at 720 px a downstream one-row rule overrode the intended narrow layout and let `新对话` cover messages.
- **Populated iteration 3 — passed:** the authoritative existing timestamp is projected, the avatar resolves from the renderer script location, the narrow grid has a dedicated tool row, and all three screenshots plus the interaction/lifecycle gate pass.

## Scope boundary

This result closes B1, B2 and B3.1 interface, portability, isolated-restore and identity-layer QA. It does not claim external-model quality, packaging, release, deployment, mobile-app completion, an active network-unique Tujimi ID, payment, KYC or digital-renminbi integration.

## B2 Digital Self audit

### Evidence

- Before: `build/evidence/product-foundation-next-01/digital-self-b2-before-1440x900.png`
- After desktop: `build/evidence/product-foundation-next-01/digital-self-b2-after-1440x900.png`
- After medium: `build/evidence/product-foundation-next-01/digital-self-b2-after-1024x768.png`
- After narrow: `build/evidence/product-foundation-next-01/digital-self-b2-after-720x820.png`

### Audited flow

1. **Open Digital Self — healthy:** the page opens from the primary navigation and reads the existing Digital Self authority without creating data.
2. **Scan overall recognition — healthy:** recent changes remain actionable; current recognition is grouped into 关于我、关心与目标、偏好与判断、边界, with count, source and confirmation state.
3. **Understand ownership — healthy:** the right column explains sources, confirmation boundaries and correction rights; identity editing remains in 「我的」 rather than being duplicated.
4. **Download package — healthy:** the visible action writes one JSON package containing format version, identity summary, facts, evidence, path-redacted authorization references, entry hashes and an overall SHA-256.
5. **Preflight restore — healthy:** the UI shows verified fact/evidence counts before any write and explicitly states that the current Digital Self will not be overwritten.
6. **Restore to isolation — healthy:** a new Subject Package is created below the selected parent directory; core understandings and evidence match the export, while the new Subject ID is remapped correctly.
7. **Reject tampering — healthy:** changed package content fails manifest or overall checksum validation before a target Subject Package is created.
8. **Responsive layout — healthy:** 1440 px uses a centered approximately 2:1 main/aside grid, 1024 px preserves readable columns, and 720 px stacks without horizontal overflow.

### Iteration history

- **Iteration 1 — failed:** the original page was capped near 720 px and attached to the left side of the application, leaving roughly half of a 1440 px window blank.
- **Iteration 2 — failed:** the first data-card placement reused the identity panel, but B1 correctly mounts that panel into 「我的」, so the Digital Self surface still had no right-side weight.
- **Iteration 3 — passed:** Digital Self received its own data/understanding aside, while the identity/settings panel remained in 「我的」; all three viewport captures and the export/preflight/restore flow passed.

## B2 External AI input audit

### Evidence

- Gemini reference supplied by Owner: `C:\Users\46554\AppData\Local\Temp\codex-clipboard-6940c220-36e3-4b90-b83e-c57fcde1fe10.png`
- Import entry desktop: `build/evidence/product-foundation-next-01/digital-self-b2-import-entry-1440x900.png`
- Import candidate preview desktop: `build/evidence/product-foundation-next-01/digital-self-b2-import-preview-1440x900.png`
- Narrow preview: `C:\Users\46554\AppData\Local\Temp\dm-ds-refoundation-02-evidence\03-import-preview-before-write.png`

### Reference assessment

The reference establishes two valuable low-friction paths: ask the former AI for a compact memory summary and paste it, or upload an exported conversation archive. 兔机米 keeps both paths but adds controls that are necessary for an Owner-controlled Digital Self: local mechanical extraction, write-before preview, source attribution, conflict/sensitivity emphasis, explicit confirmation and cancellation. It does not copy the reference's 5 GB cloud-upload promise into the local Public Alpha.

### Audited flow

1. **Open import — healthy:** the existing Digital Self page exposes one clear “从其它 AI 或文件导入” action without creating a second memory product.
2. **Generate source summary — healthy:** the recommended path provides a copyable prompt asking the former AI to separate explicit statements, inference and possibly stale information, with evidence and last-seen time.
3. **Paste or choose file — healthy:** users can paste the summary or select TXT, Markdown, JSON, PDF, DOCX, PPTX, HTML, CSV and structurally recognizable ZIP exports.
4. **Extract locally — healthy:** ordinary documents reuse existing extractors; ZIP/JSON adapters perform only structural extraction, send recognizable user messages to the connected model and exclude assistant replies from the model input.
5. **Preview before write — healthy:** the candidate list shows grouping and attention state while `self.json` and `digital-self/sources` remain unchanged.
6. **Apply or cancel — healthy:** applying writes only unconfirmed material candidates plus the source copy; canceling leaves no Digital Self fact or source. Existing recognition is not silently overwritten.
7. **Disclose limits — healthy:** the UI states the 100 MB file and 200,000-character preview limits; truncation and unsupported archive structures return explicit notices.
8. **Responsive composition — healthy:** the import surface spans the centered content width on desktop, uses balanced summary/file cards, and stacks at narrow widths without horizontal overflow.

### Iteration history

- **Iteration 1 — failed:** import remained a one-click file write, with no summary path, archive support or pre-write review.
- **Iteration 2 — failed:** the new import surface stayed inside the left 2:1 content column, making the active task look left-heavy while the right side was empty during scroll.
- **Iteration 3 — passed:** the active import surface spans the centered Digital Self layout, returns the data/guide cards below it, and preserves the compact stacked narrow layout.

## B3.1 Identity layers audit

### Evidence

- Before: `artifacts/b3-1-design-audit/01-before-identity-layers.png`
- After desktop: `artifacts/b3-1-design-audit/02-after-identity-layers-1280x900.png`
- After medium: `artifacts/b3-1-design-audit/03-after-identity-layers-1024x768.png`
- After narrow: `artifacts/b3-1-design-audit/04-after-identity-layers-720x820.png`

### Audited flow

1. **Open My — healthy:** the identity projection reads the active Subject Package without creating another profile or identity store.
2. **Distinguish public name — healthy:** the display name is visually primary and explicitly states that names may repeat.
3. **Distinguish Tujimi ID — healthy:** the network handle remains “not opened” and says that a uniqueness service is required; a legacy local username cannot change this state.
4. **Register private contacts — healthy:** email and phone can be edited in the Owner form, then render as masked, unverified and Owner-only.
5. **Inspect Subject ID — healthy:** the package/protocol identifier is available in a secondary disclosure with a copy action and a warning that it is neither a Tujimi ID nor a public-search key.
6. **Inspect real-name state — healthy:** real-name verification remains a separate equal-level card with purpose, privacy and authority source; without a trusted receipt it says “not verified”.
7. **Responsive layout — healthy:** 1280 px and 1024 px keep balanced identity/verification columns; 720 px stacks the cards without horizontal overflow or hidden primary actions.

### Highest-impact findings addressed

- The old screen stated that a Tujimi ID was unavailable but did not expose the difference between Subject ID, private contacts and real-name authority.
- The new hierarchy keeps ordinary identity concepts visible while moving the technical Subject ID behind a disclosure, reducing the risk that users treat it as a social handle.
- Contact values are useful in the Owner form without becoming public-card content or fake verification evidence.

### Evidence limits

The screenshots prove visible hierarchy, wrapping and responsive composition. Keyboard traversal, screen-reader announcement order and OS clipboard permission still require dedicated accessibility/runtime checks; no screenshot can prove full accessibility compliance. This audit does not claim that an external uniqueness or KYC service is connected.

## B3.2C Development opening verification — 2026-12-04

- Local final screenshot: `build/evidence/product-foundation-b3-2c-local/formal-electron-opened.png`.
- Auth0 integration screenshot: `build/evidence/product-foundation-b3-2c-auth0/formal-electron-opened.png` (captured before the final persistent sandbox label was added).
- Final local 1280×900 capture visibly shows the issued handle, “已开通 · 开发沙箱”, the temporary-number explanation, private unregistered contact fields and independent “尚未认证” state. The two identity cards remain aligned without horizontal overflow.
- Local standard OIDC synthetic login waits 35 seconds before continuing through the real Electron entry, Relay HTTP, PostgreSQL and signed receipt. Opening and restart recovery passed. Auth0 also passed using the Owner-authorized Google session; it is not reported as a synthetic account.
- The callback page now states only that the callback was received and directs the user back to the app. A callback alone is not acceptance evidence.
- The original capture-only gate does not prove operating-system dispatch. A separate `product-foundation-b3-2c-local-system-browser` run now invokes the original shell.openExternal, observes the automatically opened Chrome tab, completes the local synthetic login/callback and verifies the Electron result and restart. Owner acceptance remains separate.
- The refreshed 1280×900 local screenshot shows the new “重新核验” button beside the sandbox handle; labels and actions stay within the identity card. The 720×820 formal Electron form regression also passes without horizontal overflow. Cancel/retry and refresh were exercised through the real app; refreshing preserves the handle and causes no identity mutation.
- At the December 4 checkpoint, the initial synthetic user's login remained pending after wrong-password events. No KYC, production number, permanent database or payment was enabled.

### December 5 external synthetic gate update

- A new disposable synthetic account passed Auth0's official connection test and fresh password login (dashboard login count 2 before the Electron gate). The old account and logs remain; its credential mismatch is not claimed resolved.
- `build/evidence/product-foundation-b3-2c-auth0-system-browser/external-gate-report.json` records a passing external synthetic gate at 06:16:35 UTC. Formal Electron opening, read-only receipt refresh and restart recovery passed; the database binding fingerprint matches the synthetic account and only one registration mutation occurred.
- Both OS-opened callbacks were inspected and display only the callback-received message. The final `formal-electron-opened.png` was visually reviewed at 1280×900: aligned identity cards, `gate_mxa0q0u6 · 已开通 · 开发沙箱`, a refresh button and the current-account verification message are visible; real-name verification remains `尚未认证`.
- Temporary database cleanup completed. This closes the external synthetic technical gate, not Owner visual acceptance or production/payment readiness.


## 2026-12-05 Account copy and contacts invitation review

Scope: account/settings entry, profile editing, identity status, invitation decisions and contact management. Current-run before capture: `build/evidence/product-foundation-b3-3/account-before.png`. Highest impact findings were duplicated identity labels/default “我” text, a full-size unavailable real-name card, and explanatory system terminology competing with edit actions. Prior screenshots/green tests were not treated as Owner acceptance.

Writing convention: one purpose per screen; name the object once; verb-first actions; short current state; explain constraints only at the relevant decision. Do not expose internal roadmap, authority or implementation terms in normal UI. Prefer “编辑资料 / 接受 / 拒绝 / 删除 / 拉黑 / 导出”. “测试” remains visible when a number is not production identity. Phone/email are private and unverified, with login/recovery limitations explained inside editing. Reference: [Apple HIG Writing](https://developer.apple.com/design/human-interface-guidelines/writing) and [Design principles](https://developer.apple.com/design/human-interface-guidelines/design-principles/).

Design: centered 880px content; one profile card; no duplicate page lead or redundant return action; independent real-name state in a short row; contact and technical details collapsed; no artificial equal 300px minimum card heights. Contact management is disclosed only when existing communication configuration or stored relationship data makes it useful. No synthetic service-configuration UI, dead search button or payment entry.

Current screenshots inspected: `account-formal-1280.png`, `account-formal-720.png`, `account-after.png`, `account-1024.png`, `account-720.png`, `contacts-added.png`, `contacts-request-720.png` under the evidence directory. Formal product-mode captures show a loaded avatar asset, clear primary edit action and no horizontal overflow. Reduced visible “我” usage comes from removing repeated content, not rewriting the product name or stored user identity. Technical-only status setters no longer overwrite the real-name projection.

Verified flows: edit/save/reopen profile with private contact hints; open/cancel test identity form; paste invitation without pairing; inspect safety code; accept and obtain actual reply invite; download and parse contacts JSON; restart and retain contact; block/unblock without automatic reconnection; reject new invitation; narrow-window operation. Download completion is observed before reading the file. Core regression also verifies actual encrypted Relay delivery, key-change rejection, safe duplicate decisions, cancelled outgoing retries and discarded unread cache after removal.

Validation: build pass; 11 unique core tests and 3 unique Electron tests pass, using isolated user data and synthetic peers. Invitation actions/download persistence use the actual product-mode Electron main/preload/runtime. Account projection and sandbox form tests use their existing isolated data fixtures. No model calls or real payment. This is developer validation, not Owner acceptance, full accessibility certification, production directory service or a packaged release.

Next: B3.3B persistent development service, verified handle/endpoint binding, online request and response; then direct messages. Invitation exchange is deliberately described as the current small step, never as completed online social networking.

## 2026-12-05 B3.3B: exact number lookup and online requests

Implemented in the same centered account/settings view. The main sequence is “添加联系人 → 兔机米号 → 查找 → 发送请求”; received requests show a nickname, the exact number and “接受 / 拒绝”. Technical trust checks remain in the service. The online flow does not ask users to paste keys, endpoints or invitation JSON. The existing manual flow remains available in its prior non-online configuration.

Request states distinguish pending local delivery, awaiting acceptance, declined and expired. A failed lookup leaves no send control. Unchanged polling results do not recreate focused controls; editing the query invalidates a previous result. Nickname and number occupy separate lines in narrow request rows. A missing nickname uses the issued number instead of leaking the internal default “我的数字之我”. Test identity labels remain visible.

Inspected current product-mode screenshots under `build/evidence/product-foundation-b3-3b/`: `lookup-1280.png`, `incoming-720.png`, `connected-1280.png`. The narrow account page scrolls vertically and has no horizontal overflow. Real UI actions verified profile naming, two independent standard OIDC sign-ins, missing-number feedback, search result, sending, receiving, accepting, automatic receipt and restart persistence. No JSON exchange was used for these two clients.

Eight integration scenario groups passed against real local PostgreSQL/Relay, including service restart, forged binding/proof rejection, old route isolation, pending outbox recovery, removal replay protection, freezing and binding changes. Twenty-one existing regression tests passed. The local development service and test applications stop after verification; durable test data is retained. This is developer validation, not Owner acceptance, production availability or a packaged release. Direct-message UI and system push notifications are subsequent work.

## 2026-12-05 B3.4: direct text messages

The accepted online contact has one action, “发消息”. A centered native dialog names the recipient, shows a quiet encryption label, and gives most space to messages. Short bubbles, secondary times/status and a compact composer replace explanatory panels. Retry actions are disclosed only for pending messages; the stop action states that already sent content cannot be recalled. Private messages never use the AI composer.

Inspected fresh formal Electron captures `build/evidence/product-foundation-b3-4/messages-1280.png` (1280×900) and `messages-720.png` (720×820). Recipient, reply, multiline text, status, input and actions fit without horizontal overflow. The dialog retains the existing cream/teal visual language and stays centered at both widths. Native dialog provides modal focus containment; Enter sends, Shift+Enter inserts a newline, and IME composition does not trigger sending.

Six actual local integration scenario groups passed at 2026-12-05 16:12 China time, including two separate formal-mode Electron clients, OIDC login, accepted online contacts, sending/replying, unread, signed delivery, restart catchup and inert HTML. Twenty-seven core regressions, one manual-contact Electron regression and seven contact-service regression groups also passed. Corrupt transcripts cannot produce delivery receipts, stranger receipts cannot change status, and an old connection cannot inject messages after re-adding. This is developer validation using synthetic local accounts, not Owner acceptance, production deployment or an updated installed version. No external model call or payment was made.

---

# Discover 0.4.0 design QA

- source visual truth path: `D:\Projects\Digital Me\.task-worktrees\my-page-release-20261201\docs\design\discover-0.4.0-selected-reference.png`
- implementation screenshot path: `D:\Projects\Digital Me\.task-worktrees\my-page-release-20261201\docs\design\discover-0.4.0-implementation.png`
- combined comparison path: `D:\Projects\Digital Me\.task-worktrees\my-page-release-20261201\docs\design\discover-0.4.0-comparison.png`
- viewport: native Electron window, 1166 × 813 logical/CSS pixels, light theme
- pixels and normalization: source 1487 × 1058; implementation 1166 × 813; source was aspect-preserved at 1142 × 813 and centered in an equal-height comparison pane; density was treated as 1× logical-pixel evidence
- state: personal Discover feed while the full ranking pass is still running; 2026-12-06 catalog results are visible; the recommendation adjustment is collapsed; no menu is open

## Full-view comparison evidence

The selected design and implementation both make the search field the first content control, remove the redundant page title and explanatory lead, keep management secondary, and use one continuous editorial reading flow with dividers instead of a card grid. The implementation preserves the app's existing desktop chrome and native menu bar, which explains the extra vertical chrome above the content area.

The selected design shows illustrative fixed topic chips and a generated hero image. The implementation intentionally keeps only the real product sections (`推荐` and `稍后看`) and groups low-frequency controls under `偏好与来源`; learning and entertainment breadth is chosen from personal evidence and available content instead of becoming hard-coded channels. The first-item image is content-dependent: the production layout promotes a real cover when one exists, but the captured first item did not provide one.

## Focused region evidence

A separate crop was not needed: the combined comparison preserves the complete search/toolbar region and the first two content rows at readable 1× implementation size. Those regions expose the typography, spacing, colors, copy, controls, dividers, and the primary external-browser action needed for this review.

## Required fidelity surfaces

- Fonts and typography: the existing Segoe UI/system Chinese stack remains consistent with the product shell. Search copy, metadata, headlines, body excerpts, reasons, and actions have distinct weights and line heights. Long headlines and excerpts clamp without overlap.
- Spacing and layout rhythm: the redundant title block is gone; search, compact toolbar, transient status, adjustment summary, and content rows form a clear vertical rhythm. Wide and narrow automated checks found one reading column and no overlap.
- Colors and visual tokens: warm background, green accent, muted metadata, borders, and active states reuse product tokens. Contrast and hierarchy remain legible in the captured light theme.
- Image quality and asset fidelity: no placeholder, emoji, CSS illustration, or fake image substitutes were added. Real supplied covers use the existing image path and aspect treatment; the captured leading item had no cover.
- Copy and content: the search hint carries the page context. The permanent `发现`, `看文章、图片、音频和视频`, and visible `为你发现` heading are removed. Card actions explicitly say `浏览器`. Learning and entertainment are both eligible recommendation domains.
- Icons: no new handcrafted SVG or text-glyph icon was introduced. Native disclosure markers and the existing overflow control are used. The reference search icon is an acceptable P3 omission because the search field and button remain unambiguous.
- Accessibility and states: semantic input, buttons, tabs, disclosure controls, and visible focus/active states remain. The 54px search controls and 38px secondary controls keep practical pointer targets.

## Findings and comparison history

### Pass 1 — blocked

- [P2] A live Douban excerpt exposed appended Draft.js `entityMap/blocks` JSON in the leading row. This visibly broke copy polish and made the implementation look less finished than the reference.
- Fix: added a renderer-only excerpt sanitizer that removes the structured editor tail while preserving the original card text for downstream actions. Added an Electron assertion covering the exact payload shape.

### Pass 2 — passed

- Post-fix screenshot shows the human-readable excerpt ending at `评价: 还行`; the JSON tail is absent.
- No actionable P0, P1, or P2 differences remain.
- P3/expected differences: the implementation omits the decorative search icon; real content may not supply a hero cover; `停止补充` appears only during an active background pass; native Electron/menu chrome is present; topic choice remains model/personal-evidence driven rather than fixed chips.

## Primary interactions and runtime evidence

- Navigated through the real `npm run dev` Electron entrance.
- Observed 2026-12-06 content through the 90-second page deadline; timeout stopped background work without reverting to the 2026-12-01 cache.
- Clicked `阅读原文 · 浏览器`; the Electron window stayed on Discover and Chrome opened the corresponding Douban page.
- Automated Electron coverage exercised search submit, refresh, audio-in-card playback, source-only media actions, 1280px and narrow responsive layouts, and uncaught page errors.
- Console/page errors checked: the Electron test recorded none.

final result: passed

---

# Discover 0.4.0 reliability and settings redesign QA — 2026-12-06

- source visual truth: `D:\Projects\Digital Me\.task-worktrees\my-page-release-20261201\docs\design\discover-0.4.0-selected-reference.png`
- current closed-state implementation: `D:\Projects\Digital Me\.task-worktrees\my-page-release-20261201\docs\design\discover-0.4.0-settings-closed.png`
- settings-open implementation: `D:\Projects\Digital Me\.task-worktrees\my-page-release-20261201\docs\design\discover-0.4.0-settings-open.png`
- narrow settings implementation: `D:\Projects\Digital Me\.task-worktrees\my-page-release-20261201\docs\design\discover-0.4.0-settings-open-narrow.png`
- search recovery implementation: `D:\Projects\Digital Me\.task-worktrees\my-page-release-20261201\docs\design\discover-0.4.0-search-recovery.png`
- normalized full-view comparison: `D:\Projects\Digital Me\.task-worktrees\my-page-release-20261201\docs\design\discover-0.4.0-settings-comparison.png`
- viewport and pixels: desktop implementation 1280 × 900 CSS px and 1280 × 900 captured pixels at device scale 1; narrow implementation 560 × 900 CSS px and 560 × 900 captured pixels; source 1487 × 1058 pixels, aspect-preserved to 1265 × 900 and centered in a 1280 × 900 comparison pane; combined comparison 2580 × 900 pixels with a 20 px separator
- state: representative personal feed with a real bitmap cover; settings closed, settings open, narrow settings open, and terminal search failure with retained recommendations. The fixed content fixture proves layout and interaction only; it is not a live-source availability claim.

## Full-view comparison evidence

The normalized comparison puts the selected reference and current implementation in one image. Both retain the warm canvas, green primary action, search-first hierarchy, leading image-and-text story, continuous editorial rows and visible `打开原文` actions. The current implementation intentionally removes the reference's fixed topic chips and exposes `换一批` beside search because the Owner explicitly asked for direct content and an immediate replacement action. `设置` remains neutral and visually secondary.

The implementation has a smaller product-system type scale and less decorative metadata than the illustrative reference. This is an intentional shell constraint rather than unresolved drift: content titles, source metadata, excerpts and actions remain clearly separated, and the first story remains the dominant content object.

## Focused region evidence

Separate settings-open captures were required because the source target does not specify the settings interaction. The desktop capture shows a 400 px grouped panel with four stable concepts: recommendation preference, saved content, sources and recent influence. The narrow capture shows the same hierarchy in a bounded bottom panel with its own visible `关闭` action. The recovery capture shows one concise failure explanation, `重新搜索` and `返回推荐`, followed by retained recommendations; no engineering terms or blank result page remain.

## Required fidelity surfaces

- Fonts and typography: the existing Segoe UI/system Chinese stack is unchanged. Group headings use a muted 13 px label, row titles use 14 px semibold text, descriptions use 12 px muted text, and the content headline remains the strongest type. No clipped or overlapping labels were found at 1280 or 560 px.
- Spacing and layout rhythm: empty runtime status no longer reserves permanent height. Search is followed directly by content when idle. The settings panel uses consistent 14–18 px group spacing and dividers; error actions sit directly under the single error line.
- Colors and visual tokens: warm background, green primary actions, muted metadata, neutral secondary buttons, dividers and focus/active states reuse existing product tokens. The settings panel does not introduce a competing accent surface.
- Image quality and asset fidelity: cards render only actual HTTPS cover data; the implementation does not create a fallback illustration. The QA fixture uses a real bitmap solely to exercise the production crop and 16:9 layout. Missing or failed images remove themselves instead of leaving a fake placeholder.
- Copy and content: reader-facing actions say `打开原文`, never `打开原页` or `浏览器`. Settings copy distinguishes a one-time recommendation adjustment from the optional `持续保留`. Runtime status and technical failure language are outside the settings information architecture and are rewritten for the user.
- Icons: no new handcrafted SVG, emoji, avatar, CSS illustration or placeholder icon was added. Text chevrons are limited to conventional settings-row disclosure affordances; every row also has a complete text label.
- Responsiveness and accessibility: search retains its hidden label; details, buttons, forms and headings remain semantic. Desktop controls retain 54 px targets. The 560 px settings panel remains inside the viewport and has a dedicated close control; automated layout checks found no overlap.

## Research-to-design rationale

Current Google Discover, YouTube, Apple News and Flipboard patterns separate immediate feed actions from durable preference management. The implementation follows the common structure instead of copying any one product: `换一批` and card-level `不喜欢` stay at the content surface, while saved items, explicit preferences, sources and recent-influence reset are grouped in settings. Transient runtime status is not treated as a setting.

## Findings and comparison history

### Pass 1 — blocked

- [P1] At 560 px the settings panel covered the original summary control and had no independent close action.
- [P2] The empty status container reserved a blank row between search and content.
- [P2] Terminal search failure repeated essentially the same message in both a status line and a bordered response box.
- [P2] The implementation said `阅读原文` while the current Owner instruction and selected reference use `打开原文`.

### Fixes made

- Added a visible `关闭` control inside the settings panel and automated viewport-bound and close-interaction checks.
- Removed permanent status height; spacing appears only while notice, progress or stop controls actually exist.
- Suppressed the duplicate generic failure response while retaining one explanation and two recovery actions.
- Unified article and image actions as `打开原文`.

### Pass 2 — passed

- Revised desktop, narrow and recovery captures show all P1/P2 findings resolved.
- No actionable P0, P1 or P2 visual issue remains. P3/expected differences are the product-system type scale and the absence of illustrative fixed topics that the Owner explicitly asked to remove.

## Primary interactions and runtime evidence

- Real Electron test opened and closed settings, verified the four settings groups, kept `换一批` outside settings, checked desktop and 560 px bounds, and closed the narrow panel from its internal close control.
- Search failure retained the previous seven fixture cards, exposed `重新搜索` and `返回推荐`, moved recovery controls into view, and removed `主链` / `候选链` / `RSS` terminology.
- Card opening, overflow actions, in-card audio playback, first-cover promotion, search submit, cancellation, refresh, scroll behavior and wide/narrow single-column layout were exercised.
- Build passed; 54 focused Discover/runtime regression tests passed; the formal Electron Discover test passed 1/1. The Electron page-error collector remained empty.

final result: passed

---

# Discover 0.4.0 follow-up design QA — 2026-12-06

- source visual truth: `D:\Projects\Digital Me\.task-worktrees\my-page-release-20261201\docs\design\discover-0.4.0-selected-reference.png`
- rendered implementation: `D:\Projects\Digital Me\.task-worktrees\my-page-release-20261201\docs\design\discover-0.4.0-implementation.png`
- full-view combined comparison: `D:\Projects\Digital Me\.task-worktrees\my-page-release-20261201\docs\design\discover-0.4.0-comparison.png`
- focused chat comparison: `D:\Projects\Digital Me\.task-worktrees\my-page-release-20261201\docs\design\chat-0.4.0-speaker-comparison.png`
- viewport and pixels: native Electron implementation 1488 × 1058 CSS px at device scale 1; implementation capture 1488 × 1058 px; source 1487 × 1058 px; combined comparison 2992 × 1094 px. The source was normalized by one horizontal pixel to an equal 1488 × 1058 comparison pane.
- state: Discover default recommendations with settings closed, a representative production-shaped content fixture, and a real HTTPS image loaded through the same card renderer. The fixture is visual evidence, not a claim about live source availability. The long-chat capture is a formal Electron stub conversation at 1440 × 900.

## Full-view comparison evidence

The latest Owner direction intentionally simplifies the selected reference: the visible topic chips, preference/source actions and batch action are no longer permanent top-level controls. The implementation now shows only the search field, its action, one settings entry and immediate content. The settings entry is visually secondary to search and remains closed by default. The first recommendation is a true image-and-text row, followed by a continuous editorial list. There is no extra page title, lead, permanent “为你发现” heading, recommendation note or toolbar competing above the content.

The combined image confirms that the warm canvas, green primary action, single reading column, dividers and first-row image proportions remain aligned with the selected visual direction. The current product uses its existing system Chinese/Segoe UI scale rather than copying the mock's larger illustrative typography. This is an expected product-system constraint and does not break hierarchy or readability.

## Focused region comparison evidence

The combined chat comparison places the Owner's problem screenshot and the new formal Electron capture in the same input. The prior circular user/assistant icons occupied the message gutter and visibly collided with the content hierarchy. The current implementation removes both icons and labels turns with plain `我` and `兔机米` text next to the time. The message body now begins on its own line with no icon overlap. A separate crop was unnecessary because both chat headers, message bodies and input area remain readable in the combined 2896 × 936 image.

## Required fidelity surfaces

- Fonts and typography: search, headline, metadata, excerpt and action weights remain distinct. The first headline has the largest content emphasis; subsequent rows step down consistently. Chat speaker labels are short text, not glyphs, and do not crowd the body.
- Spacing and layout rhythm: search and settings share one 54 px control row. Content begins immediately below it. The first image uses 16:9 treatment and aligns with the text column; later rows use consistent separators and vertical spacing. Automated wide/narrow checks found no overlap.
- Colors and tokens: warm background, green accent, muted metadata and line dividers reuse the existing product tokens. The settings action is intentionally neutral so it does not compete with search.
- Image quality and asset fidelity: the implementation does not generate or fabricate a fallback image. It only promotes a card when an actual HTTPS cover is available; otherwise the original content order remains image-free. The QA capture used a real loaded landscape image and preserved 16:9 crop without stretching.
- Copy and content (historical pass): `浏览器` was removed from reader-facing actions. The later reliability/settings pass supersedes this copy with `打开原文` and moves the immediate `换一批` action back beside search while keeping durable preference/source management in settings.
- Icons and shortcuts: no new handcrafted icon, text glyph, emoji, CSS illustration or placeholder asset was introduced. The chat avatars were removed rather than replaced with another decorative mark.
- Responsiveness and accessibility: the search input keeps an explicit hidden label; settings is a semantic disclosure; its buttons retain names and focusability. At narrow width, image rows collapse to one column and actions return below the text. The formal chat test covered 1440 × 900, 1024 × 768 and 720 × 820 without horizontal overflow.

## Findings and comparison history

### Pass 1 — blocked by Owner feedback

- [P1] Discover still exposed a second permanent toolbar and recommendation note, keeping attention away from search and content.
- [P1] The first visible recommendation could be text-only even when another selected card had a real image.
- [P2] External actions appended the implementation term `浏览器` to normal reader copy.
- [P1] Circular chat icons could overlap the text region in the formal conversation layout.

### Fixes made

- Replaced the toolbar with one `设置` disclosure after the search action. Moved recommendation/later, batch refresh, adjustment, preference, sources, cancel and non-critical state copy into it.
- Kept date ordering for the remaining feed while promoting the first already-selected card that supplies a real cover to the leading image-and-text position. No image is invented when the selected set has none.
- Removed the `· 浏览器` suffix while retaining the separate-system-browser opening behavior.
- Removed turn avatar elements and changed the user label from `你` to `我`; assistant turns use the `兔机米` text label.

### Pass 2 — passed

- The revised full-view comparison shows only search, settings and content above the fold; the first row is image-and-text.
- The focused chat comparison shows text labels with no avatar overlap.
- No actionable P0, P1 or P2 visual difference remains. Dynamic content density and the selected reference's illustrative tags are expected differences, not missing fixed UI.

## Primary interactions and runtime evidence

- Historical Electron evidence opened and closed settings and exercised card actions, playback, search, refresh and cancellation. The superseding reliability/settings pass above verifies `换一批` is directly visible and settings contains only durable management concepts.
- Real Electron long-conversation test sent ten user turns, verified every turn uses `我` / `兔机米` text with zero avatar elements, switched conversations and checked desktop/tablet/narrow layouts.
- Build passed; 47 Discover/runtime regression tests passed; Discover Electron 1/1 and chat Electron 1/1 passed. The Electron page-error collector remained empty.
- External links still open through the existing separate system-browser path. Video authentication continuity is documented as a future mobile-first plan, not claimed implemented in this screen.

final result: passed
