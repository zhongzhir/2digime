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
const { contactRequestBytes, contactWireBytes, verifyContactBinding, CONTACT_API, CONTACT_TTL_MS } = require(path.join(ROOT, 'dist/subject-comm/contact-protocol'));
const { signDetachedEd25519, sealForRecipient } = require(path.join(ROOT, 'dist/subject-comm/crypto-identity'));
const { OutboxStore } = require(path.join(ROOT, 'dist/subject-comm/outbox-store'));
const evidence = path.join(ROOT, 'build/evidence/product-foundation-b3-3b');
const checks = [];
const passed = label => { checks.push(label); console.log(`PASS ${label}`); };
const delay = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(probe, label, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await probe()) return; await delay(150); }
  throw new Error(`Timed out: ${label}`);
}
async function main() {
  await fs.mkdir(evidence, { recursive: true });
  const directory = path.join(ROOT, 'build/local-services', `b33b-gate-${Date.now()}`);
  let service, aliceUI, bobUI;
  try {
    service = await startDevelopmentService({ directory });
    const aliceRoot = path.join(directory, 'alice'), bobRoot = path.join(directory, 'bob');
    let failMail = false;
    const config = { ...service.registry, fetchImpl: async (url, init) => {
      if (failMail && String(url).endsWith('/mail') && init.method === 'POST') throw new Error('isolated offline simulation');
      return fetch(url, init);
    } };
    const cipher = createTestCommCipher();
    let alice = new ContactNetworkClient(aliceRoot, cipher, config), bob = new ContactNetworkClient(bobRoot, cipher, config);
    async function claim(id, subjectId, handle, client, displayName) {
      const token = await service.accessToken(id);
      const registry = new TujimiIdentityRegistryHttpClient({ ...service.registry, authorization: { accessToken: async () => token } });
      await registry.executeWithCompactReceipt({ operation: 'claim', subjectId, handle, idempotencyKey: crypto.randomUUID() }, () => new Date().toISOString());
      await client.register(token, subjectId, displayName);
      return { token, registry };
    }
    const a = await claim('synthetic-alice', 'subject-alice-b33b', 'alice_b33b', alice, '林夏');
    const b = await claim('synthetic-bob', 'subject-bob-b33b', 'bob_b33b', bob, '陈默');
    const unauthorized = await fetch(config.baseUrl + '/v1/contacts/directory?handle=bob_b33b');
    assert.equal(unauthorized.status, 401);
    await assert.rejects(alice.register(b.token, 'subject-alice-b33b', '冒名'), /账号暂时无法连接/);
    const replacement = new ContactNetworkClient(path.join(directory, 'unauthorized-replacement'), cipher, config);
    await assert.rejects(replacement.register(a.token, 'subject-alice-b33b', '替换'), /安全信息已改变/);
    const found = await alice.lookup('bob_b33b');
    assert.equal(found.contact.endpoint.subjectId, 'subject-bob-b33b');
    await assert.rejects(verifyContactBinding(found.token.slice(0, -8) + 'tampered', config));
    assert.equal((await alice.snapshot()).contacts.length, 0);
    passed('authenticated exact lookup; signed handle binding; impersonation and tampering rejected');

    const self = await alice.store.getLocalProfile(), keys = await alice.store.loadKeyMaterial();
    const route = CONTACT_API + '/mail', time = String(Date.now()), nonce = crypto.randomUUID();
    const headers = { 'x-tujimi-endpoint': self.endpointId, 'x-tujimi-time': time, 'x-tujimi-nonce': nonce,
      'x-tujimi-signature': signDetachedEd25519(keys.signPrivatePem, contactRequestBytes('GET', route, '', time, nonce)) };
    assert.equal((await fetch(config.baseUrl + route, { headers })).status, 200);
    assert.equal((await fetch(config.baseUrl + route, { headers })).status, 409);
    assert.equal((await fetch(config.baseUrl + route, { headers: { ...headers, 'x-tujimi-signature': 'tampered' } })).status, 401);
    passed('signed HTTP request nonce replay rejected');

    failMail = true;
    await assert.rejects(alice.send(found.token), /暂时无法连接/);
    assert.equal((await alice.snapshot()).outgoing[0].delivery, 'failed');
    failMail = false;
    alice = new ContactNetworkClient(aliceRoot, cipher, config);
    await alice.sync(); await alice.send((await alice.lookup('bob_b33b')).token);
    assert.equal((await alice.snapshot()).outgoing.length, 1);
    const requestId = (await alice.snapshot()).outgoing[0].id;
    const bobEndpoint = await bob.store.getLocalProfile();
    const legacy = await fetch(`${config.baseUrl}/v1/envelopes?to=${bobEndpoint.endpointId}`).then(r => r.json());
    assert.equal(legacy.items.length, 0);
    const legacyAck = await fetch(`${config.baseUrl}/v1/envelopes/${requestId}/ack`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpointId: bobEndpoint.endpointId }),
    }).then(r => r.json());
    assert.equal(legacyAck.ok, false);
    const wire = (await (await OutboxStore.open(aliceRoot)).get(requestId)).wire;
    assert.equal((await fetch(`${config.baseUrl}/v1/envelopes`, { method: 'POST', body: JSON.stringify(wire) })).status, 400);
    assert.doesNotMatch(JSON.stringify(await service.store.listForRecipient(bobEndpoint.endpointId)), /"kind"|"requestId"|PRIVATE KEY/);
    passed('offline request survives client restart; duplicate send deduplicated; legacy routes cannot read or acknowledge contact mail');

    // Real stop/start with the same named database volume, signing keys and relay files.
    const oldKey = service.config.receiptPublic.x;
    await service.close(); service = null;
    service = await startDevelopmentService({ directory });
    assert.equal(service.config.receiptPublic.x, oldKey);
    await bob.sync();
    assert.equal((await bob.snapshot()).requests.length, 1);
    assert.equal((await bob.snapshot()).contacts.length, 0);
    await bob.sync(); assert.equal((await bob.snapshot()).requests.length, 1);
    failMail = true;
    await assert.rejects(bob.decide(requestId, true), /暂时无法连接/);
    assert.equal((await bob.snapshot()).contacts.length, 1);
    // Simulate a crash after the accepted decision but before creating its outbox entry.
    await fs.unlink(path.join(bobRoot, 'collaboration/outbox', `${requestId}_reply.json`));
    await fs.unlink(path.join(bobRoot, 'collaboration/outbox', `${requestId}_reply.json.bak`)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    failMail = false;
    bob = new ContactNetworkClient(bobRoot, cipher, config);
    await bob.sync(); await alice.sync(); await alice.sync();
    assert.equal((await alice.snapshot()).contacts.length, 1);
    assert.equal((await bob.snapshot()).contacts.length, 1);
    passed('database and relay restart preserve binding and pending mail; explicit acceptance and retry produce exactly one contact on each end');

    await alice.exclusive(() => alice.store.removeContact('subject-bob-b33b', true));
    await service.store.ack(bobEndpoint.endpointId, requestId); // Existing ack is idempotent.
    await alice.store.unblockContact('subject-bob-b33b');
    await alice.store.receiveContactDecision(requestId, bobEndpoint, 'accept');
    assert.equal((await alice.snapshot()).contacts.length, 0);
    await alice.send((await alice.lookup('bob_b33b')).token);
    await bob.sync();
    const nextId = (await bob.snapshot()).requests[0].id;
    await bob.decide(nextId, false); await alice.sync();
    assert.equal((await alice.snapshot()).outgoing.at(-1).status, 'rejected');
    assert.equal((await alice.snapshot()).contacts.length, 0);
    passed('delete/block decisions persist; old acceptance cannot resurrect a removed contact; reject receipt updates sender');

    const now = new Date().toISOString();
    const wrongReply = { purpose: 'contact', version: 1, envelopeId: `${crypto.randomUUID()}_reply`,
      fromEndpointId: bobEndpoint.endpointId, toEndpointId: self.endpointId, keyId: bobEndpoint.keyId,
      createdAt: now, expiresAt: new Date(Date.now() + CONTACT_TTL_MS).toISOString(),
      sealed: sealForRecipient(self.encPublicKey, JSON.stringify({ kind: 'accept', requestId: crypto.randomUUID(), createdAt: now })), signatureB64: '' };
    wrongReply.signatureB64 = signDetachedEd25519((await bob.store.loadKeyMaterial()).signPrivatePem, contactWireBytes(wrongReply));
    await service.store.putIfAbsent({ ...wrongReply, storedAt: now });
    await alice.sync(); assert.equal((await alice.snapshot()).contacts.length, 0);
    assert.equal((await service.store.listForRecipient(self.endpointId)).some(w => w.envelopeId === wrongReply.envelopeId), false);
    await b.registry.executeWithCompactReceipt({ operation: 'freeze', subjectId: 'subject-bob-b33b', expectedBindingVersion: 1, idempotencyKey: crypto.randomUUID() }, () => new Date().toISOString());
    await assert.rejects(alice.lookup('bob_b33b'), /未找到/);
    await assert.rejects(bob.sync(), /重新登录/);
    passed('unmatched receipt cannot add a contact; frozen account immediately loses directory and mailbox access');
    async function mutateBob(operation, version, subjectId = 'subject-bob-b33b', handle) {
      return b.registry.executeWithCompactReceipt({ operation, subjectId, expectedBindingVersion: version,
        ...(handle ? { handle } : {}), idempotencyKey: crypto.randomUUID() }, () => new Date().toISOString());
    }
    await mutateBob('recover', 2);
    await assert.rejects(bob.sync(), /重新登录/);
    await bob.register(await service.accessToken('synthetic-bob'), 'subject-bob-b33b', '陈默');
    assert.equal((await alice.lookup('bob_b33b')).contact.bindingVersion, 3);
    await mutateBob('rename', 3, 'subject-bob-b33b', 'bob_renamed');
    await assert.rejects(alice.lookup('bob_b33b'), /未找到/);
    await assert.rejects(alice.lookup('bob_renamed'), /未找到/);
    await bob.register(await service.accessToken('synthetic-bob'), 'subject-bob-b33b', '陈默');
    assert.equal((await alice.lookup('bob_renamed')).contact.bindingVersion, 4);
    await mutateBob('rebind', 4, 'subject-bob-recovered');
    await assert.rejects(bob.sync(), /重新登录/);
    const recovered = new ContactNetworkClient(path.join(directory, 'bob-recovered'), cipher, config);
    await recovered.register(await service.accessToken('synthetic-bob'), 'subject-bob-recovered', '陈默');
    assert.equal((await alice.lookup('bob_renamed')).contact.endpoint.subjectId, 'subject-bob-recovered');
    passed('recovery, rename and subject rebind invalidate old endpoint authorization; only current binding can re-register');

    if (!process.argv.includes('--core-only')) {
      const { launchDigitalMeElectron, skipWelcomeAndEnterShell } = require(path.join(ROOT, 'dist/runtime/tests/electron-harness'));
      const extraEnv = service.electronEnv;
      aliceUI = await launchDigitalMeElectron({ realProduct: true, extraEnv });
      bobUI = await launchDigitalMeElectron({ realProduct: true, extraEnv });
      async function login(h, handle, account) {
        await h.app.evaluate(({ shell }) => { global.__b33bUrls = []; shell.openExternal = async url => { global.__b33bUrls.push(url); }; });
        await skipWelcomeAndEnterShell(h.page); await h.page.locator('#nav-settings').click();
        await h.page.locator('#btn-ds-edit-identity').click();
        await h.page.locator('#ds-identity-display-input').fill(account.endsWith('alice') ? '林夏' : '陈默');
        await h.page.locator('#btn-ds-save-identity').click();
        await h.page.locator('#ds-identity-form').waitFor({ state: 'hidden' });
        await h.page.locator('#btn-ds-open-tujimi-id').click();
        await h.page.locator('#ds-tujimi-id-input').fill(handle);
        await h.page.locator('#btn-ds-claim-tujimi-id').click();
        await waitFor(() => h.app.evaluate(() => global.__b33bUrls.length > 0), 'OIDC URL');
        await service.provider.authorize(await h.app.evaluate(() => global.__b33bUrls.at(-1)), 0, account);
        await waitFor(async () => (await h.page.locator('#ds-identity-username').getAttribute('data-state')) === 'active', 'identity projection');
        await h.page.locator('#nav-settings').click();
        await h.page.locator('#contacts-panel > summary').click();
        await h.page.locator('#btn-contact-add').waitFor({ state: 'visible' });
      }
      await login(aliceUI, 'ui_alice_b33b', 'synthetic-ui-alice');
      await login(bobUI, 'ui_bob_b33b', 'synthetic-ui-bob');
      const ap = aliceUI.page, bp = bobUI.page;
      await ap.setViewportSize({ width: 1280, height: 900 });
      await ap.locator('#btn-contact-add').click();
      await ap.locator('#contact-handle-input').fill('missing_b33b');
      await ap.locator('#contact-search-form button[type=submit]').click();
      await waitFor(async () => (await ap.locator('#contacts-notice').innerText()).includes('未找到'), 'missing number feedback');
      assert.equal(await ap.locator('#contact-search-result').isVisible(), false);
      await ap.locator('#contact-handle-input').fill('ui_bob_b33b');
      await ap.locator('#contact-search-form button[type=submit]').click();
      await ap.locator('#contact-search-result button').waitFor();
      await ap.screenshot({ path: path.join(evidence, 'lookup-1280.png') });
      await ap.locator('#contact-search-result button').click();
      await waitFor(async () => (await ap.locator('#contact-outgoing').innerText()).includes('等待接受'), 'pending request');
      assert.equal(await ap.locator('#contacts-list li').count(), 0);
      await bp.locator('#btn-contact-refresh').click();
      await bp.locator('#contact-requests li').waitFor();
      await bp.setViewportSize({ width: 720, height: 820 });
      assert.equal(await bp.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), true);
      await bp.screenshot({ path: path.join(evidence, 'incoming-720.png') });
      await bp.locator('#contact-requests button', { hasText: '接受' }).click();
      await bp.locator('#contacts-list li').waitFor();
      assert.equal(await bp.locator('#contact-share').isVisible(), false);
      await ap.locator('#btn-contact-refresh').click(); await ap.locator('#contacts-list li').waitFor();
      await ap.screenshot({ path: path.join(evidence, 'connected-1280.png') });
      const userData = aliceUI.userData;
      await aliceUI.close(); aliceUI = await launchDigitalMeElectron({ realProduct: true, extraEnv, userData });
      await skipWelcomeAndEnterShell(aliceUI.page); await aliceUI.page.locator('#nav-settings').click();
      await aliceUI.page.locator('#contacts-panel > summary').click();
      await aliceUI.page.locator('#contacts-list li').waitFor();
      assert.equal(await aliceUI.page.locator('#contacts-list li').count(), 1);
      passed('two formal Electron clients: OIDC login, exact lookup, pending request, acceptance, receipt, narrow layout and app restart; no invitation JSON exchanged');
    }
    await fs.writeFile(path.join(evidence, 'result.json'), JSON.stringify({ completedAt: new Date().toISOString(), checks, production: false, paidResources: false }, null, 2));
  } catch (error) {
    await aliceUI?.page.screenshot({ path: path.join(evidence, 'failure-alice.png') }).catch(() => {});
    await bobUI?.page.screenshot({ path: path.join(evidence, 'failure-bob.png') }).catch(() => {});
    throw error;
  } finally {
    await aliceUI?.close(); await bobUI?.close(); await service?.close();
  }
}
main().catch(error => { console.error(error.stack); process.exitCode = 1; });
