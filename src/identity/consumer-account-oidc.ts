import { createHash } from 'node:crypto';
import * as path from 'node:path';
import { FileSecretStore, type CipherAdapter } from '../infrastructure/secret-store';
import {
  institutionProviderFingerprint,
  OpenIdClientAdapter,
  type ConsumerOidcAdapter,
  type InstitutionOidcAdapter,
  validateInstitutionProvider,
} from './openid-client-adapter';
import type {
  InstitutionIdentityProvider,
  OidcAuthorizationTransaction,
  VerifiedFederatedIdentity,
} from './types';

/**
 * 面向普通用户账号的 Native OIDC 配置。
 *
 * 它刻意不复用“机构身份”产品语义，也不允许桌面公共客户端保存 client secret；
 * 底层协议实现仍复用已经验收的 OpenIdClientAdapter。
 */
export interface ConsumerAccountOidcProvider {
  id: string;
  displayName: string;
  issuer: string;
  clientId: string;
  redirectUri: string;
  scopes: string[];
  clientAuthentication: { method: 'none' };
  securityProfile: 'oidc-code-pkce';
  /** 仅用于本机合成身份源，不得带入正式账号服务。 */
  allowInsecureLoopback?: boolean;
  /** Native App 可显式使用 RFC 8252 loopback HTTP 回调。 */
  allowLoopbackRedirect?: boolean;
  /** 登记服务的 OAuth audience；只进入授权请求，不进入兔机米号或公开资料。 */
  audience?: string;
}

export interface VerifiedConsumerAccountAuthentication {
  authority: 'external_oidc';
  providerId: string;
  /** 登录绑定键；不是兔机米 account_id，也不得公开展示。 */
  authenticationBinding: {
    issuer: string;
    subject: string;
  };
  assurance: {
    acr?: string;
    amr: string[];
    authenticatedAt?: string;
  };
  contact: {
    emailHint?: string;
    emailVerified: boolean;
    phoneHint?: string;
    phoneVerified: boolean;
  };
  grantedScopes: string[];
  verifiedAt: string;
}

function providerForAdapter(
  provider: ConsumerAccountOidcProvider,
): InstitutionIdentityProvider {
  return {
    id: provider.id,
    displayName: provider.displayName,
    issuer: provider.issuer,
    clientId: provider.clientId,
    redirectUri: provider.redirectUri,
    scopes: [...provider.scopes],
    clientAuthentication: provider.clientAuthentication,
    securityProfile: provider.securityProfile,
    ...(provider.allowInsecureLoopback === undefined
      ? {}
      : { allowInsecureLoopback: provider.allowInsecureLoopback }),
    ...(provider.allowLoopbackRedirect === undefined
      ? {}
      : { allowLoopbackRedirect: provider.allowLoopbackRedirect }),
    ...(provider.audience
      ? { authorizationParameters: { audience: provider.audience } }
      : {}),
  };
}

export function validateConsumerAccountProvider(
  provider: ConsumerAccountOidcProvider,
): void {
  if (provider.clientAuthentication.method !== 'none') {
    throw new Error('消费账号 Native OIDC 必须使用无客户端密钥的公共客户端');
  }
  if (provider.securityProfile !== 'oidc-code-pkce') {
    throw new Error('消费账号 OIDC 必须使用 Authorization Code + PKCE');
  }
  // 继续由共享适配器校验 HTTPS、openid scope 与 loopback 边界。
  // 类型约束保证这里不会把机构 confidential client 带入消费账号入口。
  validateInstitutionProvider(providerForAdapter(provider));
}

export function consumerAccountProviderFingerprint(
  provider: ConsumerAccountOidcProvider,
): string {
  validateConsumerAccountProvider(provider);
  return institutionProviderFingerprint(providerForAdapter(provider));
}

function transactionKey(state: string): string {
  return `consumer.oidc.transaction.${createHash('sha256').update(state).digest('hex')}`;
}

function maskEmail(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const [local = '', domain = ''] = value.trim().split('@');
  if (!local || !domain) return undefined;
  return `${local.slice(0, 1)}***@${domain}`;
}

function maskPhone(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const digits = value.replace(/\D/g, '');
  return digits ? `***${digits.slice(-4)}` : undefined;
}

function projectVerifiedAuthentication(
  verified: VerifiedFederatedIdentity,
): VerifiedConsumerAccountAuthentication {
  const emailHint = maskEmail(verified.email);
  const phoneHint = maskPhone(verified.phoneNumber);
  return {
    authority: 'external_oidc',
    providerId: verified.providerId,
    authenticationBinding: {
      issuer: verified.issuer,
      subject: verified.subject,
    },
    assurance: {
      ...(verified.acr ? { acr: verified.acr } : {}),
      amr: [...verified.amr],
      ...(verified.authenticatedAt ? { authenticatedAt: verified.authenticatedAt } : {}),
    },
    contact: {
      ...(emailHint ? { emailHint } : {}),
      emailVerified: verified.emailVerified,
      ...(phoneHint ? { phoneHint } : {}),
      phoneVerified: verified.phoneNumberVerified,
    },
    grantedScopes: [...verified.grantedScopes],
    verifiedAt: verified.verifiedAt,
  };
}

/**
 * 消费账号登录只保留加密、单次 OIDC 事务，不写入 OwnerIdentityStore 或第二个账号事实库。
 * 账号本体与找回仍由外部成熟 CIAM 负责；兔机米 account_id 只由登记服务签发。
 */
