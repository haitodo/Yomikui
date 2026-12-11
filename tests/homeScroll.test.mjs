import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import { Clock, Events, settle } from './helpers.mjs';

const source = readFileSync(new URL('../homeScroll.js', import.meta.url), 'utf8');
const post = (id, y) => `<article data-testid="tweet" data-y="${y}"><a href="/author/status/${id}"><time>Now</time></a></article>`;

function setup(mode) {
  const clock = new Clock();
  const { document, window: dom } = parseHTML(`<html><body><main data-testid="primaryColumn">
    <div id="header" style="display:none"><div role="tab" aria-selected="true">おすすめ</div></div>
    <button id="new">35件のポストを表示</button><div id="posts">${post('101', 100)}${post('102', 300)}</div>
  </main></body></html>`);
  const window = new Events();
  window.location = { pathname: '/home' };
  window.innerHeight = 600;
  const scroller = { scrollTop: 100 };
  dom.HTMLElement.prototype.getBoundingClientRect = function () {
    const top = Number(this.getAttribute('data-y') ?? 0) - scroller.scrollTop;
    return { top, bottom: top + 150, height: 150 };
  };
  const settings = { columnType: 'home', homeRefreshPosition: mode };
  const context = vm.createContext({ ...clock.globals(), window, document, MutationObserver: dom.MutationObserver });
  vm.runInContext(source, context);
  const api = context.YomikuiHomeScroll;
  const tracker = new api.Tracker({ getSettings: () => settings, getScroller: () => scroller });
  return { api, tracker, settings, scroller, document, window, clock, context };
}

async function prepend(env) {
  env.document.querySelector('[data-y="100"]').setAttribute('data-y', '600');
  env.document.querySelector('[data-y="300"]').setAttribute('data-y', '800');
  env.document.getElementById('posts').insertAdjacentHTML('afterbegin', post('202', 100));
  await settle();
  await env.clock.advance(0);
}

function readingSetup() {
  const env = setup();
  env.document.hidden = false;
  Object.assign(env.scroller, {
    clientHeight: 600, scrollHeight: 2000,
    getBoundingClientRect: () => ({ top: 0, bottom: 600 }),
    scrollTo({ top }) { this.scrollTop = top; },
  });
  env.toTop = beforeMove => env.api.navigate({
    getSettings: () => env.settings, getScroller: () => env.scroller, mode: 'top', beforeMove,
  });
  env.wheel = (deltaY, deltaMode = 0, beforeMove) => env.api.navigate({
    getSettings: () => env.settings, getScroller: () => env.scroller, mode: 'wheel', deltaY, deltaMode, beforeMove,
  });
  return env;
}

test('Explore classifies its current route and scrolls news or trend cards without requiring tweets', () => {
  const env = readingSetup();
  env.window.location.pathname = '/explore/tabs/news';
  env.document.getElementById('posts').innerHTML = '<div data-testid="cellInnerDiv" data-y="100"><a href="/i/trending/1">News</a></div><div data-testid="cellInnerDiv" data-y="300"><a href="/search?q=topic">Trend</a></div>';
  assert.equal(env.api.readingKind(() => env.settings), 'explore');
  assert.equal(env.api.isRefreshableKind('explore'), true);
  assert.equal(env.wheel(80).status, 'moved');
  assert.equal(env.scroller.scrollTop, 180);
  assert.equal(env.toTop().status, 'moved');
  assert.equal(env.scroller.scrollTop, 0);
  for (const path of ['/explore', '/explore/tabs/trending', '/explore/tabs/for-you', '/explore/tabs/for_you']) {
    env.window.location.pathname = path;
    assert.equal(env.api.readingKind(() => env.settings), 'explore');
  }
  env.window.location.pathname = '/explore/other/page';
  assert.equal(env.api.readingKind(() => env.settings), 'other');
});

test('wheel input keeps fractional pixel amounts, applies immediately, and clamps at the ends', () => {
  const env = readingSetup();
  const moves = [];
  env.scroller.scrollTo = options => { moves.push({ ...options }); env.scroller.scrollTop = options.top; };
  assert.equal(env.wheel(.25).status, 'moved');
  assert.equal(env.scroller.scrollTop, 100.25);
  env.wheel(120);
  assert.equal(env.scroller.scrollTop, 220.25);
  env.wheel(-45.5);
  assert.equal(env.scroller.scrollTop, 174.75);
  env.wheel(10000);
  assert.equal(env.scroller.scrollTop, 1400);
  assert.equal(env.wheel(20).status, 'edge');
  env.wheel(-10000);
  assert.equal(env.scroller.scrollTop, 0);
  assert.ok(moves.every(move => move.behavior === 'instant'));
});

