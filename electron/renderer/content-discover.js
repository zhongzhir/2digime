'use strict';
/**
 * 一级「发现」页投影。只渲染 content 命令的 view，不持有偏好或 Digital Self。
 */
(function () {
  const KIND_LABEL = {
    boost: '多推荐',
    reduce: '不喜欢',
    follow: '关注来源',
    block: '不再看来源',
    steer: '推荐调整',
  };
  const laterById = new Map();
  let lastCards = [];
  let lastRelated = [];
  let lastUnjudged = [];
  let lastView = null;
  let defaultFeedCards = [];
  let activeSection = 'for-you';
  let activeSearchGenerationId = '';
  let seekPendingGen = '';
  let activeFeedMode = 'personal';
  let moreInFlight = false;
  let moreExhausted = false;
  let moreRetryTimer = null;
  let moreWaitStartedAt = 0;
  let sourcesLoading = false;
  const selectedForTalk = new Map();

  function newSearchGenerationId() {
    return 'sg_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
  }

  function api() {
    return window.digitalMe;
  }

  function $(id) {
    return document.getElementById(id);
  }

  function btn(label, onClick, className) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = className || 'ghost';
    el.textContent = label;
    el.addEventListener('click', onClick);
    return el;
  }

  function goTalk() {
    if (window.ShellNav && typeof window.ShellNav.setNav === 'function') {
      void window.ShellNav.setNav('chat');
    }
  }

  function goDiscover(opts) {
    if (window.ShellNav && typeof window.ShellNav.setNav === 'function') {
      return window.ShellNav.setNav('discover', opts);
    }
    return Promise.resolve();
  }

  function isHttps(url) {
    return /^https:\/\//i.test(String(url || ''));
  }

  function decodeEntities(value) {
    return String(value || '')
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#039;|&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');
  }

  function displayExcerpt(value) {
    let text = decodeEntities(value).replace(/\s+/g, ' ').trim();
    // Some feeds append their editor's serialized Draft.js state after the
    // human-readable excerpt. That payload remains on the card for downstream
    // use, but it is not reader-facing copy.
    const structuredTail = text.search(/\s*\{\s*\\?["']entityMap\\?["']\s*:/i);
    if (structuredTail >= 0) text = text.slice(0, structuredTail).trim();
    return text;
  }

  function sourceLine(card) {
    const bits = [];
    if (card.publisherDisplayName && card.publisherDisplayName !== card.title) bits.push(card.publisherDisplayName);
    else if (card.url) {
      try {
        bits.push(new URL(card.url).hostname.replace(/^www\./, ''));
      } catch {
        bits.push(card.url);
      }
    }
    if (card.linkKind === 'aggregator') {
      bits.push('聚合入口');
      if (card.publisherUrl) bits.push('来源首页，不是媒体原文');
    }
    if (card.author && card.author !== card.publisherDisplayName) bits.push(card.author);
    if (card.publishedAt) {
      const d = new Date(card.publishedAt);
      if (Number.isFinite(d.getTime())) {
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        bits.push(d.getFullYear() + '-' + month + '-' + day);
      } else {
        bits.push(String(card.publishedAt).slice(0, 10));
      }
    }
    if (card.durationSeconds) {
      const n = Math.round(Number(card.durationSeconds));
      if (Number.isFinite(n) && n > 0) {
        const m = Math.floor(n / 60);
        const s = n % 60;
        bits.push(m + ':' + String(s).padStart(2, '0'));
      }
    }
    return decodeEntities(bits.join(' · '));
  }

  function contentAgeLabel(card) {
    const published = Date.parse(String((card && card.publishedAt) || ''));
    if (!Number.isFinite(published)) return '';
    const ageMs = Date.now() - published;
    return ageMs > 30 * 24 * 60 * 60 * 1000 ? '较早内容' : '';
  }

  function orderPersonalCards(cards) {
    const ordered = (cards || [])
      .map((card, index) => ({ card, index, published: Date.parse(String(card.publishedAt || '')) }))
      .sort((a, b) => {
        const aDated = Number.isFinite(a.published);
        const bDated = Number.isFinite(b.published);
        if (aDated && bDated) return b.published - a.published || a.index - b.index;
        if (aDated) return -1;
        if (bDated) return 1;
        return a.index - b.index;
      })
      .map((row) => row.card);
    const visualIndex = ordered.findIndex((card) => Boolean(coverUrl(card)));
    if (visualIndex > 0) ordered.unshift(ordered.splice(visualIndex, 1)[0]);
    return ordered;
  }

  function typeLabel(card) {
    const map = { article: '文章', image: '图片', audio: '音频', video: '视频' };
    return map[card.contentType] || (!card.mediaUrl && !card.embedUrl && card.url ? '文章' : '');
  }

  function consumeLabel(card) {
    const type = String(card.contentType || '');
    const purpose = String(card.entrancePurpose || '');
    const host = (() => {
      try {
        return new URL(String(card.url || '')).hostname.replace(/^www\./, '');
      } catch {
        return '';
      }
    })();
    if (/试看|预告|片段/.test(purpose)) return '打开试看 / 预告';
    if (/完整观看|完整入口/.test(purpose)) return '去原站观看';
    if (/平台页/.test(purpose)) return '打开平台页';
    if (card.channelUse === 'discover' || /发现依据|推荐依据/.test(purpose)) return '查看依据';
    if (card.linkKind === 'aggregator') return '打开聚合入口';
    if (host === 'bgm.tv' || host === 'bangumi.tv') return '打开作品页';
    if (host === 'zh.wikivoyage.org') return '打开攻略';
    if (type === 'video') return '去原站观看';
    if (type === 'image') return '打开原文';
    if (type === 'audio') return '去原站收听';
    return '打开原文';
  }

  // 在对应卡片内展开/收起播放器。地址打不开时在卡片内说明，并保留“去原站”。
  function togglePlayer(card, type, host, button, idleLabel) {
    if (!host.hidden) {
      const current = host.querySelector('audio, video');
      if (current) current.pause();
      host.textContent = '';
      host.hidden = true;
      button.textContent = idleLabel;
      return;
    }
    const media = document.createElement(type === 'video' ? 'video' : 'audio');
    media.className = type === 'video' ? 'content-discover-video' : 'content-discover-audio';
    media.controls = true;
    media.preload = 'metadata';
    media.hidden = true;
    media.src = card.mediaUrl;
    const loading = document.createElement('p');
    loading.className = 'content-discover-source muted tiny';
    loading.textContent = '正在加载……';
    // 读到真实时长再显示控件，避免出现没有时长的假播放器。
    media.addEventListener('loadedmetadata', () => {
      if (!Number.isFinite(media.duration) || media.duration <= 0) return;
      loading.remove();
      media.hidden = false;
    });
    media.addEventListener('error', () => {
      host.textContent = '这段' + (type === 'video' ? '视频' : '音频') + '地址打不开，可以去原站看。';
    });
    host.textContent = '';
    host.appendChild(loading);
    host.appendChild(media);
    host.hidden = false;
    button.textContent = '收起';
    const started = media.play();
    if (started && typeof started.catch === 'function') started.catch(() => {});
  }

  function askTalk(card) {
    const context = {
      contentIds: [card.itemId],
      contentId: card.itemId || '',
      title: card.title || '',
      canonicalUrl: card.url || '',
      source: sourceLine(card),
      contentType: card.contentType || '',
      summary: String(card.text || '').slice(0, 600),
    };
    if (card.itemId) void act('asked', { itemId: card.itemId }, { skipRender: true });
    goTalk();
    if (window.TalkPage && typeof window.TalkPage.setContentContext === 'function') {
      window.TalkPage.setContentContext(context);
    }
  }

  function renderSelection() {
    const list = $('content-discover-list');
    if (!list || !list.parentNode) return;
    let bar = $('content-discover-selection');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'content-discover-selection';
      list.parentNode.insertBefore(bar, list);
    }
    bar.textContent = '';
    bar.hidden = selectedForTalk.size === 0;
    if (!selectedForTalk.size) return;
    const label = document.createElement('span');
    label.textContent = '已选 ' + selectedForTalk.size + ' 个对象：' + Array.from(selectedForTalk.values()).map(c => c.title).join('、');
    bar.appendChild(label);
    bar.appendChild(btn('一起比较', () => {
      goTalk();
      window.TalkPage.setContentContext({ contentIds: Array.from(selectedForTalk.keys()), title: Array.from(selectedForTalk.values()).map(c => c.title).join('、') });
    }, 'primary'));
    bar.appendChild(btn('取消选择', () => { selectedForTalk.clear(); renderSelection(); }));
  }

  function openCard(card) {
    // 外部内容交给系统默认浏览器；兔机米保留当前阅读上下文，不在应用里劫持网页。
    if (card.url) window.open(card.url, '_blank', 'noopener,noreferrer');
    if (card.itemId) void act('open', { itemId: card.itemId }, { skipRender: true });
  }

  function isCardControl(target) {
    return !!(target && target.closest && target.closest('button, a, input, textarea, select, summary, details, audio, video'));
  }

  function stashLater(card) {
    if (!card || !card.itemId) return;
    laterById.set(card.itemId, card);
  }

  function cardById(itemId) {
    return (
      lastCards.find((row) => row.itemId === itemId) ||
      lastRelated.find((row) => row.itemId === itemId) ||
      lastUnjudged.find((row) => row.itemId === itemId) ||
      laterById.get(itemId) ||
      null
    );
  }

  async function act(action, extra, opts) {
    const client = api();
    if (!client || typeof client.invoke !== 'function') return;
    if (action === 'later' && extra && extra.itemId) {
      const card = cardById(extra.itemId);
      if (card) {
        stashLater(card);
        extra = Object.assign({}, extra, {
          title: card.title || '',
          url: card.url || '',
          text: card.text || '',
          publisher: card.publisherDisplayName || '',
        });
      }
    }
    if (action === 'adjustRevoke') {
      activeSearchGenerationId = newSearchGenerationId();
      activeFeedMode = 'personal';
      lastView = {
        headline: '发现',
        lead: '看文章、图片、音频和视频。',
        feedTitle: '为你发现',
        feedMode: 'personal',
        cards: defaultFeedCards.slice(),
        relatedCards: [],
        accessCards: [],
        notice: defaultFeedCards.length ? '已撤销这次调整，正在恢复默认推荐。' : '正在恢复默认推荐。',
        replenishing: true,
        searchGenerationId: activeSearchGenerationId,
      };
      renderView(lastView);
    } else if (action === 'reverse' || action === 'resetRecent' || action === 'adjust' || action === 'adjustKeep') {
      activeSearchGenerationId = newSearchGenerationId();
      activeFeedMode = 'personal';
      lastView = null;
    }
    const result = await client.invoke(
      'content',
      Object.assign({ action: action, searchGenerationId: activeSearchGenerationId }, extra || {}),
    );
    if (opts && opts.skipRender) return result;
    applyView(result && result.view, action);
    if (action === 'later') showSection('later');
    if (action === 'reverse') showSection('prefs');
    if (action === 'resetRecent' || action === 'adjust' || action === 'adjustKeep' || action === 'adjustRevoke') showSection('for-you');
    if (
      (action === 'adjust' || action === 'adjustKeep' || action === 'adjustRevoke') &&
      result &&
      result.view &&
      result.view.replenishing
    ) {
      const deadline = watchDeadline(activeSearchGenerationId);
      try {
        await followReplenish(client, activeSearchGenerationId);
      } finally {
        clearTimeout(deadline);
      }
    }
    return result;
  }

  function coverUrl(card) {
    if (card.contentType === 'image') {
      if (isHttps(card.thumbnailUrl)) return card.thumbnailUrl;
      if (isHttps(card.mediaUrl)) return card.mediaUrl;
      if (isHttps(card.url) && /\.(avif|gif|jpe?g|png|webp)(\?|$)/i.test(card.url)) return card.url;
      return '';
    }
    if (isHttps(card.thumbnailUrl)) return card.thumbnailUrl;
    return '';
  }

  function renderCard(card, opts) {
    const li = document.createElement('li');
    const type = String(card.contentType || 'article');
    li.className = 'content-discover-card content-discover-card--' + (type || 'article');
    if (card.itemId) li.setAttribute('data-item-id', card.itemId);
    if (card.url) li.setAttribute('data-url', card.url);
    if (card.accessState) li.setAttribute('data-access-state', card.accessState);
    if (card.conditionStatus) li.setAttribute('data-condition-status', card.conditionStatus);
    if (card.objectKind) li.setAttribute('data-object-kind', card.objectKind);
    if (card.entrancePurpose) li.setAttribute('data-entrance-purpose', card.entrancePurpose);
    if (card.linkKind) li.setAttribute('data-link-kind', card.linkKind);
    if (card.publisherSubjectId) li.setAttribute('data-publisher-id', card.publisherSubjectId);
    if (card.publisherUrl) li.setAttribute('data-publisher-url', card.publisherUrl);
    if (card.entryUrl) li.setAttribute('data-entry-url', card.entryUrl);
    if (card.textOrigin) li.setAttribute('data-text-origin', card.textOrigin);
    if (card.publishedAt) {
      const published = new Date(card.publishedAt);
      if (Number.isFinite(published.getTime())) {
        const month = String(published.getMonth() + 1).padStart(2, '0');
        const day = String(published.getDate()).padStart(2, '0');
        li.setAttribute('data-published-day', published.getFullYear() + '-' + month + '-' + day);
      }
    }
    if (card.url) {
      li.classList.add('content-discover-card--openable');
      li.tabIndex = 0;
      li.setAttribute('role', 'link');
      li.setAttribute('aria-label', '打开：' + String(card.title || '内容'));
      li.addEventListener('click', (event) => {
        if (!isCardControl(event.target)) openCard(card);
      });
      li.addEventListener('keydown', (event) => {
        if (event.target !== li || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        openCard(card);
      });
    }
    li.setAttribute(
      'data-card-sig',
      [card.itemId || '', type, card.thumbnailUrl || '', card.mediaUrl || '', card.title || ''].join('|'),
    );
    const cover = coverUrl(card);
    const playable = (type === 'audio' || type === 'video') && canPlayMedia(card, type);
    if (cover) {
      const img = document.createElement('img');
      img.className = type === 'image' ? 'content-discover-cover content-discover-cover--image' : 'content-discover-cover';
      img.alt = card.title || '';
      img.referrerPolicy = 'no-referrer';
      img.loading = 'lazy';
      img.src = cover;
      img.addEventListener('error', () => {
        img.remove();
      });
      li.appendChild(img);
    } else if (type === 'video' && playable) {
      // 没有封面图但有可播放地址：用视频第一帧做静音预览，不自动播放。
      const still = document.createElement('video');
      still.className = 'content-discover-cover content-discover-cover--still';
      still.muted = true;
      still.preload = 'metadata';
      still.setAttribute('playsinline', '');
      still.src = card.mediaUrl + (card.mediaUrl.indexOf('#') < 0 ? '#t=0.5' : '');
      still.addEventListener('error', () => {
        still.remove();
      });
      li.appendChild(still);
    }
    const body = document.createElement('div');
    body.className = 'content-discover-body';
    if (card.excerpt) li.setAttribute('data-excerpt', '1');
    const ageLabel = contentAgeLabel(card);
    const kind =
      typeLabel(card) +
      (card.objectKind && card.objectKind !== type ? ' · ' + card.objectKind : '') +
      (card.excerpt ? ' · 片段，不是完整节目' : '') +
      (playable ? ' · 可在这里播放' : type === 'video' || type === 'audio' ? ' · 去原站' : '') +
      (card.entrancePurpose ? ' · ' + card.entrancePurpose : '') +
      (ageLabel ? ' · ' + ageLabel : '');
    if (kind) {
      const badge = document.createElement('p');
      badge.className = 'content-discover-kind muted tiny';
      badge.textContent = kind;
      body.appendChild(badge);
    }
    if (card.conditionNote) {
      const cond = document.createElement('p');
      cond.className = 'content-discover-condition muted tiny';
      cond.textContent = card.conditionNote;
      body.appendChild(cond);
    }
    const h = document.createElement('h3');
    h.textContent = card.title || '';
    body.appendChild(h);
    if (card.sourceBoundary === 'excluded_from_default') {
      const mark = document.createElement('p');
      mark.className = 'content-discover-source muted tiny';
      mark.textContent = '不在国内默认供给，收藏仍在。';
      body.appendChild(mark);
    } else if (card.unavailable) {
      const gone = document.createElement('p');
      gone.className = 'content-discover-source muted tiny';
      gone.textContent =
        card.accessState === 'challenge'
          ? '这个页面是访问验证，不是正文。'
          : card.accessState === 'login'
            ? '这个页面要登录，不是正文。'
            : card.accessState === 'unreadable'
              ? '正文没有读到。'
              : '来源暂时打不开，收藏仍在。';
      body.appendChild(gone);
    }
    const src = sourceLine(card);
    if (src) {
      const meta = document.createElement('p');
      meta.className = 'content-discover-source muted tiny';
      meta.textContent = src;
      body.appendChild(meta);
    }
    if (card.textOrigin === 'snippet' || card.textOrigin === 'body') {
      const origin = document.createElement('p');
      origin.className = 'content-discover-source muted tiny';
      origin.textContent = card.textOrigin === 'body' ? '已读取正文。' : '来源摘要，还没有读取正文。';
      body.appendChild(origin);
    }
    const excerpt = document.createElement('p');
    excerpt.className = 'content-discover-excerpt';
    const raw = displayExcerpt(card.text || '');
    excerpt.textContent = raw && raw !== String(card.title || '').trim() ? raw : '';
    body.appendChild(excerpt);
    // 应用内播放：播放器只在用户点“在这里播放/收听”后才在这张卡片内展开，
    // 不是每张卡片都先摆一个播放器占满首屏。没有可直接播放的地址就只给“去原站”。
    const playHost = document.createElement('div');
    playHost.className = 'content-discover-player';
    playHost.hidden = true;
    if (playable) body.appendChild(playHost);
    if (card.reason) {
      const why = document.createElement('p');
      why.className = 'content-discover-reason muted tiny';
      why.textContent = card.reason;
      body.appendChild(why);
    }
    const actions = document.createElement('div');
    actions.className = 'content-discover-actions';
    if (card.url) {
      actions.appendChild(btn(consumeLabel(card), () => openCard(card), 'content-discover-open'));
    }
    if (playable) {
      const idle = type === 'video' ? '在这里播放' : '在这里收听';
      const playBtn = btn(idle, () => togglePlayer(card, type, playHost, playBtn, idle), 'primary');
      actions.appendChild(playBtn);
    }
    const more = document.createElement('details');
    more.className = 'content-discover-more';
    const summary = document.createElement('summary');
    summary.textContent = '…';
    summary.setAttribute('aria-label', '更多操作');
    more.appendChild(summary);
    const basis = card.basisSource;
    if (basis && basis.url && basis.url !== card.url) {
      more.appendChild(btn('看推荐依据', () => window.open(basis.url, '_blank', 'noopener,noreferrer')));
    }
    if (!opts || !opts.hideLater) {
      more.appendChild(btn('稍后看', () => void act('later', { itemId: card.itemId })));
    }
    more.appendChild(btn('不喜欢', () => void act('reduce', { itemId: card.itemId })));
    more.appendChild(btn('多推荐', () => void act('boost', { itemId: card.itemId })));
    more.appendChild(btn('问兔机米', () => askTalk(card)));
    more.appendChild(btn('选择 / 取消比较', () => {
      if (selectedForTalk.has(card.itemId)) selectedForTalk.delete(card.itemId);
      else selectedForTalk.set(card.itemId, card);
      renderSelection();
    }));
    if (card.publisherSubjectId) {
      more.appendChild(btn('关注来源', () => void act('follow', { itemId: card.itemId })));
      more.appendChild(btn('不再看这个来源', () => void act('block', { itemId: card.itemId })));
    }
    actions.appendChild(more);
    body.appendChild(actions);
    li.appendChild(body);
    return li;
  }

  function renderLater() {
    const list = $('content-discover-later-list');
    const empty = $('content-discover-later-empty');
    if (!list) return;
    list.innerHTML = '';
    const cards = Array.from(laterById.values());
    for (const card of cards) list.appendChild(renderCard(card, { hideLater: true }));
    if (empty) empty.hidden = cards.length > 0;
  }

  function renderRelated(cards, title) {
    const wrap = $('content-discover-related');
    const list = $('content-discover-related-list');
    const heading = $('content-discover-related-title');
    if (!wrap || !list) return;
    list.innerHTML = '';
    const rows = Array.isArray(cards) ? cards : [];
    wrap.hidden = rows.length === 0;
    if (heading && title) heading.textContent = title;
    for (const card of rows) list.appendChild(renderCard(card));
  }

  function renderAccess(cards) {
    const wrap = $('content-discover-access');
    const list = $('content-discover-access-list');
    if (!wrap || !list) return;
    list.innerHTML = '';
    const rows = Array.isArray(cards) ? cards : [];
    wrap.hidden = rows.length === 0;
    for (const card of rows) list.appendChild(renderCard(card));
  }

  function renderUnjudged(cards, title) {
    const wrap = $('content-discover-unjudged');
    const list = $('content-discover-unjudged-list');
    const heading = $('content-discover-unjudged-title');
    if (!wrap || !list) return;
    list.innerHTML = '';
    const rows = Array.isArray(cards) ? cards : [];
    wrap.hidden = rows.length === 0;
    if (heading && title) heading.textContent = title;
    for (const card of rows) list.appendChild(renderCard(card));
  }

  function friendlyNotice(notice) {
    const text = String(notice || '').trim();
    if (!text) return '';
    if (/推荐主链调用失败|统一搜索与正文读取调用失败/.test(text)) {
      return '这次没有完成搜索，原来的推荐仍然保留。你可以重新搜索，或换一批。';
    }
    if (/未完成结构化交付|未完成结果交付/.test(text)) {
      return '这次没有完成结果整理，原来的推荐仍然保留。你可以重新搜索。';
    }
    if (/未退回旧候选链|未用旧候选|RSS|候选兜底链/.test(text)) {
      return '这次没有取得可核实的新结果，原来的推荐仍然保留。';
    }
    return text;
  }

  function setStatus(text) {
    const status = $('content-discover-status');
    if (!status) return;
    const value = String(text || '').trim();
    status.textContent = value;
    status.hidden = !value;
  }

  function cardKey(card) {
    return String((card && (card.itemId || card.url)) || '');
  }

  function canPlayMedia(card, kind) {
    if (!card || !isHttps(card.mediaUrl) || card.consumption === 'OFFICIAL_EMBED') return false;
    const mime = String(card.mimeType || '').toLowerCase();
    if (mime.startsWith('text/html') || mime.startsWith('application/xhtml')) return false;
    if (kind === 'audio') {
      if (mime.startsWith('audio/')) return true;
      if (mime.startsWith('video/') || mime.startsWith('image/')) return false;
      return /\.(aac|flac|m4a|mp3|ogg|opus|wav)(\?|$)/i.test(String(card.mediaUrl || ''));
    }
    if (mime === 'video/mp4' || mime === 'video/webm') return true;
    if (mime.startsWith('video/') || mime.startsWith('audio/') || mime.startsWith('image/')) return false;
    return /\.(m4v|mp4|webm)(\?|$)/i.test(String(card.mediaUrl || ''));
  }

  function isPrimaryMediaCard(card) {
    const type = String((card && card.contentType) || '');
    if (type === 'image') return isHttps(card.thumbnailUrl) || isHttps(card.mediaUrl);
    if (type === 'video') return isHttps(card.embedUrl) || isHttps(card.mediaUrl) || isHttps(card.thumbnailUrl);
    if (type === 'audio') return isHttps(card.mediaUrl) || isHttps(card.embedUrl);
    return false;
  }

  function shouldApplyView(view) {
    if (!view) return false;
    const gen = String(view.searchGenerationId || '');
    const mode = view.feedMode === 'intent' ? 'intent' : 'personal';
    if (activeFeedMode === 'intent') {
      return mode === 'intent' && !!activeSearchGenerationId && gen === activeSearchGenerationId;
    }
    if (mode === 'intent') return false;
    if (gen && activeSearchGenerationId && gen !== activeSearchGenerationId) return false;
    return true;
  }

  function mergeClientIntent(current, incoming) {
    const incomingCards = (incoming && incoming.cards) || [];
    const incomingRelated = (incoming && incoming.relatedCards) || [];
    const incomingKeys = new Set(incomingCards.map(cardKey));
    const currentCards = (current && current.cards) || [];
    const preserved = currentCards.filter((card) => !incomingKeys.has(cardKey(card)));
    const pulled = incomingRelated.filter((card) =>
      currentCards.some((row) => cardKey(row) === cardKey(card) && isPrimaryMediaCard(row)),
    );
    const pulledKeys = new Set(pulled.map(cardKey));
    const mergedCards = [];
    const seen = new Set();
    for (const row of incomingCards.concat(pulled, preserved)) {
      const key = cardKey(row);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      mergedCards.push(row);
    }
    return Object.assign({}, incoming, {
      cards: mergedCards,
      relatedCards: incomingRelated.filter((card) => !pulledKeys.has(cardKey(card))),
      feedMode: 'intent',
      searchGenerationId: current.searchGenerationId || incoming.searchGenerationId,
      searchQuery: incoming.searchQuery || current.searchQuery,
    });
  }

  function hydrateLater(view) {
    if (!view || !Array.isArray(view.laterCards)) return;
    laterById.clear();
    for (const card of view.laterCards) {
      if (card && card.itemId) laterById.set(card.itemId, card);
    }
    renderLater();
  }

  function applyView(view, action) {
    hydrateLater(view);
    if (!shouldApplyView(view)) return;
    // Paging may omit query metadata; loading more must preserve objects the user selected.
    if (action !== 'more' && lastView && view && (view.searchQuery || '') !== (lastView.searchQuery || '')) selectedForTalk.clear();
    renderSelection();
    const scroller = feedScroller();
    const sameSearch =
      lastView &&
      view &&
      String(lastView.searchGenerationId || '') &&
      String(lastView.searchGenerationId || '') === String(view.searchGenerationId || '');
    const savedScroll = sameSearch && scroller ? scroller.scrollTop : null;
    let next = view;
    if (next && next.append && lastView && Array.isArray(lastView.cards)) {
      const seen = new Set((lastView.cards || []).map(cardKey));
      const extra = (next.cards || []).filter((card) => {
        const key = cardKey(card);
        return key && !seen.has(key);
      });
      moreExhausted = extra.length === 0 && !next.replenishing;
      next = Object.assign({}, next, {
        cards: (lastView.cards || []).concat(extra),
        relatedCards: lastView.relatedCards || next.relatedCards || [],
        append: false,
        notice: extra.length ? next.notice || '' : next.notice || '暂时没有更多新内容。',
      });
    }
    if (
      activeFeedMode === 'intent' &&
      view.feedMode === 'intent' &&
      lastView &&
      lastView.feedMode === 'intent' &&
      String(lastView.searchGenerationId || '') === String(view.searchGenerationId || '')
    ) {
      next = mergeClientIntent(lastView, view);
    }
    const incoming = (next && next.cards) || [];
    const notice = friendlyNotice(next && next.notice);
    const replenishing = !!(next && next.replenishing);
    if (
      !incoming.length &&
      lastCards.length &&
      (next && next.feedMode) !== 'intent' &&
      !(next && next.adjustment) &&
      (replenishing || /暂时无法|检查连接|检查联网|没有找到可以直接看|搜索额度已经用完/.test(notice))
    ) {
      next = Object.assign({}, next || {}, {
        cards: lastCards,
        relatedCards: lastRelated,
        notice: notice,
        replenishing: replenishing,
      });
    }
    lastView = next;
    if (next && next.feedMode !== 'intent' && !next.adjustment && (next.cards || []).length) {
      defaultFeedCards = next.cards.slice();
    }
    renderView(next);
    if (savedScroll != null && scroller) scroller.scrollTop = savedScroll;
  }

  function showSection(name) {
    activeSection = name || 'for-you';
    const sections = document.querySelectorAll('#content-discover .discover-section');
    for (const section of sections) {
      const show = section.getAttribute('data-discover-section') === activeSection;
      section.hidden = !show;
    }
    const switches = document.querySelectorAll('.discover-switch');
    for (const el of switches) {
      el.classList.toggle('active', el.getAttribute('data-discover-section') === activeSection);
    }
    const settings = document.querySelector('.discover-settings');
    if (settings) settings.classList.toggle('active', activeSection !== 'for-you');
    if (activeSection === 'sources') void loadSources();
  }

  function sourceTime(value) {
    const at = Date.parse(String(value || ''));
    if (!Number.isFinite(at)) return '';
    return new Date(at).toLocaleString('zh-CN', { hour12: false });
  }

  function sourceTypeText(row) {
    const labels = { article: '文章', image: '图片', audio: '音频', video: '视频' };
    return (row.contentTypes || []).map((type) => labels[type] || type).join('、');
  }

  function sourceAvailabilityText(row) {
    if (!row.enabled || row.availability === 'disabled') return '已停用';
    if (row.availability === 'available') return '最近可用';
    if (row.availability === 'failing') {
      const labels = {
        timeout: '请求超时',
        dns: '域名解析失败',
        ssrf: '安全门拒绝',
        content_type: '内容格式不支持',
        too_large: '响应过大',
        source_error: '来源异常',
      };
      return '最近失败' + (row.lastErrorCode ? ' · ' + (labels[row.lastErrorCode] || row.lastErrorCode) : '');
    }
    return '等待首次检查';
  }

  function renderSources(rows, message) {
    const list = $('content-source-list');
    const empty = $('content-source-empty');
    const notice = $('content-source-notice');
    if (notice && message != null) notice.textContent = String(message || '');
    if (!list) return;
    list.innerHTML = '';
    for (const row of rows || []) {
      const li = document.createElement('li');
      li.className = 'content-source-row';
      const body = document.createElement('div');
      body.className = 'content-source-body';
      const title = document.createElement('strong');
      title.textContent = row.label || '未命名来源';
      body.appendChild(title);
      const status = document.createElement('p');
      status.className = 'muted tiny content-source-status';
      const bits = [sourceAvailabilityText(row), sourceTypeText(row)];
      if (row.lastAttemptAt) bits.push('最近检查 ' + sourceTime(row.lastAttemptAt));
      if (row.lastItemCount != null) bits.push('最近 ' + Number(row.lastItemCount || 0) + ' 条');
      status.textContent = bits.filter(Boolean).join(' · ');
      body.appendChild(status);
      const link = document.createElement('a');
      link.className = 'muted tiny content-source-url';
      link.href = row.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = row.url;
      body.appendChild(link);
      const toggle = btn(row.enabled ? '停用' : '启用', () => void toggleSource(row), 'ghost');
      li.appendChild(body);
      li.appendChild(toggle);
      list.appendChild(li);
    }
    if (empty) empty.hidden = !!(rows && rows.length);
  }

  async function loadSources(message) {
    if (sourcesLoading) return;
    const client = api();
    if (!client || typeof client.invoke !== 'function') return;
    sourcesLoading = true;
    const notice = $('content-source-notice');
    if (notice && message == null) notice.textContent = '正在读取来源状态……';
    try {
      const result = await client.invoke('content', {
        action: 'sourceList',
        searchGenerationId: activeSearchGenerationId,
      });
      renderSources((result && result.sources) || [], message == null ? (result && result.sourceNotice) || '' : message);
    } catch {
      if (notice) notice.textContent = '暂时无法读取内容来源。';
    } finally {
      sourcesLoading = false;
    }
  }

  async function toggleSource(row) {
    const client = api();
    if (!client || typeof client.invoke !== 'function') return;
    const notice = $('content-source-notice');
    if (notice) notice.textContent = row.enabled ? '正在停用这个来源……' : '正在启用这个来源……';
    try {
      const result = await client.invoke('content', {
        action: 'sourceToggle',
        sourceId: row.id,
        enabled: !row.enabled,
        searchGenerationId: activeSearchGenerationId,
      });
      renderSources((result && result.sources) || [], (result && result.sourceNotice) || '来源状态已更新。');
    } catch {
      if (notice) notice.textContent = '来源状态没有更新成功。';
    }
  }

  async function addSource() {
    const client = api();
    if (!client || typeof client.invoke !== 'function') return;
    const urlInput = $('content-source-url');
    const labelInput = $('content-source-label');
    const url = urlInput ? String(urlInput.value || '').trim() : '';
    if (!url) return;
    const submit = $('btn-content-source-add');
    const notice = $('content-source-notice');
    if (submit) submit.disabled = true;
    if (notice) notice.textContent = '正在检查这个开放来源……';
    try {
      const result = await client.invoke('content', {
        action: 'sourceAdd',
        url: url,
        title: labelInput ? String(labelInput.value || '').trim() : '',
        searchGenerationId: activeSearchGenerationId,
      });
      const message = (result && result.sourceNotice) || '';
      renderSources((result && result.sources) || [], message);
      if (/^已加入/.test(message)) {
        if (urlInput) urlInput.value = '';
        if (labelInput) labelInput.value = '';
        moreExhausted = false;
      }
    } catch {
      if (notice) notice.textContent = '没有检查成功，请稍后再试。';
    } finally {
      if (submit) submit.disabled = false;
    }
  }

  function renderView(view) {
    const root = $('content-discover');
    if (!root) return;
    if (view && view.feedMode) activeFeedMode = view.feedMode === 'intent' ? 'intent' : 'personal';
    const list = $('content-discover-list');
    const notice = $('content-discover-notice');
    const response = $('content-discover-response');
    const empty = $('content-discover-empty');
    const prefsList = $('content-discover-pref-list');
    const prefEmpty = $('content-discover-pref-empty');
    const feedTitle = $('content-discover-feed-title');
    const intentMode = (view && view.feedMode) === 'intent';
    if (!intentMode && view && !view.adjustment && (view.cards || []).length) {
      defaultFeedCards = view.cards.slice();
    }
    const intentCards = intentMode ? ((view && view.cards) || []) : [];
    const showingPersonalFallback = intentMode && intentCards.length === 0 && defaultFeedCards.length > 0;
    const replenishing = !!(view && view.replenishing);
    if (feedTitle) {
      feedTitle.textContent = showingPersonalFallback
        ? replenishing
          ? '搜索中，先继续看这些推荐'
          : '先继续看这些推荐'
        : (view && view.feedTitle) || (intentMode ? '当前搜索' : '为你发现');
      feedTitle.classList.toggle('visually-hidden', !intentMode);
    }
    const queryInput = $('content-discover-query');
    if (queryInput && view && view.feedMode === 'intent' && view.searchQuery) {
      queryInput.value = view.searchQuery;
    }
    lastCards = intentMode
      ? showingPersonalFallback
        ? orderPersonalCards(defaultFeedCards)
        : intentCards
      : orderPersonalCards((view && view.cards) || []);
    lastRelated = (view && view.relatedCards) || [];
    lastUnjudged = (view && view.unjudgedCards) || [];
    lastView = view;
    if (notice) {
      notice.textContent =
        lastCards.length || (view && view.feedMode === 'intent') ? friendlyNotice(view && view.notice) : '';
    }
    if (response) {
      const text = String((view && view.responseText) || '').trim();
      const genericFailure = intentMode && intentCards.length === 0 && /没有在可用时间内完成|没有完成搜索/.test(text);
      response.textContent = text;
      response.hidden = !text || genericFailure;
    }
    if (root) root.dataset.replenishing = replenishing ? '1' : '0';
    if (root) root.dataset.personalFallback = showingPersonalFallback ? '1' : '0';
    // 只供诊断读取，不显示。
    const usage = view && view.searchUsage;
    if (root) root.dataset.searchUsage = usage ? JSON.stringify(usage) : '';
    const cancelBtn = $('btn-discover-cancel');
    if (cancelBtn) cancelBtn.hidden = !replenishing;
    if (replenishing) {
      setStatus(lastCards.length && view && view.feedMode !== 'intent'
        ? '正在提前准备下一批内容……'
        : '兔机米正在准备一些值得看的内容……');
    } else {
      setStatus('');
    }
    if (list) {
      const scrollTop = list.scrollTop;
      const byId = new Map();
      Array.prototype.forEach.call(list.children, (node) => {
        const id = node.getAttribute('data-item-id');
        if (id) byId.set(id, node);
      });
      lastCards.forEach((card, index) => {
        const id = String(card.itemId || '');
        const sig = [id, String(card.contentType || 'article'), card.thumbnailUrl || '', card.mediaUrl || '', card.title || ''].join('|');
        let node = id ? byId.get(id) : null;
        if (node && node.getAttribute('data-card-sig') !== sig) node = null;
        if (!node) node = renderCard(card);
        const current = list.children[index];
        if (current !== node) list.insertBefore(node, current || null);
      });
      while (list.children.length > lastCards.length) list.removeChild(list.lastChild);
      list.scrollTop = scrollTop;
    }
    renderRelated(lastRelated, view && view.relatedTitle);
    renderUnjudged(lastUnjudged, view && view.unjudgedTitle);
    renderAccess(view && view.accessCards);
    const emptyText = $('content-discover-empty-text');
    if (emptyText && !lastCards.length && !replenishing) {
      emptyText.textContent =
        friendlyNotice(view && view.notice) || '这次没有找到可以直接看的内容。';
    }
    if (empty) empty.hidden = lastCards.length > 0 || replenishing;
    const recovery = $('content-discover-recovery');
    if (recovery) recovery.hidden = !intentMode || intentCards.length > 0 || replenishing;
    const back = $('btn-discover-personal');
    if (back) back.hidden = !intentMode;
    if (intentMode && intentCards.length === 0 && !replenishing) {
      const scroller = feedScroller();
      if (scroller) scroller.scrollTop = 0;
    }
    const prefs = (view && view.preferences) || [];
    if (prefsList) {
      prefsList.innerHTML = '';
      for (const row of prefs) {
        const li = document.createElement('li');
        const text = document.createElement('span');
        const kind = KIND_LABEL[row.kind] || row.kind;
        text.textContent = `${kind} · ${row.text || ''}（你明确说过）`;
        li.appendChild(text);
        li.appendChild(btn('撤销', () => void act('reverse', { directiveId: row.id })));
        prefsList.appendChild(li);
      }
    }
    if (prefEmpty) prefEmpty.hidden = prefs.length > 0;
    renderLater();
    renderAdjustment(view);
    root.hidden = false;
    showSection(activeSection);
  }

  function renderAdjustment(view) {
    const banner = $('content-discover-adjust-banner');
    const summary = $('content-discover-adjust-summary');
    const scope = $('content-discover-adjust-scope');
    const question = $('content-discover-adjust-question');
    const keepBtn = $('btn-adjust-keep');
    const row = view && view.adjustment;
    if (banner) banner.hidden = !row;
    if (summary) summary.textContent = row ? row.summary : '';
    if (scope) {
      scope.textContent = row && row.scopeNote ? row.scopeNote : '';
      scope.hidden = !(row && row.scopeNote);
    }
    if (question) {
      question.textContent = row && row.question ? row.question : '';
      question.hidden = !(row && row.question);
    }
    if (keepBtn) keepBtn.hidden = !row || row.scope === 'keep';
  }

  function showAdjustForm(prefill) {
    const form = $('content-discover-adjust-form');
    const box = $('content-discover-adjust-text');
    if (box && prefill != null) box.value = prefill;
    if (form) form.hidden = false;
    if (box) box.focus();
  }

  function hideAdjustForm() {
    const form = $('content-discover-adjust-form');
    if (form) form.hidden = true;
  }

  async function followReplenish(client, gen) {
    let guard = 0;
    while (guard < 2 && lastView && lastView.replenishing && activeSearchGenerationId === gen) {
      guard += 1;
      if (!lastCards.length) {
        setStatus('兔机米正在准备一些值得看的内容……');
      }
      let next = null;
      try {
        next = await client.invoke('content', {
          action: 'replenish',
          searchGenerationId: gen,
        });
      } catch {
        if (activeSearchGenerationId === gen && lastView) applyView(Object.assign({}, lastView, { replenishing: false }));
        return;
      }
      if (activeSearchGenerationId !== gen) return;
      applyView(next && next.view);
    }
    // 两轮补充后仍显示"补充中"，说明后端没有给出终态：用现有 cancel 收尾，不让页面一直转。
    if (activeSearchGenerationId === gen && lastView && lastView.replenishing) {
      await terminate('补充没有完成，已停止。已显示的内容保留。');
    }
  }

  function capabilityProgressText(stage) {
    const labels = {
      request_started: '正在连接搜索与阅读能力……',
      reasoning: '正在理解这次请求并决定下一步……',
      searching: '正在搜索公开来源……',
      reading_source: '正在读取并核对来源正文……',
      answering: '正在整理已核对的结果……',
      completed: '正在把结果交给发现页……',
      failed: '搜索或正文读取失败，正在收尾……',
      cancelled: '已停止。',
    };
    return labels[stage] || '';
  }

  // 页面整体兜底：后端仍在补充超过此时间，就走现有 cancel（中止后端这一代请求），再让页面进入终态。
  const PAGE_DEADLINE_MS = 90000;
  const INITIAL_RESPONSE_DEADLINE_MS = 30000;

  function watchDeadline(gen, delay, message) {
    return setTimeout(() => {
      const root = $('content-discover');
      if (activeSearchGenerationId !== gen || !root || root.dataset.replenishing !== '1') return;
      void terminate(message || '这次等得太久，已停止补充。已显示的内容保留。');
    }, delay || PAGE_DEADLINE_MS);
  }

  function showTerminal(message) {
    if (lastView) lastView = Object.assign({}, lastView, { replenishing: false });
    const root = $('content-discover');
    if (root) {
      root.dataset.replenishing = '0';
      root.hidden = false;
    }
    const cancelBtn = $('btn-discover-cancel');
    if (cancelBtn) cancelBtn.hidden = true;
    setStatus('');
    const notice = $('content-discover-notice');
    if (notice && message) notice.textContent = message;
    const empty = $('content-discover-empty');
    const emptyText = $('content-discover-empty-text');
    if (empty) empty.hidden = lastCards.length > 0;
    if (emptyText && !lastCards.length && message) emptyText.textContent = message;
  }

  // 收尾：换到新一代请求（旧请求的迟到结果会被守卫丢弃），通知后端用现有 cancel 中止，然后让页面进入可操作的终态。
  async function terminate(message) {
    const client = api();
    const gen = newSearchGenerationId();
    activeSearchGenerationId = gen;
    if (client && typeof client.invoke === 'function') {
      try {
        const result = await client.invoke('content', { action: 'cancel', searchGenerationId: gen });
        if (activeSearchGenerationId === gen) applyView(result && result.view);
      } catch {
        /* 后端不可达或渲染再次失败：下面直接落终态 */
      }
    }
    if (activeSearchGenerationId === gen) showTerminal(message);
  }

  function failureMessage(err) {
    const detail = err && err.message ? String(err.message).replace(/\s+/g, ' ').slice(0, 100) : '';
    const base = '暂时无法获取新内容，可以稍后再试或检查联网设置。';
    return detail ? base + '（' + detail + '）' : base;
  }

  async function refresh() {
    const client = api();
    if (!client || typeof client.invoke !== 'function') return;
    if (!activeSearchGenerationId) activeSearchGenerationId = newSearchGenerationId();
    activeFeedMode = 'personal';
    const gen = activeSearchGenerationId;
    if (!lastCards.length) setStatus('兔机米正在准备一些值得看的内容……');
    const deadline = watchDeadline(gen);
    try {
      const result = await client.invoke('content', {
        action: 'discover',
        searchGenerationId: gen,
      });
      applyView(result && result.view);
      await followReplenish(client, gen);
    } catch (err) {
      if (activeSearchGenerationId === gen) await terminate(failureMessage(err));
    } finally {
      clearTimeout(deadline);
    }
  }

  async function enter() {
    if (lastView) {
      renderView(lastView);
      showSection(activeSection);
      return;
    }
    await refresh();
  }

  const MORE_READY_POLL_MS = 800;
  const MORE_READY_DEADLINE_MS = 20000;

  function clearMoreRetry() {
    if (moreRetryTimer) clearTimeout(moreRetryTimer);
    moreRetryTimer = null;
    moreWaitStartedAt = 0;
  }

  function scheduleMoreRetry() {
    if (moreRetryTimer || moreInFlight || moreExhausted) return;
    if (!moreWaitStartedAt) moreWaitStartedAt = Date.now();
    if (Date.now() - moreWaitStartedAt >= MORE_READY_DEADLINE_MS) {
      setStatus('下一批仍在准备；页面没有卡住，可以继续浏览现有内容，稍后再向下滚动。');
      return;
    }
    moreRetryTimer = setTimeout(() => {
      moreRetryTimer = null;
      void loadMore(true);
    }, MORE_READY_POLL_MS);
  }

  async function loadMore(isRetry) {
    if (moreInFlight || moreExhausted || activeFeedMode !== 'personal' || activeSection !== 'for-you') return;
    if (!lastCards.length) return;
    const client = api();
    if (!client || typeof client.invoke !== 'function') return;
    moreInFlight = true;
    if (!isRetry) setStatus('正在继续加载……');
    const beforeCount = lastCards.length;
    try {
      const result = await act('more');
      const view = result && result.view;
      const appended = lastCards.length > beforeCount;
      if (view && view.replenishing && !appended) {
        moreExhausted = false;
        setStatus('正在提前准备下一批内容……');
      } else if (!view || !((view.cards || []).length) || !appended) {
        moreExhausted = true;
        setStatus('');
        const notice = $('content-discover-notice');
        if (notice && !notice.textContent) notice.textContent = '暂时没有更多新内容。';
      } else {
        clearMoreRetry();
        setStatus('');
      }
    } catch {
      setStatus('继续加载没有成功，可以稍后再试。');
    } finally {
      moreInFlight = false;
    }
    if (!moreExhausted && lastView && lastView.replenishing) scheduleMoreRetry();
  }

  function feedScroller() {
    return document.getElementById('panel-discover') || document.scrollingElement || document.documentElement;
  }

  function maybeLoadMore() {
    if (moreInFlight || moreExhausted || activeFeedMode !== 'personal' || activeSection !== 'for-you') return;
    const scroller = feedScroller();
    if (!scroller) return;
    const nearEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 280;
    const shortPage = scroller.scrollHeight <= scroller.clientHeight + 8;
    if (!nearEnd && !shortPage) return;
    void loadMore();
  }

  async function refreshBatch() {
    const client = api();
    if (!client || typeof client.invoke !== 'function' || moreInFlight) return;
    if (activeFeedMode === 'intent') {
      const input = $('content-discover-query');
      if (input) input.value = '';
      activeSearchGenerationId = newSearchGenerationId();
      activeFeedMode = 'personal';
      lastView = {
        headline: '发现',
        feedTitle: '为你发现',
        feedMode: 'personal',
        cards: defaultFeedCards.slice(),
        relatedCards: [],
        accessCards: [],
        notice: '',
        searchGenerationId: activeSearchGenerationId,
      };
      renderView(lastView);
      showSection('for-you');
    }
    moreExhausted = false;
    clearMoreRetry();
    moreInFlight = true;
    const refreshBtn = $('btn-discover-refresh');
    if (refreshBtn) refreshBtn.disabled = true;
    setStatus('正在准备下一批内容……');
    try {
      const result = await client.invoke('content', {
        action: 'more',
        searchGenerationId: activeSearchGenerationId,
      });
      const view = result && result.view;
      const nextCards = (view && view.cards) || [];
      if (nextCards.length) {
        applyView(Object.assign({}, view, { append: false }), 'replace');
        setStatus('');
        const scroller = feedScroller();
        if (scroller) scroller.scrollTop = 0;
      } else {
        setStatus(view && view.replenishing ? '下一批正在准备，当前内容继续保留。' : '暂时没有更多新内容。');
      }
    } catch {
      setStatus('这次没有换成功，当前内容已经保留，可以稍后再试。');
    } finally {
      moreInFlight = false;
      if (refreshBtn) refreshBtn.disabled = false;
    }
  }

  async function showPersonal() {
    const input = $('content-discover-query');
    if (input) input.value = '';
    activeSearchGenerationId = newSearchGenerationId();
    activeFeedMode = 'personal';
    clearMoreRetry();
    lastView = null;
    await refresh();
    showSection('for-you');
  }

  async function seek(query, opts) {
    const client = api();
    if (!client || typeof client.invoke !== 'function') return;
    const text = String(query || '').trim();
    if (!text) return;
    const input = $('content-discover-query');
    if (input) input.value = text;
    const gen = newSearchGenerationId();
    activeSearchGenerationId = gen;
    activeFeedMode = 'intent';
    clearMoreRetry();
    // 搜索一开始就可以取消：最长的等待恰恰发生在第一个 seek 返回之前。
    seekPendingGen = gen;
    moreExhausted = false;
    lastView = {
      headline: '发现',
      feedTitle: '正在找「' + text.slice(0, 24) + '」',
      feedMode: 'intent',
      cards: [],
      relatedCards: [],
      accessCards: [],
      searchQuery: text,
      searchGenerationId: gen,
      notice: '',
      replenishing: true,
    };
    renderView(lastView);
    setStatus('正在搜索并核对来源，当前推荐可以继续浏览。');
    if (opts && opts.navigate) await goDiscover({ skipRefresh: true });
    showSection('for-you');
    const initialDeadline = watchDeadline(
      gen,
      INITIAL_RESPONSE_DEADLINE_MS,
      '30 秒内没有拿到第一批结果，已停止这次查找。你可以直接修改要求后重试。',
    );
    try {
      const result = await client.invoke('content', {
        action: 'seek',
        text: text,
        searchGenerationId: gen,
      });
      clearTimeout(initialDeadline);
      applyView(result && result.view);
      const supplementDeadline = watchDeadline(gen);
      try {
        await followReplenish(client, gen);
      } finally {
        clearTimeout(supplementDeadline);
      }
    } catch (err) {
      if (activeSearchGenerationId === gen) await terminate(failureMessage(err));
    } finally {
      clearTimeout(initialDeadline);
      if (seekPendingGen === gen) seekPendingGen = '';
      if (activeSearchGenerationId === gen && lastCards.length) setStatus('');
    }
  }

  async function cancelSeek() {
    const client = api();
    if (!client || typeof client.invoke !== 'function') return;
    if (!seekPendingGen && !(lastView && lastView.replenishing)) return;
    seekPendingGen = '';
    const gen = newSearchGenerationId();
    activeSearchGenerationId = gen;
    try {
      const result = await client.invoke('content', {
        action: 'cancel',
        searchGenerationId: gen,
      });
      if (activeSearchGenerationId !== gen) return;
      // 搜索还没出第一批结果就被取消时，后端回到默认信息流；页面也要回到默认信息流，
      // 否则 intent 模式会把这份视图拒收，页面就一直停在“正在找……”。
      if (result && result.view && result.view.feedMode !== 'intent') {
        activeFeedMode = 'personal';
        lastView = null;
      }
      applyView(result && result.view);
    } catch {
      if (activeSearchGenerationId !== gen) return;
      if (lastView) applyView(Object.assign({}, lastView, { replenishing: false }));
      else await terminate('已停止。');
    }
    setStatus('');
  }

  function bind() {
    const client = api();
    if (
      client &&
      typeof client.onCapabilityProgress === 'function' &&
      !document.documentElement.dataset.discoverProgressBound
    ) {
      document.documentElement.dataset.discoverProgressBound = '1';
      client.onCapabilityProgress((event) => {
        if (!event || event.surface !== 'discover') return;
        if (!activeSearchGenerationId || event.requestId !== activeSearchGenerationId) return;
        const message = capabilityProgressText(event.stage);
        if (message) setStatus(message);
      });
    }
    const settingsClose = $('btn-discover-settings-close');
    if (settingsClose && !settingsClose.dataset.bound) {
      settingsClose.dataset.bound = '1';
      settingsClose.addEventListener('click', () => {
        const settings = settingsClose.closest('.discover-settings');
        if (settings) settings.open = false;
      });
    }
    const form = $('content-discover-search');
    if (form && !form.dataset.bound) {
      form.dataset.bound = '1';
      form.addEventListener('submit', (evt) => {
        evt.preventDefault();
        const input = $('content-discover-query');
        void seek(input ? input.value : '');
      });
    }
    const settings = document.querySelector('.discover-settings');
    if (settings && !settings.dataset.bound) {
      settings.dataset.bound = '1';
      settings.addEventListener('click', (evt) => {
        const btnEl = evt.target && evt.target.closest ? evt.target.closest('[data-discover-section]') : null;
        if (!btnEl) return;
        const section = btnEl.getAttribute('data-discover-section');
        settings.open = false;
        if (section === 'for-you' && activeFeedMode === 'intent') {
          void showPersonal();
          return;
        }
        showSection(section);
      });
    }
    const refreshBtn = $('btn-discover-refresh');
    if (refreshBtn && !refreshBtn.dataset.bound) {
      refreshBtn.dataset.bound = '1';
      refreshBtn.addEventListener('click', () => {
        const settings = refreshBtn.closest('.discover-settings');
        if (settings) settings.open = false;
        moreExhausted = false;
        void refreshBatch();
      });
    }
    const cancelBtn = $('btn-discover-cancel');
    if (cancelBtn && !cancelBtn.dataset.bound) {
      cancelBtn.dataset.bound = '1';
      cancelBtn.addEventListener('click', () => {
        const settings = cancelBtn.closest('.discover-settings');
        if (settings) settings.open = false;
        void cancelSeek();
      });
    }
    const personalBtn = $('btn-discover-personal');
    if (personalBtn && !personalBtn.dataset.bound) {
      personalBtn.dataset.bound = '1';
      personalBtn.addEventListener('click', () => {
        void showPersonal();
      });
    }
    const retryBtn = $('btn-discover-retry');
    if (retryBtn && !retryBtn.dataset.bound) {
      retryBtn.dataset.bound = '1';
      retryBtn.addEventListener('click', () => {
        const input = $('content-discover-query');
        const query = input ? String(input.value || '').trim() : '';
        if (query) void seek(query);
      });
    }
    const adjustBtn = $('btn-discover-adjust');
    if (adjustBtn && !adjustBtn.dataset.bound) {
      adjustBtn.dataset.bound = '1';
      adjustBtn.addEventListener('click', () => {
        showAdjustForm(lastView && lastView.adjustment ? lastView.adjustment.text : '');
      });
    }
    const adjustForm = $('content-discover-adjust-form');
    if (adjustForm && !adjustForm.dataset.bound) {
      adjustForm.dataset.bound = '1';
      adjustForm.addEventListener('submit', (evt) => {
        evt.preventDefault();
        const box = $('content-discover-adjust-text');
        const text = box ? String(box.value || '').trim() : '';
        if (!text) return;
        hideAdjustForm();
        const settings = adjustForm.closest('.discover-settings');
        if (settings) settings.open = false;
        showSection('for-you');
        setStatus('正在按你的话调整推荐……');
        void act('adjust', { text: text });
      });
    }
    const adjustCancel = $('btn-adjust-cancel');
    if (adjustCancel && !adjustCancel.dataset.bound) {
      adjustCancel.dataset.bound = '1';
      adjustCancel.addEventListener('click', () => hideAdjustForm());
    }
    const adjustEdit = $('btn-adjust-edit');
    if (adjustEdit && !adjustEdit.dataset.bound) {
      adjustEdit.dataset.bound = '1';
      adjustEdit.addEventListener('click', () => {
        showAdjustForm(lastView && lastView.adjustment ? lastView.adjustment.text : '');
      });
    }
    const adjustRevoke = $('btn-adjust-revoke');
    if (adjustRevoke && !adjustRevoke.dataset.bound) {
      adjustRevoke.dataset.bound = '1';
      adjustRevoke.addEventListener('click', () => {
        hideAdjustForm();
        lastView = {
          headline: '发现',
          lead: '看文章、图片、音频和视频。',
          feedTitle: '为你发现',
          feedMode: 'personal',
          cards: defaultFeedCards.slice(),
          relatedCards: [],
          accessCards: [],
          notice: defaultFeedCards.length ? '已撤销这次调整，正在恢复默认推荐。' : '正在恢复默认推荐。',
          replenishing: true,
        };
        renderView(lastView);
        setStatus(defaultFeedCards.length ? '正在恢复默认推荐……' : '正在恢复默认推荐……');
        void act('adjustRevoke');
      });
    }
    const adjustKeep = $('btn-adjust-keep');
    if (adjustKeep && !adjustKeep.dataset.bound) {
      adjustKeep.dataset.bound = '1';
      adjustKeep.addEventListener('click', () => {
        setStatus('正在把这次调整持续保留……');
        void act('adjustKeep');
      });
    }
    const resetRecent = $('btn-reset-recent');
    if (resetRecent && !resetRecent.dataset.bound) {
      resetRecent.dataset.bound = '1';
      resetRecent.addEventListener('click', () => {
        const settings = resetRecent.closest('.discover-settings');
        if (settings) settings.open = false;
        moreExhausted = false;
        showSection('for-you');
        setStatus('正在清空最近推荐并重新挑选……');
        void act('resetRecent');
      });
    }
    const sourceForm = $('content-source-add-form');
    if (sourceForm && !sourceForm.dataset.bound) {
      sourceForm.dataset.bound = '1';
      sourceForm.addEventListener('submit', (evt) => {
        evt.preventDefault();
        void addSource();
      });
    }
    if (!document.documentElement.dataset.discoverScrollBound) {
      document.documentElement.dataset.discoverScrollBound = '1';
      window.addEventListener('scroll', () => maybeLoadMore(), { passive: true });
      const panel = document.getElementById('panel-discover');
      if (panel) panel.addEventListener('scroll', () => maybeLoadMore(), { passive: true });
    }
  }

  window.ContentDiscoverPage = {
    enter: enter,
    refresh: refresh,
    seek: seek,
    showSection: showSection,
    renderView: renderView,
    showPersonal: showPersonal,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      bind();
    });
  } else {
    bind();
  }
})();
