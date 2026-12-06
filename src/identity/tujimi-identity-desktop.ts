import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type * as Jose from 'jose';
import { FileSecretStore, type CipherAdapter } from '../infrastructure/secret-store';
import type { SubjectIdentity } from '../subject-core/subject-package';
import {
  ConsumerAccountOidcService,
  validateConsumerAccountProvider,
  type ConsumerAccountOidcProvider,
} from './consumer-account-oidc';
import { projectIdentityLayers, type IdentityLayers } from './identity-layers';
import {
  TujimiIdentityRegistryHttpClient,
  TujimiIdentityRegistryError,
  type TujimiIdentityRegistryClientOptions,
} from './tujimi-identity-registry';
import { validateTujimiId, verifyCachedTujimiIdReceipt } from './tujimi-id-receipt';
import { ContactNetworkClient } from '../subject-comm/contact-network';

const RECEIPT_KEY = 'tujimi.id.receipt.v1';
const CALLBACK_TIMEOUT_MS = 5 * 60_000;

export interface TujimiIdentityDesktopConfiguration {
  contactsEnabled?: boolean;
  environment: 'development_sandbox' | 'production';
  provider: ConsumerAccountOidcProvider;
  registry: Omit<TujimiIdentityRegistryClientOptions, 'authorization' | 'fetchImpl'> & {
    fetchImpl?: typeof fetch;
  };
}

export interface TujimiIdentityAvailability {
  available: boolean;
  environment: 'development_sandbox' | 'production' | 'not_configured';
  providerName?: string;
  readFailed?: boolean;
}

export interface TujimiIdentityDesktopClient {
  readonly contacts?: ContactNetworkClient | undefined;
  contactConnectionError?: string | undefined;
  availability(): TujimiIdentityAvailability;
  project(input: {
    subjectId: string;
    identity: SubjectIdentity;
    now: string;
  }): Promise<IdentityLayers>;
  startLogin(input: {
    subjectId: string;
    handle?: string;
    now: string;
  }): Promise<{ flowId: string; authorizationUrl: string }>;
  finishLogin(input: {
    flowId: string;
    subjectId: string;
    identity: SubjectIdentity;
  }): Promise<IdentityLayers>;
  cancelLogin(input: { flowId: string; subjectId: string }): Promise<void>;
  close(): Promise<void>;
}

export interface TujimiIdentityDesktopClientFactory {
  create(packageRoot: string): TujimiIdentityDesktopClient;
}

interface PendingCallback {
  flowId: string;
  subjectId: string;
  handle?: string;
  finishing?: boolean;
  idempotencyKey: string;
  callbackUrl: Promise<string>;
  cancel(error?: Error): Promise<void>;
}

function callbackServer(redirectUri: string): Promise<{
  callbackUrl: Promise<string>;
  cancel(error?: Error): Promise<void>;
}> {
  const redirect = new URL(redirectUri);
  if (
    redirect.protocol !== 'http:' ||
    redirect.hostname !== '127.0.0.1' ||
    !redirect.port ||
    !redirect.pathname ||
    redirect.username ||
    redirect.password ||
    redirect.search ||
    redirect.hash
  ) {
    throw new Error('兔机米账号回调必须使用固定 127.0.0.1 loopback 地址和端口');
  }

  let server: Server | undefined;
  let settled = false;
  let resolveCallback!: (value: string) => void;
  let rejectCallback!: (error: Error) => void;
  const callbackUrl = new Promise<string>((resolve, reject) => {
    resolveCallback = resolve;
    rejectCallback = reject;
  });
  // 用户关闭浏览器或不返回时，超时错误由 finishLogin 消费；这里阻止未处理拒绝告警。
  void callbackUrl.catch(() => undefined);
  const finish = (value?: string, error?: Error) => {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);
    if (error) rejectCallback(error);
    else resolveCallback(value || '');
    if (server) void new Promise<void>((resolve) => server!.close(() => resolve()));
  };
  const timeout = setTimeout(
    () => finish(undefined, new Error('兔机米账号登录在 5 分钟内没有完成')),
    CALLBACK_TIMEOUT_MS,
  );

  return new Promise((resolve, reject) => {
    server = createServer((req, res) => {
      try {
        const incoming = new URL(req.url || '/', redirect.origin);
        if (req.method !== 'GET' || incoming.pathname !== redirect.pathname) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
          return;
        }
        if (incoming.searchParams.has('error')) {
          const code = String(incoming.searchParams.get('error') || 'authorization_failed')
            .replace(/[^A-Za-z0-9_.-]/g, '')
            .slice(0, 80);
          res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
            .end('兔机米账号登录没有完成，可以关闭此页面。');
          finish(undefined, new Error(`兔机米账号登录失败：${code}`));
          return;
        }
        const absolute = `${redirect.origin}${incoming.pathname}${incoming.search}`;
        res.writeHead(200, {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          connection: 'close',
        }).end('已收到登录回调，请返回兔机米查看开通结果。');
        finish(absolute);
      } catch {
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
          .end('callback failed');
        finish(undefined, new Error('兔机米账号回调无效'));
      }
    });
    server.once('error', (error) => {
      finish(undefined, error instanceof Error ? error : new Error('兔机米账号回调服务失败'));
      reject(error);
    });
    server.listen(Number(redirect.port), redirect.hostname, () => resolve({
      callbackUrl,
      cancel: async (error = new Error('兔机米账号登录已取消')) => {
        finish(undefined, error);
        if (server?.listening) {
          await new Promise<void>((done) => server!.close(() => done()));
        }
      },
    }));
  });
}