test('wheel line and page units use the target column line height and visible viewport', () => {
  const env = readingSetup();
  env.window.getComputedStyle = () => ({ lineHeight: '20px' });
  env.wheel(3, 1);
  assert.equal(env.scroller.scrollTop, 160);
  env.scroller.getBoundingClientRect = () => ({ top: 50, bottom: 650 });
  env.wheel(1, 2);
  assert.equal(env.scroller.scrollTop, 710, 'one page is the 550px visible area');
  env.window.getComputedStyle = () => ({ lineHeight: 'normal' });
  env.wheel(-2, 1);
  assert.equal(env.scroller.scrollTop, 678);
  for (const deltaY of [0, NaN, Infinity, '20']) assert.equal(env.wheel(deltaY).status, 'skipped');
  assert.equal(env.wheel(20, 3).status, 'skipped');
  assert.equal(env.scroller.scrollTop, 678);
});

test('native wheel scrolling needs no post or viewport bounds, extent reads, or position readback for pixels', () => {
  const env = readingSetup();
  const moves = [];
  env.scroller.scrollBy = options => {
    moves.push({ ...options });
    env.scroller.scrollTop = Math.max(0, Math.min(1400, env.scroller.scrollTop + options.top));
  };
  const unexpectedLayout = () => assert.fail('pixel input must let the browser handle scroll bounds');
  env.scroller.getBoundingClientRect = unexpectedLayout;
  for (const name of ['scrollHeight', 'clientHeight']) Object.defineProperty(env.scroller, name, { get: unexpectedLayout });
  for (const article of env.document.querySelectorAll('article')) article.getBoundingClientRect = unexpectedLayout;
  env.window.getComputedStyle = unexpectedLayout;
  env.scroller.scrollTo = unexpectedLayout;
  let cancelled = 0;
  for (const delta of [.25, 120, -45.5, 10000, 20, -10000]) env.wheel(delta, 0, () => cancelled++);
  assert.equal(env.scroller.scrollTop, 0, 'the native scroller clamps to both ends');
  assert.deepEqual(moves.map(move => move.top), [.25, 120, -45.5, 10000, 20, -10000]);
  assert.ok(moves.every(move => move.behavior === 'instant'));
  assert.equal(cancelled, 6, 'direct input cancels refresh correction even at an edge');
});

test('relative wheel scrolling converts line and page units and supports the root viewport', () => {
  const env = readingSetup();
  const moves = [];
  env.scroller.scrollBy = options => moves.push({ ...options });
  env.window.getComputedStyle = () => ({ lineHeight: '20px' });
  env.wheel(3, 1);
  env.scroller.getBoundingClientRect = () => ({ top: 50, bottom: 650 });
  env.wheel(-.5, 2);
  env.window.getComputedStyle = () => ({ lineHeight: 'normal' });
  env.wheel(-2, 1);
  assert.deepEqual(moves.map(move => move.top), [60, -275, -32]);
  env.scroller.getBoundingClientRect = () => ({ top: 700, bottom: 900 });
  assert.equal(env.wheel(1, 2).status, 'skipped', 'a page needs a positive visible height');
  env.window.scrollBy = options => moves.push({ ...options });
  env.api.navigate({ getSettings: () => env.settings, getScroller: () => null, mode: 'wheel', deltaY: .5, deltaMode: 2 });
  assert.equal(moves.at(-1).top, 300);
});

test('wheel scroller resolution follows the nearest scrollable ancestor regardless of its current offset', () => {
  const env = readingSetup();
  const root = env.document.documentElement;
  env.document.scrollingElement = root;
  const post = env.document.querySelector('article');
  const inner = env.document.getElementById('posts');
  const outer = env.document.querySelector('[data-testid="primaryColumn"]');
  const overflow = new Map([[inner, 'auto'], [outer, 'scroll']]);
  env.window.getComputedStyle = element => ({ overflowY: overflow.get(element) ?? 'visible' });
  for (const element of [inner, outer]) {
    Object.defineProperties(element, { clientHeight: { value: 500 }, scrollHeight: { value: 2000 } });
  }
  inner.scrollTop = 0;
  outer.scrollTop = 650;
  assert.equal(env.api.findWheelScroller(post), inner);
  overflow.set(inner, 'hidden');
  assert.equal(env.api.findWheelScroller(post), outer);
  overflow.set(outer, 'visible');
  assert.equal(env.api.findWheelScroller(post), root);
});

