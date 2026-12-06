/**
 * 最小 Relay Service — 加密邮局：路由 / 暂存 / ACK / 幂等 / TTL。
 * 不解释业务明文；不存 SubjectPackage。
 *
 * 用法: node dist/relay-service/server.js
 * 或:  node scripts/start-relay-service.cjs
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID as cryptoRandomUUID } from 'node:crypto';
import {
  forbiddenPersonalizationKeys,
  validateNetworkItem,
  type NetworkItemQuery,
} from '../subject-comm/network-item';
import {
  FileNetworkItemStore,
  MemoryNetworkItemStore,
  type NetworkItemStore,
} from './network-item-store';
import { createAliyunIqsWebDiscoveryProvider } from '../capability/adapters/aliyun-iqs-web-discovery';
import { createAliyunOpenSearchWebDiscoveryProvider } from '../capability/adapters/aliyun-opensearch-web-discovery';
import { createGeminiSearchConnector } from '../capability/adapters/gemini-search';
import {
  WebDiscoveryError,
  webDiscoveryProviderFromConnector,
  type WebDiscoveryProvider,
  type WebDiscoverySearchInput,
  type WebDiscoveryHit,
} from '../capability/web-discovery';
import { createWebDiscoveryGateway } from './web-discovery-gateway';
import { createFileAiAllowanceStore } from './ai-allowance';
import { createManagedAiGateway } from './ai-inference-gateway';
import type { TujimiIdentityRegistryHttpGateway } from './tujimi-identity-registry-http';
import { resolveTujimiIdentityRegistryRuntime } from './tujimi-identity-registry-runtime';

export { FileNetworkItemStore, MemoryNetworkItemStore } from './network-item-store';
export type { NetworkItemStore } from './network-item-store';
export { createWebDiscoveryGateway } from './web-discovery-gateway';
export { createManagedAiGateway } from './ai-inference-gateway';
export { createFileAiAllowanceStore } from './ai-allowance';
export { createTujimiIdentityRegistryHttpGateway } from './tujimi-identity-registry-http';
export {
  PostgresTujimiIdentityRegistry,
  TujimiReceiptSigner,
  createTujimiRegistryPostgresPool,
} from './tujimi-identity-registry-postgres';
export { JwkSetConsumerAccessTokenVerifier } from './tujimi-identity-registry-auth';
export { resolveTujimiIdentityRegistryRuntime } from './tujimi-identity-registry-runtime';

export interface RelayStoredEnvelope {
  purpose?: 'contact';
  version: 1;
  envelopeId: string;
  fromEndpointId: string;
  toEndpointId: string;
  keyId: string;
  createdAt: string;
  expiresAt?: string;
  sealed: unknown;
  signatureB64: string;
  ackedAt?: string;
  storedAt: string;
}

export interface RelayStore {
  putIfAbsent(env: RelayStoredEnvelope): Promise<{ inserted: boolean }>;
  listForRecipient(toEndpointId: string, opts?: { includeAcked?: boolean }): Promise<RelayStoredEnvelope[]>;
  ack(toEndpointId: string, envelopeId: string): Promise<{ ok: boolean }>;
  purgeExpired(nowIso: string): Promise<number>;
}

function safeId(id: string): string {
  return createHash('sha256').update(id).digest('hex').slice(0, 40);
}

/** 文件系统原子友好存储：每 envelope 一文件；envelopeId 唯一。 */
export class FileRelayStore implements RelayStore {
  constructor(private readonly dataDir: string) {}

  private fileFor(envelopeId: string): string {
    return path.join(this.dataDir, 'envelopes', `${safeId(envelopeId)}.json`);
  }

