import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { browserEnvironment, evaluate, Events, settle } from './helpers.mjs';

const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
const actionSelector = '[data-yomikui-tweet-action] > a';
const downloadSelector = 'button.yomikui-download-btn';
const xOrigin = 'https://x.com';
const date = '2026-11-14T03:00:00.000Z';

function tweet(id, { attachments = '', analytics = true, quote = '' } = {}) {
  return `<article data-testid="tweet" id="tweet-${id}">
    ${quote}
    <div data-testid="User-Name"><a role="link" href="/author/status/${id}"><time datetime="${date}">Now</time></a></div>
    ${attachments}
    <div role="group">
      <div><button data-testid="reply">Reply</button></div>
      <div><button data-testid="retweet">Repost</button></div>
      <div><button data-testid="like">Like</button></div>
      ${analytics ? `<div><a href="/author/status/${id}/analytics">10 Views</a></div>` : ''}
      <div><button aria-label="Share post">Share</button></div>
    </div>
  </article>`;
}

function setup({ pathname = '/home', topLevel = true, timeline = {} } = {}) {
  const { context, window, clock } = browserEnvironment();
  const { document, Event, MutationObserver } = parseHTML('<html><head></head><body></body></html>');
  document.hidden = false;
  window.location = new URL(pathname, xOrigin);
  window.navigation = new Events();
  if (topLevel) window.parent = window.top = window;
  window.fetch = async () => ({ clone: () => ({ text: async () => JSON.stringify(timeline) }) });
  const messages = [];
  let batchNumber = 0;
  Object.assign(context, {
    document, MutationObserver, location: window.location, XMLHttpRequest: class {},
    chrome: {
      i18n: { getMessage: key => key === 'tweet_action_download' ? 'Save media' : '' },
      runtime: { sendMessage: async message => {
        messages.push(JSON.parse(JSON.stringify(message)));
        return { success: true };
      } },
    },
    crypto: { randomUUID: () => `batch-${++batchNumber}` },
  });
  const nativeFiles = ['tweetActions.js', 'mediaPipFrame.js', 'mediaViewerDownload.js', 'nativeTweetMedia.js'];
  const isolated = manifest.content_scripts.find(entry => entry.js.includes('contentIframe.js'));
  assert.equal(isolated.run_at, 'document_start');
  assert.deepEqual(isolated.js.filter(file => nativeFiles.includes(file)), nativeFiles);
  for (const file of nativeFiles) evaluate(context, file);
  const main = manifest.content_scripts.find(entry => entry.js.includes('mediaInterceptor.js'));
  assert.equal(main.world, 'MAIN');
  assert.equal(main.run_at, 'document_start');
  evaluate(context, 'mediaInterceptor.js');

  function click(element, trusted = false) {
    const event = new Event('click', { bubbles: true, cancelable: true });
    if (trusted) Object.defineProperty(event, 'isTrusted', { value: true });
    element.dispatchEvent(event);
    return event;
  }

  async function flush() {
    await settle();
    await clock.advance(250);
  }

  return { document, window, messages, click, flush };
}

