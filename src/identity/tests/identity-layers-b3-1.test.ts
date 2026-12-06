import test from 'node:test';
import assert from 'node:assert/strict';
import { projectIdentityLayers } from '../identity-layers';

test('B3.1 名字可重复，Subject ID 与名字各自承担不同用途', () => {
  const first = projectIdentityLayers({
    subjectId: 'subject-a',
    identity: { displayName: '张三' },
  });
  const second = projectIdentityLayers({
    subjectId: 'subject-b',
    identity: { displayName: '张三' },
  });

  assert.equal(first.name.value, second.name.value);
  assert.equal(first.name.uniqueness, 'not_required');
  assert.notEqual(first.subjectId.value, second.subjectId.value);
  assert.equal(first.subjectId.discoverability, 'protocol_only');
});

test('B3.1 本机 username 不得冒充唯一兔机米号', () => {
  const layers = projectIdentityLayers({
    subjectId: 'subject-a',
    identity: { displayName: '张三', username: 'legacy-name' },
  });

  assert.equal(layers.tujimiId.status, 'not_opened');
  assert.equal(layers.tujimiId.searchable, false);
  assert.equal(layers.tujimiId.uniqueness, 'service_enforced');
  assert.equal(layers.legacy.localUsername, 'legacy-name');
  assert.equal('value' in layers.tujimiId, false);
});

test('B3.1 电话邮箱默认私密且本人登记不等于已验证', () => {
  const layers = projectIdentityLayers({
    subjectId: 'subject-a',
    identity: {
      displayName: '张三',
      email: 'zhangsan@example.com',
      phone: '+86 138 0000 0000',
    },
  });

  assert.equal(layers.contacts.visibility, 'private');
  assert.deepEqual(layers.contacts.email, {
    state: 'provided_unverified',
    hint: 'z***@example.com',
  });
  assert.deepEqual(layers.contacts.phone, {
    state: 'provided_unverified',
    hint: '***0000',
  });
  assert.equal(JSON.stringify(layers).includes('zhangsan@example.com'), false);
  assert.equal(JSON.stringify(layers).includes('+86 138 0000 0000'), false);
});

test('B3.1 实名状态独立，不能由名字、兔机米号或联系方式推导', () => {
  const layers = projectIdentityLayers({
    subjectId: 'subject-a',
    identity: {
      displayName: '身份证同名',
      username: 'looks-unique',
      email: 'verified-looking@example.com',
    },
  });

  assert.deepEqual(layers.realName, {
    status: 'not_verified',
    authority: 'trusted_identity_provider',
    visibility: 'private',
    independentFromNameAndTujimiId: true,
  });
});
