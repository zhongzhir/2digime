/* A recipient is explicit. Contact text is never passed to the AI composer. */
(function () {
  const $ = id => document.getElementById(id), dialog = $('peer-chat-dialog');
  if (!dialog) return;
  const invoke = (action, fields = {}) => window.digitalMe.invoke('subject.communicate', { action, ...fields });
  let peer = '', epoch = 0, busy = false, loading = false, rendered = '', seen = '', view = null;
  const drafts = new Map(); // Unsaved composer text only; authoritative messages stay in the transcript.
  const labels = { queued: '待发送', retrying: '待重试', sent: '已发送', delivered: '已送达', stopped: '已停止重试', expired: '已过期' };
  const notice = text => { $('peer-chat-notice').textContent = text; };
  const friendly = error => {
    const text = String(error?.message || '').replace(/^Error invoking remote method 'command:invoke': Error: /, '');
    return /ENOENT|EACCES|EBUSY|IPC|PRIVATE KEY/.test(text) ? '暂时无法读取消息，请重试。' : text || '操作未完成，请重试。';
  };
  function controlState() {
    $('peer-chat-send').disabled = busy || !view?.canSend;
    $('peer-chat-input').disabled = !view?.canSend;
    $('peer-chat-refresh').disabled = busy || loading;
  }
  function render(next) {
    if (!next || next.peerSubjectId !== peer) return;
    view = next; $('peer-chat-title').textContent = next.displayName;
    $('peer-chat-input').placeholder = next.canSend ? `发给${next.displayName}` : '连接已断开';
    controlState();
    const signature = JSON.stringify(next.messages);
    if (signature === rendered) return;
    rendered = signature;
    const list = $('peer-chat-messages'), nearEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 90;
    const oldTop = list.scrollTop; list.replaceChildren();
    if (!next.messages.length) {
      const empty = document.createElement('p'); empty.className = 'muted peer-chat-empty'; empty.textContent = '从一句问候开始'; list.appendChild(empty);
    }
    for (const message of next.messages) {
      const item = document.createElement('article'); item.className = `peer-chat-message ${message.direction}`; item.dataset.messageId = message.id;
      const text = document.createElement('div'); text.className = 'peer-chat-bubble'; text.textContent = message.text;
      const meta = document.createElement('div'); meta.className = 'peer-chat-meta muted tiny';
      const date = new Date(message.at);
      meta.textContent = `${date.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}${labels[message.status] ? ` · ${labels[message.status]}` : ''}`;
      item.append(text, meta);
      if (['retrying','queued'].includes(message.status)) {
        const menu = document.createElement('details'); menu.className = 'peer-chat-retry';
        const summary = document.createElement('summary'); summary.textContent = '发送选项';
        const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'ghost'; retry.textContent = '重试';
        retry.addEventListener('click', () => refresh(true));
        const hint = document.createElement('p'); hint.className = 'muted tiny'; hint.textContent = '停止重试不会撤回已送出的内容。';
        const stop = document.createElement('button'); stop.type = 'button'; stop.className = 'ghost'; stop.textContent = '停止重试';
        stop.addEventListener('click', () => act(async target => {
          const result = await invoke('stopMessage', { contactSubjectId: target, messageId: message.id }); return result;
        }));
        menu.append(summary, retry, stop, hint); item.appendChild(menu);
      }
      list.appendChild(item);
    }
    if (nearEnd) list.scrollTop = list.scrollHeight; else list.scrollTop = oldTop;
  }
  async function markSeen(target, token) {
    const last = view?.messages.filter(m => m.direction === 'received').at(-1)?.id;
    if (!last || last === seen || document.hidden || !dialog.open || token !== epoch) return;
    await invoke('listMessages', { contactSubjectId: target, messageReadThrough: last });
    if (token === epoch && dialog.open) { seen = last; document.dispatchEvent(new CustomEvent('tujimi-messages-seen')); }
  }
  async function refresh(sync = false) {
    if (!dialog.open || loading || busy) return;
    const token = epoch, target = peer; loading = true; controlState();
    try {
      if (sync) {
        const network = await invoke('syncContacts');
        if (token === epoch) notice(network.contactNotice || '');
      }
      const result = await invoke('listMessages', { contactSubjectId: target });
      if (token !== epoch || !dialog.open) return;
      render(result.messageView); await markSeen(target, token);
    } catch (error) { if (token === epoch) notice(friendly(error)); }
    finally { loading = false; controlState(); }
  }
  async function act(operation) {
    if (busy || !dialog.open) return;
    const token = epoch, target = peer; busy = true; notice(''); controlState();
    try {
      const result = await operation(target);
      if (token !== epoch || !dialog.open) return;
      render(result.messageView); notice(result.contactNotice || '');
      return result;
    } catch (error) { if (token === epoch) notice(friendly(error)); }
    finally { busy = false; controlState(); }
  }
  window.tujimiMessages = { async open(subjectId) {
    if (busy || loading) return;
    peer = subjectId; epoch++; rendered = ''; seen = ''; view = null;
    $('peer-chat-title').textContent = '消息'; $('peer-chat-messages').replaceChildren(); notice('');
    $('peer-chat-input').value = drafts.get(peer)?.text || '';
    if (!dialog.open) dialog.showModal();
    await refresh();
    if (view?.canSend && dialog.open) $('peer-chat-input').focus();
    void refresh(true);
  } };
  dialog.addEventListener('close', () => { epoch++; drafts.set(peer, { text: $('peer-chat-input').value, id: drafts.get(peer)?.id }); });
  $('peer-chat-close').addEventListener('click', () => dialog.close());
  $('peer-chat-refresh').addEventListener('click', () => refresh(true));
  $('peer-chat-input').addEventListener('input', () => drafts.set(peer, { text: $('peer-chat-input').value }));
  $('peer-chat-input').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); $('peer-chat-form').requestSubmit(); }
  });
  $('peer-chat-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || !view?.canSend) return;
    const target = peer, token = epoch, text = $('peer-chat-input').value;
    if (!text.trim()) return;
    const id = drafts.get(target)?.id || `dm_${crypto.randomUUID()}`;
    drafts.set(target, { text, id });
    const result = await act(current => invoke('sendMessage', { contactSubjectId: current, messageId: id, messageText: text }));
    if (result?.messageSaved) {
      drafts.delete(target);
      if (epoch === token && $('peer-chat-input').value === text) $('peer-chat-input').value = '';
      $('peer-chat-messages').scrollTop = $('peer-chat-messages').scrollHeight;
    }
  });
  document.addEventListener('tujimi-contacts-synced', () => refresh());
  setInterval(() => { if (dialog.open && !document.hidden) void refresh(true); }, 5000);
})();
