import { randomUUID } from 'node:crypto';
import type { CipherAdapter } from '../infrastructure/secret-store';
import type { TujimiIdentityRegistryClientOptions } from '../identity/tujimi-identity-registry';
import { CommIdentityStore, type ContactInvitation } from './identity-store';
import { OutboxStore } from './outbox-store';
import { CONTACT_API, CONTACT_TTL_MS, contactRequestBytes, contactWireBytes, publicEndpoint,
  sameEndpoint, validContactId, verifyContactBinding, type ContactWire, type ContactMessage, type ContactBinding } from './contact-protocol';
import { parseContactPayload, validPrivateText, privateWireId, type PrivateMessage } from './contact-protocol';
import { ensurePeerConversationSession, listPeerConversationSessions, readPeerConversationRows, appendPeerConversationRow } from '../subject-core/conversation-sessions';
import { openSealedPayload, sealForRecipient, signDetachedEd25519, verifyDetachedEd25519 } from './crypto-identity';
import { validateTujimiId } from '../identity/tujimi-id-receipt';

type Configuration = Omit<TujimiIdentityRegistryClientOptions, 'authorization'>;
const errors: Record<string, string> = {
  login_required: '请重新登录以连接联系人服务', binding_inactive: '账号暂时无法连接联系人服务',
  endpoint_changed: '安全信息已改变，请先完成账号恢复', contact_not_found: '未找到此号码，或对方尚未开启联系人',
  rate_limited: '操作较频繁，请稍后再试', mailbox_full: '对方暂时无法接收请求，请稍后再试',
};
class ContactNetworkError extends Error {
  constructor(readonly code: string) { super(code === 'offline' ? '暂时无法连接，请稍后重试' : errors[code] || '联系人服务暂时不可用，请稍后重试'); }
}