  async putIfAbsent(env: RelayStoredEnvelope): Promise<{ inserted: boolean }> {
    await fs.mkdir(path.join(this.dataDir, 'envelopes'), { recursive: true });
    const file = this.fileFor(env.envelopeId);
    try {
      await fs.access(file);
      return { inserted: false };
    } catch {
      /* create */
    }
    const tmp = `${file}.${process.pid}.${cryptoRandomUUID()}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(env, null, 2)}\n`, 'utf8');
    try {
      // Atomic create-if-absent; rename can replace another sender's envelope.
      await fs.link(tmp, file);
      return { inserted: true };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      return { inserted: false };
    } finally {
      await fs.unlink(tmp).catch(() => undefined);
    }
  }

  async listForRecipient(
    toEndpointId: string,
    opts: { includeAcked?: boolean } = {},
  ): Promise<RelayStoredEnvelope[]> {
    const dir = path.join(this.dataDir, 'envelopes');
    let names: string[] = [];
    try {
      names = await fs.readdir(dir);
    } catch {
      return [];
    }
    const out: RelayStoredEnvelope[] = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      try {
        const raw = await fs.readFile(path.join(dir, name), 'utf8');
        const env = JSON.parse(raw) as RelayStoredEnvelope;
        if (env.toEndpointId !== toEndpointId) continue;
        if (!opts.includeAcked && env.ackedAt) continue;
        out.push(env);
      } catch {
        /* skip corrupt */
      }
    }
    out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return out;
  }

  async ack(toEndpointId: string, envelopeId: string): Promise<{ ok: boolean }> {
    const file = this.fileFor(envelopeId);
    try {
      const raw = await fs.readFile(file, 'utf8');
      const env = JSON.parse(raw) as RelayStoredEnvelope;
      if (env.toEndpointId !== toEndpointId) return { ok: false };
      if (!env.ackedAt) {
        env.ackedAt = new Date().toISOString();
        const tmp = `${file}.${process.pid}.tmp`;
        await fs.writeFile(tmp, `${JSON.stringify(env, null, 2)}\n`, 'utf8');
        await fs.rename(tmp, file);
      }
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  async purgeExpired(nowIso: string): Promise<number> {
    const dir = path.join(this.dataDir, 'envelopes');
    let names: string[] = [];
    try {
      names = await fs.readdir(dir);
    } catch {
      return 0;
    }
    let n = 0;
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const file = path.join(dir, name);
      try {
        const env = JSON.parse(await fs.readFile(file, 'utf8')) as RelayStoredEnvelope;
        if (env.expiresAt && env.expiresAt < nowIso) {
          await fs.unlink(file);
          n += 1;
        }
      } catch {
        /* ignore */
      }
    }
    return n;
  }
}

function readBody(req: IncomingMessage, maxBytes = 1_000_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c) => {
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
      size += buf.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('body_too_large'), { code: 'body_too_large' }));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const raw = JSON.stringify(body);
  const retryAfterMs =
    body && typeof body === 'object' && !Array.isArray(body)
      ? Number((body as { retryAfterMs?: unknown }).retryAfterMs)
      : NaN;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(raw),
    ...(Number.isFinite(retryAfterMs) && retryAfterMs > 0
      ? { 'retry-after': String(Math.ceil(retryAfterMs / 1000)) }
      : {}),
  });
  res.end(raw);
}

/** 安全日志：仅 envelopeId / opaque endpoint / state / 错误类别。 */
function logSafe(event: string, fields: Record<string, string | number | boolean | undefined>): void {
  const line = JSON.stringify({ ts: new Date().toISOString(), event, ...fields });
  console.log(line);
}

function managedWebDiscoveryProviderId(env: NodeJS.ProcessEnv): string {
  const named = String(env.WEB_DISCOVERY_PROVIDER || '').trim().toLowerCase();
  if (named) return named;
  const iqsKey = String(env.WEB_DISCOVERY_PROVIDER_API_KEY || '').trim();
  if (iqsKey) return /^os-/i.test(iqsKey) ? 'aliyun-opensearch' : 'aliyun-iqs';
  if (String(env.GEMINI_API_KEY || '').trim()) return 'gemini';
  return 'aliyun-iqs';
}

