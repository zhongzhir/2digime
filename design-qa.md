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
