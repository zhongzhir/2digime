/**
 * 当前搜索的请求身份与可见结果合并。
 * 只守机械不变量：哪一次搜索、PRIMARY 不得被 ABOUT 覆盖、过期异步不得改当前 UI。
 */
import { randomBytes } from 'node:crypto';
import { normalizeCanonicalUrl } from './content-canonical';
import type { DiscoverCard, DiscoverView } from './content-discover';
import { hasPlayableAudioRepresentation, isSafePublicMediaUrl } from './content-media';

export type SearchFeedMode = 'personal' | 'intent';
export type ObjectFidelityKind = 'PRIMARY_CONTENT' | 'ABOUT_CONTENT' | 'UNRELATED';

export interface DiscoverUiScope {
  searchGenerationId: string;
  feedMode: SearchFeedMode;
}

export interface SeekCardSet {
  cards: DiscoverCard[];
  relatedCards: DiscoverCard[];
}

export function createSearchGenerationId(): string {
  return `sg_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
}

/** 背景补充必须在截止时间内进入成功或失败终态，不能一直停在进行中。 */
export const BACKGROUND_SEEK_DEADLINE_MS = 40_000;

/** 一次搜索从开始到终态共用这一个截止点；各阶段只用剩余时间，不各自重新计时。 */
export const SEEK_DEADLINE_MS = 60_000;

export function settleBackgroundSeek<T>(
  work: Promise<T | null>,
  deadlineMs = BACKGROUND_SEEK_DEADLINE_MS,
  abort?: AbortController,
): Promise<T | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: T | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      abort?.signal.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const onAbort = () => finish(null);
    const timer = setTimeout(() => {
      abort?.abort('deadline');
      finish(null);
    }, Math.max(1, deadlineMs));
    if (abort?.signal.aborted) {
      finish(null);
      return;
    }
    abort?.signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (row) => finish(row),
      () => finish(null),
    );
  });
}

export function canonicalCardKey(card: Pick<DiscoverCard, 'itemId' | 'url'>): string {
  const url = String(card.url || '').trim();
  if (url) {
    try {
      return `url:${normalizeCanonicalUrl(url)}`;
    } catch {
      return `url:${url}`;
    }
  }
  const id = String(card.itemId || '').trim();
  return id ? `id:${id}` : '';
}

export function hasDirectMediaRepresentation(card: DiscoverCard): boolean {
  const type = String(card.contentType || '');
  if (type === 'image') {
    return !!(isSafePublicMediaUrl(card.thumbnailUrl) || isSafePublicMediaUrl(card.mediaUrl));
  }
  if (type === 'video') {
    return !!(
      isSafePublicMediaUrl(card.embedUrl) ||
      isSafePublicMediaUrl(card.mediaUrl) ||
      isSafePublicMediaUrl(card.thumbnailUrl)
    );
  }
  if (type === 'audio') {
    return (
      hasPlayableAudioRepresentation({ mediaUrl: card.mediaUrl }) || !!isSafePublicMediaUrl(card.embedUrl)
    );
  }
  return false;
}

export function isBrokenImageRepresentation(card: DiscoverCard): boolean {
  return String(card.contentType || '') === 'image' && !hasDirectMediaRepresentation(card);
}

export function representationRank(card: DiscoverCard): number {
  if (hasDirectMediaRepresentation(card)) return 40;
  const type = String(card.contentType || '');
  if (type === 'image' || type === 'video' || type === 'audio') return 20;
  if (card.url) return 10;
  return 0;
}

export function fidelityOf(card: DiscoverCard): ObjectFidelityKind {
  const raw = String(card.objectFidelity || '').toUpperCase();
  if (raw === 'PRIMARY_CONTENT' || raw === 'ABOUT_CONTENT' || raw === 'UNRELATED') {
    return raw;
  }
  // 能否直接播放只决定怎么看，不代表和这次请求相关。
  return 'ABOUT_CONTENT';
}

export function fidelityRank(card: DiscoverCard): number {
  const kind = fidelityOf(card);
  if (kind === 'PRIMARY_CONTENT') return 30;
  if (kind === 'ABOUT_CONTENT') return 10;
  return 0;
}

export function cardQualityRank(card: DiscoverCard): number {
  return fidelityRank(card) + representationRank(card);
}

export function shouldApplyDiscoverView(
  active: DiscoverUiScope,
  incoming: DiscoverView | null | undefined,
): boolean {
  if (!incoming) return false;
  const gen = String(incoming.searchGenerationId || '');
  const mode: SearchFeedMode = incoming.feedMode === 'intent' ? 'intent' : 'personal';
  if (active.feedMode === 'intent') {
    return mode === 'intent' && !!active.searchGenerationId && gen === active.searchGenerationId;
  }
  if (mode === 'intent') return false;
  if (gen && active.searchGenerationId && gen !== active.searchGenerationId) return false;
  return true;
}

export function mergeCardPair(existing: DiscoverCard, incoming: DiscoverCard): DiscoverCard {
  if (fidelityOf(incoming) === 'UNRELATED' && fidelityOf(existing) !== 'UNRELATED') {
    return existing;
  }
  if (isBrokenImageRepresentation(incoming) && hasDirectMediaRepresentation(existing)) {
    return existing;
  }
  if (hasDirectMediaRepresentation(existing) && !hasDirectMediaRepresentation(incoming)) {
    return {
      ...incoming,
      ...(existing.contentType ? { contentType: existing.contentType } : {}),
      ...(existing.thumbnailUrl || incoming.thumbnailUrl
        ? { thumbnailUrl: existing.thumbnailUrl || incoming.thumbnailUrl }
        : {}),
      ...(existing.mediaUrl || incoming.mediaUrl ? { mediaUrl: existing.mediaUrl || incoming.mediaUrl } : {}),
      ...(existing.embedUrl || incoming.embedUrl ? { embedUrl: existing.embedUrl || incoming.embedUrl } : {}),
      ...(existing.durationSeconds != null || incoming.durationSeconds != null
        ? { durationSeconds: existing.durationSeconds ?? incoming.durationSeconds }
        : {}),
      ...(existing.consumption || incoming.consumption
        ? { consumption: existing.consumption || incoming.consumption }
        : {}),
      ...(existing.objectFidelity === 'PRIMARY_CONTENT'
        ? { objectFidelity: 'PRIMARY_CONTENT' as const }
        : incoming.objectFidelity
          ? { objectFidelity: incoming.objectFidelity }
          : {}),
    };
  }
  if (cardQualityRank(incoming) > cardQualityRank(existing)) {
    return {
      ...incoming,
      ...(incoming.thumbnailUrl || existing.thumbnailUrl
        ? { thumbnailUrl: incoming.thumbnailUrl || existing.thumbnailUrl }
        : {}),
      ...(incoming.mediaUrl || existing.mediaUrl ? { mediaUrl: incoming.mediaUrl || existing.mediaUrl } : {}),
      ...(incoming.embedUrl || existing.embedUrl ? { embedUrl: incoming.embedUrl || existing.embedUrl } : {}),
    };
  }
  return existing;
}

export function mergeCardLists(current: DiscoverCard[], incoming: DiscoverCard[]): DiscoverCard[] {
  const order: string[] = [];
  const map = new Map<string, DiscoverCard>();
  const add = (card: DiscoverCard) => {
    if (fidelityOf(card) === 'UNRELATED') return;
    const key = canonicalCardKey(card);
    if (!key) return;
    const prev = map.get(key);
    if (!prev) {
      map.set(key, card);
      order.push(key);
      return;
    }
    map.set(key, mergeCardPair(prev, card));
  };
  for (const card of current) add(card);
  for (const card of incoming) add(card);
  return order.map((key) => map.get(key)!);
}

export function mergeSeekCardSets(previous: SeekCardSet, next: SeekCardSet): SeekCardSet {
  const currentPrimary = previous.cards || [];
  const incomingPrimary = next.cards || [];
  const currentRelated = previous.relatedCards || [];
  const incomingRelated = next.relatedCards || [];
  const primaryKeys = new Set(currentPrimary.map(canonicalCardKey).filter(Boolean));
  const pulled = incomingRelated.filter((card) => primaryKeys.has(canonicalCardKey(card)));
  const relatedKept = incomingRelated.filter((card) => !primaryKeys.has(canonicalCardKey(card)));
  const primary = mergeCardLists(currentPrimary, [
    ...incomingPrimary,
    ...pulled.map((card) => ({ ...card, objectFidelity: 'PRIMARY_CONTENT' as const })),
  ]);
  const primaryKeySet = new Set(primary.map(canonicalCardKey).filter(Boolean));
  const related = mergeCardLists(
    currentRelated.filter((card) => !primaryKeySet.has(canonicalCardKey(card))),
    relatedKept.filter((card) => !primaryKeySet.has(canonicalCardKey(card))),
  );
  return { cards: primary, relatedCards: related.slice(0, 6) };
}

export function mergeIntentViews(current: DiscoverView, incoming: DiscoverView): DiscoverView {
  if (String(incoming.searchGenerationId || '') !== String(current.searchGenerationId || '')) {
    return current;
  }
  if (current.feedMode === 'intent' && incoming.feedMode !== 'intent') return current;
  if (current.feedMode !== 'intent') return current;
  const merged = mergeSeekCardSets(
    { cards: current.cards || [], relatedCards: current.relatedCards || [] },
    { cards: incoming.cards || [], relatedCards: incoming.relatedCards || [] },
  );
  const related = merged.relatedCards;
  const unjudgedSeen = new Set<string>();
  const incomingHasBody =
    (incoming.cards || []).length + (incoming.relatedCards || []).length + (incoming.unjudgedCards || []).length > 0;
  const keptCurrent = (current.unjudgedCards || []).filter(
    (card) =>
      !(
        incomingHasBody &&
        (String(card.itemId || '').startsWith('snippet_') || String(card.itemId || '').startsWith('news_'))
      ),
  );
  const accessSeen = new Set<string>();
  const accessCards = [...(current.accessCards || []), ...(incoming.accessCards || [])].filter((card) => {
    const key = String(card.itemId || card.url || '');
    if (!key || accessSeen.has(key)) return false;
    accessSeen.add(key);
    return true;
  }).slice(0, 8);
  const unjudged = [...keptCurrent, ...(incoming.unjudgedCards || [])].filter((card) => {
    const key = String(card.itemId || card.url || '');
    if (!key || unjudgedSeen.has(key) || accessSeen.has(key)) return false;
    if (card.accessState === 'challenge' || card.accessState === 'login' || card.accessState === 'unreadable') return false;
    unjudgedSeen.add(key);
    return true;
  }).slice(0, 8);
  const notice = merged.cards.length
    ? (incoming.cards.length ? incoming.notice : '') || (current.cards.length ? current.notice : '')
    : incoming.notice || current.notice;
  return {
    ...incoming,
    ...(current.searchGenerationId ? { searchGenerationId: current.searchGenerationId } : {}),
    feedMode: 'intent',
    ...(incoming.searchQuery || current.searchQuery
      ? { searchQuery: incoming.searchQuery || current.searchQuery }
      : {}),
    cards: merged.cards,
    relatedCards: related,
    ...(related.length ? { relatedTitle: incoming.relatedTitle || current.relatedTitle || '相关介绍' } : {}),
    unjudgedCards: unjudged,
    accessCards,
    ...(unjudged.length
      ? { unjudgedTitle: incoming.unjudgedTitle || current.unjudgedTitle || '这些还没完成判断，不是已确认的推荐' }
      : {}),
    notice:
      notice ||
      (unjudged.length ? '还有一些结果这轮没有完成判断，没有放进推荐。' : ''),
    ...(typeof incoming.replenishing === 'boolean' ? { replenishing: incoming.replenishing } : {}),
  };
}

function latestPublishedMs(cards: DiscoverCard[]): number | null {
  const values = cards
    .map((card) => Date.parse(String(card.publishedAt || '')))
    .filter((value) => Number.isFinite(value));
  return values.length ? Math.max(...values) : null;
}

/**
 * A terminal personal-feed result must not erase a newer provisional batch that was already shown.
 * This only reconciles two results from the same request; it does not persist another feed authority.
 */
export function settlePersonalReplenishView(
  provisional: DiscoverView,
  terminal: DiscoverView,
): DiscoverView {
  if (provisional.feedMode === 'intent' || terminal.feedMode === 'intent') return terminal;
  const currentCards = provisional.cards || [];
  const terminalCards = terminal.cards || [];
  if (!currentCards.length) return terminal;
  const currentLatest = latestPublishedMs(currentCards);
  const terminalLatest = latestPublishedMs(terminalCards);
  const terminalRegressed =
    !terminalCards.length ||
    (currentLatest !== null && (terminalLatest === null || terminalLatest < currentLatest));
  if (!terminalRegressed) return terminal;
  const cards = mergeCardLists(currentCards, terminalCards).slice(
    0,
    Math.max(currentCards.length, terminalCards.length),
  );
  return {
    ...terminal,
    cards,
    relatedCards: mergeCardLists(provisional.relatedCards || [], terminal.relatedCards || []),
    ...(provisional.reasonCode || terminal.reasonCode
      ? { reasonCode: provisional.reasonCode || terminal.reasonCode }
      : {}),
    replenishing: false,
    ...(terminal.searchGenerationId || provisional.searchGenerationId
      ? { searchGenerationId: terminal.searchGenerationId || provisional.searchGenerationId }
      : {}),
  };
}

export function audioPlaybackKind(card: DiscoverCard): 'direct_playable' | 'source_only' | 'not_audio' {
  if (String(card.contentType || '') !== 'audio') return 'not_audio';
  const httpsMedia = /^https:\/\//i.test(String(card.mediaUrl || ''));
  if (
    httpsMedia &&
    card.consumption !== 'OFFICIAL_EMBED' &&
    hasPlayableAudioRepresentation({ mediaUrl: card.mediaUrl })
  ) {
    return 'direct_playable';
  }
  return 'source_only';
}

export function durationLabel(seconds: unknown): string | undefined {
  const n = Math.round(Number(seconds));
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const m = Math.floor(n / 60);
  const s = n % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