export function resolveManagedAiGateway(
  env: NodeJS.ProcessEnv = process.env,
  dataDir = process.env.RELAY_DATA_DIR || path.join(process.cwd(), '.relay-data'),
) {
  const store = createFileAiAllowanceStore(dataDir);
  const apiKey = String(env.MANAGED_AI_PROVIDER_API_KEY || '').trim();
  const providerName = String(env.MANAGED_AI_PROVIDER || 'deepseek').trim() || 'deepseek';
  const model = String(env.MANAGED_AI_PROVIDER_MODEL || 'deepseek-v4-flash').trim() || 'deepseek-v4-flash';
  const baseUrl =
    String(env.MANAGED_AI_PROVIDER_BASE_URL || 'https://api.deepseek.com/v1').trim().replace(/\/+$/, '') ||
    'https://api.deepseek.com/v1';
  const trialTokenLimit = Number(env.MANAGED_AI_TRIAL_TOKEN_LIMIT || 5_000_000);
  const globalTokenCeiling = Number(env.MANAGED_AI_GLOBAL_TOKEN_CEILING || 50_000_000);
  const globalDailyRequests = Number(env.MANAGED_AI_GLOBAL_DAILY_REQUESTS || 2_000);
  const burstWindowMs = Number(env.MANAGED_AI_BURST_WINDOW_MS || 15_000);
  const burstMax = Number(env.MANAGED_AI_BURST_MAX || 16);
  const maxOutputTokens = Number(env.MANAGED_AI_MAX_OUTPUT_TOKENS || 2_048);
  const maxInputChars = Number(env.MANAGED_AI_MAX_INPUT_CHARS || 100_000);
  const concurrency = Number(env.MANAGED_AI_CONCURRENCY || 8);
  const timeoutMs = Number(env.MANAGED_AI_TIMEOUT_MS || 90_000);
  if (!apiKey) {
    logSafe('managed_ai_unavailable', { reason: 'MANAGED_AI_PROVIDER_SECRET_REQUIRED' });
  }
  return createManagedAiGateway({
    ...(apiKey
      ? {
          provider: {
            provider: providerName,
            baseUrl,
            apiKey,
            model,
          },
        }
      : {}),
    store,
    trialTokenLimit: Number.isFinite(trialTokenLimit) ? trialTokenLimit : 5_000_000,
    globalTokenCeiling: Number.isFinite(globalTokenCeiling) ? globalTokenCeiling : 50_000_000,
    globalDailyRequests: Number.isFinite(globalDailyRequests) ? globalDailyRequests : 2_000,
    burstWindowMs: Number.isFinite(burstWindowMs) ? burstWindowMs : 15_000,
    burstMax: Number.isFinite(burstMax) ? burstMax : 16,
    maxOutputTokens: Number.isFinite(maxOutputTokens) ? maxOutputTokens : 2_048,
    maxInputChars: Number.isFinite(maxInputChars) ? maxInputChars : 100_000,
    concurrency: Number.isFinite(concurrency) ? concurrency : 8,
    timeoutMs: Number.isFinite(timeoutMs) ? timeoutMs : 90_000,
    ...(env.MANAGED_AI_STRUCTURED_THINKING === 'disabled' ? { structuredThinking: { type: 'disabled' as const } } : {}),
    ...(env.MANAGED_AI_TOOL_THINKING === 'disabled' ? { toolThinking: { type: 'disabled' as const } } : {}),
    log: logSafe,
  });
}

function emptyManagedGateway(): ReturnType<typeof createWebDiscoveryGateway> {
  return createWebDiscoveryGateway({ log: logSafe });
}

/**
 * Provider failover stays entirely inside the Relay. The app still consumes one
 * WEB_DISCOVERY capability, and no provider is allowed to rank for a person.
 */