/** Uses peers.json for decisions and the existing encrypted outbox for delivery. */
export class ContactNetworkClient {
  readonly store: CommIdentityStore;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly root: string, cipher: CipherAdapter, private readonly config: Configuration) {
    this.store = new CommIdentityStore(root, cipher);
  }
  exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.catch(() => undefined).then(operation);
    this.queue = next; return next;
  }
  private async call(path: string, data?: unknown, accessToken?: string): Promise<any> {
    const self = await this.store.getLocalProfile(), keys = await this.store.loadKeyMaterial();
    if (!self || !keys) throw new Error(errors.login_required);
    const origin = this.config.baseUrl.replace(/\/+$/, '');
    if (self.relayUrl !== origin) throw new Error('联系人服务已改变，请重新登录');
    const method = data === undefined ? 'GET' : 'POST', body = data === undefined ? '' : JSON.stringify(data);
    const time = String(Date.now()), nonce = randomUUID();
    let response: Response;
    try {
      response = await (this.config.fetchImpl || fetch)(origin + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { 'content-type': 'application/json', 'x-tujimi-endpoint': self.endpointId,
          'x-tujimi-time': time, 'x-tujimi-nonce': nonce,
          'x-tujimi-signature': signDetachedEd25519(keys.signPrivatePem, contactRequestBytes(method, path, body, time, nonce)),
          ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
        ...(data === undefined ? {} : { body }),
      });
    } catch { throw new ContactNetworkError('offline'); }
    const result = await response.json() as any;
    if (!response.ok) throw new ContactNetworkError(String(result.error));
    return result;
  }
  async register(accessToken: string, subjectId: string, displayName: string, assertCurrent = () => {}): Promise<void> {
    await this.exclusive(async () => {
      assertCurrent();
      const old = await this.store.getLocalProfile();
      if (old && (old.subjectId !== subjectId || old.relayUrl !== this.config.baseUrl.replace(/\/+$/, ''))) {
        throw new Error('联系人服务已改变，请先完成账号恢复');
      }
      const { profile } = await this.store.ensureLocalEndpoint({ subjectId, displayName, relayUrl: this.config.baseUrl });
      assertCurrent();
      const result = await this.call(`${CONTACT_API}/endpoints`, { endpoint: publicEndpoint(profile) }, accessToken);
      const verified = await verifyContactBinding(result.binding, this.config);
      if (!sameEndpoint(profile, verified.endpoint)) throw new Error('无法核对账号的通信信息');
    });
  }
  async lookup(handle: string): Promise<{ token: string; contact: ContactBinding }> {
    const normalized = validateTujimiId(handle);
    const result = await this.call(`${CONTACT_API}/directory?handle=${encodeURIComponent(normalized)}`);
    const contact = await verifyContactBinding(result.binding, this.config);
    if (contact.handle !== normalized) throw new Error('号码与联系人不匹配');
    const self = await this.store.getLocalProfile();
    if (contact.endpoint.subjectId === self?.subjectId) throw new Error('这是你自己的号码');
    return { token: result.binding, contact };
  }
  private async current(peer: ContactBinding['endpoint']): Promise<ContactBinding> {
    const result = await this.call(`${CONTACT_API}/directory?endpoint=${encodeURIComponent(peer.endpointId)}`);
    const contact = await verifyContactBinding(result.binding, this.config);
    if (!sameEndpoint(peer, contact.endpoint)) throw new Error('对方的安全信息已改变，请重新查找');
    return contact;
  }
  async send(token: string): Promise<void> {
    await this.exclusive(async () => {
      const selected = await verifyContactBinding(token, this.config);
      const { contact } = await this.lookup(selected.handle);
      if (!sameEndpoint(selected.endpoint, contact.endpoint) || selected.bindingVersion !== contact.bindingVersion) {
        throw new Error('对方的安全信息已改变，请重新查找');
      }
      const book = await this.store.contactSnapshot();
      if (book.contacts.some(p => p.subjectId === contact.endpoint.subjectId)) throw new Error('已经是联系人');
      const old = (await this.store.onlineInvitations()).find(i => i.direction === 'outgoing' && !i.cancelled &&
        i.peer.endpointId === contact.endpoint.endpointId && i.status === 'pending' && Date.parse(i.invitedAt) + CONTACT_TTL_MS > Date.now());
      if (!old) await this.store.saveOnlineInvitation({ id: randomUUID(), online: true, direction: 'outgoing',
        handle: contact.handle, peer: contact.endpoint, invitedAt: new Date().toISOString(), receivedAt: new Date().toISOString(), status: 'pending' });
      await this.flush();
    });
  }
  async decide(id: string, accept: boolean): Promise<void> {
    await this.exclusive(async () => {
      const item = (await this.store.onlineInvitations()).find(i => i.id === id);
      if (!item) throw new Error('请求不存在');
      await this.current(item.peer);
      await this.store.decideContactInvitation(id, accept ? 'accept' : 'reject');
      await this.flush();
    });
  }
  private async flush(): Promise<void> {
    const outbox = await OutboxStore.open(this.root), self = await this.store.getLocalProfile(), keys = await this.store.loadKeyMaterial();
    if (!self || !keys) throw new Error(errors.login_required);
    // Derive missing outbox entries from durable decisions after a crash.
    for (const item of await this.store.onlineInvitations()) {
      if (item.cancelled || Date.parse(item.invitedAt) + CONTACT_TTL_MS <= Date.now()) continue;
      const outgoing = item.direction === 'outgoing';
      if ((outgoing && item.status !== 'pending') || (!outgoing && item.status === 'pending')) continue;
      const id = outgoing ? item.id : `${item.id}_reply`;
      if (await outbox.get(id)) continue;
      const message: ContactMessage = { kind: outgoing ? 'request' : item.status === 'accepted' ? 'accept' : 'reject',
        requestId: item.id, createdAt: item.invitedAt };
      const wire: ContactWire = { purpose: 'contact', version: 1, envelopeId: id, fromEndpointId: self.endpointId,
        toEndpointId: item.peer.endpointId, keyId: self.keyId, createdAt: item.invitedAt,
        expiresAt: new Date(Date.parse(item.invitedAt) + CONTACT_TTL_MS).toISOString(),
        sealed: sealForRecipient(item.peer.encPublicKey, JSON.stringify(message)), signatureB64: '' };
      wire.signatureB64 = signDetachedEd25519(keys.signPrivatePem, contactWireBytes(wire));
      await outbox.putPending(wire);
    }
    await this.preparePrivateMessages();
    let failure: Error | undefined;
    for (const item of (await outbox.listPending()).filter(item => item.wire.purpose === 'contact').slice(0, 25)) {
      if (!item.wire.expiresAt || Date.parse(item.wire.expiresAt) <= Date.now()) { await outbox.markCancelled(item.envelopeId); continue; }
      try {
        if (item.envelopeId.startsWith('dm_')) {
          const peer = await this.store.getPeer(item.wire.toEndpointId);
          if (!peer) { await outbox.markCancelled(item.envelopeId); continue; }
          await this.current(peer);
        }
        await this.call(`${CONTACT_API}/mail`, item.wire); await outbox.markSubmitted(item.envelopeId);
      } catch (error) {
        await outbox.markFailed(item.envelopeId, error instanceof ContactNetworkError ? error.code : 'contact_delivery_pending'); failure = error as Error;
        if (error instanceof ContactNetworkError && ['offline', 'rate_limited'].includes(error.code)) break;
      }
    }
    if (failure) throw failure;
  }
  async sync(): Promise<void> {
    await this.exclusive(async () => {
      const self = await this.store.getLocalProfile(), keys = await this.store.loadKeyMaterial();
      if (!self || !keys) throw new Error(errors.login_required);
      const result = await this.call(`${CONTACT_API}/mail`);
      if (!Array.isArray(result.items) || result.items.length > 50) throw new Error('无法读取连接请求');
      for (const entry of result.items) {
        let peer: ContactBinding, message: ContactMessage | PrivateMessage;
        const wire = entry.wire as ContactWire;
        try {
          peer = await verifyContactBinding(entry.binding, this.config);
          if (wire.purpose !== 'contact' || wire.version !== 1 || !validContactId(wire.envelopeId) ||
            wire.toEndpointId !== self.endpointId || wire.fromEndpointId !== peer.endpoint.endpointId ||
            wire.keyId !== peer.endpoint.keyId || !wire.expiresAt || Date.parse(wire.expiresAt) <= Date.now() ||
            !verifyDetachedEd25519(peer.endpoint.signPublicKey, contactWireBytes(wire), wire.signatureB64)) throw new Error('invalid');
          message = parseContactPayload(JSON.parse(openSealedPayload(keys.encPrivatePem, wire.sealed)), wire);
        } catch {
          // Drop poison mail so it cannot starve later valid requests. Disk errors below are not swallowed.
          if (validContactId(wire?.envelopeId)) await this.call(`${CONTACT_API}/mail/${wire.envelopeId}/ack`, {});
          continue;
        }
        const book = await this.store.contactSnapshot();
        if (!book.blocked.some(p => p.subjectId === peer.endpoint.subjectId)) {
          if (message.kind === 'message' || message.kind === 'delivery') {
            if (!await this.receivePrivateMessage(peer, message)) continue;
          } else if (message.kind === 'request') {
            await this.store.saveOnlineInvitation({ id: message.requestId, online: true, direction: 'incoming',
              handle: peer.handle, peer: peer.endpoint, invitedAt: message.createdAt, receivedAt: new Date().toISOString(), status: 'pending' });
          } else {
            const request = (await this.store.onlineInvitations()).find(i => i.id === message.requestId && i.direction === 'outgoing');
            if (request && sameEndpoint(request.peer, peer.endpoint) && request.invitedAt === message.createdAt) {
              await this.store.receiveContactDecision(message.requestId, peer.endpoint, message.kind);
            }
          }
        }
        // Persist locally before acknowledging; replay is idempotent.
        await this.call(`${CONTACT_API}/mail/${wire.envelopeId}/ack`, {});
      }
      await this.flush();
    });
  }
  async snapshot() {
    const book = await this.store.contactSnapshot(), outbox = await OutboxStore.open(this.root);
    const conversations = await this.messageSummaries();
    return { ...book, conversations, contacts: await Promise.all(book.contacts.map(async p => ({ ...p,
      canMessage: Boolean(await this.connection(p.subjectId)), unread: conversations.find(s => s.peerSubjectId === p.subjectId)?.unread || 0 }))),
      outgoing: await Promise.all(book.outgoing.map(async i => ({ ...i,
      delivery: (await outbox.get(i.id))?.state || 'pending',
      expired: Date.parse(i.invitedAt) + CONTACT_TTL_MS <= Date.now(),
    }))) };
  }

  /** The accepted invitation is already the bilateral authorization, not a second relationship record. */
  private async connection(subjectId: string, id?: string) {
    return (await this.connectionLookup())(subjectId, id);
  }
  private async connectionLookup() {
    const book = await this.store.contactSnapshot(), invitations = await this.store.onlineInvitations();
    return (subjectId: string, id?: string) => {
      const peer = book.contacts.find(p => p.subjectId === subjectId);
      if (!peer || book.blocked.some(p => p.subjectId === subjectId)) return null;
      const latest = invitations.filter(i => i.status === 'accepted' && !i.cancelled && sameEndpoint(i.peer, peer) && (!id || i.id === id)).at(-1);
      return latest ? { peer, id: latest.id } : null;
    };
  }

  async sendMessage(subjectId: string, text: string, messageId: string): Promise<void> {
    await this.exclusive(async () => {
      if (!validPrivateText(text)) throw new Error('请输入 1–2000 字的消息');
      if (!/^dm_[a-zA-Z0-9_-]{16,64}$/.test(messageId)) throw new Error('消息标识无效');
      const link = await this.connection(subjectId);
      if (!link) throw new Error('连接已断开，请重新添加联系人');
      const self = await this.store.getLocalProfile();
      if (!self) throw new Error('联系人服务尚未连接');
      const session = ensurePeerConversationSession(this.root, subjectId, link.peer.displayName);
      const rows = await readPeerConversationRows(this.root, session);
      const old = rows.find(r => r.kind === 'peer_message' && r.id === messageId);
      if (old) {
        if (old.kind !== 'peer_message' || old.text !== text || old.direction !== 'sent') throw new Error('消息标识已使用');
      } else await appendPeerConversationRow(this.root, session, { kind: 'peer_message', id: messageId,
        peerSubjectId: subjectId, senderEndpointId: self.endpointId, direction: 'sent', connectionId: link.id, text, at: new Date().toISOString() });
      await this.flush();
    });
  }

  private async receivePrivateMessage(sender: ContactBinding, message: PrivateMessage): Promise<boolean> {
    const link = await this.connection(sender.endpoint.subjectId, message.connectionId);
    if (!link) {
      const awaitingReceipt = (await this.store.onlineInvitations()).some(i => i.id === message.connectionId &&
        i.direction === 'outgoing' && i.status === 'pending' && !i.cancelled && sameEndpoint(i.peer, sender.endpoint));
      return !awaitingReceipt;
    }
    if (!sameEndpoint(link.peer, sender.endpoint)) return true;
    const session = ensurePeerConversationSession(this.root, link.peer.subjectId, link.peer.displayName);
    if (message.kind === 'message') {
      const existing = (await readPeerConversationRows(this.root, session)).find(r => r.kind === 'peer_message' && r.id === message.messageId);
      if (existing) return true;
      await appendPeerConversationRow(this.root, session, { kind: 'peer_message', id: message.messageId,
        peerSubjectId: link.peer.subjectId, senderEndpointId: sender.endpoint.endpointId, direction: 'received', connectionId: link.id, text: message.text, at: message.createdAt });
    } else {
      const original = (await readPeerConversationRows(this.root, session)).find(r => r.kind === 'peer_message' &&
        r.direction === 'sent' && r.id === message.messageId && r.connectionId === link.id && r.at === message.createdAt);
      if (original) await appendPeerConversationRow(this.root, session, { kind: 'peer_receipt', messageId: message.messageId, at: new Date().toISOString() });
    }
    return true;
  }

  private async preparePrivateMessages(): Promise<void> {
    const self = await this.store.getLocalProfile(), keys = await this.store.loadKeyMaterial();
    if (!self || !keys) return;
    const outbox = await OutboxStore.open(this.root);
    const connection = await this.connectionLookup();
    for (const session of listPeerConversationSessions(this.root)) {
      const rows = await readPeerConversationRows(this.root, session);
      for (const row of rows) {
        if (row.kind !== 'peer_message') continue;
        const id = privateWireId(row.direction === 'sent' ? 'message' : 'delivery', row.id, row.direction === 'sent' ? row.senderEndpointId : self.endpointId);
        const link = connection(row.peerSubjectId, row.connectionId);
        const cancelled = rows.some(r => r.kind === 'peer_cancel' && r.messageId === row.id);
        if (!link || cancelled || (row.direction === 'sent' && row.senderEndpointId !== self.endpointId) || Date.parse(row.at) + CONTACT_TTL_MS <= Date.now()) {
          const queued = await outbox.get(id);
          if (queued && ['pending','failed'].includes(queued.state)) await outbox.markCancelled(id);
          continue;
        }
        if (await outbox.get(id)) continue;
        const payload: PrivateMessage = row.direction === 'sent'
          ? { kind: 'message', messageId: row.id, connectionId: row.connectionId, text: row.text, createdAt: row.at }
          : { kind: 'delivery', messageId: row.id, connectionId: row.connectionId, createdAt: row.at };
        const wire: ContactWire = { purpose: 'contact', version: 1, envelopeId: id, fromEndpointId: self.endpointId,
          toEndpointId: link.peer.endpointId, keyId: self.keyId, createdAt: row.at,
          expiresAt: new Date(Date.parse(row.at) + CONTACT_TTL_MS).toISOString(),
          sealed: sealForRecipient(link.peer.encPublicKey, JSON.stringify(payload)), signatureB64: '' };
        wire.signatureB64 = signDetachedEd25519(keys.signPrivatePem, contactWireBytes(wire));
        await outbox.putPending(wire);
      }
    }
  }

  async stopMessage(subjectId: string, messageId: string): Promise<void> {
    await this.exclusive(async () => {
      const session = listPeerConversationSessions(this.root).find(s => s.peerSubjectId === subjectId);
      if (!session) throw new Error('找不到这条消息');
      const row = (await readPeerConversationRows(this.root, session)).find(r => r.kind === 'peer_message' && r.id === messageId && r.direction === 'sent');
      if (!row || row.kind !== 'peer_message') throw new Error('找不到这条消息');
      const self = await this.store.getLocalProfile();
      if (!self) throw new Error('联系人服务尚未连接');
      const wireId = privateWireId('message', messageId, row.senderEndpointId);
      const outbox = await OutboxStore.open(this.root), item = await outbox.get(wireId);
      if (item?.state === 'submitted') throw new Error('消息已发送，无法撤回');
      await appendPeerConversationRow(this.root, session, { kind: 'peer_cancel', messageId, at: new Date().toISOString() });
      await outbox.markCancelled(wireId);
    });
  }

  async messages(subjectId: string, seenThrough?: string) {
    return this.exclusive(async () => {
      const peer = (await this.store.listPeers()).find(p => p.subjectId === subjectId);
      const session = listPeerConversationSessions(this.root).find(s => s.peerSubjectId === subjectId);
      if (!peer && !session) throw new Error('找不到这位联系人');
      const rows = session ? await readPeerConversationRows(this.root, session) : [];
      const outbox = await OutboxStore.open(this.root);
      const self = await this.store.getLocalProfile();
      const connection = await this.connectionLookup();
      const messages = [];
      for (const row of rows) {
        if (row.kind !== 'peer_message') continue;
        const item = row.direction === 'sent' ? await outbox.get(privateWireId('message', row.id, row.senderEndpointId)) : null;
        const delivered = rows.some(r => r.kind === 'peer_receipt' && r.messageId === row.id);
        const stopped = rows.some(r => r.kind === 'peer_cancel' && r.messageId === row.id);
        const connected = Boolean(connection(subjectId, row.connectionId)) && row.senderEndpointId === self?.endpointId;
        const status = row.direction === 'received' ? 'received' : delivered ? 'delivered' : stopped ? 'stopped'
          : item?.state === 'submitted' ? 'sent' : !connected || item?.state === 'cancelled' ? 'stopped'
          : Date.parse(row.at) + CONTACT_TTL_MS <= Date.now() ? 'expired' : item?.state === 'failed' ? 'retrying' : 'queued';
        messages.push({ id: row.id, direction: row.direction, text: row.text, at: row.at, status });
      }
      if (seenThrough && session && rows.some(r => r.kind === 'peer_message' && r.direction === 'received' && r.id === seenThrough)) {
        await appendPeerConversationRow(this.root, session, { kind: 'peer_seen', throughId: seenThrough, at: new Date().toISOString() });
      }
      return { peerSubjectId: subjectId, displayName: peer?.displayName || session!.title,
        canSend: Boolean(connection(subjectId)), messages };
    });
  }

  private async messageSummaries() {
    const summaries = [];
    for (const session of listPeerConversationSessions(this.root)) {
      const unread = new Set<string>();
      for (const row of await readPeerConversationRows(this.root, session)) {
        if (row.kind === 'peer_seen' && unread.has(row.throughId)) {
          for (const id of unread) { unread.delete(id); if (id === row.throughId) break; }
        } else if (row.kind === 'peer_message' && row.direction === 'received') unread.add(row.id);
      }
      summaries.push({ peerSubjectId: session.peerSubjectId!, displayName: session.title, unread: unread.size });
    }
    return summaries;
  }
}
