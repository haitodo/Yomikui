"use strict";

// Shared by the dashboard, native X columns and both Live Feed renderers.
// Keep new behavior readable while the existing UI ships as prebuilt bundles.
(() => {
  if (globalThis.YomikuiTweetActions) return;
  const TWEET = 'article[data-testid="tweet"]';
  const SLOT = 'data-yomikui-tweet-action';
  const COUNT = 'data-yomikui-action-count';
  const STYLE_ID = 'yomikui-tweet-action-styles';
  const QUOTE_CARD = '[data-testid="quoteTweet"], [data-testid="tweetQuote"], div[role="link"]';
  const SETTINGS = Object.freeze([
    { key: 'showQuoteList', label: 'column_settings_show_quote_list', description: 'column_settings_show_quote_list_desc', defaultValue: true },
    { key: 'showRetweetList', label: 'column_settings_show_retweet_list', description: 'column_settings_show_retweet_list_desc', defaultValue: true },
    { key: 'hideViews', label: 'column_settings_hide_views', description: 'column_settings_hide_views_desc', defaultValue: true },
    { key: 'hideShare', label: 'column_settings_hide_share', description: 'column_settings_hide_share_desc', defaultValue: true },
  ]);
  const LISTS = Object.freeze([
    { key: 'showQuoteList', kind: 'quotes', label: 'tweet_action_quote_list', fallback: '引用リツイート一覧', path: 'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-7l-5 4v-4H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm2 4v4h2v2H6v-4a2 2 0 0 1 1-2Zm7 0v4h2v2h-3v-4a2 2 0 0 1 1-2Z' },
    { key: 'showRetweetList', kind: 'retweets', label: 'tweet_action_retweet_list', fallback: 'リツイート一覧', path: 'm5 2 4 4-1.4 1.4L6 5.8V15a2 2 0 0 0 2 2h3v2H8a4 4 0 0 1-4-4V5.8L2.4 7.4 1 6l4-4Zm11 3a4 4 0 0 1 4 4v9.2l1.6-1.6L23 18l-4 4-4-4 1.4-1.4 1.6 1.6V9a2 2 0 0 0-2-2h-3V5h3ZM9 10h6v2H9v-2Zm0 4h6v2H9v-2Z' },
  ]);
  const IGNORED_RESPONSE_KEYS = new Set(['user_results', 'feedbackInfo', 'clientEventInfo', 'responseObjects', 'ext']);
  const ALLOWED_STATUS_HOSTS = new Set(['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com']);
  const FORMATTED_NUMBER_RE = /^\d+(?:,\d{3})*$/;
  const INTEGER_RE = /^\d+$/;
  const STATUS_PATH_RE = /^\/(?:[A-Za-z0-9_]+|i\/web)\/status\/\d+(?=\/|$)/;
  const STATUS_ID_RE = /\/status\/(\d+)$/;
  const NATIVE_COUNT_TEXT_RE = /^[\d.,\s]+(?:[KMBkmb]|万|億|兆)?$/;

  function normalizeSettings(value = {}) {
    return Object.fromEntries(SETTINGS.map(({ key, defaultValue = false }) => [key, typeof value[key] === 'boolean' ? value[key] : defaultValue]));
  }

  function readCount(value) {
    if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!FORMATTED_NUMBER_RE.test(trimmed)) return null;
    const count = Number(trimmed.replace(/,/g, ''));
    return Number.isSafeInteger(count) && count >= 0 ? count : null;
  }

  // Match the compact numbers used by the existing Live Feed action buttons.
  function formatCount(value) {
    const count = readCount(value);
    if (count === null || count < 1) return '';
    if (count < 10000) return count.toLocaleString('en-US');
    const unit = count < 1000000 ? 'K' : 'M';
    const scaled = count / (unit === 'K' ? 1000 : 1000000);
    return `${scaled >= 100 ? Math.round(scaled) : scaled.toFixed(1).replace(/\.0$/, '')}${unit}`;
  }

  const MAX_CACHED_TWEETS = 1000;
  const tweetCounts = new Map();
  const getCounts = tweetId => tweetCounts.get(tweetId);

  // Reuse the JSON already decoded by the media response consumer. This also
  // finds text-only tweets, quoted tweets and the originals inside reposts.
  function captureResponse(response, captureMedia) {
    const stack = [response];
    const seen = new WeakSet();
    const changed = new Set();
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object' || seen.has(node)) continue;
      seen.add(node);
      const legacy = node.legacy ?? node;
      const id = legacy.id_str ?? node.rest_id;
      if (typeof id === 'string' && INTEGER_RE.test(id)) {
        if (node.legacy && captureMedia?.(node, legacy, id)) changed.add(id);
        const quoteCount = readCount(legacy.quote_count);
        const repostCount = readCount(legacy.retweet_count);
        if (quoteCount !== null || repostCount !== null) {
          const previous = tweetCounts.get(id);
          const next = { quoteCount: quoteCount ?? previous?.quoteCount, repostCount: repostCount ?? previous?.repostCount };
          if (!previous || previous.quoteCount !== next.quoteCount || previous.repostCount !== next.repostCount) changed.add(id);
          tweetCounts.delete(id);
          tweetCounts.set(id, next);
        }
      }
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) {
          const value = node[i];
          if (value && typeof value === 'object') stack.push(value);
        }
      } else {
        for (const key in node) {
          if (!Object.hasOwn(node, key) || IGNORED_RESPONSE_KEYS.has(key)) continue;
          const value = node[key];
          if (value && typeof value === 'object') stack.push(value);
        }
      }
    }
    while (tweetCounts.size > MAX_CACHED_TWEETS) tweetCounts.delete(tweetCounts.keys().next().value);
    if (changed.size) controller?.refreshCounts(changed);
  }

  function nativeRetweetCount(group, cachedCount) {
    const button = group.querySelector('[data-testid="retweet"], [data-testid="unretweet"]');
    const counter = button?.querySelector('[data-testid="app-text-transition-container"]');
    const text = (counter?.textContent ?? button?.textContent ?? '').trim();
    // Keep X's own localized/abbreviated number, including optimistic updates.
    if (NATIVE_COUNT_TEXT_RE.test(text)) return /[1-9]/.test(text) ? text : '';
    if (counter && text === '') return '';
    return formatCount(cachedCount);
  }

  function getStatusPath(href) {
    if (typeof href !== 'string' || !href) return null;
    try {
      const url = new URL(href, 'https://x.com');
      if (url.protocol !== 'https:' || !ALLOWED_STATUS_HOSTS.has(url.hostname)) return null;
      return url.pathname.match(STATUS_PATH_RE)?.[0] ?? null;
    } catch {
      return null;
    }
  }

  function getListPath(statusPath, kind) {
    const path = getStatusPath(statusPath);
    return path && LISTS.some(list => list.kind === kind) ? `${path}/${kind}` : null;
  }

  function actionLabel(list) {
    return globalThis.chrome?.i18n?.getMessage(list.label) || list.fallback;
  }

  function SettingsControls({ column, onChange, Switch, Label, jsx, t, rowClassName, disabled = false }) {
    const settings = normalizeSettings(column);
    return jsx.jsx(jsx.Fragment, {
      children: SETTINGS.map(setting => jsx.jsxs('div', {
        className: rowClassName,
        children: [
          jsx.jsx(Label, { label: t(setting.label), description: t(setting.description) }),
          jsx.jsx(Switch, {
            checked: settings[setting.key],
            disabled,
            'aria-label': t(setting.label),
            onCheckedChange: checked => onChange({ [setting.key]: checked === true }),
          }),
        ],
      }, setting.key)),
    });
  }

  function ListLinks({ settings, statusPath, onOpenTweet, color, quoteCount, repostCount, metaFontPx = 13, formatCount: format = formatCount, jsx }) {
    return jsx.jsx(jsx.Fragment, {
      children: LISTS.filter(list => settings[list.key] === true).map(list => {
        const path = getListPath(statusPath, list.kind);
        if (!path) return null;
        const label = actionLabel(list);
        const count = readCount(list.kind === 'quotes' ? quoteCount : repostCount);
        const countText = count > 0 ? format(count) : '';
        return jsx.jsxs('a', {
          href: `https://x.com${path}`,
          title: label,
          'aria-label': countText ? `${label} ${count.toLocaleString('en-US')}` : label,
          className: `rd-lf-engagement-action rd-lf-engagement-action--${list.kind}`,
          style: { color, textDecoration: 'none', justifyContent: 'center', minWidth: 28, display: 'inline-flex', alignItems: 'center', gap: 4 },
          onPointerDown: event => event.stopPropagation(),
          onClick: event => {
            event.stopPropagation();
            if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            onOpenTweet(path);
          },
          children: [
            jsx.jsx('svg', {
              width: 18, height: 18, viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': true,
              children: jsx.jsx('path', { d: list.path, fillRule: 'evenodd' }),
            }),
            countText ? jsx.jsx('span', {
              [COUNT]: '',
              style: { fontSize: metaFontPx, lineHeight: `${Math.round(metaFontPx * 1.23)}px`, fontVariantNumeric: 'tabular-nums' },
              children: countText,
            }) : null,
          ],
        }, list.kind);
      }),
    });
  }

  function getNativeCss(settings) {
    const group = `${TWEET} [role="group"]`;
    const rules = [];
    if (settings.hideViews) {
      rules.push(`${group} a[href*="/analytics"], ${group} div:has(> a[href*="/analytics"]:only-child) { display: none !important; }`);
    }
    if (settings.hideShare) {
      // X's share button has no stable test id on some versions. Match its
      // accessible name too, and collapse only the button's immediate slot.
      const share = ':is(button[data-testid="share"], button[aria-label="Share"], button[aria-label="Share post"], button[aria-label="Share Tweet"], button[aria-label="Share tweet"], button[aria-label="共有"], button[aria-label="ポストを共有"], button[aria-label="ツイートを共有"])';
      rules.push(`${group} ${share}, ${group} div:has(> ${share}:only-child) { display: none !important; }`);
    }
    if (settings.showQuoteList || settings.showRetweetList) {
      rules.push(`
        [${SLOT}] { display: flex; align-items: center; flex: 0 0 auto; }
        [${SLOT}] > a { display: inline-flex; align-items: center; justify-content: center; gap: 4px; min-width: 28px; height: 28px; border-radius: 50%; color: rgb(113, 118, 123); text-decoration: none; }
        [${SLOT}] [${COUNT}] { font-size: 13px; line-height: 16px; font-variant-numeric: tabular-nums; }
        [${SLOT}] > a:hover { color: #1d9bf0; background: rgba(29, 155, 240, .1); }
        [${SLOT}] > a:focus-visible { outline: 2px solid #1d9bf0; outline-offset: 2px; }
      `);
    }
    return rules.join('\n');
  }

  function isInsideQuote(tweet, element) {
    const quote = element.closest(QUOTE_CARD);
    return quote && tweet.contains(quote);
  }

  function getActionGroup(tweet) {
    for (const reply of tweet.querySelectorAll('[data-testid="reply"]')) {
      const group = reply.closest('[role="group"]');
      if (group?.closest(TWEET) === tweet && !isInsideQuote(tweet, group)) return group;
    }
    return null;
  }

  function resolveTweetStatusPath(tweet, actionGroup) {
    if (!tweet || typeof tweet.querySelector !== 'function') return null;
    const group = actionGroup === undefined ? getActionGroup(tweet) : actionGroup;
    // The first status link in a tweet can belong to quoted media. Prefer
    // the action row's analytics URL, then the main author's timestamp.
    let path = group ? getStatusPath(group.querySelector('a[href*="/analytics"]')?.getAttribute('href')) : null;
    if (path) return path;

    const statusLinks = tweet.querySelectorAll('a[href*="/status/"]');
    for (const link of statusLinks) {
      if (!link.closest('[data-testid="User-Name"]') || !link.querySelector('time')) continue;
      if (isInsideQuote(tweet, link)) continue;
      path = getStatusPath(link.getAttribute('href'));
      if (path) return path;
    }

    // Detail / permalink view: the author timestamp is placed below the text
    // (outside User-Name), and analytics links sit next to the date.
    const pagePath = getStatusPath(window.location?.pathname) || getStatusPath(window.location?.href);
    const pageId = pagePath?.match(STATUS_ID_RE)?.[1];
    if (pageId && [...statusLinks].some(link =>
      !link.closest(`[${SLOT}]`) && !isInsideQuote(tweet, link) && getStatusPath(link.getAttribute('href'))?.endsWith(`/status/${pageId}`)
    )) {
      return pagePath;
    }
    path = getStatusPath(tweet.querySelector('a[href*="/analytics"]')?.getAttribute('href'));
    if (path) return path;

    for (const link of statusLinks) {
      if (!link.querySelector('time')) continue;
      if (isInsideQuote(tweet, link)) continue;
      path = getStatusPath(link.getAttribute('href'));
      if (path) return path;
    }
    return null;
  }

  class NativeActionsController {
    constructor({ decorateMedia, useFrameHash = true } = {}) {
      this.decorateMedia = decorateMedia;
      this.useFrameHash = useFrameHash;
      this.settings = normalizeSettings();
      this.columnVisible = true;
      this.suspended = false;
      this.pending = new Set();
      this.rescanPending = false;
      this.observer = null;
      this.timer = null;
      this.syncVisibility = () => this.sync();
      document.addEventListener('visibilitychange', this.syncVisibility);
      document.addEventListener('DOMContentLoaded', () => {
        this.updateStyles();
        this.sync();
      }, { once: true });
      window.addEventListener('yomikui-frame-column-visibility', event => {
        this.columnVisible = event.detail.visible;
        this.sync();
      });
      window.addEventListener('pagehide', () => { this.suspended = true; this.sync(); });
      window.addEventListener('pageshow', () => { this.suspended = false; this.sync(); });
      const rescanOnNavigation = () => {
        if (!this.observer) return;
        this.rescanPending = true;
        this.scheduleFlush();
      };
      window.addEventListener('popstate', rescanOnNavigation);
      window.addEventListener('hashchange', rescanOnNavigation);
      window.navigation?.addEventListener?.('navigatesuccess', rescanOnNavigation);
    }

    update(value) {
      const previous = this.settings;
      this.settings = normalizeSettings(value.isLiveFeedColumn ? { hideViews: false, hideShare: false } : value);
      const listsChanged = LISTS.some(({ key }) => this.settings[key] !== previous[key]);
      this.updateStyles();
      if (listsChanged) {
        for (const slot of document.querySelectorAll(`[${SLOT}]`)) {
          const list = LISTS.find(item => item.kind === slot.getAttribute(SLOT));
          if (!list || !this.settings[list.key]) slot.remove();
        }
      }
      this.sync(listsChanged);
    }

    updateStyles() {
      const css = getNativeCss(this.settings);
      let style = document.getElementById(STYLE_ID);
      if (css) {
        if (!style) {
          style = document.createElement('style');
          style.id = STYLE_ID;
          (document.head ?? document.documentElement)?.appendChild(style);
        }
        if (style.textContent !== css) style.textContent = css;
      } else {
        style?.remove();
      }
    }

    sync(rescan = false) {
      const enabled = this.decorateMedia || this.settings.showQuoteList || this.settings.showRetweetList;
      if (!enabled || document.hidden || !this.columnVisible || this.suspended) {
        this.observer?.disconnect();
        this.observer = null;
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
        this.pending.clear();
        this.rescanPending = false;
        return;
      }
      if (this.observer && !rescan) return;
      this.rescanPending = true;
      this.flush();
      if (this.observer) return;
      this.observer = new MutationObserver(records => {
        this.collectMutations(records);
        this.scheduleFlush();
      });
      const attributeFilter = this.decorateMedia ? ['href', 'data-testid', 'src', 'srcset', 'poster'] : ['href'];
      this.observer.observe(document, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter });
    }

    collectMutations(records) {
      for (const record of records) {
        const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
        if (record.type === 'characterData' && !target?.closest?.('[data-testid="retweet"], [data-testid="unretweet"]')) continue;
        const tweet = target?.closest?.(TWEET);
        if (tweet) this.pending.add(tweet);
        else for (const node of record.addedNodes ?? []) if (node.nodeType === 1) this.scan(node);
      }
    }

    scheduleFlush() {
      if ((this.rescanPending || this.pending.size) && this.timer === null) {
        this.timer = setTimeout(() => { this.timer = null; this.flush(); }, 80);
      }
    }

    refreshCounts(changed) {
      if (!this.observer) return;
      for (const slot of document.querySelectorAll(`[${SLOT}]`)) {
        if (changed.has(slot.getAttribute('data-yomikui-tweet-id'))) this.pending.add(slot.closest(TWEET));
      }
      this.scheduleFlush();
    }

    scan(root) {
      if (root.matches?.(TWEET)) this.pending.add(root);
      if (root.nodeType === 1 && root.childElementCount === 0) return;
      for (const tweet of root.querySelectorAll(TWEET)) this.pending.add(tweet);
    }

    flush() {
      // A synchronous refresh can start before the observer delivers X's changes.
      if (this.observer) this.collectMutations(this.observer.takeRecords());
      if (this.rescanPending) {
        this.rescanPending = false;
        this.scan(document);
      }
      for (const tweet of this.pending) if (tweet.isConnected && !tweet.matches('.rd-lf-tweet')) this.process(tweet);
      this.pending.clear();
      // Only our synchronous decoration writes were queued since the drain.
      this.observer?.takeRecords();
    }

    process(tweet) {
      const group = getActionGroup(tweet);
      const path = group && resolveTweetStatusPath(tweet, group);
      this.decorateMedia?.(tweet, group, path);
      const id = path?.match(STATUS_ID_RE)?.[1];
      const counts = getCounts(id);
      for (const list of LISTS) {
        const slots = [...tweet.querySelectorAll(`[${SLOT}="${list.kind}"]`)].filter(slot => slot.closest(TWEET) === tweet);
        let slot = slots.shift();
        for (const duplicate of slots) duplicate.remove();
        if (!this.settings[list.key] || !path) { slot?.remove(); continue; }
        if (!slot || slot.parentElement !== group) {
          slot?.remove();
          slot = document.createElement('div');
          slot.setAttribute(SLOT, list.kind);
          const link = document.createElement('a');
          link.setAttribute('aria-label', actionLabel(list));
          link.title = actionLabel(list);
          link.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="${list.path}" fill-rule="evenodd"/></svg>`;
          link.addEventListener('click', event => event.stopPropagation());
          slot.appendChild(link);
          group.appendChild(slot);
        }
        const link = slot.querySelector('a');
        const hash = this.useFrameHash ? window.location.hash : '';
        const href = `https://x.com${getListPath(path, list.kind)}${hash}`;
        if (link.getAttribute('href') !== href) link.setAttribute('href', href);
        if (slot.getAttribute('data-yomikui-tweet-id') !== id) slot.setAttribute('data-yomikui-tweet-id', id);
        const text = list.kind === 'quotes' ? formatCount(counts?.quoteCount) : nativeRetweetCount(group, counts?.repostCount);
        let counter = link.querySelector(`[${COUNT}]`);
        if (text) {
          if (!counter) {
            counter = document.createElement('span');
            counter.setAttribute(COUNT, '');
            link.appendChild(counter);
          }
          if (counter.textContent !== text) counter.textContent = text;
        } else counter?.remove();
        const label = `${actionLabel(list)}${text ? ` ${text}` : ''}`;
        if (link.getAttribute('aria-label') !== label) link.setAttribute('aria-label', label);
      }
    }
  }

  let controller;
  function updateNative(settings, options) {
    if (!controller && (settings.isLiveFeedColumn || !Object.values(normalizeSettings(settings)).some(Boolean))) return;
    controller ??= new NativeActionsController(options);
    controller.update(settings);
  }

  globalThis.YomikuiTweetActions = Object.freeze({
    SETTINGS, normalizeSettings, readCount, formatCount, captureResponse, getCounts, getStatusPath, getListPath, getNativeCss,
    resolveTweetStatusPath, SettingsControls, ListLinks, NativeActionsController, updateNative,
  });
})();