test('wheel input distinguishes a body scroll container from overflow propagated to the viewport', async () => {
  const env = readingSetup();
  const { body, documentElement: root } = env.document;
  env.document.scrollingElement = root;
  Object.defineProperties(body, { clientHeight: { value: 500 }, scrollHeight: { value: 2000 } });
  let rootOverflow = 'visible';
  env.window.getComputedStyle = element => {
    const overflow = element === body ? 'auto' : element === root ? rootOverflow : 'visible';
    return { overflowX: overflow, overflowY: overflow };
  };
  const moves = [];
  body.scrollBy = ({ top, behavior }) => moves.push(['body', top, behavior]);
  env.window.scrollBy = ({ top, behavior }) => moves.push(['viewport', top, behavior]);
  const wheel = () => env.api.navigate({
    getSettings: () => env.settings, getScroller: () => body, getWheelScroller: env.api.findWheelScroller, mode: 'wheel', deltaY: 4,
  });
  assert.equal(wheel().status, 'moved');
  assert.deepEqual(moves, [['viewport', 4, 'instant']]);

  rootOverflow = 'hidden';
  await env.clock.advance(150);
  assert.equal(wheel().status, 'moved');
  assert.deepEqual(moves, [['viewport', 4, 'instant'], ['body', 4, 'instant']]);
});

test('wheel bursts reuse the measured scroller while route, replacement, and draft checks stay live', async () => {
  const env = readingSetup();
  const moves = [];
  let lookups = 0, active = { isConnected: true, scrollBy: ({ top }) => moves.push(top) };
  const getScroller = () => { lookups++; return active; };
  const wheel = () => env.api.navigate({ getSettings: () => env.settings, getScroller, mode: 'wheel', deltaY: 4 });
  wheel(); wheel();
  assert.equal(lookups, 1);
  const draft = env.document.createElement('textarea');
  draft.dataset.testid = 'tweetTextarea_0';
  draft.value = '編集中';
  env.document.body.appendChild(draft);
  assert.equal(wheel().reason, 'draft');
  draft.remove();
  active.isConnected = false;
  active = { isConnected: true, scrollBy: ({ top }) => moves.push(top) };
  wheel();
  assert.equal(lookups, 2);
  env.window.location.search = '?q=other';
  wheel();
  assert.equal(lookups, 3);
  for (let index = 0; index < 3; index++) {
    await env.clock.advance(90);
    wheel();
  }
  assert.equal(lookups, 3, 'continuous input reuses the scroller beyond the original cache window');
  await env.clock.advance(150);
  wheel();
  assert.equal(lookups, 4, 'the first input after a pause resolves the scroller again');
  assert.deepEqual(moves, [4, 4, 4, 4, 4, 4, 4, 4]);
});

test('a sustained wheel gesture eventually rechecks a scroller that stays connected', async () => {
  const env = readingSetup();
  const first = { isConnected: true, top: 0, scrollBy({ top }) { this.top += top; } };
  const next = { ...first };
  let candidate = first;
  const getScroller = () => candidate;
  const wheel = () => env.api.navigate({ getSettings: () => env.settings, getScroller, mode: 'wheel', deltaY: 4 });
  wheel();
  candidate = next;
  for (let elapsed = 0; elapsed < 270; elapsed += 90) {
    await env.clock.advance(90);
    wheel();
  }
  assert.equal(first.top, 16);
  assert.equal(next.top, 0);
  for (let elapsed = 270; elapsed < 1350; elapsed += 90) {
    await env.clock.advance(90);
    wheel();
  }
  assert.ok(next.top > 0, 'a connected container does not stay cached indefinitely');
  assert.equal(first.top + next.top, 64);
});