export function createFailoverWebDiscoveryProvider(
  providers: WebDiscoveryProvider[],
  log: (event: string, fields: Record<string, string | number | boolean | undefined>) => void = logSafe,
): WebDiscoveryProvider {
  const chain = providers.filter((provider, index, rows) =>
    !!provider && rows.findIndex((row) => row.id === provider.id) === index,
  );
  if (!chain.length) {
    throw new WebDiscoveryError('TEMPORARY_UNAVAILABLE', 'MANAGED_PROVIDER_SECRET_REQUIRED', 503);
  }
  return {
    id: chain.length === 1 ? chain[0]!.id : 'managed-failover',
    async search(input: WebDiscoverySearchInput): Promise<WebDiscoveryHit[]> {
      let lastError: unknown = new WebDiscoveryError(
        'TEMPORARY_UNAVAILABLE',
        'MANAGED_PROVIDER_SECRET_REQUIRED',
        503,
      );
      for (let index = 0; index < chain.length; index += 1) {
        const provider = chain[index]!;
        try {
          const hits = await provider.search(input);
          if (index > 0) {
            log('web_discovery_failover_ok', { provider: provider.id, attempt: index + 1 });
          }
          return hits;
        } catch (err) {
          lastError = err;
          const typed = err as { status?: string; httpStatus?: number };
          log('web_discovery_failover', {
            provider: provider.id,
            attempt: index + 1,
            status: String(typed.status || 'PROVIDER_ERROR').slice(0, 40),
            httpStatus: Number.isFinite(Number(typed.httpStatus)) ? Number(typed.httpStatus) : undefined,
            hasNext: index + 1 < chain.length,
          });
        }
      }
      throw lastError;
    },
  };
}

export function resolveManagedWebDiscoveryGateway(env: NodeJS.ProcessEnv = process.env) {
  const providerId = managedWebDiscoveryProviderId(env);
  const providers: WebDiscoveryProvider[] = [];
  if (providerId === 'aliyun-opensearch' || providerId === 'aliyun' || providerId === 'opensearch') {
    const apiKey = String(env.WEB_DISCOVERY_PROVIDER_API_KEY || '').trim();
    const endpoint = String(env.WEB_DISCOVERY_PROVIDER_ENDPOINT || '').trim();
    const workspace = String(env.WEB_DISCOVERY_PROVIDER_WORKSPACE || '').trim();
    const serviceId = String(env.WEB_DISCOVERY_PROVIDER_SERVICE_ID || '').trim();
    if (!apiKey || !endpoint) {
      logSafe('web_discovery_unavailable', { reason: 'MANAGED_PROVIDER_ENDPOINT_REQUIRED' });
    } else {
      try {
        providers.push(createAliyunOpenSearchWebDiscoveryProvider({
          apiKey,
          endpoint,
          ...(workspace ? { workspace } : {}),
          ...(serviceId ? { serviceId } : {}),
        }));
      } catch {
        logSafe('web_discovery_unavailable', { reason: 'MANAGED_PROVIDER_CONFIG_REQUIRED' });
      }
    }
  } else if (
    providerId === 'aliyun-iqs' ||
    providerId === 'iqs' ||
    providerId === 'iqs-unified' ||
    providerId === 'cleversee'
  ) {
    const apiKey = String(env.WEB_DISCOVERY_PROVIDER_API_KEY || '').trim();
    if (!apiKey) {
      logSafe('web_discovery_unavailable', { reason: 'MANAGED_PROVIDER_SECRET_REQUIRED' });
    } else {
      const endpoint = String(env.WEB_DISCOVERY_PROVIDER_ENDPOINT || '').trim();
      const configuredEngine = String(env.WEB_DISCOVERY_IQS_ENGINE_TYPE || '').trim();
      const engineType =
        configuredEngine === 'CNLiteBasic' || configuredEngine === 'CNAuto' || configuredEngine === 'Generic'
          ? configuredEngine
          : undefined;
      try {
        providers.push(createAliyunIqsWebDiscoveryProvider({
          apiKey,
          ...(endpoint ? { endpoint } : {}),
          ...(engineType ? { engineType } : {}),
          log: logSafe,
        }));
      } catch {
        logSafe('web_discovery_unavailable', { reason: 'MANAGED_PROVIDER_CONFIG_REQUIRED' });
      }
    }
  }

  // GEMINI_API_KEY is an independent server-side credential. When IQS/OpenSearch
  // is primary it becomes a mature-provider fallback; when Gemini is primary it
  // remains the only provider. No secret or provider choice crosses into the app.
  const geminiApiKey = String(
    providerId === 'gemini'
      ? env.WEB_DISCOVERY_PROVIDER_API_KEY || env.GEMINI_API_KEY || ''
      : env.GEMINI_API_KEY || '',
  ).trim();
  if (geminiApiKey && (providerId === 'gemini' || providers.length > 0)) {
    const model = String(env.GEMINI_SEARCH_MODEL || env.GEMINI_MODEL || env.WEB_DISCOVERY_PROVIDER_MODEL || '').trim();
    const connector = createGeminiSearchConnector({
      apiKey: geminiApiKey,
      ...(model ? { model } : {}),
    });
    providers.push(webDiscoveryProviderFromConnector(connector, 'gemini'));
  }
  if (!providers.length) return emptyManagedGateway();
  return createWebDiscoveryGateway({
    provider: createFailoverWebDiscoveryProvider(providers, logSafe),
    log: logSafe,
  });
}

