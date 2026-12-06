import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  TUJIMI_IDENTITY_EXPORT_PATH,
  TUJIMI_ID_CURRENT_PATH,
  TujimiIdentityRegistryError,
  type TujimiIdentityRegistryCommand,
  type TujimiIdentityRegistryErrorCode,
} from '../identity/tujimi-identity-registry';
import type { ConsumerAccessTokenVerifier } from './tujimi-identity-registry-auth';
import type { TujimiIdentityRegistryService } from './tujimi-identity-registry-postgres';

const commandRoutes = new Map<string, TujimiIdentityRegistryCommand['operation']>([
  ['/v1/tujimi-id/claims', 'claim'],
  ['/v1/tujimi-id/renames', 'rename'],
  ['/v1/tujimi-id/freezes', 'freeze'],
  ['/v1/tujimi-id/recoveries', 'recover'],
  ['/v1/tujimi-id/rebindings', 'rebind'],
]);

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(raw),
    'cache-control': 'no-store',
  });
  res.end(raw);
}

function readBody(req: IncomingMessage, maxBytes = 16_384): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > maxBytes) {
        reject(new Error('body_too_large'));
        req.destroy();
        return;
      }
      chunks.push(buffer);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function bearerToken(req: IncomingMessage): string {
  const authorization = String(req.headers.authorization || '');
  const match = authorization.match(/^Bearer ([^\s]+)$/i);
  if (!match || !match[1] || match[1].length > 16_384) {
    throw new TujimiIdentityRegistryError('AUTHENTICATION_REQUIRED', 401, false);
  }
  return match[1];
}

function expectedVersion(req: IncomingMessage, body: Record<string, unknown>): number {
  const header = String(req.headers['if-match'] || '').trim();
  const match = header.match(/^"?(\d+)"?$/);
  const headerVersion = match ? Number(match[1]) : NaN;
  const bodyVersion = Number(body.expected_binding_version);
  if (!Number.isSafeInteger(headerVersion) || headerVersion < 1 || headerVersion !== bodyVersion) {
    throw new TujimiIdentityRegistryError('BINDING_VERSION_CONFLICT', 412, false);
  }
  return headerVersion;
}

function commandFromRequest(
  req: IncomingMessage,
  operation: TujimiIdentityRegistryCommand['operation'],
  body: Record<string, unknown>,
): TujimiIdentityRegistryCommand {
  if ('account_id' in body) {
    throw new TujimiIdentityRegistryError('CONTRACT_INVALID', 400, false);
  }
  const allowedKeys = new Set([
    'subject_id',
    ...(operation === 'claim' || operation === 'rename' ? ['handle'] : []),
    ...(operation === 'claim' ? [] : ['expected_binding_version']),
  ]);
  if (Object.keys(body).some((key) => !allowedKeys.has(key))) {
    throw new TujimiIdentityRegistryError('CONTRACT_INVALID', 400, false);
  }
  const idempotencyKey = String(req.headers['idempotency-key'] || '').trim();
  const subjectId = String(body.subject_id || '').trim();
  if (operation === 'claim') {
    return {
      operation,
      idempotencyKey,
      subjectId,
      handle: String(body.handle || ''),
    };
  }
  const version = expectedVersion(req, body);
  if (operation === 'rename') {
    return {
      operation,
      idempotencyKey,
      subjectId,
      handle: String(body.handle || ''),
      expectedBindingVersion: version,
    };
  }
  return {
    operation,
    idempotencyKey,
    subjectId,
    expectedBindingVersion: version,
  };
}

