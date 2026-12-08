'use strict';
/**
 * 对话：统一产品表面。只投影 talk 命令。
 */
(function () {
  const rendererScriptUrl = document.currentScript && document.currentScript.src;
  const pendingPaths = [];
  let contentContext = null;
  const TALK_TIMEOUT_NOTICE = '请求超时，模型在限定时间内没有返回。可重试。';
  const DEFAULT_PROGRESS_TEXT = '正在理解你的请求';
  let sendGeneration = 0;
  let viewEpoch = 0;
  let sending = false;

  function api() {
    return window.digitalMe;
  }

  function talkUiDeadlineMs() {
    const client = api();
    const n = Number(client && client.talkUiDeadlineMs);
    return Number.isFinite(n) && n > 0 ? n : 620_000;
  }

  function $(id) {
    return document.getElementById(id);
  }

  function basename(filePath) {
    const raw = String(filePath || '').replace(/\\/g, '/');
    const parts = raw.split('/');
    return parts[parts.length - 1] || raw;
  }

  async function currentSessionId() {
    const client = api();
    if (!client || !client.conversation || typeof client.conversation.listSessions !== 'function') {
      return '';
    }
    try {
      const listed = await client.conversation.listSessions();
      return String((listed && listed.currentId) || '');
    } catch (_err) {
      return '';
    }
  }

  function showSessionAside() {
    const el = $('chat-session-aside');
    if (!el) return;
    el.hidden = false;
    el.removeAttribute('hidden');
  }

  function facingError(err) {
    const raw = String((err && err.message) || err || '').trim();
    if (!raw) return '这次没能完成。';
    if (/aborted|用户取消|已取消|request aborted/i.test(raw)) {
      return '已取消。';
    }
    if (/timeout after|请求超时|AbortError|ETIMEDOUT|TalkTimeout|超时/i.test(raw)) {
      return TALK_TIMEOUT_NOTICE;
    }
    if (/免费 AI 额度已经用完|ALLOWANCE_EXHAUSTED/i.test(raw)) {
      return '兔机米提供的免费 AI 额度已经用完。';
    }
    if (/budget|max_budget|额度已用完|Budget has been exceeded|quota/i.test(raw) || /\b429\b/.test(raw)) {
      return '你的 AI 使用额度已用完。';
    }
    if (/codex/i.test(raw) && /HTTP|ECONN|ENOTFOUND|unavailable|不可用|403|404/i.test(raw)) {
      return '这次没有做成。请稍后再试。';
    }
    if (/ECONN|ENOTFOUND|fetch failed|network/i.test(raw)) {
      return '这次没能连上。请检查网络后重试。';
    }
    if (/HTTP|status code|adapter|cap_|stack|ENOENT|Error invoking|runtime|provider|executor|IPC/i.test(raw)) {
      return '这次没有做成。请稍后再试。';
    }
    return raw;
  }

  function setNotice(text) {
    const el = $('chat-status');
    if (el) el.textContent = text || '';
    syncConnectAiAction(text);
  }

  function needsConnectAiNotice(text) {
    return /需要先连接 AI 能力|免费 AI 额度已经用完/.test(String(text || ''));
  }

  function syncConnectAiAction(text) {
    const btn = $('btn-talk-connect-ai');
    if (!btn) return;
    const show = needsConnectAiNotice(text);
    btn.hidden = !show;
    if (show) {
      btn.removeAttribute('hidden');
      btn.textContent = /免费 AI 额度已经用完/.test(String(text || ''))
        ? '使用自己的 AI 服务'
        : '连接 AI';
    } else btn.setAttribute('hidden', '');
  }

  function openAiSettings() {
    if (typeof window.openDigitalMeAiSettings === 'function') {
      window.openDigitalMeAiSettings();
      return;
    }
    const openBtn = document.getElementById('btn-open-settings');
    if (openBtn) openBtn.click();
  }

  function bindConnectAi() {
    const btn = $('btn-talk-connect-ai');
    if (!btn || btn.dataset.bound) return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', () => {
      if (typeof window.openDigitalMeAiSettings === 'function') {
        window.openDigitalMeAiSettings({ byok: /使用自己的 AI 服务/.test(btn.textContent || '') });
        return;
      }
      openAiSettings();
    });
  }

  function setCancelVisible(show) {
    const el = $('btn-chat-cancel');
    if (!el) return;
    el.hidden = !show;
    if (show) el.removeAttribute('hidden');
    else el.setAttribute('hidden', '');
  }

  let assistantRoleName = '兔机米';

  function applyBrand(brand) {
    if (!brand || !brand.strings) return;
    const s = brand.strings;
    if (s.assistantRole) assistantRoleName = s.assistantRole;
    const title = document.querySelector('#panel-chat .page-title');
    if (title && s.talkTitle) title.textContent = s.talkTitle;
    const lead = document.querySelector('#panel-chat .page-lead p, #panel-chat .page-lead');
    if (lead && s.talkLead && lead.tagName === 'P') lead.textContent = s.talkLead;
    const label = document.querySelector('label[for="chat-input"]');
    if (label && s.talkLabel) label.textContent = s.talkLabel;
  }

  function hideLegacyChrome() {
    const hideIds = [
      'first-value',
      'growth-guide-actions',
      'btn-chat-to-task',
      'btn-chat-retry',
      'chat-context',
    ];
    for (const id of hideIds) {
      const el = $(id);
      if (!el) continue;
      el.hidden = true;
      el.setAttribute('hidden', '');
    }
    showSessionAside();
    const brand = window.__digitalMeBrand;
    if (brand) applyBrand(brand);
    else {
      const title = document.querySelector('#panel-chat .page-title');
      if (title) title.textContent = '对话';
      const label = document.querySelector('label[for="chat-input"]');
      if (label) label.textContent = '告诉兔机米';
    }
    const lead = document.querySelector('#panel-chat .page-lead');
    if (lead) lead.hidden = true;
    if (!sending) setCancelVisible(false);
  }

  function autosizeInput() {
    const input = $('chat-input');
    if (!input) return;
    input.style.height = 'auto';
    const maxPx = Math.min(Math.round(window.innerHeight * 0.42), 360);
    const next = Math.min(Math.max(input.scrollHeight, 52), maxPx);
    input.style.height = next + 'px';
  }

  function bindAutosize() {
    const input = $('chat-input');
    if (!input || input.dataset.autosizeBound) return;
    input.dataset.autosizeBound = '1';
    input.addEventListener('input', autosizeInput);
    window.addEventListener('resize', autosizeInput);
    autosizeInput();
  }

  function bindComposerKeys() {
    const input = $('chat-input');
    const send = $('btn-chat-send');
    if (!input || input.dataset.sendKeyBound) return;
    input.dataset.sendKeyBound = '1';
    input.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' || ev.shiftKey) return;
      if (ev.isComposing || ev.keyCode === 229) return;
      ev.preventDefault();
      if (send && !send.disabled) send.click();
    });
  }

  async function refreshSessions() {
    if (typeof window.refreshChatSessions === 'function') {
      await window.refreshChatSessions();
    }
  }

  async function onSessionChange() {
    viewEpoch += 1;
    sendGeneration += 1;
    sending = false;
    setCancelVisible(false);
    const send = $('btn-chat-send');
    if (send) send.disabled = false;
    pendingPaths.length = 0;
    contentContext = null;
    renderContentContext();
    renderChips();
    lastView = { turns: [] };
    await refresh();
  }

  function renderContentContext() {
    const el = $('talk-content-context');
    if (!el) return;
    el.textContent = '';
    if (!contentContext || !contentContext.title) {
      el.hidden = true;
      el.setAttribute('hidden', '');
      return;
    }
    el.hidden = false;
    el.removeAttribute('hidden');
    const text = document.createElement('span');
    text.textContent = '正在讨论：' + contentContext.title;
    el.appendChild(text);
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'ghost';
    clear.textContent = '移除待带入对象';
    clear.addEventListener('click', () => {
      contentContext = null;
      renderContentContext();
    });
    el.appendChild(clear);
  }

  function setContentContext(next) {
    contentContext = next && typeof next === 'object' ? next : null;
    renderContentContext();
  }

  function withContentContext(text) {
    if (!contentContext) return text;
    const lines = [
      '【正在讨论的内容】',
      contentContext.contentId ? 'contentId: ' + contentContext.contentId : '',
      '标题：' + (contentContext.title || ''),
      contentContext.contentType ? '类型：' + contentContext.contentType : '',
      contentContext.source ? '来源：' + contentContext.source : '',
      contentContext.canonicalUrl ? '链接：' + contentContext.canonicalUrl : '',
      contentContext.summary ? '摘要：' + String(contentContext.summary).slice(0, 600) : '',
    ].filter(Boolean);
    const body = String(text || '').trim();
    return body ? lines.join('\n') + '\n\n' + body : lines.join('\n');
  }

  function renderChips() {
    const list = $('talk-attach-chips');
    if (!list) return;
    list.textContent = '';
    if (!pendingPaths.length) {
      list.hidden = true;
      list.setAttribute('hidden', '');
      return;
    }
    list.hidden = false;
    list.removeAttribute('hidden');
    pendingPaths.forEach((filePath, index) => {
      const li = document.createElement('li');
      li.className = 'talk-attach-chip';
      const name = document.createElement('span');
      name.textContent = basename(filePath);
      li.appendChild(name);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'ghost';
      remove.textContent = '×';
      remove.setAttribute('aria-label', '移除这次上下文 ' + basename(filePath));
      remove.addEventListener('click', () => {
        pendingPaths.splice(index, 1);
        renderChips();
      });
      li.appendChild(remove);
      list.appendChild(li);
    });
  }

  function addPaths(paths) {
    for (const item of paths || []) {
      const p = String(item || '').trim();
      if (p && pendingPaths.indexOf(p) < 0) pendingPaths.push(p);
    }
    renderChips();
  }

  function closeAttachMenu() {
    const menu = $('talk-attach-menu');
    if (menu) menu.open = false;
  }

  function resultFiles(turn) {
    if (turn && turn.result && turn.result.path) {
      return [{ title: turn.result.title || basename(turn.result.path), path: turn.result.path }];
    }
    return [];
  }

  function appendResultCard(li, file) {
    const card = document.createElement('div');
    card.className = 'talk-result-card';
    const note = document.createElement('p');
    note.className = 'talk-result-note';
    note.textContent = '这次完成的结果';
    card.appendChild(note);
    const title = document.createElement('p');
    title.className = 'talk-result-name';
    title.textContent = file.title || basename(file.path);
    card.appendChild(title);
    const actions = document.createElement('div');
    actions.className = 'talk-result-actions';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'primary talk-result-open';
    open.textContent = '打开';
    open.addEventListener('click', () => {
      const client = api();
      if (client && typeof client.openPath === 'function') {
        void client.openPath(file.path).then((out) => {
          if (out && out.opened === false && typeof client.revealPath === 'function') {
            void client.revealPath(file.path);
            setNotice('文件未能直接打开，已在文件夹中显示。');
            return;
          }
          setNotice('已打开 ' + (file.title || basename(file.path)) + '。');
        }).catch(() => setNotice('文件未能打开。'));
      } else if (client && typeof client.revealPath === 'function') {
        void client.revealPath(file.path);
      }
    });
    const reveal = document.createElement('button');
    reveal.type = 'button';
    reveal.className = 'ghost talk-result-reveal';
    reveal.textContent = '在文件夹中显示';
    reveal.addEventListener('click', () => {
      const client = api();
      if (client && typeof client.revealPath === 'function') {
        void client.revealPath(file.path);
      }
    });
    actions.appendChild(open);
    actions.appendChild(reveal);
    card.appendChild(actions);
    li.appendChild(card);
  }

  let lastView = { turns: [] };

  function turnDateKey(value) {
    const date = new Date(value || '');
    if (!Number.isFinite(date.getTime())) return '';
    const pad = (part) => String(part).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function turnTime(value) {
    const date = new Date(value || '');
    if (!Number.isFinite(date.getTime())) return '';
    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  function appendDateDivider(list, dateKey) {
    if (!dateKey) return;
    const divider = document.createElement('li');
    divider.className = 'chat-date-divider';
    const label = document.createElement('span');
    label.textContent = dateKey;
    divider.appendChild(label);
    list.appendChild(divider);
  }

  function createTurnElement(turn) {
    const li = document.createElement('li');
    const isAutomation = turn.origin === 'automation';
    const isUser = turn.role === 'user' && !isAutomation;
    li.className = isAutomation
      ? 'chat-turn chat-turn-automation'
      : isUser ? 'chat-turn chat-turn-user' : 'chat-turn chat-turn-assistant';

    const avatar = isUser ? document.createElement('span') : document.createElement('img');
    avatar.className = isUser ? 'talk-avatar talk-avatar-user ui-icon' : 'talk-avatar talk-avatar-assistant';
    if (isUser) {
      avatar.textContent = '\uE77B';
      avatar.setAttribute('aria-hidden', 'true');
    } else {
      avatar.src = new URL('assets/brand-mark.svg', rendererScriptUrl || document.baseURI).href;
      avatar.alt = '';
      avatar.setAttribute('aria-hidden', 'true');
    }
    li.appendChild(avatar);

    const meta = document.createElement('div');
    meta.className = 'talk-turn-meta';
    const role = document.createElement('p');
    role.className = 'talk-role';
    role.textContent = isAutomation ? '自动化' : isUser ? '你' : assistantRoleName;
    meta.appendChild(role);
    const time = turnTime(turn.at);
    if (time) {
      const timeEl = document.createElement('time');
      timeEl.className = 'talk-time';
      timeEl.dateTime = String(turn.at || '');
      timeEl.textContent = time;
      meta.appendChild(timeEl);
    }
    li.appendChild(meta);

    const p = document.createElement('p');
    p.className = 'chat-text';
    p.textContent = turn.text || '';
    li.appendChild(p);
    for (const file of resultFiles(turn)) appendResultCard(li, file);
    return li;
  }

  function createPaymentOfferElement(offer) {
    const li = document.createElement('li');
    li.className = 'talk-payment-offer';
    li.setAttribute('aria-label', '沙箱报价');
    const heading = document.createElement('p');
    heading.className = 'talk-payment-offer-heading';
    heading.textContent = '沙箱报价 · 尚未下单';
    li.appendChild(heading);
    const price = document.createElement('p');
    price.className = 'talk-payment-offer-price';
    price.textContent = `${offer.service} · ${offer.amount}`;
    li.appendChild(price);
    const merchant = document.createElement('p');
    merchant.className = 'talk-payment-offer-detail';
    merchant.textContent = `测试商家 ${offer.merchantId}`;
    li.appendChild(merchant);
    const terms = document.createElement('details');
    terms.className = 'talk-payment-offer-terms';
    const summary = document.createElement('summary');
    summary.textContent = '交付和退款说明';
    terms.appendChild(summary);
    for (const text of [offer.deliveryTerms, offer.refundTerms]) {
      const line = document.createElement('p');
      line.textContent = text;
      terms.appendChild(line);
    }
    li.appendChild(terms);
    const expiry = document.createElement('p');
    expiry.className = 'talk-payment-offer-detail';
    const parsed = new Date(offer.expiresAt);
    expiry.textContent = Number.isFinite(parsed.valueOf())
      ? `有效至 ${parsed.toLocaleString('zh-CN')}` : '报价有效期未确认';
    li.appendChild(expiry);
    if (offer.canPurchase) {
      const note = document.createElement('p');
      note.className = 'talk-payment-offer-detail';
      note.textContent = '仅限 PayPal 沙箱虚拟资金，不扣真钱。';
      li.appendChild(note);
      const pay = document.createElement('button');
      pay.type = 'button';
      pay.className = 'primary talk-payment-action';
      pay.textContent = '前往测试付款';
      pay.addEventListener('click', () => { void handlePaymentAction('confirm', offer.offerExecutionId); });
      li.appendChild(pay);
    }
    return li;
  }

  function createPaymentAttemptElement(attempt) {
    const li = document.createElement('li');
    li.className = 'talk-payment-offer';
    li.setAttribute('aria-label', '沙箱订单');
    const title = document.createElement('p');
    title.className = 'talk-payment-offer-heading';
    title.textContent = '沙箱订单';
    li.appendChild(title);
    const detail = document.createElement('p');
    detail.className = 'talk-payment-offer-price';
    detail.textContent = `${attempt.service} · ${attempt.amount}`;
    li.appendChild(detail);
    const note = document.createElement('p');
    note.className = 'talk-payment-offer-detail';
    note.textContent = attempt.canCheck
      ? '只查询这一笔测试订单，不会重新下单。'
      : '测试商家暂未连接，连接后可继续查询这笔订单。';
    li.appendChild(note);
    if (attempt.canCheck) {
      const reopen = document.createElement('button');
      reopen.type = 'button';
      reopen.className = 'ghost talk-payment-action';
      reopen.textContent = '打开测试收银台';
      reopen.addEventListener('click', () => { void handlePaymentAction('confirm', attempt.offerExecutionId); });
      li.appendChild(reopen);
      const check = document.createElement('button');
      check.type = 'button';
      check.className = 'ghost talk-payment-action';
      check.textContent = '检查付款结果';
      check.addEventListener('click', () => { void handlePaymentAction('status', attempt.offerExecutionId); });
      li.appendChild(check);
    }
    return li;
  }

  function createPaymentRefundElement(refund) {
    const li = document.createElement('li');
    li.className = 'talk-payment-offer';
    li.setAttribute('aria-label', '测试退款');
    const title = document.createElement('p');
    title.className = 'talk-payment-offer-heading';
    title.textContent = refund.status === 'refunded' ? '测试退款已完成'
      : refund.status === 'requested' ? '测试退款申请已提交' : '测试订单可申请退款';
    li.appendChild(title);
    const detail = document.createElement('p');
    detail.className = 'talk-payment-offer-detail';
    detail.textContent = '仅退回 PayPal 沙箱虚拟资金 USD 1.00。';
    li.appendChild(detail);
    if (refund.canUse && refund.status !== 'refunded') {
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'ghost talk-payment-action';
      action.textContent = refund.status === 'requested' ? '检查退款结果' : '申请测试退款';
      action.addEventListener('click', () => { void handlePaymentAction(
        refund.status === 'requested' ? 'refund_status' : 'refund', refund.offerExecutionId); });
      li.appendChild(action);
    }
    return li;
  }

  function renderView(view, pending) {
    const list = $('chat-turns');
    const empty = $('chat-empty');
    if (!list) return;
    if (view) lastView = view;
    list.textContent = '';
    const turns = (lastView && lastView.turns) || [];
    let currentDate = '';
    for (const turn of turns) {
      const dateKey = turnDateKey(turn.at);
      if (dateKey && dateKey !== currentDate) {
        appendDateDivider(list, dateKey);
        currentDate = dateKey;
      }
      list.appendChild(createTurnElement(turn));
    }
    if (!pending && lastView && lastView.paymentOffer) {
      list.appendChild(createPaymentOfferElement(lastView.paymentOffer));
    }
    if (!pending && lastView && lastView.paymentAttempt) {
      list.appendChild(createPaymentAttemptElement(lastView.paymentAttempt));
    }
    if (!pending && lastView && lastView.paymentRefund) {
      list.appendChild(createPaymentRefundElement(lastView.paymentRefund));
    }
    if (pending && pending.userText) {
      const pendingAt = new Date().toISOString();
      const pendingDate = turnDateKey(pendingAt);
      if (pendingDate && pendingDate !== currentDate) appendDateDivider(list, pendingDate);
      list.appendChild(createTurnElement({ role: 'user', text: pending.userText, at: pendingAt }));
      if (!pending.failed) {
        const wait = createTurnElement({ role: 'assistant', text: pending.doingText || DEFAULT_PROGRESS_TEXT, at: pendingAt });
        wait.classList.add('talk-processing');
        wait.setAttribute('data-talk-processing', '1');
        wait.setAttribute('role', 'status');
        wait.setAttribute('aria-live', 'polite');
        wait.setAttribute('aria-label', '当前进度');
        const waitText = wait.querySelector('.chat-text');
        waitText.setAttribute('data-talk-doing', '1');
        list.appendChild(wait);
      }
    }
    const hasTurns = turns.length > 0 || !!(pending && pending.userText);
    if (empty) {
      empty.hidden = hasTurns;
      if (empty.hidden) empty.setAttribute('hidden', '');
      else empty.removeAttribute('hidden');
    }
    if (!pending) setNotice((lastView && lastView.notice) || '');
    list.scrollTop = list.scrollHeight;
  }

  function setDoingText(text) {
    const el = document.querySelector('[data-talk-doing]');
    if (el) el.textContent = text;
  }

  function progressText(stage) {
    if (stage === 'request_started' || stage === 'reasoning') return '正在理解你的请求';
    if (stage === 'searching') return '正在搜索公开来源';
    if (stage === 'reading_source') return '正在读取来源正文';
    if (stage === 'answering') return '正在整理结果';
    if (stage === 'waiting_permission') return '等待你确认访问范围';
    if (stage === 'cancelled') return '已取消';
    if (stage === 'failed') return '本次处理未完成';
    return '';
  }

  function bindCapabilityProgress() {
    const client = api();
    if (!client || typeof client.onCapabilityProgress !== 'function' || document.documentElement.dataset.talkProgressBound) return;
    document.documentElement.dataset.talkProgressBound = '1';
    client.onCapabilityProgress((event) => {
      if (!event || event.surface !== 'talk') return;
      if (String(event.requestId || '') !== 'talk_' + sendGeneration) return;
      const text = progressText(String(event.stage || ''));
      if (!text) return;
      setDoingText(text);
    });
  }

  async function invokeTalk(payload) {
    const client = api();
    if (!client || typeof client.invoke !== 'function') {
      throw new Error('应用命令通道不可用');
    }
    return client.invoke('talk', payload);
  }

  async function handlePaymentAction(kind, offerExecutionId) {
    if (sending || !offerExecutionId) return;
    const sessionAtClick = await currentSessionId();
    const epoch = viewEpoch;
    sending = true;
    const buttons = document.querySelectorAll('.talk-payment-action');
    buttons.forEach(button => { button.disabled = true; });
    setNotice(kind === 'confirm' ? '正在准备测试收银台…'
      : kind === 'status' ? '正在核对这笔测试订单…' : '正在核对测试退款…');
    try {
      const result = await invokeTalk({ paymentAction: { kind, offerExecutionId } });
      if (epoch !== viewEpoch || (sessionAtClick && sessionAtClick !== await currentSessionId())) return;
      renderView(result && result.view);
    } catch (err) {
      if (epoch === viewEpoch) {
        await refresh();
        setNotice(facingError(err));
      }
    } finally {
      sending = false;
      buttons.forEach(button => { button.disabled = false; });
    }
  }

  async function refresh() {
    hideLegacyChrome();
    bindAutosize();
    bindComposerKeys();
    bindAttach();
    renderChips();
    try {
      const result = await invokeTalk({});
      renderView(result && result.view);
      await refreshSessions();
    } catch (err) {
      setNotice(facingError(err));
    }
  }

  function cancelSend() {
    if (!sending) return;
    sendGeneration += 1;
    viewEpoch += 1;
    sending = false;
    setCancelVisible(false);
    const send = $('btn-chat-send');
    if (send) send.disabled = false;
    const client = api();
    if (client && client.conversation && typeof client.conversation.cancel === 'function') {
      void client.conversation.cancel();
    }
    renderView(lastView);
    setNotice('已取消。');
  }

  async function handleSend(text, extra) {
    hideLegacyChrome();
    const input = $('chat-input');
    const send = $('btn-chat-send');
    const trimmed = String(text || '').trim();
    const paths = extra && Array.isArray(extra.contextPaths) ? extra.contextPaths.slice() : pendingPaths.slice();
    if (!trimmed && !paths.length) {
      setNotice('请先写一句话。');
      return;
    }
    if (input) {
      input.value = '';
      autosizeInput();
    }
    pendingPaths.length = 0;
    renderChips();
    const sessionAtSend = await currentSessionId();
    const epoch = viewEpoch;
    const generation = ++sendGeneration;
    sending = true;
    setNotice('');
    setCancelVisible(true);
    if (send) send.disabled = true;
    const pendingText =
      paths.length && trimmed
        ? `${trimmed}\n\n（${paths.map(basename).join('、')}）`
        : trimmed;
    renderView(lastView, { userText: pendingText, doingText: DEFAULT_PROGRESS_TEXT });
    let watchdog = 0;
    try {
    const payload = { text: contentContext && contentContext.contentIds ? trimmed : withContentContext(trimmed), requestId: 'talk_' + generation };
    if (contentContext && contentContext.contentIds) payload.contentIds = contentContext.contentIds.slice();
    if (paths.length) payload.contextPaths = paths;
      const result = await Promise.race([
        invokeTalk(payload),
        new Promise((_, reject) => {
          watchdog = setTimeout(() => reject(new Error(TALK_TIMEOUT_NOTICE)), talkUiDeadlineMs());
        }),
      ]);
      // 已切到其它对话：结果已落盘，返回该对话时 refresh 可见。
      if (epoch !== viewEpoch) return;
      const still = await currentSessionId();
      if (sessionAtSend && still && still !== sessionAtSend) return;
      if (generation !== sendGeneration) return;
      renderView(result && result.view);
      contentContext = null;
      renderContentContext();
      await refreshSessions();
    } catch (err) {
      if (epoch !== viewEpoch) return;
      if (generation !== sendGeneration) return;
      // 后端可能已在超时路径落盘最终回复；再读一次 Thread，避免「文件已成但界面只剩超时」。
      try {
        const recovered = await invokeTalk({});
        const turns = recovered && recovered.view && recovered.view.turns;
        const prevLen = (lastView && lastView.turns && lastView.turns.length) || 0;
        if (Array.isArray(turns) && turns.length > prevLen) {
          renderView(recovered.view);
          if (!(recovered.view && recovered.view.notice)) setNotice(facingError(err));
          return;
        }
      } catch (_recoverErr) {
        /* 恢复失败仍走原错误展示 */
      }
      renderView(lastView, { userText: pendingText, failed: true });
      setNotice(facingError(err));
    } finally {
      if (watchdog) clearTimeout(watchdog);
      if (epoch === viewEpoch && generation === sendGeneration) {
        sending = false;
        setCancelVisible(false);
        if (send) send.disabled = false;
      }
    }
  }

  async function pickFiles() {
    const client = api();
    closeAttachMenu();
    if (!client || !client.dialogs || typeof client.dialogs.pickOpenFiles !== 'function') return;
    const picked = await client.dialogs.pickOpenFiles();
    addPaths(Array.isArray(picked) ? picked : []);
  }

  async function pickFolder() {
    const client = api();
    closeAttachMenu();
    if (!client || !client.dialogs || typeof client.dialogs.pickOpenDirectory !== 'function') return;
    const picked = await client.dialogs.pickOpenDirectory();
    if (picked) addPaths([picked]);
  }

  function bindAttach() {
    const fileBtn = $('btn-talk-attach-file');
    const folderBtn = $('btn-talk-attach-folder');
    if (fileBtn && !fileBtn.dataset.bound) {
      fileBtn.dataset.bound = '1';
      fileBtn.addEventListener('click', () => {
        void pickFiles();
      });
    }
    if (folderBtn && !folderBtn.dataset.bound) {
      folderBtn.dataset.bound = '1';
      folderBtn.addEventListener('click', () => {
        void pickFolder();
      });
    }
  }

  window.TalkPage = {
    refresh: refresh,
    handleSend: handleSend,
    cancel: cancelSend,
    onSessionChange: onSessionChange,
    pendingPaths: pendingPaths,
    addContextPaths: addPaths,
    attachFiles: pickFiles,
    attachFolder: pickFolder,
    applyBrand: applyBrand,
    setContentContext: setContentContext,
  };

  function bindFolderAccess() {
    const client = api();
    const box = $('folder-access-dialog');
    if (!client || typeof client.onFolderAccess !== 'function' || !box || box.dataset.bound) return;
    box.dataset.bound = '1';
    let currentId = '';
    const hide = () => {
      currentId = '';
      box.hidden = true;
    };
    client.onFolderAccess((info) => {
      if (!info || !info.id) {
        hide();
        return;
      }
      currentId = String(info.id);
      const message = $('folder-access-message');
      const pathEl = $('folder-access-path');
      if (message) message.textContent = `允许访问${info.label || '这个文件夹'}？`;
      if (pathEl) pathEl.textContent = String(info.path || '');
      box.hidden = false;
    });
    const reply = (allowed) => {
      if (!currentId) return;
      const id = currentId;
      hide();
      if (typeof client.replyFolderAccess === 'function') client.replyFolderAccess(id, allowed);
    };
    const allow = $('btn-folder-allow');
    const deny = $('btn-folder-deny');
    if (allow) allow.addEventListener('click', () => reply(true));
    if (deny) deny.addEventListener('click', () => reply(false));
  }

  function start() {
    hideLegacyChrome();
    bindAutosize();
    bindComposerKeys();
    bindAttach();
    bindConnectAi();
    bindFolderAccess();
    bindCapabilityProgress();
    void refresh();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