test('the normal X timeline adds list links and photo download, then updates recycled rows on navigation', async () => {
  const { document, window, messages, click, flush } = setup();
  document.body.innerHTML = tweet('101', {
    attachments: `<a href="/author/status/101/photo/1">
      <div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/photo?format=jpg&amp;name=small"></div>
    </a>`,
  }) + tweet('202', {
    analytics: false,
    quote: `<div role="link" data-testid="quoteTweet"><div data-testid="User-Name">
      <a role="link" href="/quoted/status/999"><time>Yesterday</time></a>
    </div></div>`,
  });
  await flush();

  const group = document.querySelector('#tweet-101 [role="group"]');
  const links = () => [...group.querySelectorAll(actionSelector)].map(link => link.getAttribute('href'));
  assert.deepEqual(links(), [`${xOrigin}/author/status/101/quotes`, `${xOrigin}/author/status/101/retweets`]);
  assert.deepEqual([...document.querySelectorAll('#tweet-202 ' + actionSelector)].map(link => link.getAttribute('href')), [
    `${xOrigin}/author/status/202/quotes`, `${xOrigin}/author/status/202/retweets`,
  ]);
  assert.equal(document.querySelector('#tweet-202 ' + downloadSelector), null);
  assert.ok(group.querySelector('[data-testid="retweet"]'));
  assert.ok(group.querySelector('[aria-label="Share post"]'));
  assert.ok(group.querySelector('a[href$="/analytics"]'));
  assert.doesNotMatch(document.getElementById('yomikui-tweet-action-styles').textContent, /display:\s*none/);

  let rowClicks = 0;
  group.addEventListener('click', () => rowClicks++);
  assert.equal(click(group.querySelector(actionSelector)).defaultPrevented, false);
  assert.equal(rowClicks, 0);
  const button = group.querySelector(downloadSelector);
  assert.equal(button.getAttribute('aria-label'), 'Save media');
  click(button);
  assert.equal(messages.length, 0);
  click(button, true);
  await flush();
  assert.deepEqual(messages, [{
    type: 'yomikui-download-media', batchId: 'batch-1',
    media: {
      tweetId: '101', screenName: 'author', tweetCreatedAt: Date.parse(date), videos: [],
      images: [{ url: 'https://pbs.twimg.com/media/photo?format=jpg&name=orig', index: 0 }],
    },
  }]);
  assert.equal(rowClicks, 0);

  window.location.href = `${xOrigin}/author#bio`;
  window.navigation.emit('navigatesuccess');
  for (const link of document.querySelectorAll('#tweet-101 a[href*="/status/101"]:not([aria-label])')) {
    link.setAttribute('href', link.getAttribute('href').replace('/status/101', '/status/303'));
  }
  await flush();
  assert.deepEqual(links(), [`${xOrigin}/author/status/303/quotes`, `${xOrigin}/author/status/303/retweets`]);
  assert.equal(group.querySelectorAll(downloadSelector).length, 1);
  click(group.querySelector(downloadSelector), true);
  await flush();
  assert.equal(messages.length, 2);
  assert.equal(messages[1].batchId, 'batch-2');
  assert.equal(messages[1].media.tweetId, '303');
});

test('a normal X timeline uses the intercepted MP4 and counts for a post with a blob player', async () => {
  const poster = 'https://pbs.twimg.com/ext_tw_video_thumb/101/img/clip.jpg';
  const mp4 = 'https://video.twimg.com/ext_tw_video/101/vid/high.mp4';
  const result = { legacy: {
    id_str: '101', created_at: date, quote_count: 3, retweet_count: 5,
    extended_entities: { media: [{ type: 'video', media_url_https: poster, video_info: { variants: [
      { content_type: 'video/mp4', bitrate: 256000, url: 'https://video.twimg.com/ext_tw_video/101/vid/low.mp4' },
      { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/ext_tw_video/101/vid/playlist.m3u8' },
      { content_type: 'video/mp4', bitrate: 832000, url: mp4 },
    ] } }] },
  } };
  const timeline = { data: { timeline: { instructions: [{ type: 'TimelineAddEntries', entries: [{
    content: { entryType: 'TimelineTimelineItem', itemContent: { itemType: 'TimelineTweet', tweet_results: { result } } },
  }] }] } } };
  const { document, window, messages, click, flush } = setup({ timeline });
  document.body.innerHTML = tweet('101', { attachments: '<div data-testid="videoPlayer"><video></video></div>' });
  Object.assign(document.querySelector('video'), { poster, currentSrc: 'blob:https://x.com/player' });
  await flush();
  await window.fetch('/i/api/graphql/query/HomeLatestTimeline');
  await flush();

  const counts = [...document.querySelectorAll('[data-yomikui-action-count]')].map(counter => counter.textContent);
  assert.deepEqual(counts, ['3', '5']);
  click(document.querySelector(downloadSelector), true);
  await flush();
  assert.deepEqual(messages[0].media.videos, [{ index: 0, url: mp4 }]);
});

test('normal-tab controls stay out of the Deck document and iframe startup', async () => {
  for (const options of [{ pathname: '/yomikui/status/0/' }, { pathname: '/home', topLevel: false }]) {
    const { document, flush } = setup(options);
    document.body.innerHTML = tweet('101', { attachments: '<img src="https://pbs.twimg.com/media/photo.jpg">' });
    await flush();
    assert.equal(document.querySelector(actionSelector), null);
    assert.equal(document.querySelector(downloadSelector), null);
  }
});