function httpStatusFor(code: TujimiIdentityRegistryErrorCode, fallback: number): number {
  const mapped: Partial<Record<TujimiIdentityRegistryErrorCode, number>> = {
    AUTHENTICATION_REQUIRED: 401,
    IDENTITY_NOT_FOUND: 404,
    SUBJECT_BINDING_MISMATCH: 403,
    RECENT_STRONG_AUTH_REQUIRED: 403,
    HANDLE_INVALID: 400,
    HANDLE_RESERVED: 409,
    HANDLE_TAKEN: 409,
    HANDLE_ALREADY_CLAIMED: 409,
    HANDLE_UNCHANGED: 409,
    HANDLE_COOLDOWN: 409,
    RENAME_RATE_LIMITED: 429,
    ACCOUNT_FROZEN: 423,
    ACCOUNT_CLOSED: 410,
    SUBJECT_ALREADY_BOUND: 409,
    BINDING_VERSION_CONFLICT: 412,
    IDEMPOTENCY_CONFLICT: 409,
    RATE_LIMITED: 429,
    SERVICE_UNAVAILABLE: 503,
    CONTRACT_INVALID: 400,
  };
  return mapped[code] || fallback || 500;
}

export interface TujimiIdentityRegistryHttpGateway {
  handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean>;
}

export function createTujimiIdentityRegistryHttpGateway(options: {
  registry: TujimiIdentityRegistryService;
  accessTokens: ConsumerAccessTokenVerifier;
  now?: () => string;
  log?: (event: string, fields: Record<string, string | number | boolean | undefined>) => void;
}): TujimiIdentityRegistryHttpGateway {
  const now = options.now || (() => new Date().toISOString());
  const log = options.log || (() => undefined);
  return {
    async handle(req, res, url): Promise<boolean> {
      const operation = commandRoutes.get(url.pathname);
      const isExport = url.pathname === TUJIMI_IDENTITY_EXPORT_PATH;
      const isCurrent = url.pathname === TUJIMI_ID_CURRENT_PATH;
      if (!operation && !isExport && !isCurrent) return false;
      const requestId = String(req.headers['x-request-id'] || `registry_${randomUUID()}`).slice(0, 128);
      try {
        if ((operation && req.method !== 'POST') || ((isExport || isCurrent) && req.method !== 'GET')) {
          sendJson(res, 405, {
            error: { code: 'CONTRACT_INVALID', retryable: false, request_id: requestId },
          });
          return true;
        }
        const at = now();
        let authentication;
        try {
          authentication = await options.accessTokens.verify(bearerToken(req), at);
        } catch {
          throw new TujimiIdentityRegistryError('AUTHENTICATION_REQUIRED', 401, false);
        }
        if (isCurrent) {
          if ([...url.searchParams.keys()].some(key => key !== 'subject_id') ||
              url.searchParams.getAll('subject_id').length !== 1) {
            throw new TujimiIdentityRegistryError('CONTRACT_INVALID', 400, false);
          }
          const result = await options.registry.readCurrentReceipt({
            authentication, subjectId: url.searchParams.get('subject_id') || '', now: now(),
          });
          sendJson(res, 200, result);
          log('tujimi_identity_refresh', { requestId, ok: true });
          return true;
        }
        if (isExport) {
          const exported = await options.registry.exportIdentityData({ authentication, now: at });
          sendJson(res, 200, exported);
          log('tujimi_identity_export', { requestId, ok: true });
          return true;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(await readBody(req) || '{}');
        } catch {
          throw new TujimiIdentityRegistryError('CONTRACT_INVALID', 400, false);
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new TujimiIdentityRegistryError('CONTRACT_INVALID', 400, false);
        }
        const command = commandFromRequest(
          req,
          operation!,
          parsed as Record<string, unknown>,
        );
        const result = await options.registry.execute({ authentication, command, now: at });
        sendJson(res, 200, { receipt: result.receipt, replayed: result.replayed });
        log('tujimi_identity_command', {
          requestId,
          operation,
          replayed: result.replayed,
          ok: true,
        });
        return true;
      } catch (error) {
        const typed = error instanceof TujimiIdentityRegistryError
          ? error
          : new TujimiIdentityRegistryError('SERVICE_UNAVAILABLE', 503, true);
        const status = httpStatusFor(typed.code, typed.httpStatus);
        sendJson(res, status, {
          error: {
            code: typed.code,
            retryable: typed.retryable,
            request_id: requestId,
          },
        });
        log('tujimi_identity_command', {
          requestId,
          operation: operation || (isExport ? 'export' : isCurrent ? 'refresh' : undefined),
          ok: false,
          error: typed.code,
        });
        return true;
      }
    },
  };
}
