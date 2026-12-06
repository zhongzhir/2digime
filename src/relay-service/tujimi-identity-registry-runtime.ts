import type * as Jose from 'jose';
import type { RelayStore } from './server';
import { createTujimiContactGateway } from './tujimi-contact-gateway';
import { createTujimiIdentityRegistryHttpGateway, type TujimiIdentityRegistryHttpGateway } from './tujimi-identity-registry-http';
import { JwkSetConsumerAccessTokenVerifier } from './tujimi-identity-registry-auth';
import {
  PostgresTujimiIdentityRegistry,
  TujimiReceiptSigner,
  createTujimiRegistryPostgresPool,
} from './tujimi-identity-registry-postgres';

const REGISTRY_ENV_KEYS = [
  'TUJIMI_IDENTITY_REGISTRY_DATABASE_URL',
  'TUJIMI_IDENTITY_REGISTRY_OIDC_ISSUER',
  'TUJIMI_IDENTITY_REGISTRY_OIDC_AUDIENCE',
  'TUJIMI_IDENTITY_REGISTRY_OIDC_JWKS_URI',
  'TUJIMI_IDENTITY_REGISTRY_OIDC_JWKS_JSON',
  'TUJIMI_IDENTITY_REGISTRY_RECEIPT_ISSUER',
  'TUJIMI_IDENTITY_REGISTRY_RECEIPT_AUDIENCE',
  'TUJIMI_IDENTITY_REGISTRY_RECEIPT_PRIVATE_JWK_JSON',
  'TUJIMI_IDENTITY_REGISTRY_STRONG_ACR_VALUES',
  'TUJIMI_IDENTITY_REGISTRY_STRONG_AMR_VALUES',
] as const;

function configured(env: NodeJS.ProcessEnv, key: string): string {
  return String(env[key] || '').trim();
}

function required(env: NodeJS.ProcessEnv, key: typeof REGISTRY_ENV_KEYS[number]): string {
  const value = configured(env, key);
  if (!value) throw new Error(`兔机米身份登记配置缺少 ${key}`);
  return value;
}

function list(value: string): string[] {
  return [...new Set(value.split(',').map((item) => item.trim()).filter(Boolean))];
}

function parseJson(value: string, label: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new Error(`兔机米身份登记配置 ${label} 不是有效 JSON`);
  }
}

function publicKeys(value: string): Jose.JWK[] {
  const parsed = parseJson(value, 'OIDC_JWKS_JSON');
  const keys = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { keys?: unknown }).keys)
      ? (parsed as { keys: unknown[] }).keys
      : [];
  if (!keys.length || keys.some((key) => !key || typeof key !== 'object' || Array.isArray(key))) {
    throw new Error('兔机米身份登记配置 OIDC_JWKS_JSON 必须包含非空 keys 数组');
  }
  return keys as Jose.JWK[];
}

function privateJwk(value: string): Jose.JWK {
  const parsed = parseJson(value, 'RECEIPT_PRIVATE_JWK_JSON');
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('兔机米身份登记配置 RECEIPT_PRIVATE_JWK_JSON 必须是 JWK 对象');
  }
  return parsed as Jose.JWK;
}

export interface TujimiIdentityRegistryRuntime {
  gateway: TujimiIdentityRegistryHttpGateway;
  close(): Promise<void>;
}

/**
 * 只在完整配置时启用登记能力；部分配置会让 Relay 启动失败，避免看似可用但实际无权威数据库。
 * 数据库、OIDC/JWKS 与回执私钥均属于服务端配置，不得进入桌面安装包或普通日志。
 */
export async function resolveTujimiIdentityRegistryRuntime(
  env: NodeJS.ProcessEnv = process.env,
  store?: RelayStore,
): Promise<TujimiIdentityRegistryRuntime | undefined> {
  const requested = REGISTRY_ENV_KEYS.some((key) => configured(env, key));
  if (!requested && env.TUJIMI_CONTACTS_ENABLED === '1') throw new Error('启用联系人需要完整身份登记配置');
  if (!requested) return undefined;

  const databaseUrl = required(env, 'TUJIMI_IDENTITY_REGISTRY_DATABASE_URL');
  const expectedIssuer = required(env, 'TUJIMI_IDENTITY_REGISTRY_OIDC_ISSUER');
  const expectedAudience = required(env, 'TUJIMI_IDENTITY_REGISTRY_OIDC_AUDIENCE');
  const jwksUri = configured(env, 'TUJIMI_IDENTITY_REGISTRY_OIDC_JWKS_URI');
  const jwksJson = configured(env, 'TUJIMI_IDENTITY_REGISTRY_OIDC_JWKS_JSON');
  if (!!jwksUri === !!jwksJson) {
    throw new Error('兔机米身份登记必须且只能配置 OIDC_JWKS_URI 或 OIDC_JWKS_JSON');
  }
  const strongAcrValues = list(configured(env, 'TUJIMI_IDENTITY_REGISTRY_STRONG_ACR_VALUES'));
  const strongAmrValues = list(configured(env, 'TUJIMI_IDENTITY_REGISTRY_STRONG_AMR_VALUES'));
  if (!strongAcrValues.length && !strongAmrValues.length) {
    throw new Error('兔机米身份登记必须配置强认证 acr 或 amr 规则');
  }
  const receiptIssuer = required(env, 'TUJIMI_IDENTITY_REGISTRY_RECEIPT_ISSUER');
  const receiptAudience = required(env, 'TUJIMI_IDENTITY_REGISTRY_RECEIPT_AUDIENCE');
  const receiptPrivateJwk = privateJwk(required(
    env,
    'TUJIMI_IDENTITY_REGISTRY_RECEIPT_PRIVATE_JWK_JSON',
  ));

  const accessTokens = new JwkSetConsumerAccessTokenVerifier({
    ...(jwksUri ? { trustedJwksUri: jwksUri } : { trustedPublicKeys: publicKeys(jwksJson) }),
    expectedIssuer,
    expectedAudience,
    ...(strongAcrValues.length ? { strongAuthenticationAcrValues: strongAcrValues } : {}),
    ...(strongAmrValues.length ? { strongAuthenticationAmrValues: strongAmrValues } : {}),
  });
  const signer = new TujimiReceiptSigner({
    issuer: receiptIssuer,
    audience: receiptAudience,
    privateJwk: receiptPrivateJwk,
  });
  const pool = createTujimiRegistryPostgresPool(databaseUrl);
  try {
    const registry = new PostgresTujimiIdentityRegistry(pool, signer);
    await registry.migrate();
    const identity = createTujimiIdentityRegistryHttpGateway({ registry, accessTokens });
    const contacts = env.TUJIMI_CONTACTS_ENABLED === '1'
      ? await createTujimiContactGateway({ pool, signer, accessTokens,
        store: store || (() => { throw new Error('联系人服务缺少 Relay 存储'); })(),
        relayUrl: env.TUJIMI_CONTACTS_RELAY_URL || '' }) : undefined;
    return {
      gateway: { handle: async (req, res, url) => (await contacts?.handle(req, res, url)) || identity.handle(req, res, url) },
      close: () => pool.end(),
    };
  } catch (error) {
    await pool.end().catch(() => undefined);
    throw error;
  }
}
