/* 联系人是现有 peers.json 的界面投影，不在浏览器另存关系。 */
(function () {
  const $ = (id) => document.getElementById(id);
  const panel = $('contacts-panel');
  if (!panel) return;
  let book = null;
  let busy = false;
  let online = false;
  let rendered = '';
  const notice = (text) => { $('contacts-notice').textContent = text; };
  const invoke = (action, input = {}) => window.digitalMe.invoke('subject.communicate', { action, ...input });

  function button(label, action) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = 'ghost';
    node.textContent = label;
    node.addEventListener('click', () => run(action));
    return node;
  }

  async function run(action) {
    if (busy) return;
    busy = true;
    notice('');
    panel.querySelectorAll('button').forEach((item) => { item.disabled = true; });
    try { await action(); } catch (error) {
      if (!book) {
        panel.hidden = false;
        panel.open = true;
        $('contacts-empty').hidden = true;
        $('btn-contact-add').hidden = true;
      }
      const transportPrefix = "Error invoking remote method 'command:invoke': Error: ";
      const rawMessage = String(error?.message || '');
      const message = rawMessage.startsWith(transportPrefix) ? rawMessage.slice(transportPrefix.length) : rawMessage;
      notice(/IPC|Error invoking|ENOENT|EACCES|EBUSY|corrupted|PRIVATE KEY/.test(message)
        ? '操作未完成，请稍后重试。' : message || '操作未完成，请重试。');
    } finally {
      busy = false;
      panel.querySelectorAll('button').forEach((item) => { item.disabled = false; });
      panel.querySelectorAll('[data-needs-connection]').forEach((item) => { item.disabled = !book?.configured; });
    }
  }

  function share(value, safetyCode) {
    $('contact-invite-output').value = value;
    $('contact-own-code').textContent = safetyCode || '';
    $('contact-safety-code').hidden = !safetyCode;
    $('contact-share').hidden = false;
  }

  function row(name) {
    const li = document.createElement('li');
    const title = document.createElement('strong');
    title.textContent = name;
    li.appendChild(title);
    return li;
  }

  function render(next) {
    if (!next) throw new Error('暂时无法读取联系人，请重试。');
    const nextRender = JSON.stringify([online, next]);
    if (nextRender === rendered) return;
    rendered = nextRender;
    book = next;
    panel.hidden = !online && !book.configured && !(book.contacts.length || book.requests.length || book.blocked.length);
    $('contacts-count').textContent = book.requests.length ? `${book.requests.length} 条请求` : book.contacts.length ? String(book.contacts.length) : '';
    $('contacts-empty').hidden = book.contacts.length > 0;
    $('contacts-unconfigured').hidden = book.configured;
    $('btn-contact-add').hidden = !book.configured;
    $('btn-contact-share').hidden = online || !book.configured;
    $('btn-contact-refresh').hidden = !online;
    $('contacts-unconfigured').textContent = online ? '登录后可添加联系人。' : '暂时无法添加新联系人。';
    $('btn-contact-export').hidden = !(book.contacts.length || book.requests.length || book.blocked.length);
    $('contact-requests-section').hidden = !book.requests.length;
    $('contacts-blocked-section').hidden = !book.blocked.length;
    const requests = $('contact-requests');
    requests.replaceChildren();
    for (const request of book.requests) {
      const li = row(request.peer.displayName);
      if (request.handle && request.peer.displayName !== `@${request.handle}`) {
        const handle = document.createElement('span'); handle.className = 'muted tiny';
        handle.textContent = `@${request.handle}`; li.appendChild(handle);
      }
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = '核对邀请';
      const note = document.createElement('p');
      note.className = 'muted tiny';
      note.textContent = '请通过熟悉的渠道核对昵称和安全码。';
      const code = document.createElement('code');
      code.textContent = request.safetyCode;
      const service = document.createElement('p');
      service.className = 'muted tiny';
      service.textContent = `服务：${new URL(request.peer.relayUrl).host}`;
      details.append(summary, note, code, service);
      if (!request.online) li.appendChild(details);
      const actions = document.createElement('div');
      actions.className = 'row';
      const accept = button('接受', async () => {
        const result = await invoke('acceptContactInvite', { contactRequestId: request.id });
        render(result.contactBook);
        if (result.inviteJson) share(result.inviteJson, result.safetyCode);
        notice(result.contactNotice || (request.online ? '已添加。' : '已添加。请把回邀发给对方。'));
      });
      accept.dataset.needsConnection = 'true';
      accept.disabled = !book.configured;
      actions.append(accept, button('拒绝', async () => {
        const result = await invoke('rejectContactInvite', { contactRequestId: request.id });
        render(result.contactBook);
        notice(result.contactNotice || '已拒绝。');
      }));
      li.appendChild(actions);
      requests.appendChild(li);
    }
    const outgoing = $('contact-outgoing'); outgoing.replaceChildren();
    $('contact-outgoing-section').hidden = !book.outgoing?.length;
    for (const request of book.outgoing || []) {
      const li = row(request.peer.displayName);
      const state = document.createElement('span'); state.className = 'muted tiny';
      state.textContent = request.expired ? '已过期' : request.status === 'rejected' ? '未接受' : request.delivery === 'submitted' ? '等待接受' : '待发送';
      li.appendChild(state); outgoing.appendChild(li);
    }
    const contacts = $('contacts-list');
    contacts.replaceChildren();
    for (const contact of book.contacts) {
      const li = row(contact.displayName);
      if (online && contact.canMessage) {
        const chat = button(contact.unread ? `发消息 · ${contact.unread} 条未读` : '发消息', () => window.tujimiMessages.open(contact.subjectId));
        chat.classList.add('contact-message-open'); li.appendChild(chat);
      }
      const actions = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = '管理';
      const note = document.createElement('p');
      note.className = 'muted tiny';
      note.textContent = '删除会断开连接；拉黑还会阻止再次添加。';
      actions.append(summary, note,
        button('删除', async () => {
          render((await invoke('removeContact', { contactSubjectId: contact.subjectId })).contactBook);
          notice('已删除。');
        }),
        button('拉黑', async () => {
          render((await invoke('blockContact', { contactSubjectId: contact.subjectId })).contactBook);
          notice('已拉黑。');
        }));
      li.appendChild(actions);
      contacts.appendChild(li);
    }
    const history = $('contact-message-sessions'); history.replaceChildren();
    const past = (book.conversations || []).filter(s => !book.contacts.some(p => p.subjectId === s.peerSubjectId));
    $('contact-message-history').hidden = !past.length;
    for (const session of past) {
      const li = row(session.displayName);
      li.appendChild(button('查看记录', () => window.tujimiMessages.open(session.peerSubjectId))); history.appendChild(li);
    }
    const unread = (book.conversations || []).reduce((n, s) => n + s.unread, 0);
    $('nav-settings').dataset.unread = unread ? String(unread) : '';
    $('nav-settings').setAttribute('aria-label', unread ? `我的，${unread} 条未读消息` : '我的');
    const blocked = $('contacts-blocked');
    blocked.replaceChildren();
    for (const contact of book.blocked) {
      const li = row(contact.displayName);
      li.appendChild(button('解除拉黑', async () => {
        render((await invoke('unblockContact', { contactSubjectId: contact.subjectId })).contactBook);
        notice('已解除。如需连接，请重新添加。');
      }));
      blocked.appendChild(li);
    }
  }

  async function refresh(sync = false) {
    const result = await invoke(sync && online ? 'syncContacts' : 'listContacts');
    online = Boolean(result.contactsOnline); render(result.contactBook);
    if (result.contactNotice) notice(result.contactNotice);
    document.dispatchEvent(new CustomEvent('tujimi-contacts-synced'));
  }
  panel.addEventListener('toggle', () => { if (panel.open) run(() => refresh(true)); });
  $('nav-settings').addEventListener('click', () => run(() => refresh()));
  document.addEventListener('tujimi-identity-updated', () => { if (!busy) run(() => refresh()); });
  document.addEventListener('tujimi-messages-seen', () => { if (!busy) run(() => refresh()); });
  $('btn-contact-refresh').addEventListener('click', () => run(() => refresh(true)));
  setInterval(() => {
    if (online && !document.hidden && !busy &&
      !$('contact-search-form').contains(document.activeElement)) run(() => refresh(true));
  }, 15000);
  $('btn-contact-add').addEventListener('click', () => {
    if (online) { $('contact-search-form').hidden = false; $('contact-handle-input').focus(); return; }
    $('contact-invite-form').hidden = false;
    $('contact-invite-input').focus();
  });
  $('btn-contact-search-close').addEventListener('click', () => { $('contact-search-form').hidden = true; });
  $('contact-handle-input').addEventListener('input', () => {
    $('contact-search-result').hidden = true; $('contact-search-result').replaceChildren();
  });
  $('contact-search-form').addEventListener('submit', event => {
    event.preventDefault();
    run(async () => {
      const result = $('contact-search-result'); result.hidden = true; result.replaceChildren();
      const searchedHandle = $('contact-handle-input').value.trim();
      const { contactLookup } = await invoke('lookupContact', { contactHandle: searchedHandle });
      if ($('contact-handle-input').value.trim() !== searchedHandle) return;
      const name = document.createElement('strong'); name.textContent = contactLookup.contact.endpoint.displayName;
      const handle = document.createElement('span'); handle.className = 'muted tiny'; handle.textContent = `@${contactLookup.contact.handle}`;
      result.append(name);
      if (contactLookup.contact.endpoint.displayName !== handle.textContent) result.append(handle);
      result.append(button('发送请求', async () => {
        const sent = await invoke('sendContactRequest', { contactBinding: contactLookup.token });
        render(sent.contactBook); notice(sent.contactNotice || '请求已发送。');
        if (sent.ok) { $('contact-search-form').hidden = true; result.hidden = true; }
      }));
      result.hidden = false;
    });
  });
  $('btn-contact-cancel').addEventListener('click', () => { $('contact-invite-form').hidden = true; });
  $('contact-invite-form').addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
      const result = await invoke('receiveContactInvite', { inviteJson: $('contact-invite-input').value.trim() });
      render(result.contactBook);
      $('contact-invite-form').hidden = true;
      $('contact-invite-input').value = '';
      if (result.contactRequest?.status === 'rejected') notice('这份邀请已拒绝。如需添加，请对方重新生成。');
      else if (result.contactRequest?.status === 'accepted') notice('已添加过这位联系人。');
    });
  });
  $('btn-contact-share').addEventListener('click', () => run(async () => {
    const result = await invoke('createInvite');
    share(result.inviteJson, result.safetyCode);
  }));
  $('btn-contact-copy').addEventListener('click', () => run(async () => {
    try { await navigator.clipboard.writeText($('contact-invite-output').value); notice('已复制。'); }
    catch { $('contact-invite-output').select(); notice('请手动复制选中的内容。'); }
  }));
  $('btn-contact-share-close').addEventListener('click', () => { $('contact-share').hidden = true; });
  $('btn-contact-export').addEventListener('click', () => run(async () => {
    // 只导出联系人公开信息和本机决定，私钥不在这份投影中。
    const current = (await invoke('listContacts')).contactBook;
    const payload = { format: 'digitalme.contacts.v1', exportedAt: new Date().toISOString(),
      contacts: current.contacts, requests: current.requests, outgoing: current.outgoing || [], blocked: current.blocked };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `tujimi-contacts-${new Date().toISOString().slice(0, 10)}.json`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    notice('已开始下载。');
  }));
})();
