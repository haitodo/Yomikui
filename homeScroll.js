// Shared preferences and bounded scroll tracking for native Home refreshes.
(() => {
  if (globalThis.YomikuiHomeScroll) return;

  const getMode = settings => settings?.homeRefreshPosition === 'preserve' ? 'preserve' : 'top';
  const tabLabel = tab => (tab?.getAttribute('aria-label') || tab?.textContent || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  const recommended = tab => RECOMMENDED_LABELS.has(tabLabel(tab));
  const RECOMMENDED_LABELS = new Set(['おすすめ', 'お勧め', 'foryou']);
  const FOLLOWING_LABELS = new Set(['following', 'フォロー中', 'フォロー']);
  const VALID_DELTA_MODES = new Set([0, 1, 2]);
  const STATUS_ID_RE = /\/status\/(\d+)/;
  const wheelScrollers = new WeakMap();
  const WHEEL_SCROLLER_IDLE_MS = 120;
  const WHEEL_SCROLLER_MAX_AGE_MS = 1000;
  const SCROLL_CORRECTION_MS = 1200;
  const primary = () => document.querySelector('[data-testid="primaryColumn"]');
  const readingPath = () => window.location.pathname + (window.location.search || '');
  const scrollOffset = scroller => scroller?.scrollTop ?? window.scrollY ?? 0;
  const READING_TYPES = new Set(['home', 'following', 'notifications', 'explore', 'search', 'bookmarks', 'likes', 'customUrl']);
  const isReadableColumn = column => !!column && !column.liveFeed && READING_TYPES.has(column.type);
  const isReadingAction = ({ mode, deltaY, deltaMode = 0 }) => mode === 'top' ||
    (mode === 'wheel' && Number.isFinite(deltaY) && deltaY !== 0 && VALID_DELTA_MODES.has(deltaMode));
  const READING_GROUPS = Object.freeze(['recommended', 'following', 'search', 'explore']);
  const REFRESH_KINDS = READING_GROUPS;
  const REFRESH_KINDS_SET = new Set(REFRESH_KINDS);
  const isRefreshableKind = kind => REFRESH_KINDS_SET.has(kind);
  const isReloadRefreshKind = (kind, highTweetLoad = false) => kind === 'search' || kind === 'explore' ||
    (highTweetLoad && (kind === 'recommended' || kind === 'following'));
  const TAB_OR_COLUMN_SELECTOR = '[role="tab"], [role="tablist"], [data-testid="primaryColumn"]';
  const EXPLORE_ITEM_SELECTOR = '[data-testid="cellInnerDiv"] a[href], [data-testid="trend"], article[data-testid="tweet"]';
  function selectedTimelineTab(column = primary()) {
    if (!column) return undefined;
    for (const tab of column.querySelectorAll('[role="tab"][aria-selected="true"]')) {
      if (!tab.closest('article, [role="dialog"]')) return tab;
    }
    return undefined;
  }
  function hasRelevantNode(nodes) {
    for (const node of nodes) {
      if (node.nodeType !== 1 || node.matches('article, [data-testid="cellInnerDiv"]')) continue;
      if (node.matches(TAB_OR_COLUMN_SELECTOR) ||
          (node.childElementCount !== 0 && node.querySelector(TAB_OR_COLUMN_SELECTOR))) return true;
    }
    return false;
  }
  const viewportHeight = (scroller, rootScroller) => {
    if (rootScroller) return window.innerHeight;
    const rect = scroller.getBoundingClientRect();
    return Math.min(rect.bottom, window.innerHeight) - Math.max(0, rect.top);
  };
  const isReadingTimeline = (settings, path) => isReadableColumn({ type: settings?.columnType, liveFeed: settings?.isLiveFeedColumn }) &&
    !settings?.isTimelineColumn && !/\/status\/\d+|^\/(?:compose|messages)(?:\/|$)|^\/i\/(?:chat|grok)(?:\/|$)/.test(path);
  function kindAtPath(path, column) {
    if (path === '/search') return 'search';
    if (/^\/explore(?:\/tabs\/[\w-]+)?$/.test(path)) return 'explore';
    if (path !== '/home') return 'other';
    const tab = selectedTimelineTab(column);
    if (!tab) return null;
    const label = tabLabel(tab);
    if (RECOMMENDED_LABELS.has(label)) return 'recommended';
    return FOLLOWING_LABELS.has(label) ? 'following' : 'other';
  }
  function readingKind(getSettings) {
    const path = window.location.pathname.replace(/\/$/, '');
    return isReadingTimeline(getSettings(), path) ? kindAtPath(path) : null;
  }

  class ReadingContext {
    constructor({ getSettings, onChange, visible = true }) {
      Object.assign(this, { getSettings, onChange, visible });
      this.listeners = [];
      this.kind = undefined;
      this.path = null;
      this.observer = new MutationObserver(records => {
        if (readingPath() !== this.path || records.some(record => {
          const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
          if (record.type === 'characterData') {
            return !!target?.closest('[role="tab"], [role="tablist"]');
          }
          if (target?.closest('[role="tab"], [role="tablist"]')) return true;
          if (record.type !== 'childList' || target?.closest('article')) return false;
          return hasRelevantNode(record.addedNodes) || hasRelevantNode(record.removedNodes);
        })) this.schedule();
      });
      const listen = (target, type, callback) => {
        target?.addEventListener(type, callback);
        this.listeners.push(() => target?.removeEventListener(type, callback));
      };
      listen(document, 'visibilitychange', () => this.sync());
      listen(window, 'pagehide', () => { this.pageHidden = true; this.sync(); });
      listen(window, 'pageshow', () => { this.pageHidden = false; this.sync(); });
      for (const type of ['popstate', 'hashchange']) listen(window, type, () => this.schedule());
      for (const type of ['currententrychange', 'navigatesuccess']) listen(window.navigation, type, () => this.schedule());
      this.sync();
    }

    refresh(force = false) {
      if (this.disposed) return;
      const path = readingPath();
      const changedPath = this.path !== path;
      this.path = path;
      const kind = this.visible && !document.hidden && !this.pageHidden ? readingKind(this.getSettings) : null;
      if (force || changedPath || kind !== this.kind) { this.kind = kind; this.onChange(kind); }
    }

    schedule() {
      if (this.disposed || !this.visible || document.hidden || this.pageHidden || this.frame != null) return;
      this.frame = requestAnimationFrame(() => { this.frame = null; this.refresh(); });
    }

    sync() {
      this.observer.disconnect();
      if (this.frame != null) cancelAnimationFrame(this.frame);
      this.frame = null;
      if (this.visible && !document.hidden && !this.pageHidden) this.observer.observe(document.documentElement, {
        childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-selected', 'aria-label'],
      });
      this.refresh(true);
    }

    setVisible(visible) { if (this.visible !== visible) { this.visible = visible; this.sync(); } }

    dispose() {
      this.disposed = true;
      this.observer.disconnect();
      if (this.frame != null) cancelAnimationFrame(this.frame);
      this.listeners.forEach(remove => remove());
    }
  }
  const articles = (column = primary()) => [...column?.querySelectorAll('article[data-testid="tweet"]') ?? []];
  const tweetId = article => (article.querySelector('time')?.closest('a[href*="/status/"]') ??
    article.querySelector('a[href*="/status/"]'))?.getAttribute('href')?.match(STATUS_ID_RE)?.[1];
  function tweetSignature(column = primary()) {
    if (!column) return '';
    const ids = [];
    let checked = 0;
    for (const article of column.querySelectorAll('article[data-testid="tweet"]')) {
      const id = tweetId(article);
      if (id) ids.push(id);
      if (++checked >= 4) break;
    }
    return ids.join(',');
  }
  const signature = tweetSignature;
  const newPostsPattern = /^(?:show\s+(?:[\d,.]+\s+)?(?:new\s+)?(?:posts?|tweets?)|[\d,]+\s*件の(?:新しい)?(?:ポスト|ツイート)(?:を)?表示|(?:新しい|新着の?)(?:ポスト|ツイート)(?:を)?表示)$/i;

  function isNewPostsButton(button) {
    if (!button || button.closest('article, [role="dialog"], [role="tab"]') || button.disabled ||
        button.getAttribute('aria-disabled') === 'true' || button.closest('[hidden], [aria-hidden="true"]')) return false;
    return [button.getAttribute('aria-label'), button.textContent].some(value =>
      value && newPostsPattern.test(value.normalize('NFKC').trim())) &&
      (!button.checkVisibility || button.checkVisibility({ visibilityProperty: true }));
  }

  function isRecommendedHome(settings) {
    return readingKind(() => settings) === 'recommended' && !document.hidden &&
      !document.querySelector('[role="dialog"]');
  }

  // X keeps its header offset even when our CSS hides the tab bar. Give X the
  // original layout only during its synchronous click handler, so it can
  // distinguish a refresh from "go to top". Nothing is painted or persisted.
  function clickWithHeaderLayout(target) {
    const changed = [];
    if (target.getAttribute('role') === 'tab' && window.getComputedStyle) {
      for (let element = target; element && element !== primary(); element = element.parentElement) {
        if (window.getComputedStyle(element).display !== 'none') continue;
        changed.push({ element, style: element.getAttribute('style') });
        element.style.setProperty('display', 'flex', 'important');
        element.style.setProperty('visibility', 'hidden', 'important');
      }
    }
    try { target.click(); }
    finally {
      for (const { element, style } of changed) {
        if (style === null) element.removeAttribute('style');
        else element.setAttribute('style', style);
      }
    }
  }

  function scrollToTop(scroller) {
    const options = { top: 0, behavior: 'instant' };
    if (scroller?.scrollTo) scroller.scrollTo(options);
    else if (scroller) scroller.scrollTop = 0;
    else window.scrollTo(options);
  }

  function findWheelScroller(item) {
    const root = document.scrollingElement;
    const post = item.closest('[data-testid="cellInnerDiv"], article, [data-testid="trend"]') ?? item;
    for (let element = post.parentElement; element && element !== root; element = element.parentElement) {
      const overflow = window.getComputedStyle(element).overflowY;
      if (overflow !== 'auto' && overflow !== 'scroll' && overflow !== 'overlay') continue;
      if (element === document.body && root === document.documentElement) {
        const rootStyle = window.getComputedStyle(root);
        if (rootStyle.overflowX === 'visible' && rootStyle.overflowY === 'visible') continue;
      }
      if (element.scrollHeight > element.clientHeight) return element;
    }
    return root;
  }

  // Resolving the native scroller measures several possible containers. Reuse
  // it during continuous input and periodically check for layout changes.
  function getReadingScroller(column, kind, getScroller, item) {
    const path = readingPath();
    const now = globalThis.performance?.now() ?? Date.now();
    const cached = wheelScrollers.get(column);
    if (cached && cached.path === path && cached.kind === kind && cached.resolve === getScroller &&
        now - cached.lastUsed < WHEEL_SCROLLER_IDLE_MS && now - cached.measuredAt < WHEEL_SCROLLER_MAX_AGE_MS &&
        cached.element?.isConnected !== false && (!cached.element?.contains || cached.element.contains(item))) {
      cached.lastUsed = now;
      return cached.element;
    }
    const element = getScroller(item);
    wheelScrollers.set(column, { path, kind, resolve: getScroller, element, lastUsed: now, measuredAt: now });
    return element;
  }

  function interactionBlockReason() {
    // X also prefixes non-editable placeholder wrappers with tweetTextarea_.
    const controls = document.querySelectorAll(
      '[role="dialog"], [data-testid^="tweetTextarea_"][contenteditable="true"], textarea[data-testid^="tweetTextarea_"], [data-testid="attachments"]',
    );
    let draft = false;
    for (const control of controls) {
      if (control.getAttribute('role') === 'dialog') return 'dialog';
      if (control.getAttribute('data-testid') === 'attachments') {
        if (!control.closest('article') && control.querySelector('img, video, [data-testid="removeMedia"], [data-testid="removeMediaButton"]')) draft = true;
      } else if ((control.tagName === 'TEXTAREA' ? control.value : control.textContent)?.trim()) draft = true;
    }
    return draft ? 'draft' : null;
  }

  function navigate({ getSettings, getScroller, getWheelScroller = getScroller, mode, deltaY, deltaMode = 0, group, beforeMove }) {
    if (!isReadingAction({ mode, deltaY, deltaMode })) {
      return { status: 'skipped', reason: 'unavailable' };
    }
    const path = window.location.pathname.replace(/\/$/, '');
    const timeline = isReadingTimeline(getSettings(), path);
    const column = timeline ? primary() : null;
    const kind = timeline ? kindAtPath(path, column) : null;
    if (group !== undefined && kind !== group) return { status: 'skipped', reason: 'target-changed' };
    if (!timeline) return { status: 'skipped', reason: 'not-timeline' };
    if (document.hidden) return { status: 'skipped', reason: 'hidden' };
    const blocked = interactionBlockReason();
    if (blocked) return { status: 'skipped', reason: blocked };
    if (!column) return { status: 'skipped', reason: 'unavailable' };
    const itemSelector = kind === 'explore' ? EXPLORE_ITEM_SELECTOR : 'article[data-testid="tweet"]';
    const item = column.querySelector(itemSelector);
    if (!item) return { status: 'skipped', reason: 'unavailable' };
    const scroller = mode === 'wheel' ? getReadingScroller(column, kind, getWheelScroller, item) : getScroller();
    const rootScroller = !scroller || scroller === (document.scrollingElement ?? document.documentElement);
    const wheelScroller = rootScroller ? window : scroller;
    if (mode === 'wheel' && wheelScroller.scrollBy) {
      let unit = 1;
      if (deltaMode === 1) unit = parseFloat(window.getComputedStyle?.(scroller ?? document.documentElement).lineHeight) || 16;
      if (deltaMode === 2) unit = viewportHeight(scroller, rootScroller);
      const amount = deltaY * unit;
      if (!Number.isFinite(amount) || !Number.isFinite(unit) || unit <= 0) return { status: 'skipped', reason: 'unavailable' };
      beforeMove?.(scroller);
      // Let the browser clamp a relative scroll. Pixel/line wheel input needs
      // no post bounds, viewport measurement, or readback after moving.
      wheelScroller.scrollBy({ top: amount, behavior: 'instant' });
      return { status: 'moved' };
    }
    const height = viewportHeight(scroller, rootScroller);
    if (!Number.isFinite(height) || height <= 0) return { status: 'skipped', reason: 'unavailable' };
    if (mode === 'top') {
      const top = scroller?.scrollTop ?? window.scrollY ?? 0;
      beforeMove?.();
      scrollToTop(scroller);
      return { status: Math.abs(top) < 1 ? 'edge' : 'moved' };
    }
    let posts = articles(column);
    if (kind === 'explore') {
      const cells = [...column.querySelectorAll('[data-testid="cellInnerDiv"]')]
        .filter(cell => cell.querySelector('a[href], [data-testid="trend"], article[data-testid="tweet"]'));
      posts = cells.length ? cells : [...column.querySelectorAll('[data-testid="trend"]')];
    }
    if (!posts.length || !posts.some(post => post.getBoundingClientRect().height > 0)) return { status: 'skipped', reason: 'unavailable' };
    const top = scroller?.scrollTop ?? window.scrollY ?? 0;
    const lineHeight = deltaMode === 1 ? parseFloat(window.getComputedStyle?.(scroller ?? document.documentElement).lineHeight) || 16 : 1;
    const extent = scroller?.scrollHeight ?? document.documentElement.scrollHeight;
    const limit = Math.max(0, extent - (rootScroller ? window.innerHeight : scroller.clientHeight));
    const next = Math.max(0, Math.min(limit, top + deltaY * (deltaMode === 2 ? height : lineHeight)));
    if (!Number.isFinite(next)) return { status: 'skipped', reason: 'unavailable' };
    beforeMove?.(scroller);
    const options = { top: next, behavior: 'instant' };
    if (scroller?.scrollTo) scroller.scrollTo(options);
    else if (scroller && !rootScroller) scroller.scrollTop = next;
    else window.scrollTo(options);
    return { status: next === top ? 'edge' : 'moved' };
  }

  class Tracker {
    constructor({ getSettings, getScroller }) {
      this.getSettings = getSettings;
      this.getScroller = getScroller;
    }

    begin(signal, { mode, isCurrent = () => isRecommendedHome(this.getSettings()) } = {}) {
      this.cancel();
      const currentMode = () => mode ?? getMode(this.getSettings());
      const startMode = currentMode();
      let anchors = [], top = 0;
      if (startMode === 'preserve') {
        top = scrollOffset(this.getScroller());
        anchors = articles().map(article => ({ id: tweetId(article), rect: article.getBoundingClientRect() }))
          .filter(({ id, rect }) => id && rect.bottom > 0 && rect.top < (window.innerHeight ?? Infinity))
          .map(({ id, rect }) => ({ id, top: rect.top }));
      }
      const job = {
        mode: startMode, top, anchors, signal, changed: false, requested: false, applying: false, timers: new Set(),
        isCurrent: () => currentMode() === startMode && isCurrent(),
      };
      this.job = job;
      job.cancel = () => this.cancel(job);
      job.input = event => {
        if (event.type !== 'keydown' || ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Escape'].includes(event.key)) job.cancel();
      };
      for (const type of ['wheel', 'touchmove', 'pointerdown', 'keydown']) window.addEventListener(type, job.input, { capture: true, passive: true });
      signal?.addEventListener('abort', job.cancel, { once: true });
      if (signal?.aborted) job.cancel();
      return job;
    }

    request(job = this.job, timeout = 6000) {
      if (this.job !== job || !job || job.requested) return;
      job.requested = true;
      job.signature = signature();
      job.observer = new MutationObserver(() => {
        if (!job.isCurrent()) { job.cancel(); return; }
        const next = signature();
        if (next && next !== job.signature) {
          job.signature = next;
          job.changed = true;
        }
        if (job.changed) this.schedule(job);
      });
      job.observer.observe(primary(), { childList: true, subtree: true });
      this.watch(job);
      this.later(job, () => this.finish(job), timeout);
    }

    confirm(job) {
      if (this.job !== job || !job || job.changed) return;
      job.changed = true;
      try {
        if (job.mode === 'preserve') job.anchorObserver = new MutationObserver(() => this.schedule(job));
        this.watch(job);
        this.apply(job);
        this.settle(job);
      } catch {
        this.cancel(job);
      }
    }

    watch(job) {
      job.scroll = () => { if (job.changed && !job.applying) this.schedule(job); };
      window.addEventListener('scroll', job.scroll, { capture: true, passive: true });
      if (typeof ResizeObserver !== 'undefined') {
        job.resize = new ResizeObserver(() => { if (job.changed) this.schedule(job); });
      }
    }

    watchColumn(job) {
      if (!job.resize && !job.anchorObserver) return;
      const column = primary();
      if (job.column === column) return;
      job.resize?.disconnect();
      job.anchorObserver?.disconnect();
      job.column = column;
      if (column) {
        job.resize?.observe(column);
        job.anchorObserver?.observe(column, { childList: true, subtree: true });
      }
    }

    later(job, callback, ms) {
      const timer = setTimeout(() => { job.timers.delete(timer); if (this.job === job) callback(); }, ms);
      job.timers.add(timer);
    }

    schedule(job, followUp = true) {
      if (this.job !== job || job.pending) return;
      job.pending = true;
      this.later(job, () => {
        job.pending = false;
        this.apply(job, followUp);
      }, 0);
      this.settle(job);
    }

    settle(job) {
      if (this.job !== job || job.settling) return;
      job.settling = true;
      this.later(job, () => this.finish(job), SCROLL_CORRECTION_MS);
    }

    apply(job, followUp = true) {
      if (this.job !== job) return;
      try {
        // True allows correction, null waits for a replacement layout, and false cancels.
        const isCurrent = job.isCurrent();
        if (isCurrent === false) { job.cancel(); return; }
        this.watchColumn(job);
        if (isCurrent !== true) return;
        const scroller = this.getScroller();
        if (scroller?.isConnected === false) return;
        const current = scrollOffset(scroller);
        let top = 0;
        if (job.mode === 'preserve') {
          const anchorMap = new Map(job.anchors.map((item, index) => [item.id, { top: item.top, index }]));
          let bestIndex = Infinity, bestMatch = null;
          for (const article of primary()?.querySelectorAll('article[data-testid="tweet"]') ?? []) {
            const match = anchorMap.get(tweetId(article));
            if (match && match.index < bestIndex) {
              bestIndex = match.index;
              bestMatch = { article, top: match.top };
              if (bestIndex === 0) break;
            }
          }
          top = bestMatch ? current + bestMatch.article.getBoundingClientRect().top - bestMatch.top : job.top;
        }
        if (Math.abs(current - top) < 1) return;
        job.applying = true;
        if (job.mode === 'top') {
          scrollToTop(scroller);
          // An offset on another scroller can become visible after this move.
          if (followUp && Math.abs(scrollOffset(scroller)) < 1) this.schedule(job, false);
        } else if (scroller) scroller.scrollTop = Math.max(0, top);
        else window.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
      } catch {
        // The confirmed refresh is independent of a scroller disappearing during correction.
        job.cancel();
      } finally { job.applying = false; }
    }

    finish(job = this.job) {
      if (this.job !== job || !job) return;
      this.apply(job, false);
      this.cancel(job);
    }

    cancel(job = this.job) {
      if (!job || this.job !== job) return;
      this.job = null;
      job.observer?.disconnect();
      job.resize?.disconnect();
      job.anchorObserver?.disconnect();
      job.timers.forEach(clearTimeout);
      for (const type of ['wheel', 'touchmove', 'pointerdown', 'keydown']) window.removeEventListener(type, job.input, true);
      if (job.scroll) window.removeEventListener('scroll', job.scroll, true);
      job.signal?.removeEventListener('abort', job.cancel);
    }

    install() {
      const onClick = event => {
        if (this.invoking || !isRecommendedHome(this.getSettings())) return;
        const target = event.target?.closest?.('[role="tab"], button, [role="button"]');
        if (!target || target.closest('article, [role="dialog"]')) return;
        if ((target.getAttribute('role') === 'tab' && recommended(target)) || isNewPostsButton(target)) this.request(this.begin());
      };
      const onVisibility = () => { if (document.hidden) this.cancel(); };
      const cancel = () => this.cancel();
      document.addEventListener('click', onClick, true);
      document.addEventListener('visibilitychange', onVisibility);
      window.addEventListener('pagehide', cancel);
      return () => {
        this.cancel();
        document.removeEventListener('click', onClick, true);
        document.removeEventListener('visibilitychange', onVisibility);
        window.removeEventListener('pagehide', cancel);
      };
    }
  }

  function SettingsControl({ column, onChange, jsx, t }) {
    if (column.type !== 'home' || column.liveFeed) return null;
    const mode = getMode(column);
    const id = `home-refresh-position-${column.id}`;
    return jsx.jsxs('div', { className: 'flex flex-col gap-2', children: [
      jsx.jsx('label', { htmlFor: id, className: 'text-sm text-foreground', children: t('column_settings_home_refresh_position') }),
      jsx.jsxs('select', {
        id, value: mode, 'aria-describedby': `${id}-description`,
        className: 'h-9 w-full rounded-md border border-border bg-background px-2 text-sm text-foreground',
        onChange: event => onChange({ homeRefreshPosition: getMode({ homeRefreshPosition: event.currentTarget.value }) }),
        children: [
          jsx.jsx('option', { value: 'top', children: t('column_settings_home_refresh_top') }),
          jsx.jsx('option', { value: 'preserve', children: t('column_settings_home_refresh_preserve') }),
        ],
      }),
      jsx.jsx('p', { id: `${id}-description`, className: 'text-xs text-muted-foreground', children: t(`column_settings_home_refresh_${mode}_desc`) }),
    ] });
  }

  globalThis.YomikuiHomeScroll = Object.freeze({ getMode, isNewPostsButton, Tracker, clickWithHeaderLayout, SettingsControl, isReadableColumn, isReadingAction, readingKind, ReadingContext, READING_GROUPS, REFRESH_KINDS, isRefreshableKind, isReloadRefreshKind, navigate, findWheelScroller, scrollToTop, selectedTimelineTab, tweetId, tweetSignature, interactionBlockReason, isRecommendedTab: recommended });
})();
