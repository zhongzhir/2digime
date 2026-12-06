'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { startDevelopmentService } = require('./development-service.cjs');
const ROOT = path.resolve(__dirname, '../../..');
const { ContactNetworkClient } = require(path.join(ROOT, 'dist/subject-comm/contact-network'));
const { TujimiIdentityRegistryHttpClient } = require(path.join(ROOT, 'dist/identity/tujimi-identity-registry'));
const { createTestCommCipher } = require(path.join(ROOT, 'dist/subject-comm/identity-store'));
const { OutboxStore } = require(path.join(ROOT, 'dist/subject-comm/outbox-store'));
const { CONTACT_TTL_MS, contactRequestBytes, contactWireBytes, privateWireId } = require(path.join(ROOT, 'dist/subject-comm/contact-protocol'));
const { sealForRecipient, signDetachedEd25519 } = require(path.join(ROOT, 'dist/subject-comm/crypto-identity'));
const sessions = require(path.join(ROOT, 'dist/subject-core/conversation-sessions'));
const transcript = require(path.join(ROOT, 'dist/subject-core/conversation-transcript'));
const evidence = path.join(ROOT, 'build/evidence/product-foundation-b3-4');
const checks = [], pass = label => { checks.push(label); console.log(`PASS ${label}`); };
const id = () => `dm_${crypto.randomUUID()}`;
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(probe, label, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await probe()) return; await wait(150); }
  throw new Error(`Timed out: ${label}`);
}
async function main() {
  await fs.mkdir(evidence, { recursive: true });
  const directory = path.join(ROOT, 'build/local-services', `b34-gate-${Date.now()}`);
  let service, aUI, bUI;
  try {
    service = await startDevelopmentService({ directory, ports: [43241,43242,43243,43244] });
    let offline = false, loseResponse = false;
    const config = { ...service.registry, fetchImpl: async (url, options) => {
      if (offline) throw new Error('synthetic offline transport');
      const result = await fetch(url, options);
      if (loseResponse && options.method === 'POST' && String(url).endsWith('/mail')) throw new Error('synthetic lost response');
      return result;
    } };
    const cipher = createTestCommCipher();
    const aRoot = path.join(directory, 'alice'), bRoot = path.join(directory, 'bob');
    let a = new ContactNetworkClient(aRoot, cipher, config), b = new ContactNetworkClient(bRoot, cipher, config);
    const c = new ContactNetworkClient(path.join(directory, 'carol'), cipher, config);
    async function register(client, account, subject, handle, name) {
      const token = await service.accessToken(account);
      const registry = new TujimiIdentityRegistryHttpClient({ ...service.registry, authorization: { accessToken: async () => token } });
      await registry.executeWithCompactReceipt({ operation: 'claim', subjectId: subject, handle, idempotencyKey: crypto.randomUUID() }, () => new Date().toISOString());
      await client.register(token, subject, name);
    }
    await register(a, 'synthetic-alice', 'alice', 'alice_b34', '林夏');
    await register(b, 'synthetic-bob', 'bob', 'bob_b34', '陈默');
    await register(c, 'synthetic-carol', 'carol', 'carol_b34', '未连接的人');
    await a.send((await a.lookup('bob_b34')).token); await b.sync();
    const request = (await b.snapshot()).requests[0]; await b.decide(request.id, true); await a.sync();
    const aiBefore = sessions.listConversationSessionsSync(aRoot);
    const aiPath = sessions.currentConversationFilePathSync(aRoot);
    await transcript.appendConversationRow(aiPath, { id: 'ai-existing', role: 'user', text: 'AI 对话原文', at: new Date().toISOString() });

    const first = id(), secret = '只发给陈默：周六下午三点见。<img src=x onerror=alert(1)>';
    await a.sendMessage('bob', secret, first); await a.sendMessage('bob', secret, first);
    assert.equal((await a.messages('bob')).messages.length, 1);
    assert.equal((await a.messages('bob')).messages[0].status, 'sent');
    assert.equal((await b.messages('alice')).messages.length, 0);
    const bp = await b.store.getLocalProfile(), ap = await a.store.getLocalProfile();
    assert.ok(!JSON.stringify(await service.store.listForRecipient(bp.endpointId)).includes(secret));
    assert.deepEqual(sessions.listConversationSessionsSync(aRoot), aiBefore);
    assert.deepEqual(transcript.filterTurnsForUi(await transcript.readConversationRows(aiPath)).map(r => r.text), ['AI 对话原文']);
    const direct = sessions.listPeerConversationSessions(aRoot)[0];
    assert.throws(() => sessions.openConversationSessionSync(aRoot, direct.id), /联系人/);
    assert.equal(transcript.filterTurnsForUi(await transcript.readConversationRows(sessions.conversationSessionFilePath(aRoot, direct.id))).length, 0);
    pass('single transcript authority, explicit recipient, encryption, idempotent send and AI-context isolation');

    async function postPrivate(sender, recipient, payload, overrideId) {
      const profile = await sender.store.getLocalProfile(), keys = await sender.store.loadKeyMaterial();
      const wire = { purpose: 'contact', version: 1, envelopeId: overrideId || privateWireId(payload.kind, payload.messageId, profile.endpointId),
        fromEndpointId: profile.endpointId, toEndpointId: recipient.endpointId, keyId: profile.keyId,
        createdAt: payload.createdAt, expiresAt: new Date(Date.parse(payload.createdAt) + CONTACT_TTL_MS).toISOString(),
        sealed: sealForRecipient(recipient.encPublicKey, JSON.stringify(payload)), signatureB64: '' };
      wire.signatureB64 = signDetachedEd25519(keys.signPrivatePem, contactWireBytes(wire));
      const body = JSON.stringify(wire), time = String(Date.now()), nonce = crypto.randomUUID(), route = '/v1/contacts/mail';
      return fetch(config.baseUrl + route, { method: 'POST', body, headers: { 'content-type': 'application/json',
        'x-tujimi-endpoint': profile.endpointId, 'x-tujimi-time': time, 'x-tujimi-nonce': nonce,
        'x-tujimi-signature': signDetachedEd25519(keys.signPrivatePem, contactRequestBytes('POST', route, body, time, nonce)) } });
    }
    const sentAt = (await a.messages('bob')).messages[0].at;
    const falseReceipt = { kind: 'delivery', messageId: first, connectionId: request.id, createdAt: sentAt };
    assert.equal((await postPrivate(c, ap, falseReceipt)).status, 200);
    assert.equal((await postPrivate(c, ap, falseReceipt, privateWireId('delivery', first, bp.endpointId))).status, 400);
    await a.sync(); assert.equal((await a.messages('bob')).messages[0].status, 'sent');
    await b.sync(); await a.sync();
    assert.equal((await a.messages('bob')).messages[0].status, 'delivered');
    assert.equal((await b.messages('alice')).messages[0].text, secret);
    assert.equal((await b.snapshot()).contacts[0].unread, 1);
    await b.messages('alice', first); assert.equal((await b.snapshot()).contacts[0].unread, 0);
    await b.sync(); assert.equal((await b.messages('alice')).messages.length, 1);
    pass('stranger and forged receipt rejected; recipient-signed durable delivery and unread/read projection');

    offline = true;
    const pending = id(); await assert.rejects(a.sendMessage('bob', '断线后继续发送', pending));
    assert.equal((await a.messages('bob')).messages.at(-1).status, 'retrying');
    const cancelled = id(); await assert.rejects(a.sendMessage('bob', '停止这次重试', cancelled));
    await a.stopMessage('bob', cancelled); assert.equal((await a.messages('bob')).messages.at(-1).status, 'stopped');
    a = new ContactNetworkClient(aRoot, cipher, config); b = new ContactNetworkClient(bRoot, cipher, config);
    offline = false; await a.sync(); await b.sync(); await a.sync();
    assert.equal((await a.messages('bob')).messages.find(m => m.id === pending).status, 'delivered');
    assert.equal((await b.messages('alice')).messages.some(m => m.id === cancelled), false);
    await assert.rejects(a.stopMessage('bob', first), /已发送/);
    loseResponse = true; const uncertain = id(); await assert.rejects(a.sendMessage('bob', '响应丢失不应重复', uncertain));
    loseResponse = false; await a.sync(); await b.sync(); await a.sync();
    assert.equal((await b.messages('alice')).messages.filter(m => m.id === uncertain).length, 1);
    pass('offline queue, restart retry, stop-retry boundary and lost-response deduplication');

    const persisted = id(); await a.sendMessage('bob', '服务重启后补收', persisted);
    await service.close(); service = null;
    service = await startDevelopmentService({ directory });
    b = new ContactNetworkClient(bRoot, cipher, config); await b.sync(); await a.sync();
    assert.equal((await a.messages('bob')).messages.find(m => m.id === persisted).status, 'delivered');
    const bSession = sessions.listPeerConversationSessions(bRoot)[0], bFile = sessions.conversationSessionFilePath(bRoot, bSession.id);
    const good = await fs.readFile(bFile, 'utf8');
    const afterDamage = id(); await a.sendMessage('bob', '修复记录后才能确认收到', afterDamage);
    await fs.appendFile(bFile, '{broken\n'); await assert.rejects(b.sync(), /消息记录无法读取/);
    assert.equal((await a.messages('bob')).messages.find(m => m.id === afterDamage).status, 'sent');
    assert.ok((await service.store.listForRecipient(bp.endpointId)).some(w => w.envelopeId === privateWireId('message', afterDamage, ap.endpointId)));
    await fs.writeFile(bFile, good); await b.sync(); await a.sync();
    assert.equal((await a.messages('bob')).messages.find(m => m.id === afterDamage).status, 'delivered');
    pass('real service restart preserves pending mail; corrupt local transcript cannot fabricate delivery');

    const stale = id(); await b.sendMessage('alice', '旧连接里未收取的内容', stale);
    await a.exclusive(() => a.store.removeContact('bob', true));
    await assert.rejects(a.sendMessage('bob', '不能发出', id()), /连接已断开/);
    await a.store.unblockContact('bob'); await a.send((await a.lookup('bob_b34')).token); await b.sync();
    const freshRequest = (await b.snapshot()).requests.at(-1); await b.decide(freshRequest.id, true); await a.sync();
    assert.equal((await a.messages('bob')).messages.some(m => m.id === stale), false);
    const fresh = id(); await b.sendMessage('alice', '重新连接后的新消息', fresh); await a.sync(); await b.sync();
    assert.equal((await a.messages('bob')).messages.some(m => m.id === fresh), true);
    await assert.rejects(a.sendMessage('bob', ' ', id()));
    await assert.rejects(a.sendMessage('bob', '字'.repeat(2001), id()));
    const lastSeen = (await a.messages('bob')).messages.filter(m => m.direction === 'received').at(-1).id;
    const notYetSeen = id(); await b.sendMessage('alice', '回执期间新到的消息', notYetSeen); await a.sync();
    await a.messages('bob', lastSeen); assert.equal((await a.snapshot()).contacts[0].unread, 1);
    pass('block/reconnect revokes old connection mail; valid new messages and late-arrival unread semantics');

    if (!process.argv.includes('--core-only')) {
      const { launchDigitalMeElectron, skipWelcomeAndEnterShell } = require(path.join(ROOT, 'dist/runtime/tests/electron-harness'));
      const extraEnv = service.electronEnv;
      async function login(h, handle, account, name) {
        await h.app.evaluate(({ shell }) => { global.__msgUrls = []; shell.openExternal = async url => { global.__msgUrls.push(url); }; });
        await skipWelcomeAndEnterShell(h.page); await h.page.locator('#nav-settings').click();
        await h.page.locator('#btn-ds-edit-identity').click(); await h.page.locator('#ds-identity-display-input').fill(name);
        await h.page.locator('#btn-ds-save-identity').click(); await h.page.locator('#ds-identity-form').waitFor({ state: 'hidden' });
        await h.page.locator('#btn-ds-open-tujimi-id').click(); await h.page.locator('#ds-tujimi-id-input').fill(handle);
        await h.page.locator('#btn-ds-claim-tujimi-id').click(); await until(() => h.app.evaluate(() => global.__msgUrls.length), 'OIDC URL');
        await service.provider.authorize(await h.app.evaluate(() => global.__msgUrls.at(-1)), 0, account);
        await until(async () => await h.page.locator('#ds-identity-username').getAttribute('data-state') === 'active', 'issued identity');
        await h.page.locator('#nav-settings').click(); await h.page.locator('#contacts-panel > summary').click();
      }
      aUI = await launchDigitalMeElectron({ realProduct: true, extraEnv }); bUI = await launchDigitalMeElectron({ realProduct: true, extraEnv });
      await login(aUI, 'ui_alice_b34', 'synthetic-ui-alice', '林夏'); await login(bUI, 'ui_bob_b34', 'synthetic-ui-bob', '陈默');
      let pa = aUI.page, pb = bUI.page;
      await pa.locator('#btn-contact-add').click(); await pa.locator('#contact-handle-input').fill('ui_bob_b34');
      await pa.locator('#contact-search-form button[type=submit]').click(); await pa.locator('#contact-search-result button').click();
      await pb.locator('#btn-contact-refresh').click(); await pb.locator('#contact-requests button', { hasText: '接受' }).click();
      await pa.locator('#btn-contact-refresh').click(); await pa.locator('.contact-message-open').click();
      await pa.locator('#peer-chat-input').fill('周六下午三点，在图书馆见。'); await pa.locator('#peer-chat-send').click();
      await until(async () => (await pa.locator('#peer-chat-messages').innerText()).includes('已发送'), 'sender sent status');
      await pb.locator('#btn-contact-refresh').click();
      await until(async () => (await pb.locator('.contact-message-open').innerText()).includes('未读'), 'unread badge');
      await pb.locator('.contact-message-open').click();
      await until(async () => (await pb.locator('#peer-chat-messages').innerText()).includes('周六下午三点'), 'received body');
      await pb.locator('#peer-chat-input').fill('好的，三点见。\n我会提前到。'); await pb.locator('#peer-chat-send').click();
      await until(async () => (await pa.locator('#peer-chat-messages').innerText()).includes('提前到'), 'reply received');
      await until(async () => (await pa.locator('#peer-chat-messages').innerText()).includes('已送达'), 'true delivery receipt');
      await pa.setViewportSize({ width: 1280, height: 900 }); await pa.screenshot({ path: path.join(evidence, 'messages-1280.png') });
      await pb.setViewportSize({ width: 720, height: 820 });
      assert.equal(await pb.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), true);
      await pb.screenshot({ path: path.join(evidence, 'messages-720.png') });
      const bData = bUI.userData; await bUI.close(); bUI = null;
      await pa.locator('#peer-chat-input').fill('<img src=x onerror=alert(1)> 离线留言'); await pa.locator('#peer-chat-send').click();
      await until(async () => (await pa.locator('#peer-chat-messages').innerText()).includes('离线留言'), 'queued offline recipient');
      bUI = await launchDigitalMeElectron({ realProduct: true, extraEnv, userData: bData }); pb = bUI.page;
      await skipWelcomeAndEnterShell(pb); await pb.locator('#nav-settings').click(); await pb.locator('#contacts-panel > summary').click();
      await pb.locator('.contact-message-open').click(); await pb.locator('#peer-chat-refresh').click();
      await until(async () => (await pb.locator('#peer-chat-messages').innerText()).includes('离线留言'), 'app restart catch-up');
      assert.equal(await pb.locator('#peer-chat-messages img').count(), 0);
      await pb.locator('#peer-chat-close').click();
      assert.equal(await pb.locator('#contact-share').isVisible(), false);
      pass('two formal Electron clients: explicit recipient, send, unread, reply, delivery, multiline text, narrow layout, app restart and inert HTML');
    }
    await fs.writeFile(path.join(evidence, 'result.json'), JSON.stringify({ completedAt: new Date().toISOString(), checks, production: false, paidResources: false }, null, 2));
  } catch (error) {
    await aUI?.page.screenshot({ path: path.join(evidence, 'failure-alice.png') }).catch(() => {});
    await bUI?.page.screenshot({ path: path.join(evidence, 'failure-bob.png') }).catch(() => {});
    throw error;
  } finally { await aUI?.close(); await bUI?.close(); await service?.close(); }
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