export function createRelayServer(options: {
  store: RelayStore;
  networkItems?: NetworkItemStore;
  host?: string;
  port?: number;
  defaultTtlMs?: number;
  webDiscovery?: ReturnType<typeof createWebDiscoveryGateway>;
  aiInference?: ReturnType<typeof createManagedAiGateway>;
  identityRegistry?: TujimiIdentityRegistryHttpGateway;
}): { server: ReturnType<typeof createServer>; start: () => Promise<{ host: string; port: number }> } {
  const host = options.host || process.env.RELAY_HOST || '127.0.0.1';
  const port = options.port ?? Number(process.env.RELAY_PORT || 8787);
  const defaultTtlMs = options.defaultTtlMs ?? 7 * 24 * 3600 * 1000;
  const networkItems = options.networkItems || new MemoryNetworkItemStore();
  const webDiscovery = options.webDiscovery || null;
  const aiInference = options.aiInference || null;
  const identityRegistry = options.identityRegistry || null;

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${host}:${port}`);
      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, {
          ok: true,
          role: 'relay',
          plaintext: false,
          publicCandidates: true,
          webDiscovery: !!webDiscovery,
          managedAi: !!(aiInference && aiInference.ready),
          identityRegistry: !!identityRegistry,
        });
        return;
      }
      if (identityRegistry && await identityRegistry.handle(req, res, url)) {
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v1/web-discovery/search') {
        if (!webDiscovery) {
          sendJson(res, 404, { ok: false, error: 'not_found' });
          return;
        }
        let raw = '';
        try {
          raw = await readBody(req, 8_192);
        } catch {
          sendJson(res, 413, { ok: false, status: 'PROVIDER_ERROR', error: 'body_too_large' });
          return;
        }
        let body: unknown = {};
        try {
          body = JSON.parse(raw || '{}');
        } catch {
          sendJson(res, 400, { ok: false, status: 'PROVIDER_ERROR', error: 'invalid_json' });
          return;
        }
        const token = String(req.headers['x-install-capability-token'] || '').trim();
        const result = await webDiscovery.search({
          body,
          installToken: token,
        });
        sendJson(res, result.statusCode, result.body);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v1/ai/inference') {
        if (!aiInference) {
          sendJson(res, 404, { ok: false, error: 'not_found' });
          return;
        }
        let raw = '';
        try {
          raw = await readBody(req, 256_000);
        } catch {
          sendJson(res, 413, { ok: false, status: 'PAYLOAD_REJECTED', error: 'body_too_large' });
          return;
        }
        let body: unknown = {};
        try {
          body = JSON.parse(raw || '{}');
        } catch {
          sendJson(res, 400, { ok: false, status: 'PAYLOAD_REJECTED', error: 'invalid_json' });
          return;
        }
        const token = String(req.headers['x-install-capability-token'] || '').trim();
        const requestId = String(req.headers['x-request-id'] || '').trim();
        const ac = new AbortController();
        const abortIfClientGone = () => {
          if (!res.writableEnded) ac.abort();
        };
        req.once('aborted', abortIfClientGone);
        res.once('close', abortIfClientGone);
        try {
          const result = await aiInference.infer({
            body,
            installToken: token,
            signal: ac.signal,
            ...(requestId ? { requestId } : {}),
          });
          if (!res.headersSent && !res.destroyed && !ac.signal.aborted) sendJson(res, result.statusCode, result.body);
        } finally {
          req.off('aborted', abortIfClientGone);
          res.off('close', abortIfClientGone);
        }
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/ai/allowance') {
        if (!aiInference) {
          sendJson(res, 404, { ok: false, error: 'not_found' });
          return;
        }
        const token = String(req.headers['x-install-capability-token'] || '').trim();
        const result = await aiInference.allowance({ installToken: token });
        sendJson(res, result.statusCode, result.body);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v1/network-items') {
        const body = JSON.parse(await readBody(req) || '{}') as unknown;
        const checked = validateNetworkItem(body);
        if (!checked.ok) {
          sendJson(res, 400, { ok: false, error: 'invalid_item', reason: checked.reason });
          return;
        }
        const stored = await networkItems.put(checked.item);
        logSafe('network_item_publish', { itemId: stored.itemId, publisher: checked.item.publisherSubjectId });
        sendJson(res, 200, { ok: true, itemId: stored.itemId });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/network-items') {
        const queryKeys: Record<string, unknown> = {};
        url.searchParams.forEach((value, key) => {
          queryKeys[key] = value;
        });
        const forbidden = forbiddenPersonalizationKeys(queryKeys);
        if (forbidden.length) {
          logSafe('network_item_query_rejected', { reason: forbidden[0] });
          sendJson(res, 400, { ok: false, error: 'query_keys_rejected', keys: forbidden });
          return;
        }
        const limitRaw = url.searchParams.get('limit');
        const kind = url.searchParams.get('kind');
        const publisher = url.searchParams.get('publisher');
        const createdAfter = url.searchParams.get('createdAfter');
        const createdBefore = url.searchParams.get('createdBefore');
        const visibility = url.searchParams.get('visibility');
        const cursor = url.searchParams.get('cursor');
        const query: NetworkItemQuery = {
          ...(kind ? { kind } : {}),
          ...(publisher ? { publisher } : {}),
          ...(createdAfter ? { createdAfter } : {}),
          ...(createdBefore ? { createdBefore } : {}),
          ...(visibility ? { visibility } : {}),
          ...(cursor ? { cursor } : {}),
          ...(limitRaw != null && limitRaw !== '' ? { limit: Number(limitRaw) } : {}),
        };
        const listed = await networkItems.list(query, new Date().toISOString());
        logSafe('network_item_list', { count: listed.items.length });
        sendJson(res, 200, {
          items: listed.items,
          ...(listed.nextCursor ? { nextCursor: listed.nextCursor } : {}),
        });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v1/envelopes') {
        const body = JSON.parse(await readBody(req)) as RelayStoredEnvelope;
        if (body.purpose || typeof body.envelopeId !== 'string' || body.envelopeId.startsWith('dm_') || !body.envelopeId || !body.toEndpointId || !body.fromEndpointId || !body.sealed) {
          sendJson(res, 400, { ok: false, error: 'invalid_envelope' });
          return;
        }
        // 拒绝疑似明文业务字段
        const sealedStr = JSON.stringify(body.sealed);
        if (/\"intent\"|\"seeking\"|\"offering\"|\"events\"/.test(sealedStr) && !('ciphertextB64' in (body.sealed as object))) {
          sendJson(res, 400, { ok: false, error: 'plaintext_rejected' });
          return;
        }
        const storedAt = new Date().toISOString();
        const expiresAt =
          body.expiresAt || new Date(Date.now() + defaultTtlMs).toISOString();
        const { inserted } = await options.store.putIfAbsent({
          version: 1,
          envelopeId: body.envelopeId,
          fromEndpointId: body.fromEndpointId,
          toEndpointId: body.toEndpointId,
          keyId: body.keyId,
          createdAt: body.createdAt || storedAt,
          expiresAt,
          sealed: body.sealed,
          signatureB64: body.signatureB64,
          storedAt,
        });
        logSafe('envelope_submit', {
          envelopeId: body.envelopeId,
          from: body.fromEndpointId,
          to: body.toEndpointId,
          duplicate: !inserted,
        });
        sendJson(res, 200, {
          ok: true,
          duplicate: !inserted,
          state: inserted ? 'delivered-to-relay' : 'duplicate',
        });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/envelopes') {
        const to = url.searchParams.get('to') || '';
        if (!to) {
          sendJson(res, 400, { ok: false, error: 'missing_to' });
          return;
        }
        await options.store.purgeExpired(new Date().toISOString());
        const items = (await options.store.listForRecipient(to, { includeAcked: false })).filter(i => !i.purpose);
        logSafe('envelope_fetch', { to, count: items.length });
        sendJson(res, 200, { items });
        return;
      }
      const ackMatch = url.pathname.match(/^\/v1\/envelopes\/([^/]+)\/ack$/);
      if (req.method === 'POST' && ackMatch) {
        const envelopeId = decodeURIComponent(ackMatch[1]!);
        const body = JSON.parse(await readBody(req) || '{}') as { endpointId?: string };
        if (!body.endpointId) {
          sendJson(res, 400, { ok: false, error: 'missing_endpointId' });
          return;
        }
        const target = (await options.store.listForRecipient(body.endpointId, { includeAcked: true })).find(i => i.envelopeId === envelopeId);
        const r = target?.purpose ? { ok: false } : await options.store.ack(body.endpointId, envelopeId);
        logSafe('envelope_ack', {
          envelopeId,
          to: body.endpointId,
          ok: r.ok,
        });
        sendJson(res, 200, r);
        return;
      }
      sendJson(res, 404, { ok: false, error: 'not_found' });
    } catch (err) {
      logSafe('relay_error', {
        category: 'handler_error',
        message: err instanceof Error ? err.message.slice(0, 80) : 'unknown',
      });
      sendJson(res, 500, { ok: false, error: 'internal' });
    }
  });

  return {
    server,
    start: () =>
      new Promise((resolve, reject) => {
        server.listen(port, host, () => {
          const addr = server.address();
          const bound = typeof addr === 'object' && addr ? addr.port : port;
          resolve({ host, port: bound });
        });
        server.on('error', reject);
      }),
  };
}

async function main(): Promise<void> {
  const dataDir =
    process.env.RELAY_DATA_DIR || path.join(process.cwd(), '.relay-data');
  await fs.mkdir(dataDir, { recursive: true });
  const store = new FileRelayStore(dataDir);
  const networkItems = new FileNetworkItemStore(dataDir);
  const identityRegistry = await resolveTujimiIdentityRegistryRuntime(process.env, store);
  const { server, start } = createRelayServer({
    store,
    networkItems,
    webDiscovery: resolveManagedWebDiscoveryGateway(),
    aiInference: resolveManagedAiGateway(process.env, dataDir),
    ...(identityRegistry ? { identityRegistry: identityRegistry.gateway } : {}),
  });
  if (identityRegistry) {
    server.once('close', () => void identityRegistry.close());
  }
  const addr = await start();
  logSafe('relay_listen', { host: addr.host, port: addr.port, dataDir });
}

if (require.main === module) {
  main().catch((err) => {
    console.error(JSON.stringify({ event: 'relay_fatal', category: 'startup' }));
    process.exit(1);
  });
}
