(function() {
  const topLevel = window.self === window.top;
  if (topLevel && /^\/yomikui\/status\/0\/?$/.test(window.location.pathname)) return;
  if (window.__yomikuiMediaInterceptorInstalled) return;
  window.__yomikuiMediaInterceptorInstalled = true;

  const ENDPOINT_RE = /(?:TweetDetail|TweetResultByRestId|UserTweets|UserMedia|HomeTimeline|HomeLatestTimeline|ListLatestTweetsTimeline|SearchTimeline|Bookmarks|Likes|NotificationsTimeline)/;
  const GRAPHQL_PATH_RE = /graphql\/([^/?]+)\/([^/?]+)/;
  const timelineOperations = new Set([
    'TweetDetail', 'TweetResultByRestId', 'UserTweets', 'UserTweetsAndReplies', 'UserMedia',
    'UserHighlightsTweets', 'HomeTimeline', 'HomeLatestTimeline', 'ListLatestTweetsTimeline',
    'SearchTimeline', 'Bookmarks', 'BookmarksFolderTimeline', 'Likes', 'NotificationsTimeline',
    'CommunityTweetsTimeline', 'CommunityMediaTimeline',
  ]);
  const xHost = /^(?:[a-z0-9-]+\.)*(?:x|twitter)\.com$/i;

  function shouldIntercept(value) {
    if (!topLevel) return ENDPOINT_RE.test(value);
    try {
      const url = new URL(value, window.location.href);
      const operation = url.pathname.match(/^\/i\/api\/graphql\/[^/]+\/([^/]+)$/)?.[1];
      return url.protocol === 'https:' && xHost.test(url.hostname) && timelineOperations.has(operation);
    } catch {
      return false;
    }
  }

  const isLiveFeed = () => !topLevel && window.__yomikuiLiveFeedMode;

  const dispatchResponse = (url, body) => {
    const match = !topLevel && url.match(GRAPHQL_PATH_RE);
    if (match) {
      window.dispatchEvent(new CustomEvent('yomikui-query-id-discovered', {
        detail: { queryId: match[1], operationName: match[2] }
      }));
    }
    // Live Feed 側でタイムライン JSON を直接パースするため、巨大なレスポンス本文のコンテンツスクリプトへの重複送信をスキップ
    if (isLiveFeed()) return;
    window.dispatchEvent(new CustomEvent('yomikui-media-response', {
      detail: { url, body }
    }));
  };

  const originalFetch = window.fetch;
  window.fetch = async function(...args) {
    const response = await originalFetch.apply(this, args);
    const url = typeof args[0] === 'string' ? args[0] : args[0]?.url ?? args[0]?.href ?? '';
    if (!shouldIntercept(url)) return response;

    // Live Feed only needs the query ID. Avoid teeing and decoding a body that
    // dispatchResponse would discard after the allocation has already happened.
    if (isLiveFeed()) {
      dispatchResponse(url);
      return response;
    }

    try {
      const clone = response.clone();
      clone.text().then(body => dispatchResponse(url, body)).catch(() => {});
    } catch {}

    return response;
  };

  const originalXHROpen = XMLHttpRequest.prototype.open;
  const originalXHRSend = XMLHttpRequest.prototype.send;
  const requestUrls = new WeakMap();
  const observedRequests = new WeakSet();
  
  XMLHttpRequest.prototype.open = function(method, url, ...rest) {
    requestUrls.set(this, String(url));
    return originalXHROpen.apply(this, [method, url, ...rest]);
  };

  XMLHttpRequest.prototype.send = function(...args) {
    const url = requestUrls.get(this) ?? '';
    
    if (shouldIntercept(url) && !observedRequests.has(this)) {
      observedRequests.add(this);
      this.addEventListener('load', function() {
        // XHR instances can be reopened. Read the current URL and install just
        // one listener for their lifetime instead of retaining each old URL.
        const currentUrl = requestUrls.get(this) ?? '';
        if (!shouldIntercept(currentUrl)) return;
        try {
          if (isLiveFeed()) {
            dispatchResponse(currentUrl);
          } else if (this.responseType === '' || this.responseType === 'text') {
            dispatchResponse(currentUrl, this.responseText);
          } else if (this.responseType === 'json') {
            dispatchResponse(currentUrl, JSON.stringify(this.response));
          }
        } catch {}
      });
    }
    
    return originalXHRSend.apply(this, args);
  };
})();