function registryClient(
  config: TujimiIdentityDesktopConfiguration,
  accessToken: string,
): TujimiIdentityRegistryHttpClient {
  return new TujimiIdentityRegistryHttpClient({
    ...config.registry,
    authorization: { accessToken: async () => accessToken },
  });
}

export class ConfiguredTujimiIdentityDesktopClient implements TujimiIdentityDesktopClient {
  readonly contacts: ContactNetworkClient | undefined;
  contactConnectionError: string | undefined;
  private readonly oidc: Pick<ConsumerAccountOidcService, 'start' | 'completeWithAccessToken'>;
  private readonly receipts: FileSecretStore;
  private pending: PendingCallback | null = null;

  constructor(
    packageRoot: string,
    cipher: CipherAdapter,
    private readonly config: TujimiIdentityDesktopConfiguration,
    oidc?: Pick<ConsumerAccountOidcService, 'start' | 'completeWithAccessToken'>,
    private readonly clock: () => string = () => new Date().toISOString(),
  ) {
    validateConsumerAccountProvider(config.provider);
    if (!config.provider.audience) throw new Error('兔机米账号 OIDC 缺少登记服务 audience');
    if (!config.registry.trustedReceiptPublicKeys.length) {
      throw new Error('兔机米号回执缺少可信公钥');
    }
    this.oidc = oidc || new ConsumerAccountOidcService(packageRoot, cipher);
    this.contacts = config.contactsEnabled ? new ContactNetworkClient(packageRoot, cipher, config.registry) : undefined;
    this.receipts = new FileSecretStore({
      filePath: `${packageRoot}/identity/tujimi-id-receipt.v1.json`,
      cipher,
    });
  }

  availability(): TujimiIdentityAvailability {
    return {
      available: true,
      environment: this.config.environment,
      providerName: this.config.provider.displayName,
    };
  }

  async project(input: {
    subjectId: string;
    identity: SubjectIdentity;
    now: string;
  }): Promise<IdentityLayers> {
    const compactJwt = await this.receipts.get(RECEIPT_KEY);
    if (!compactJwt) return projectIdentityLayers(input);
    try {
      const verified = await verifyCachedTujimiIdReceipt({
        compactJwt,
        trustedPublicKeys: this.config.registry.trustedReceiptPublicKeys,
        expectedIssuer: this.config.registry.expectedReceiptIssuer,
        expectedAudience: this.config.registry.expectedReceiptAudience,
        expectedSubjectId: input.subjectId,
        now: input.now,
      });
      return projectIdentityLayers({ ...input, tujimiIdReceipt: verified });
    } catch {
      await this.receipts.delete(RECEIPT_KEY).catch(() => undefined);
      throw new Error('兔机米号本地回执无法核验');
    }
  }