test('returning to the top after reading jumps directly without clicking X controls', () => {
  const env = readingSetup();
  env.wheel(120);
  env.wheel(120);
  assert.ok(env.scroller.scrollTop > 300);
  const moves = [];
  env.scroller.scrollTo = options => { moves.push({ ...options }); env.scroller.scrollTop = options.top; };
  let clicks = 0, cancelled = 0;
  env.document.addEventListener('click', () => clicks++);
  const toTop = () => env.toTop(() => cancelled++);
  assert.equal(toTop().status, 'moved');
  assert.equal(env.scroller.scrollTop, 0);
  assert.deepEqual(moves, [{ top: 0, behavior: 'instant' }]);
  assert.equal(toTop().status, 'edge');
  assert.deepEqual(moves.at(-1), { top: 0, behavior: 'instant' });
  assert.equal(cancelled, 2, 'remaining refresh correction is cancelled even at the top');
  assert.equal(clicks, 0);
});

test('reading remains available on Following and does not click any X controls', () => {
  const env = readingSetup();
  env.settings.columnType = 'following';
  env.document.querySelector('[role="tab"]').textContent = 'フォロー中';
  let clicks = 0;
  env.document.addEventListener('click', () => clicks++);
  let cancelled = 0;
  assert.equal(env.toTop(() => cancelled++).status, 'moved');
  assert.equal(cancelled, 1);
  assert.equal(clicks, 0);
});

test('reading skips unavailable, modal, composing and non-native pages without moving', () => {
  const variants = [
    env => { env.document.hidden = true; },
    env => { env.document.body.innerHTML += '<div role="dialog"></div>'; },
    env => { env.document.body.innerHTML += '<div data-testid="tweetTextarea_0" contenteditable="true">draft</div>'; },
    env => { env.document.body.innerHTML += '<div data-testid="attachments"><img></div>'; },
    env => { env.settings.isLiveFeedColumn = true; },
    env => { env.settings.isTimelineColumn = true; },
    env => { env.window.location.pathname = '/someone/status/123'; },
    env => { env.document.querySelector('[data-testid="primaryColumn"]').innerHTML = ''; },
  ];
  for (const mode of ['top', 'wheel']) for (const change of variants) {
    const env = readingSetup();
    env.scroller.scrollBy = () => assert.fail('a guarded wheel command must not reach the browser scroller');
    change(env);
    assert.equal((mode === 'wheel' ? env.wheel(120) : env.toTop()).status, 'skipped');
    assert.equal(env.scroller.scrollTop, 100);
  }
});

test('standard mode returns to the newest post without measuring existing posts', async () => {
  const env = setup();
  const unexpectedLayout = () => { throw new Error('standard mode does not need post bounds'); };
  for (const article of env.document.querySelectorAll('article')) article.getBoundingClientRect = unexpectedLayout;
  env.tracker.request(env.tracker.begin());
  await prepend(env);
  assert.equal(env.scroller.scrollTop, 0);
  env.scroller.scrollTop = 500;
  env.window.emit('scroll');
  await env.clock.advance(0);
  assert.equal(env.scroller.scrollTop, 0);
  await env.clock.advance(1300);
  assert.equal(env.clock.timers.size, 0);
  assert.equal(env.tracker.job, null);
});

test('preserve mode follows the same visible post across prep scrolling and new content heights', async () => {
  const env = setup('preserve');
  const job = env.tracker.begin();
  env.scroller.scrollTop = 0; // The native refresh prepares its hidden tab at the top.
  env.tracker.request(job);
  await prepend(env);
  assert.equal(env.scroller.scrollTop, 600);
  assert.equal(env.document.querySelector('[data-y="600"]').getBoundingClientRect().top, 0);
  env.document.querySelector('[data-y="600"]').setAttribute('data-y', '700');
  env.document.getElementById('posts').appendChild(env.document.createElement('div'));
  await settle();
  await env.clock.advance(0);
  assert.equal(env.scroller.scrollTop, 700);
  await env.clock.advance(1300);
  assert.equal(env.clock.timers.size, 0);
});

test('scroll preservation also follows recommendations opened inside a search column', async () => {
  const env = setup('preserve');
  env.settings.columnType = 'search';
  const job = env.tracker.begin();
  env.scroller.scrollTop = 0;
  env.tracker.request(job);
  await prepend(env);
  assert.equal(env.scroller.scrollTop, 600);
  await env.clock.advance(1300);
  assert.equal(env.clock.timers.size, 0);
});

