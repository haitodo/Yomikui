(() => {
  'use strict';

  const { captureResponse: captureTweetActions, getStatusPath, resolveTweetStatusPath } = globalThis.YomikuiTweetActions;
  const { icon, originalImageUrl, downloadInTab, install: installViewer } = globalThis.YomikuiMediaViewerDownload;
  const tweet = 'article[data-testid="tweet"]';
  const quoteCard = '[data-testid="quoteTweet"], [data-testid="tweetQuote"], div[role="link"]';
  const mediaMarker = [
    '[data-testid="videoPlayer"]', '[data-testid="videoComponent"]', '[data-testid="tweetPhoto"]',
    'video', 'a[href*="/photo/"]', 'img[src^="https://pbs.twimg.com/media/"]',
  ].join(', ');
  const xHost = /^(?:[a-z0-9-]+\.)*(?:x|twitter)\.com$/i;
  const pageActionGroup = 'data-yomikui-page-action-group';
  const pageDownload = 'data-yomikui-page-download';
  const cachedMedia = new Map();
  let listening = false;

  function downloadable(media) {
    return Boolean(media && (media.videos.length || media.images.some(item => !item.videoPoster)));
  }

  function photoUrl(value, includeVideoPosters = false) {
    try {
      const url = new URL(value);
      if (url.origin !== 'https://pbs.twimg.com') return null;
      if (url.pathname.startsWith('/media/')) return url.href;
      if (includeVideoPosters && /^\/(?:amplify_video|ext_tw_video|tweet_video)_thumb\//.test(url.pathname)) return url.href;
    } catch {}
    return null;
  }

  function entityMedia(legacy) {
    const images = [];
    const videos = [];
    const { mp4Url, rememberVideo } = globalThis.YomikuiMediaPipFrame;
    const entities = legacy.extended_entities?.media ?? legacy.entities?.media;
    if (!Array.isArray(entities)) return { images, videos };
    for (const entity of entities) {
      if (!entity || entity.ext_media_availability?.status === 'Unavailable') continue;
      if (entity.type === 'photo') {
        const url = photoUrl(entity.media_url_https);
        if (url) images.push({ url: originalImageUrl(url), index: images.length });
      } else if (entity.type === 'video' || entity.type === 'animated_gif') {
        let bestUrl;
        let bestBitrate = -1;
        const variants = entity.video_info?.variants;
        if (Array.isArray(variants)) {
          for (const variant of variants) {
            const bitrate = Number.isFinite(variant?.bitrate) ? variant.bitrate : 0;
            if (variant?.content_type !== 'video/mp4' || bitrate <= bestBitrate) continue;
            const url = mp4Url(variant.url);
            if (!url) continue;
            bestUrl = url;
            bestBitrate = bitrate;
          }
        }
        if (bestUrl) {
          videos.push({ url: bestUrl, index: videos.length });
          rememberVideo(entity.media_url_https, bestUrl, entity.type);
        }
        const poster = photoUrl(entity.media_url_https, true);
        if (poster) images.push({ url: originalImageUrl(poster), index: images.length, videoPoster: true });
      }
    }
    return { images, videos };
  }

  function cacheTweet(result, legacy, tweetId) {
    const { images, videos } = entityMedia(legacy);
    const quoted = result.quoted_status_result?.result;
    const quote = (quoted?.tweet ?? quoted)?.legacy;
    if (quote && typeof quote.id_str === 'string' && /^\d+$/.test(quote.id_str)) {
      const quotedMedia = entityMedia(quote);
      const sourcePost = { tweetId: quote.id_str, tweetCreatedAt: Date.parse(quote.created_at) };
      for (const [items, quotedItems] of [[images, quotedMedia.images], [videos, quotedMedia.videos]]) {
        for (const item of quotedItems) items.push({ ...item, sourcePost, index: items.length });
      }
    }
    if (!images.length && !videos.length) return;
    const user = result.core?.user_results?.result;
    const handle = user?.legacy?.screen_name ?? user?.core?.screen_name;
    const screenName = typeof handle === 'string' && /^[A-Za-z0-9_]+$/.test(handle) ? handle : 'unknown';
    const previous = cachedMedia.get(tweetId);
    const media = { tweetId, screenName, tweetCreatedAt: Date.parse(legacy.created_at), images, videos };
    cachedMedia.delete(tweetId);
    cachedMedia.set(tweetId, media);
    if (cachedMedia.size > 500) cachedMedia.delete(cachedMedia.keys().next().value);
    return downloadable(media) !== downloadable(previous);
  }

  function captureResponse(response) {
    captureTweetActions(response, cacheTweet);
  }

  function getCachedMedia(id) {
    return cachedMedia.get(id);
  }

  function listenForResponses({ shouldCapture = () => true } = {}) {
    if (listening) return;
    listening = true;
    window.addEventListener('yomikui-media-response', event => {
      const { body, url } = event.detail ?? {};
      if (typeof body !== 'string' || typeof url !== 'string' || !shouldCapture()) return;
      try {
        const responseUrl = new URL(url, window.location.href);
        if (responseUrl.protocol !== 'https:' || !xHost.test(responseUrl.hostname)) return;
        captureResponse(JSON.parse(body));
      } catch {}
    });
  }

  function makePost(path, time) {
    const parts = path.split('/');
    return {
      tweetId: parts.at(-1),
      screenName: parts[1] === 'i' ? 'unknown' : parts[1],
      tweetCreatedAt: Date.parse(time?.getAttribute('datetime')),
    };
  }

  function postFromLinks(links, expectedPath) {
    let fallback = null;
    for (const link of links) {
      const path = getStatusPath(link.getAttribute('href'));
      if (!path || (expectedPath && path !== expectedPath)) continue;
      const post = makePost(path, link.querySelector('time[datetime]'));
      if (Number.isFinite(post.tweetCreatedAt)) return post;
      fallback ??= post;
    }
    return fallback;
  }

  function readPost(article, expectedPath) {
    const links = [...article.querySelectorAll('a[href*="/status/"]')];
    const primary = links.filter(link => !article.contains(link.closest(quoteCard)));
    return postFromLinks(primary, expectedPath) ?? postFromLinks(links, expectedPath)
      ?? (expectedPath ? makePost(expectedPath) : null);
  }

  function readDomMedia(article, post, { normalizeImage = originalImageUrl, includeVideoPosters = false } = {}) {
    const images = [];
    const videos = [];
    const quotedPosts = new Map();
    const sourceFor = node => {
      const card = node.closest(quoteCard);
      const link = node.closest('a[href*="/status/"]');
      const linked = link ? postFromLinks([link]) : null;
      if (card && article.contains(card)) {
        if (!quotedPosts.has(card)) quotedPosts.set(card, postFromLinks(card.querySelectorAll('a[href*="/status/"]')));
        return quotedPosts.get(card) ?? linked ?? {};
      }
      return linked && linked.tweetId !== post.tweetId ? linked : undefined;
    };
    const { getVideoUrl, mp4Url } = globalThis.YomikuiMediaPipFrame;
    for (const video of article.querySelectorAll('video')) {
      const url = getVideoUrl(video);
      if (url && !videos.some(item => item.url === url)) videos.push({ url, index: videos.length, sourcePost: sourceFor(video) });
    }
    for (const source of article.querySelectorAll('source[src]')) {
      const url = mp4Url(source.src);
      if (url && !videos.some(item => item.url === url)) videos.push({ url, index: videos.length, sourcePost: sourceFor(source) });
    }
    for (const image of article.querySelectorAll('img')) {
      const url = photoUrl(image.src || image.currentSrc, includeVideoPosters);
      if (url) images.push({ url: normalizeImage(url), index: images.length, sourcePost: sourceFor(image) });
    }
    if (images.length || videos.length) return { ...post, images, videos };
  }

  function findPageMedia(article, path) {
    const post = readPost(article, path);
    const cached = getCachedMedia(post.tweetId);
    if (downloadable(cached)) {
      const images = cached.images.filter(item => !item.videoPoster);
      return {
        ...cached,
        screenName: post.screenName === 'unknown' ? cached.screenName : post.screenName,
        tweetCreatedAt: Number.isFinite(cached.tweetCreatedAt) ? cached.tweetCreatedAt : post.tweetCreatedAt,
        images: images.map((item, index) => ({ ...item, index })),
      };
    }
    return readDomMedia(article, post);
  }

  async function downloadTweet(event) {
    event.stopPropagation();
    const button = event.currentTarget;
    if (!event.isTrusted || button.disabled) return;
    const article = button.closest(tweet);
    if (!article) return;
    const path = resolveTweetStatusPath(article);
    if (!path || button.getAttribute(pageDownload) !== path) return;
    const media = findPageMedia(article, path);
    button.removeAttribute('data-error');
    button.disabled = true;
    try {
      if (!media) throw new Error('Media unavailable');
      const result = await downloadInTab(media);
      if (result?.success === false) throw new Error('Download request failed');
    } catch {
      button.setAttribute('data-error', '');
    } finally {
      button.disabled = false;
    }
  }

  function decoratePageTweet(article, group, path) {
    const button = article.querySelector(`[${pageDownload}]`);
    group?.toggleAttribute(pageActionGroup, Boolean(path));
    const media = path && (downloadable(getCachedMedia(path.split('/').at(-1))) || article.querySelector(mediaMarker));
    if (media && button?.parentElement === group && button.getAttribute(pageDownload) === path) return;
    button?.remove();
    if (!media) return;
    const download = document.createElement('button');
    download.type = 'button';
    download.className = 'yomikui-download-btn';
    download.setAttribute(pageDownload, path);
    const label = chrome.i18n.getMessage('tweet_action_download') || 'ダウンロード';
    download.title = label;
    download.setAttribute('aria-label', label);
    download.innerHTML = icon;
    download.addEventListener('click', downloadTweet);
    group.append(download);
  }

  function addPageStyles() {
    const style = document.createElement('style');
    style.textContent = `
      [${pageActionGroup}] { flex-wrap: wrap; }
      [${pageDownload}] {
        display: inline-grid; place-items: center; flex: 0 0 auto;
        width: 28px; height: 28px; padding: 0; border: 0; border-radius: 50%;
        background: transparent; color: rgb(113, 118, 123); cursor: pointer;
      }
      [${pageDownload}]:hover { color: #1d9bf0; background: rgba(29, 155, 240, .1); }
      [${pageDownload}]:focus-visible { outline: 2px solid #1d9bf0; outline-offset: 2px; }
      [${pageDownload}]:disabled { opacity: .5; cursor: default; }
      [${pageDownload}][data-error] { color: #f4212e; }
    `;
    document.head.append(style);
  }

  globalThis.YomikuiNativeTweetMedia = { captureResponse, getCachedMedia, listenForResponses, readPost, readDomMedia };

  if (window.self !== window.top || /^\/yomikui\/status\/0\/?$/.test(window.location.pathname)) return;
  listenForResponses();
  if (document.head) addPageStyles();
  else document.addEventListener('DOMContentLoaded', addPageStyles, { once: true });
  globalThis.YomikuiTweetActions.updateNative({ hideViews: false, hideShare: false }, {
    decorateMedia: decoratePageTweet,
    useFrameHash: false,
  });
  installViewer({ getCachedMedia });
})();