  async startLogin(input: {
    subjectId: string;
    handle?: string;
    now: string;
  }): Promise<{ flowId: string; authorizationUrl: string }> {
    if (this.pending) throw new Error('已有一项兔机米号登录正在进行');
    const subjectId = String(input.subjectId || '').trim();
    if (!subjectId) throw new Error('兔机米号开通缺少当前 Subject');
    const handle = input.handle === undefined ? undefined : validateTujimiId(input.handle);
    const loopback = await callbackServer(this.config.provider.redirectUri);
    try {
      const authorizationUrl = await this.oidc.start(this.config.provider, input.now);
      const flowId = `flow_${randomUUID()}`;
      this.pending = {
        flowId,
        subjectId,
        ...(handle === undefined ? {} : { handle }),
        idempotencyKey: `claim:${randomUUID()}`,
        callbackUrl: loopback.callbackUrl,
        cancel: loopback.cancel,
      };
      return { flowId, authorizationUrl };
    } catch (error) {
      await loopback.cancel(error instanceof Error ? error : new Error('兔机米号登录启动失败'));
      throw error;
    }
  }

  async finishLogin(input: {
    flowId: string;
    subjectId: string;
    identity: SubjectIdentity;
  }): Promise<IdentityLayers> {
    const pending = this.pending;
    if (!pending || pending.flowId !== input.flowId || pending.subjectId !== input.subjectId) {
      throw new Error('兔机米号登录流程不存在或不属于当前 Subject');
    }
    if (pending.finishing) throw new Error('兔机米号身份核验正在进行');
    pending.finishing = true;
    const assertCurrent = () => {
      if (this.pending !== pending) throw new Error('已取消本次身份核验');
    };
    try {
      const callbackUrl = await pending.callbackUrl;
      assertCurrent();
      const completed = await this.oidc.completeWithAccessToken({
        provider: this.config.provider,
        callbackUrl,
        now: this.clock(),
      });
      assertCurrent();
      const client = registryClient(this.config, completed.accessToken);
      const result = pending.handle === undefined
        ? await client.readCurrentReceipt(input.subjectId, this.clock)
        : await client.executeWithCompactReceipt({
            operation: 'claim', handle: pending.handle, subjectId: input.subjectId,
            idempotencyKey: pending.idempotencyKey,
          }, this.clock).catch(error => {
            // 首次登记成功但响应丢失/本机缓存丢失时，重新登录恢复已有号码，不再领取新号。
            if (error instanceof TujimiIdentityRegistryError && error.code === 'HANDLE_ALREADY_CLAIMED') {
              assertCurrent();
              return client.readCurrentReceipt(input.subjectId, this.clock);
            }
            throw error;
          });
      assertCurrent();
      await this.receipts.put(RECEIPT_KEY, result.compactJwt);
      assertCurrent();
      if (this.contacts) {
        // Identity login remains successful if reachability is temporarily unavailable.
        // The contacts panel verifies live service state and offers login again when needed.
        const name = input.identity.displayName && input.identity.displayName !== '我的数字之我'
          ? input.identity.displayName : `@${result.verifiedReceipt.handle}`;
        this.contactConnectionError = undefined;
        await this.contacts.register(completed.accessToken, input.subjectId, name, assertCurrent)
          .catch(error => { this.contactConnectionError = (error as Error).message; });
        assertCurrent();
      }
      return projectIdentityLayers({
        subjectId: input.subjectId,
        identity: input.identity,
        tujimiIdReceipt: result.verifiedReceipt,
        now: this.clock(),
      });
    } finally {
      if (this.pending === pending) this.pending = null;
      await pending.cancel().catch(() => undefined);
    }
  }

  async cancelLogin(input: { flowId: string; subjectId: string }): Promise<void> {
    if (!this.pending || this.pending.flowId !== input.flowId || this.pending.subjectId !== input.subjectId) {
      throw new Error('兔机米号登录流程不存在或不属于当前 Subject');
    }
    await this.close();
  }

  async close(): Promise<void> {
    const pending = this.pending;
    this.pending = null;
    if (pending) await pending.cancel().catch(() => undefined);
  }
}

export function createTujimiIdentityDesktopClientFactory(input: {
  cipher: CipherAdapter;
  configuration: TujimiIdentityDesktopConfiguration;
}): TujimiIdentityDesktopClientFactory {
  return {
    create: (packageRoot) => new ConfiguredTujimiIdentityDesktopClient(
      packageRoot,
      input.cipher,
      input.configuration,
    ),
  };
}

export function parseTrustedReceiptJwks(value: string): Jose.JWK[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error('兔机米号回执 JWKS 不是有效 JSON');
  }
  const keys = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as { keys?: unknown }).keys
    : undefined;
  if (!Array.isArray(keys) || !keys.length || keys.some((key) => !key || typeof key !== 'object')) {
    throw new Error('兔机米号回执 JWKS 必须包含非空 keys 数组');
  }
  return keys as Jose.JWK[];
}
