import type * as Jose from 'jose';

type JoseModule = typeof Jose;
const dynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<JoseModule>;

export interface VerifiedRegistryAccountAuthentication {
  issuer: string;
  subject: string;
  acr?: string;
  amr: string[];
  authenticatedAt?: string;
  strongAuthentication: boolean;
}

export interface ConsumerAccessTokenVerifier {
  verify(accessToken: string, now: string): Promise<VerifiedRegistryAccountAuthentication>;
}

export interface JwkSetConsumerAccessTokenVerifierOptions {
  trustedPublicKeys?: Jose.JWK[];
  trustedJwksUri?: string;
  expectedIssuer: string;
  expectedAudience: string;
  algorithms?: Array<'RS256' | 'ES256' | 'EdDSA'>;
  strongAuthenticationAcrValues?: string[];
  strongAuthenticationAmrValues?: string[];
}

function validatePublicKeys(keys: Jose.JWK[]): void {
  if (!keys.length) throw new Error('消费账号 access token 缺少可信公钥');
  for (const key of keys) {
    if (!key.kid || !key.kty || key.kty === 'oct' || 'd' in key || 'k' in key) {
      throw new Error('消费账号 access token 只接受带 kid 的非对称公钥');
    }
    if (key.use && key.use !== 'sig') throw new Error('消费账号公钥用途必须为签名');
  }
}

/**
 * Relay 内的 JWT access token 核验器。注册、密码、MFA 与找回仍由成熟 CIAM 负责；
 * 本类只核验已经签发给登记服务 audience 的短时 token，不保存 token 原文。
 */
export class JwkSetConsumerAccessTokenVerifier implements ConsumerAccessTokenVerifier {
  private readonly algorithms: Array<'RS256' | 'ES256' | 'EdDSA'>;
  private readonly keyResolverPromise: Promise<Jose.JWTVerifyGetKey>;

  constructor(private readonly options: JwkSetConsumerAccessTokenVerifierOptions) {
    const hasLocalKeys = !!options.trustedPublicKeys?.length;
    const hasRemoteKeys = !!options.trustedJwksUri;
    if (hasLocalKeys === hasRemoteKeys) {
      throw new Error('消费账号 access token 必须且只能配置本地公钥集或远程 JWKS');
    }
    if (options.trustedPublicKeys) validatePublicKeys(options.trustedPublicKeys);
    if (options.trustedJwksUri) {
      const uri = new URL(options.trustedJwksUri);
      const loopback = uri.hostname === '127.0.0.1' || uri.hostname === 'localhost' ||
        uri.hostname === '[::1]';
      if (uri.protocol !== 'https:' && !(uri.protocol === 'http:' && loopback)) {
        throw new Error('消费账号远程 JWKS 必须使用 HTTPS（本机回环测试除外）');
      }
    }
    this.algorithms = options.algorithms?.length
      ? [...new Set(options.algorithms)]
      : ['RS256', 'ES256', 'EdDSA'];
    this.keyResolverPromise = dynamicImport('jose').then((jose) => {
      if (options.trustedJwksUri) {
        return jose.createRemoteJWKSet(new URL(options.trustedJwksUri), {
          timeoutDuration: 5_000,
          cooldownDuration: 30_000,
          cacheMaxAge: 10 * 60_000,
        });
      }
      return jose.createLocalJWKSet({ keys: options.trustedPublicKeys! });
    });
  }

  async verify(
    accessToken: string,
    now: string,
  ): Promise<VerifiedRegistryAccountAuthentication> {
    const nowMs = Date.parse(now);
    if (!Number.isFinite(nowMs)) throw new Error('消费账号核验时间无效');
    if (!accessToken || accessToken.length > 16_384) throw new Error('消费账号 access token 无效');
    const jose = await dynamicImport('jose');
    const result = await jose.jwtVerify(
      accessToken,
      await this.keyResolverPromise,
      {
        algorithms: this.algorithms,
        issuer: this.options.expectedIssuer,
        audience: this.options.expectedAudience,
        currentDate: new Date(nowMs),
        clockTolerance: 30,
        requiredClaims: ['iss', 'aud', 'sub', 'iat', 'exp'],
      },
    );
    const subject = String(result.payload.sub || '').trim();
    if (!subject || subject.length > 512) throw new Error('消费账号 token 缺少稳定 subject');
    const acr = typeof result.payload.acr === 'string' ? result.payload.acr : undefined;
    const amr = Array.isArray(result.payload.amr)
      ? result.payload.amr.filter((value): value is string => typeof value === 'string')
      : [];
    const authTime = typeof result.payload.auth_time === 'number'
      ? new Date(result.payload.auth_time * 1000).toISOString()
      : undefined;
    const strongByAcr = !!acr && !!this.options.strongAuthenticationAcrValues?.includes(acr);
    const requiredAmr = this.options.strongAuthenticationAmrValues || [];
    const strongByAmr = requiredAmr.length > 0 && requiredAmr.every((value) => amr.includes(value));
    return {
      issuer: this.options.expectedIssuer,
      subject,
      ...(acr ? { acr } : {}),
      amr: [...new Set(amr)].sort(),
      ...(authTime ? { authenticatedAt: authTime } : {}),
      strongAuthentication: strongByAcr || strongByAmr,
    };
  }
}