export class ConsumerAccountOidcService {
  private readonly transactions: FileSecretStore;

  constructor(
    packageRoot: string,
    cipher: CipherAdapter,
    private readonly adapter: InstitutionOidcAdapter = new OpenIdClientAdapter(),
  ) {
    this.transactions = new FileSecretStore({
      filePath: path.join(packageRoot, 'identity', 'consumer-oidc-transactions.v1.json'),
      cipher,
    });
  }

  async start(provider: ConsumerAccountOidcProvider, now: string): Promise<string> {
    validateConsumerAccountProvider(provider);
    const configured = providerForAdapter(provider);
    const started = await this.adapter.startAuthorization(configured, now);
    await this.transactions.put(
      transactionKey(started.transaction.state),
      JSON.stringify(started.transaction),
    );
    return started.authorizationUrl;
  }

  async complete(input: {
    provider: ConsumerAccountOidcProvider;
    callbackUrl: string;
    now: string;
  }): Promise<VerifiedConsumerAccountAuthentication> {
    validateConsumerAccountProvider(input.provider);
    const callback = new URL(input.callbackUrl);
    const state = callback.searchParams.get('state') || '';
    if (!state) throw new Error('消费账号 OIDC 回调缺少 state');
    const key = transactionKey(state);
    const raw = await this.transactions.get(key);
    if (!raw) throw new Error('消费账号 OIDC 回调已使用、已过期或不属于本次登录');
    // 先消费再调用远端换码，失败也不允许同一事务重放。
    await this.transactions.delete(key);
    const transaction = JSON.parse(raw) as OidcAuthorizationTransaction;
    const configured = providerForAdapter(input.provider);
    if (
      transaction.providerId !== configured.id ||
      transaction.providerFingerprint !== consumerAccountProviderFingerprint(input.provider) ||
      transaction.redirectUri !== configured.redirectUri ||
      transaction.state !== state
    ) {
      throw new Error('消费账号 OIDC 登录事务绑定不匹配');
    }
    const nowMs = Date.parse(input.now);
    const createdAtMs = Date.parse(transaction.createdAt);
    const expiresAtMs = Date.parse(transaction.expiresAt);
    if (
      !Number.isFinite(nowMs) ||
      !Number.isFinite(createdAtMs) ||
      !Number.isFinite(expiresAtMs) ||
      createdAtMs >= expiresAtMs ||
      nowMs < createdAtMs ||
      nowMs >= expiresAtMs
    ) {
      throw new Error('消费账号 OIDC 登录事务已过期');
    }
    const verified = await this.adapter.completeAuthorization({
      provider: configured,
      callbackUrl: input.callbackUrl,
      transaction,
      verifiedAt: input.now,
    });
    return projectVerifiedAuthentication(verified);
  }

  /**
   * 仅供“登录后立即调用登记服务”的同一进程链路使用。access token 不写入事务文件，
   * 调用方必须在完成登记后立即丢弃，不能把它并入 Digital Self 或普通日志。
   */
  async completeWithAccessToken(input: {
    provider: ConsumerAccountOidcProvider;
    callbackUrl: string;
    now: string;
  }): Promise<{
    authentication: VerifiedConsumerAccountAuthentication;
    accessToken: string;
    accessTokenExpiresAt?: string;
  }> {
    validateConsumerAccountProvider(input.provider);
    const consumerAdapter = this.adapter as Partial<ConsumerOidcAdapter>;
    if (typeof consumerAdapter.completeAuthorizationWithAccessToken !== 'function') {
      throw new Error('消费账号 OIDC 适配器不能交付短时 access token');
    }
    const callback = new URL(input.callbackUrl);
    const state = callback.searchParams.get('state') || '';
    if (!state) throw new Error('消费账号 OIDC 回调缺少 state');
    const key = transactionKey(state);
    const raw = await this.transactions.get(key);
    if (!raw) throw new Error('消费账号 OIDC 回调已使用、已过期或不属于本次登录');
    await this.transactions.delete(key);
    const transaction = JSON.parse(raw) as OidcAuthorizationTransaction;
    const configured = providerForAdapter(input.provider);
    if (
      transaction.providerId !== configured.id ||
      transaction.providerFingerprint !== consumerAccountProviderFingerprint(input.provider) ||
      transaction.redirectUri !== configured.redirectUri ||
      transaction.state !== state
    ) {
      throw new Error('消费账号 OIDC 登录事务绑定不匹配');
    }
    const nowMs = Date.parse(input.now);
    const createdAtMs = Date.parse(transaction.createdAt);
    const expiresAtMs = Date.parse(transaction.expiresAt);
    if (
      !Number.isFinite(nowMs) ||
      !Number.isFinite(createdAtMs) ||
      !Number.isFinite(expiresAtMs) ||
      createdAtMs >= expiresAtMs ||
      nowMs < createdAtMs ||
      nowMs >= expiresAtMs
    ) {
      throw new Error('消费账号 OIDC 登录事务已过期');
    }
    const completed = await consumerAdapter.completeAuthorizationWithAccessToken({
      provider: configured,
      callbackUrl: input.callbackUrl,
      transaction,
      verifiedAt: input.now,
    });
    return {
      authentication: projectVerifiedAuthentication(completed.identity),
      accessToken: completed.accessToken,
      ...(completed.accessTokenExpiresAt
        ? { accessTokenExpiresAt: completed.accessTokenExpiresAt }
        : {}),
    };
  }
}