test('a removed anchor falls back to the previous scroll position', async () => {
  const env = setup('preserve');
  const job = env.tracker.begin();
  env.scroller.scrollTop = 0;
  env.tracker.request(job);
  env.document.getElementById('posts').innerHTML = post('202', 100);
  await settle();
  await env.clock.advance(0);
  assert.equal(env.scroller.scrollTop, 100);
  env.tracker.cancel();
  assert.equal(env.clock.timers.size, 0);
});

for (const input of ['wheel', 'touchmove', 'pointerdown', 'keydown']) {
  test(`user ${input} cancels pending position adjustments`, async () => {
    const env = setup();
    env.tracker.request(env.tracker.begin());
    env.window.emit(input, { key: 'PageDown' });
    await prepend(env);
    assert.equal(env.scroller.scrollTop, 100);
    assert.equal(env.clock.timers.size, 0);
    assert.equal(env.tracker.job, null);
  });
}

test('cancellation, setting changes and switching to Following release all tracking', async () => {
  for (const cause of ['abort', 'mode', 'following']) {
    const env = setup();
    const abort = new AbortController();
    env.tracker.request(env.tracker.begin(abort.signal));
    if (cause === 'abort') abort.abort();
    if (cause === 'mode') env.settings.homeRefreshPosition = 'preserve';
    if (cause === 'following') env.document.querySelector('[role="tab"]').textContent = 'フォロー中';
    await prepend(env);
    assert.equal(env.scroller.scrollTop, 100);
    assert.equal(env.clock.timers.size, 0);
    assert.equal(env.tracker.job, null);
  }
});

test('an unchanged refresh restores preserve mode and expires without idle polling', async () => {
  const env = setup('preserve');
  const job = env.tracker.begin();
  env.scroller.scrollTop = 0;
  env.tracker.request(job);
  await env.clock.advance(6100);
  assert.equal(env.scroller.scrollTop, 100);
  assert.equal(env.clock.timers.size, 0);
  assert.equal(env.tracker.job, null);
});

test('hidden native tab layout is restored even if its click throws', () => {
  const env = setup();
  const header = env.document.getElementById('header');
  const before = header.getAttribute('style');
  env.window.getComputedStyle = element => ({ display: element.style.display || 'flex' });
  const tab = env.document.querySelector('[role="tab"]');
  tab.click = () => {
    assert.equal(header.style.display, 'flex');
    assert.equal(header.style.visibility, 'hidden');
    throw new Error('Native click failed');
  };
  assert.throws(() => env.api.clickWithHeaderLayout(tab), /Native click failed/);
  assert.equal(header.getAttribute('style'), before);
});

test('native banner detection accepts descriptive accessibility labels and skips hidden pills', () => {
  const env = setup();
  const banner = env.document.getElementById('new');
  banner.setAttribute('aria-label', '新しいポストがあります。ピリオドキーを押してください。');
  assert.equal(env.api.isNewPostsButton(banner), true);
  banner.checkVisibility = () => false;
  assert.equal(env.api.isNewPostsButton(banner), false);
});

test('the column control defaults to standard, saves preserve mode, and excludes other feeds', () => {
  const env = setup();
  const changes = [];
  const element = (type, props) => ({ type, props });
  const props = { column: { id: 'home', type: 'home' }, onChange: value => changes.push(value), jsx: { jsx: element, jsxs: element }, t: key => key };
  const tree = env.api.SettingsControl(props);
  const select = tree.props.children.find(node => node.type === 'select');
  assert.equal(select.props.value, 'top');
  select.props.onChange({ currentTarget: { value: 'preserve' } });
  assert.equal(changes[0].homeRefreshPosition, 'preserve');
  assert.equal(env.api.SettingsControl({ ...props, column: { ...props.column, liveFeed: true } }), null);
  assert.equal(env.api.SettingsControl({ ...props, column: { ...props.column, type: 'search' } }), null);
  assert.equal(env.api.getMode({ homeRefreshPosition: 'invalid' }), 'top');
});

test('likes columns are recognized as readable columns for wheel and reading context', () => {
  const env = setup();
  assert.equal(env.api.isReadableColumn({ type: 'likes', liveFeed: false }), true);
  assert.equal(env.api.isReadableColumn({ type: 'likes', liveFeed: true }), false);
  assert.equal(env.api.isReadableColumn({ type: 'bookmarks', liveFeed: false }), true);
});
