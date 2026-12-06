import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { createDigitalMeRuntime } from '../../runtime/digitalme-runtime';
import { createRelayServer, FileRelayStore } from '../../relay-service/server';
import { CommIdentityStore, createTestCommCipher } from '../identity-store';
import { createInvite, parseInvite } from '../invite';
import { generateCommKeyMaterial } from '../crypto-identity';
import { buildEnvelope } from '../local-subject-transport';
import { RelayTransport } from '../relay-transport';
import { OutboxStore } from '../outbox-store';

test('B3.3A 邀请决定、重复、重启、双端加密与删除拉黑阻断', { timeout: 90_000 }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dm-contacts-'));
  const { server } = createRelayServer({ store: new FileRelayStore(path.join(root, 'relay')), host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const relayUrl = `http://127.0.0.1:${address.port}`;
  const a = createDigitalMeRuntime({ documentCapability: 'fake', registerOpenAiStub: false });
  const b = createDigitalMeRuntime({ documentCapability: 'fake', registerOpenAiStub: false });
  const cipher = createTestCommCipher();
  const dirA = path.join(root, 'a');
  const dirB = path.join(root, 'b');
  try {
    await a.createPackage({ displayName: '甲', targetDir: dirA });
    await b.createPackage({ displayName: '乙', targetDir: dirB });
    await a.subjectCommunicate({ action: 'configureRelay', relayUrl });
    await b.subjectCommunicate({ action: 'configureRelay', relayUrl });
    const invitation = await a.subjectCommunicate({ action: 'createInvite' });
    const received = await b.subjectCommunicate({ action: 'receiveContactInvite', inviteJson: invitation.inviteJson! });
    assert.equal(received.safetyCode, invitation.safetyCode);
    const storeA = new CommIdentityStore(dirA, cipher);
    const storeB = new CommIdentityStore(dirB, cipher);
    assert.equal((await storeB.listPeers()).length, 0, '导入不能自动建立信任');
    const same = await b.subjectCommunicate({ action: 'receiveContactInvite', inviteJson: invitation.inviteJson! });
    assert.equal(received.contactRequest!.id, same.contactRequest!.id);
    assert.equal((await new CommIdentityStore(dirB, cipher).contactSnapshot()).requests.length, 1);
    const outcomes = await Promise.allSettled([
      b.subjectCommunicate({ action: 'acceptContactInvite', contactRequestId: received.contactRequest!.id }),
      b.subjectCommunicate({ action: 'rejectContactInvite', contactRequestId: received.contactRequest!.id }),
    ]);
    assert.equal(outcomes.filter((item) => item.status === 'fulfilled').length, 1, '只能有一个决定');
    assert.equal((await storeB.listPeers()).length, 1);
    const inviteB = await b.subjectCommunicate({ action: 'createInvite' });
    const reverse = await a.subjectCommunicate({ action: 'receiveContactInvite', inviteJson: inviteB.inviteJson! });
    await a.subjectCommunicate({ action: 'acceptContactInvite', contactRequestId: reverse.contactRequest!.id });
    const profileA = (await storeA.getLocalProfile())!;
    const profileB = (await storeB.getLocalProfile())!;
    await assert.rejects(a.subjectCommunicate({ action: 'receiveContactInvite', inviteJson: invitation.inviteJson! }), /不能添加自己/);
    const changedKeys = generateCommKeyMaterial();
    const changed = createInvite({ ...profileB, signPublicKey: changedKeys.signPublicSpkiB64, keyId: changedKeys.keyId }, new Date().toISOString());
    await assert.rejects(a.subjectCommunicate({ action: 'receiveContactInvite', inviteJson: JSON.stringify(changed) }), /安全信息已改变/);
    const transportA = new RelayTransport({ packageRoot: dirA, cipher });
    const transportB = new RelayTransport({ packageRoot: dirB, cipher });
    const envelope = () => buildEnvelope({ from: storeA.toSubjectRef(profileA), to: storeB.toSubjectRef(profileB),
      kind: 'identity_control', payload: { wire: 'endpoint_key_ready', transitionId: 'synthetic-contact-test' } });
    const first = envelope();
    assert.equal((await transportA.send(first)).delivered, true);
    assert.equal((await transportB.listInbox({ unreadOnly: true })).length, 1);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const queued = envelope();
    assert.equal((await transportA.send(queued)).delivered, false);
    await a.subjectCommunicate({ action: 'blockContact', contactSubjectId: profileB.subjectId });
    assert.equal((await (await OutboxStore.open(dirA)).get(queued.envelopeId))?.state, 'cancelled');
    assert.equal((await transportA.retryOutbox()).remaining, 0);
    await assert.rejects(transportA.send(envelope()), /尚未与对方建立连接/);
    await assert.rejects(a.subjectCommunicate({ action: 'receiveContactInvite', inviteJson: inviteB.inviteJson! }), /拉黑/);
    await assert.rejects(storeA.putPeer(profileB), /拉黑/, '旧入口也不能绕过拉黑');
    const reopened = await new CommIdentityStore(dirA, cipher).contactSnapshot();
    assert.equal(reopened.blocked.length, 1);
    assert.doesNotMatch(JSON.stringify(reopened), /PRIVATE KEY|signPrivatePem|encPrivatePem/);
    await a.subjectCommunicate({ action: 'unblockContact', contactSubjectId: profileB.subjectId });
    assert.equal((await storeA.listPeers()).length, 0, '解除拉黑不自动重连');
    const again = await a.subjectCommunicate({ action: 'receiveContactInvite', inviteJson: inviteB.inviteJson! });
    await a.subjectCommunicate({ action: 'rejectContactInvite', contactRequestId: again.contactRequest!.id });
    assert.equal((await storeA.contactSnapshot()).requests.length, 0);
    assert.equal((await storeA.listPeers()).length, 0);
    const freshInviteB = createInvite(profileB, new Date(Date.now() + 1000).toISOString());
    const fresh = await a.subjectCommunicate({ action: 'receiveContactInvite', inviteJson: JSON.stringify(freshInviteB) });
    assert.equal(fresh.contactRequest!.status, 'pending', '拒绝后允许对方重新生成邀请');
    assert.notEqual(fresh.contactRequest!.id, again.contactRequest!.id);
    await b.subjectCommunicate({ action: 'removeContact', contactSubjectId: profileA.subjectId });
    assert.equal((await transportB.listInbox({ unreadOnly: true })).length, 0, '缓存消息不得在删除后继续驱动业务');
    assert.equal((await storeB.contactSnapshot()).blocked.length, 0);
    await storeB.putPeer(profileA);
    assert.equal((await transportB.listInbox({ unreadOnly: true })).length, 0, '重新添加也不重放已丢弃的缓存消息');
    const bookPath = path.join(dirA, 'collaboration/peers.json');
    await fs.writeFile(bookPath, 'null');
    await assert.rejects(storeA.contactSnapshot(), /无法读取/, '损坏不能伪装空目录或自动回滚撤销决定');
  } finally {
    await a.stop(); await b.stop();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('B3.3A 不信任损坏、危险地址或无效公钥的邀请', () => {
  const keys = generateCommKeyMaterial();
  const raw = createInvite({ protocolVersion: 1, subjectId: 'other', endpointId: 'ep_other', displayName: '乙',
    keyId: keys.keyId, signPublicKey: keys.signPublicSpkiB64, encPublicKey: keys.encPublicSpkiB64,
    relayUrl: 'https://relay.example.test' }, new Date().toISOString());
  for (const value of ['file:///c:/test', 'javascript:alert(1)', 'http://public.example.test', 'https://user:pass@relay.example.test']) {
    assert.throws(() => parseInvite({ ...raw, endpoint: { ...raw.endpoint, relayUrl: value } }));
  }
  assert.throws(() => parseInvite({ ...raw, endpoint: { ...raw.endpoint, signPublicKey: 'invalid' } }));
  assert.throws(() => parseInvite({ ...raw, endpoint: { ...raw.endpoint, endpointId: '__proto__' } }));
  assert.throws(() => parseInvite({ ...raw, endpoint: { ...raw.endpoint, protocolVersion: 9 } }));
});
