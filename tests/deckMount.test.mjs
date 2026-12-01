import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import { Clock, Events } from './helpers.mjs';

test('Dve sets initial isIntersecting to false and mounts only when visible or keepMounted', () => {
  const deck = readFileSync('contentDeck.js', 'utf8');
  assert.match(deck, /\[Le,Ue\]=\(0,nt\.useState\)\(!1\),\[gt,\$\]=\(0,nt\.useState\)\(!1\)/);
  assert.match(deck, /Ge=Le\|\|a/);
});

test('mounted column viewports let Chromium skip distant iframe rendering', () => {
  const deck = readFileSync('contentDeck.js', 'utf8');
  assert.match(deck, /className:"rd-column-viewport relative min-h-0 flex-1",children:\[rf&&[^\n]+?"iframe",\{ref:Pt/);
  assert.match(deck, /#yomikui-root \.rd-column-viewport\s*\{\s*content-visibility:\s*auto;/);
});

test('Dve autoReload timer stops when offscreen or document is hidden', () => {
  const deck = readFileSync('contentDeck.js', 'utf8');
  assert.match(deck, /if\(!e\.autoReload\|\|e\.liveFeed\|\|!Le\)return;/);
  assert.match(deck, /document\.addEventListener\("visibilitychange",sn\)/);
  // Reload execution effect also guards against offscreen (!Le) and pauses when hidden
  assert.match(deck, /document\.addEventListener\("visibilitychange",_vc\)/);
});

test('gY stubbed notification poller is silenced in contentDeck.js', () => {
  const deck = readFileSync('contentDeck.js', 'utf8');
  assert.match(deck, /function gY\(e\)\{\}/);
});

test('hY keepMounted (ep) only retains columns that were actually seen, ignoring never-seen offscreen columns', () => {
  const deck = readFileSync('contentDeck.js', 'utf8');
  const start = deck.indexOf('hY=()=>');
  const end = deck.indexOf(';var Wee=', start);
  assert.ok(start > 0 && end > start);

  // Extract af and ep from hY
  const afStart = deck.indexOf('af=(0,Ke.useCallback)', start);
  const OiStart = deck.indexOf('Oi=(0,Ke.useCallback)', afStart);
  assert.ok(afStart > start && OiStart > afStart);

  let snippet = deck.slice(afStart, OiStart).trim();
  if (snippet.endsWith(',')) snippet = snippet.slice(0, -1);

  // Run in a VM with simulated React hooks
  const context = {
    Ke: {
      useCallback: fn => fn,
      useMemo: fn => fn,
    },
    t: [
      { id: 'col1', type: 'home' },
      { id: 'col2', type: 'notifications' },
      { id: 'col3', type: 'search' },
      { id: 'col4', type: 'list' },
    ],
    T0e: 2,
    Pe: { current: {} },
    V: { current: {} },
    na: {},
    N: {},
    yn: val => { context.na = val; },
    G: val => { context.N = val; },
  };

  vm.runInNewContext('var ' + snippet + ';', context);
  const { af, ep: getEp } = context;

  // Initial state: 4 columns, none have been reported yet
  assert.deepEqual(Array.from(getEp()), []);

  // Scenario 1: col3 and col4 report initial false (offscreen at startup)
  af('col3', false);
  af('col4', false);
  // Pe.current should record false
  assert.equal(context.Pe.current['col3'], false);
  assert.equal(context.Pe.current['col4'], false);
  // But V.current (lastSeenAt) must NOT be recorded for never-seen columns!
  assert.equal(context.V.current['col3'], undefined);
  assert.equal(context.V.current['col4'], undefined);
  // keepMounted set must be empty (neither col3 nor col4 is kept mounted)
  assert.deepEqual(Array.from(getEp()), []);

  // Scenario 2: col1 reports true (onscreen at startup)
  af('col1', true);
  assert.equal(context.Pe.current['col1'], true);
  assert.ok(context.V.current['col1'] > 0);
  // col1 is currently visible (na.col1 === true), so ep does not include it
  assert.deepEqual(Array.from(getEp()), []);

  // Scenario 3: col1 scrolls offscreen (now reports false)
  const timeSeen1 = context.V.current['col1'];
  af('col1', false);
  assert.equal(context.Pe.current['col1'], false);
  // Now col1 was previously visible and is now offscreen -> it should be in keepMounted!
  assert.ok(context.V.current['col1'] >= timeSeen1);
  assert.deepEqual(Array.from(getEp()), ['col1']);

  // Scenario 4: col2 becomes visible, then goes offscreen
  af('col2', true);
  af('col2', false);
  // Both col1 and col2 were seen and are now offscreen -> both kept mounted
  const epResult = Array.from(getEp());
  assert.ok(epResult.includes('col1'));
  assert.ok(epResult.includes('col2'));
  assert.equal(epResult.length, 2);
  // col3 and col4 are still never-seen and must NOT be kept mounted!
  assert.equal(epResult.includes('col3'), false);
  assert.equal(epResult.includes('col4'), false);
});

test('contentIframe Wb avoids duplicate script tag injection', () => {
  const iframe = readFileSync('contentIframe.js', 'utf8');
  assert.doesNotMatch(iframe, /chrome\.runtime\.getURL\("mediaInterceptor\.js"\)/);
});

test('rememberLastPage ZH uses event-driven navigation and eliminates periodic 800ms setInterval', () => {
  const iframe = readFileSync('contentIframe.js', 'utf8');
  assert.ok(iframe.includes('_zHNav'));
  assert.ok(iframe.includes('"currententrychange"'));
  assert.ok(iframe.includes('"popstate"'));
  assert.ok(iframe.includes('"hashchange"'));
  assert.doesNotMatch(iframe, /_h=setInterval\(\(\)=>\{!i1\|\|!kh\|\|qH\(kh\)\},eJ\)/);
});

test('manifest.json restricts contentDeck content script matches to yomikui routes', () => {
  const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
  const deckScript = manifest.content_scripts.find(s => s.js?.includes('contentDeck.js'));
  assert.ok(deckScript);
  assert.deepEqual(deckScript.matches, [
    'https://twitter.com/yomikui*',
    'https://*.twitter.com/yomikui*',
    'https://x.com/yomikui*',
    'https://*.x.com/yomikui*'
  ]);
});

const deckBootstrap = readFileSync(new URL('../deckBootstrap.js', import.meta.url), 'utf8');
const deckPagePolicy = 'meta[http-equiv="Content-Security-Policy"]';

function startDeckBootstrap(document, pathname, isFrame = false) {
  const window = { location: { pathname } };
  window.top = isFrame ? {} : window;
  vm.runInNewContext(deckBootstrap, { document, window, MutationObserver: document.defaultView.MutationObserver });
}

test('the early dashboard script adds the document policy before X scripts in the head', () => {
  const { document } = parseHTML('<html><head><script src="/native.js"></script></head><body></body></html>');
  for (const [path, isFrame] of [['/home', false], ['/yomikui/status/01', false], ['/yomikui/status/0/photo/1', false], ['/yomikui/status/0', true]]) {
    startDeckBootstrap(document, path, isFrame);
    assert.equal(document.querySelector(deckPagePolicy), null);
  }
  startDeckBootstrap(document, '/yomikui/status/0/');
  assert.equal(document.head.firstElementChild, document.querySelector(deckPagePolicy));
  assert.equal(document.head.firstElementChild.content, "script-src 'none'");
});

test('the manifest runs the dashboard policy in the isolated world at document start', () => {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  const entry = manifest.content_scripts.find(script => script.js?.includes('deckBootstrap.js'));
  assert.equal(entry.run_at, 'document_start');
  assert.equal(entry.world ?? 'ISOLATED', 'ISOLATED');
  assert.equal(entry.all_frames ?? false, false);
  for (const host of ['x.com', '*.x.com', 'twitter.com', '*.twitter.com']) {
    assert.ok(entry.matches.includes(`https://${host}/yomikui/status/0*`));
  }
});

test('only the reserved history list in a deck column suppresses native startup', () => {
  const deck = { location: { pathname: '/yomikui/status/0' } };
  const historyUrl = 'https://x.com/search?q=yomikui-timeline&yomikui=abc#yomikui-cidabc-hb0-tl1-cttimeline';
  const other = { location: { pathname: '/home' } };
  for (const [href, parent, top, expected] of [
    [historyUrl, deck, deck, true],
    [historyUrl.replace('/search?', '/search/?'), deck, deck, true],
    [historyUrl.replace('timeline&', 'timeline-more&'), deck, deck, false],
    [historyUrl.replace('tl1-', 'tl0-'), deck, deck, false],
    [historyUrl.replace('/search?', '/reader/status/123?'), deck, deck, false],
    [historyUrl.split('#')[0], deck, deck, false],
    [historyUrl, other, other, false],
    [historyUrl, other, deck, false],
    [historyUrl, null, null, false],
  ]) {
    const { document } = parseHTML('<html><head></head><body></body></html>');
    const window = { location: new URL(href), parent, top };
    window.top ??= window;
    vm.runInNewContext(deckBootstrap, { document, window, URLSearchParams });
    assert.equal(!!document.querySelector(deckPagePolicy), expected, href);
  }
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url)));
  const bootstrap = manifest.content_scripts.find(entry => entry.all_frames && entry.js.includes('deckBootstrap.js'));
  assert.equal(bootstrap.run_at, 'document_start');
  assert.deepEqual(bootstrap.matches, ['https://*.twitter.com/search*', 'https://*.x.com/search*']);
  assert.ok(manifest.content_scripts.indexOf(bootstrap) < manifest.content_scripts.findIndex(entry => entry.js.includes('contentIframe.js')));

  const bundle = readFileSync('contentIframe.js', 'utf8');
  const route = bundle.slice(bundle.indexOf('function tJ()'), bundle.indexOf('function nJ()'));
  for (const [href, expected] of [
    [historyUrl, true], [historyUrl.split('#')[0], true],
    [historyUrl.replace('timeline&', 'timeline-other&'), false],
    [historyUrl.replace('/search?', '/reader/status/123?'), false],
  ]) {
    assert.equal(vm.runInNewContext(route + 'tJ()', { window: { location: new URL(href) }, URLSearchParams }), expected);
  }
});

test('screenshot buttons and verified covers wait offscreen and decorate only intersecting posts', async () => {
  const code = readFileSync(new URL('../contentIframe.js', import.meta.url), 'utf8');
  const clock = new Clock();
  const { document } = parseHTML('<html><body></body></html>');
  const articles = Array.from({ length: 80 }, (_, id) => {
    const tweet = document.createElement('article');
    tweet.dataset.testid = 'tweet';
    tweet.innerHTML = `<span class="handle">@reader${id}</span><div><div><div><button></button></div></div></div>`;
    tweet.getBoundingClientRect = () => assert.fail('post layout read');
    document.body.appendChild(tweet);
    return tweet;
  });
  const observers = [];
  class IntersectionObserver {
    targets = new Set();
    constructor(callback, options) { this.callback = callback; this.options = options; observers.push(this); }
    observe(tweet) { this.targets.add(tweet); }
    unobserve(tweet) { this.targets.delete(tweet); }
    disconnect() { this.targets.clear(); }
    emit(tweets, isIntersecting) {
      this.callback(tweets.filter(tweet => this.targets.has(tweet)).map(target => ({ target, isIntersecting })), this);
    }
  }
  const covers = [];
  const context = vm.createContext({
    ...clock.globals(), window: {}, document, IntersectionObserver, performance: { now: () => clock.now },
    le: 'article[data-testid="tweet"]', C8: 120, Xe: () => true, hf: 'data-cover',
    je: { coverBlueVerified: true, tweetScreenshot: true, coverBlueVerifiedShowLabel: 'Show' },
    NT() {}, BU() {}, OU: () => true, UU: (tweet, verified, label) => covers.push([tweet, verified, label]),
    Z1: '.handle', q1: 'button', gr: 'screenshot', ws: 'icon', mO() {}, UJ() {},
  });
  const functions = (start, end) => code.slice(code.indexOf(start), code.indexOf(end, code.indexOf(start)));
  vm.runInContext(functions('function createTweetDecorationQueue(', 'function jT()') +
    functions('const screenshotButtons =', 'function vO()'), context);
  context.tu(context.je, null, { force: true });
  context.$h(context.je, null, { force: true });
  assert.equal(observers.length, 2);
  for (const observer of observers) {
    assert.equal(observer.targets.size, 80);
    assert.equal(observer.options.rootMargin, '120px');
    observer.emit(articles, false);
  }
  await clock.advance(30000);
  assert.equal(clock.timers.size, 0);
  assert.deepEqual(covers, []);
  assert.equal(document.querySelector('.screenshot'), null);
  for (const observer of observers) {
    observer.emit(articles.slice(1, 4), true);
    observer.emit([articles[2]], false);
  }
  articles[3].remove();
  await clock.advance(0);
  assert.deepEqual(covers, [[articles[1], true, 'Show']]);
  assert.equal(articles[1].querySelector('.screenshot').dataset.yomikuiScreenName, 'reader1');
  assert.equal(document.querySelectorAll('.screenshot').length, 1);
  assert.equal(observers[0].targets.has(articles[2]), true);
  // A recycled article is rechecked even if it already has our generation marker.
  articles[1].querySelector('.handle').textContent = '@next';
  context.$h(context.je, { mutationAddedRoots: [articles[1]] });
  observers[1].emit([articles[1]], true);
  await clock.advance(0);
  assert.equal(articles[1].querySelector('.screenshot').dataset.yomikuiScreenName, 'next');
  for (const observer of observers) observer.emit([articles[2]], true);
  vm.runInContext('verifiedCovers.pause(); screenshotButtons.pause()', context);
  for (const observer of observers) assert.equal(observer.targets.size, 0);
  await clock.advance(1000);
  assert.equal(covers.length, 1);
});

test('the tweet mutation observer suspends in a retained hidden column and restarts only for enabled features', () => {
  const code = readFileSync('contentIframe.js', 'utf8');
  const document = new Events(), window = new Events();
  document.body = {};
  document.readyState = 'complete';
  let columnVisible = true;
  const observers = [];
  const context = vm.createContext({
    document, window, Xe: () => columnVisible, pv: null, GT: false, zr: null, Sl: null,
    hv() {}, aB() {}, WT() {}, Ns() {},
    MutationObserver: class {
      constructor() { observers.push(this); }
      observe() { this.connected = true; }
      disconnect() { this.connected = false; }
    },
  });
  vm.runInContext(code.slice(code.indexOf('function dB()'), code.indexOf('function YT(e,t)')), context);
  context.nS({});
  assert.equal(observers[0].connected, true);
  columnVisible = false;
  window.emit('yomikui-frame-column-visibility');
  assert.equal(observers[0].connected, false);
  document.emit('visibilitychange');
  assert.equal(observers.length, 1);
  columnVisible = true;
  window.emit('yomikui-frame-column-visibility');
  assert.equal(observers[1].connected, true);
  document.hidden = true;
  document.emit('visibilitychange');
  assert.equal(observers[1].connected, false);
  context.mB();
  document.hidden = false;
  document.emit('visibilitychange');
  assert.equal(observers.length, 2);
});

test('tweetActions restricts characterData observation to retweet targets and prunes irrelevant response subtrees', () => {
  const code = readFileSync('tweetActions.js', 'utf8');
  assert.ok(code.includes('[data-testid="retweet"], [data-testid="unretweet"]'));
  assert.ok(code.includes("IGNORED_RESPONSE_KEYS = new Set(['user_results', 'feedbackInfo'"));
});

test('homeScroll ReadingContext skips irrelevant characterData mutations outside tablist', () => {
  const code = readFileSync('homeScroll.js', 'utf8');
  assert.match(code, /if \(record\.type === 'characterData'\) \{/);
  assert.match(code, /return !!target\?\.closest\('\[role="tab"\], \[role="tablist"\]'\);/);
});

test('frameMaintenance cleanup early-exits when no Yomikui DOM elements exist', () => {
  const code = readFileSync('frameMaintenance.js', 'utf8');
  assert.match(code, /if \(!document\.querySelector\(DUPLICATE_SELECTOR\)\) return;/);
});

test('contentIframe zH batches article discoveries and disconnects when frame is hidden', () => {
  const code = readFileSync('contentIframe.js', 'utf8');
  assert.ok(code.includes('_zHPending'));
  assert.ok(code.includes('_zHSchedule'));
  assert.match(code, /if\(!Xe\(\)\|\|document\.hidden\)\{t7&&\(t7\.disconnect\(\),t7=null\)/);
});

test('sidebar active workspace icon has refined active styling without distracting indicator pill', () => {
  const deck = readFileSync('contentDeck.js', 'utf8');
  // Check active workspace button class in quick access (DW)
  assert.match(deck, /rd-sidebar-workspace-btn--active/);
  assert.match(deck, /border-primary\/40/);
  // Check active icon color passing
  assert.match(deck, /iconClassName:i\?"shrink-0 text-primary":"shrink-0 text-muted-foreground"/);
  // Check CSS rule exists with refined border and no ::before pill
  assert.match(deck, /#yomikui-root \.rd-sidebar-workspace-btn--active\s*\{/);
  assert.doesNotMatch(deck, /#yomikui-root \.rd-sidebar-workspace-btn--active::before/);
  assert.match(deck, /border:\s*1px solid/);
});

test('replacing the frame load listener leaves the live iframe and its window registration intact', () => {
  const deck = readFileSync('contentDeck.js', 'utf8');
  const loadListener = deck.indexOf('Te.addEventListener("load",De)');
  const start = deck.lastIndexOf('(0,nt.useEffect)', loadListener);
  const end = deck.indexOf(',(0,nt.useEffect)', loadListener);
  const frame = new Events();
  frame.src = 'https://x.com/home';
  const register = () => assert.fail('Listener cleanup must not clear the frame registration');
  vm.runInNewContext(deck.slice(start, end), {
    nt: { useEffect: effect => effect()() },
    Pt: { current: frame }, e: { id: 'home' },
    i: register, kt: 0, Ge: true, Ot() {}, Eo() {},
  });
  assert.equal(frame.src, 'https://x.com/home');
  assert.equal(frame.listeners.get('load').length, 0);
  assert.match(deck, /\(\)=>i\?\.\(e\.id,null\)\),\[e\.id,i,kt,Ge,Ot\]/);
  assert.match(deck, /Ne\.current=\{\},Fe\.current=\{\},Eo\(\),syncColumnVisibility\(\);return/);
});

test('offscreen columns pause existing and newly started videos, then resume only prior playback', () => {
  const iframe = readFileSync('contentIframe.js', 'utf8');
  class Video {
    constructor(paused) { this.paused = paused; }
    pause() { this.paused = true; }
    play() { this.paused = false; return Promise.resolve(); }
  }
  const playing = new Video(false);
  const idle = new Video(true);
  const addedWhileHidden = new Video(true);
  const document = new Events();
  const videos = [playing, idle];
  document.querySelectorAll = () => videos;
  const context = { document, HTMLVideoElement: Video, window: new Events(), CustomEvent };
  const start = iframe.indexOf('var $2=!0;');
  const end = iframe.indexOf('function Xe()', start);
  vm.runInNewContext(iframe.slice(start, end), context);

  context.G1(false);
  assert.equal(playing.paused, true);
  videos.push(addedWhileHidden);
  addedWhileHidden.play();
  document.emit('play', { target: addedWhileHidden });
  assert.equal(addedWhileHidden.paused, true);

  context.G1(true);
  assert.equal(playing.paused, false);
  assert.equal(idle.paused, true);
  assert.equal(addedWhileHidden.paused, true);
  assert.equal(document.listeners.get('play').length, 0);
});

test('contentIframe applies content-visibility: auto to timeline tweet cellInnerDiv elements', () => {
  const iframe = readFileSync('contentIframe.js', 'utf8');
  assert.match(iframe, /\[data-testid="cellInnerDiv"\]\s*\{\s*content-visibility:\s*auto;/);
  assert.match(iframe, /contain-intrinsic-size:\s*auto\s*150px;/);
});

test('history pauses both timers and catches up once when its column becomes visible', async () => {
  const iframe = readFileSync('contentIframe.js', 'utf8');
  const helperStart = iframe.indexOf('function watchHistoryWhileVisible(');
  const helperEnd = iframe.indexOf('var xJ=', helperStart);
  const effectStart = iframe.indexOf('(0,We.useEffect)(() => watchHistoryWhileVisible(');
  const effectEnd = iframe.indexOf(';let J=(0,We.useCallback)', effectStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart && effectStart >= 0 && effectEnd > effectStart);

  const window = new Events();
  const document = new Events();
  document.hidden = false;
  const timers = new Map();
  let nextTimer = 0;
  let visible = true;
  let cleanup;
  let reads = 0;
  let historyFetches = 0;
  let labelUpdates = 0;
  let finishRead;
  const firstRead = new Promise(resolve => { finishRead = resolve; });
  vm.runInNewContext(`${iframe.slice(helperStart, helperEnd)}\n${iframe.slice(effectStart, effectEnd)}`, {
    window, document, Xe: () => visible, fJ: 15000,
    setInterval(callback, delay) {
      const id = ++nextTimer;
      timers.set(id, { callback, delay });
      return id;
    },
    clearInterval: id => timers.delete(id),
    We: { useEffect: effect => { cleanup = effect(); } },
    AD: () => ++reads === 1 ? firstRead : Promise.resolve(0),
    $D: async () => { historyFetches++; return []; },
    k: { current: 0 },
    S: () => { labelUpdates++; },
  });
  assert.deepEqual([...timers.values()].map(timer => timer.delay), [15000, 60000]);
  const { callback: poll } = timers.values().next().value;
  const pending = poll();
  await poll();
  assert.equal(reads, 1);

  visible = false;
  window.emit('yomikui-frame-column-visibility');
  assert.equal(timers.size, 0);
  finishRead(1);
  await pending;
  assert.equal(historyFetches, 0);

  visible = true;
  window.emit('yomikui-frame-column-visibility');
  document.emit('visibilitychange');
  assert.equal(reads, 2);
  assert.equal(labelUpdates, 1);
  assert.equal(timers.size, 2);
  document.hidden = true;
  document.emit('visibilitychange');
  assert.equal(timers.size, 0);
  cleanup();
  document.hidden = false;
  document.emit('visibilitychange');
  window.emit('yomikui-frame-column-visibility');
  assert.equal(timers.size, 0);
});

test('sidebar sleep setting supports switch toggle and reveals minute input only when active', () => {
  const deck = readFileSync('contentDeck.js', 'utf8');
  const messages = JSON.parse(readFileSync('_locales/ja/messages.json', 'utf8'));

  // Translation definition exists
  assert.ok(messages.sidebar_sleep_wait_time);
  assert.equal(messages.sidebar_sleep_wait_time.message, '待機時間');
  assert.match(deck, /"sidebar_sleep_wait_time":\{"message":"待機時間"\}/);

  // Switch toggle is rendered for sleep_when_inactive
  assert.match(deck, /V\("sidebar_sleep_when_inactive"\)\}\),\(0,ee\.jsx\)\(ga,\{checked:sleepEnabled/);

  // Minutes input is conditionally rendered when sleepEnabled is true
  assert.match(deck, /sleepEnabled&&\(0,ee\.jsxs\)\("div",\{className:"flex items-center justify-between gap-4",children:\[\(0,ee\.jsx\)\("span",\{className:"text-sm text-muted-foreground",children:V\("sidebar_sleep_wait_time"\)/);

  // Input min is 1, not 0
  assert.match(deck, /type:"number",min:1,max:60,value:dt/);

  // Obsolete "0 = 無効" is removed from sidebar settings UI
  assert.doesNotMatch(deck, /V\("sidebar_zero_disabled"\)/);

  // Logic test for saving: false sets 0, true sets clamped [1, 60]
  const feStart = deck.indexOf('Fe=(0,ln.useCallback)');
  const feEnd = deck.indexOf('),it=(0,ln.useCallback)', feStart);
  assert.ok(feStart > 0 && feEnd > feStart);
  const snippet = deck.slice(feStart, feEnd + 1).trim();

  let savedValue = null;
  const mockSetInactivityTimeout = (val) => { savedValue = val; };

  // Case 1: sleepEnabled = false
  {
    const ctx = {
      ln: { useCallback: (fn) => fn },
      sleepEnabled: false,
      dt: '10',
      h: mockSetInactivityTimeout,
      Dt: () => {},
    };
    vm.runInNewContext('var ' + snippet + ';', ctx);
    ctx.Fe();
    assert.equal(savedValue, 0);
  }

  // Case 2: sleepEnabled = true, dt = 15
  {
    const ctx = {
      ln: { useCallback: (fn) => fn },
      sleepEnabled: true,
      dt: '15',
      h: mockSetInactivityTimeout,
      Dt: () => {},
    };
    vm.runInNewContext('var ' + snippet + ';', ctx);
    ctx.Fe();
    assert.equal(savedValue, 15);
  }

  // Case 3: sleepEnabled = true, dt <= 0 clamps to minimum 1
  {
    const ctx = {
      ln: { useCallback: (fn) => fn },
      sleepEnabled: true,
      dt: '0',
      h: mockSetInactivityTimeout,
      Dt: () => {},
    };
    vm.runInNewContext('var ' + snippet + ';', ctx);
    ctx.Fe();
    assert.equal(savedValue, 1);
  }

  // Case 4: sleepEnabled = true, dt > 60 clamps to maximum 60
  {
    const ctx = {
      ln: { useCallback: (fn) => fn },
      sleepEnabled: true,
      dt: '99',
      h: mockSetInactivityTimeout,
      Dt: () => {},
    };
    vm.runInNewContext('var ' + snippet + ';', ctx);
    ctx.Fe();
    assert.equal(savedValue, 60);
  }
});

test('contentDeck.js parses as valid JavaScript without syntax errors', () => {
  const deck = readFileSync('contentDeck.js', 'utf8');
  assert.doesNotThrow(() => {
    new vm.Script(deck, { filename: 'contentDeck.js' });
  });
});

test('sidebar renders dedicated account button and shows current account preview and quick switch', () => {
  const deck = readFileSync('contentDeck.js', 'utf8');

  // Account button element exists in sidebar
  assert.match(deck, /rd-sidebar-account-btn/);

  // Checks that clicking account button calls onSwitchAccount
  assert.match(deck, /onClick:ue=>\{at\|\|t\?\.\(ue.currentTarget\)\}/);

  // Avatar rendering with ring-primary and fallback to user icon
  assert.match(deck, /src:ac\.avatarUrl/);
  assert.match(deck, /ring-primary\/40/);

  // Settings modal displays current account preview
  assert.match(deck, /ac\?\.screenName&&\(0,ee\.jsxs\)\("div",\{className:"flex items-center gap-2\.5 rounded-lg border border-border\/60/);

  // The dashboard publishes the new profile after the synchronized reload.
  assert.match(deck, /onCommit: account => \{\s*setCurrentAccount\(account\)/);
  assert.match(deck, /externalReloadEpoch:L0e\(ue\)\?lt\+":"\+accountReloadEpoch:lt/);

  // CSS rule for account button hover exists
  assert.match(deck, /#yomikui-root \.rd-sidebar-account-btn:hover\s*\{/);
});

const accountDeck = readFileSync('contentDeck.js', 'utf8');
const accountFrameEligibility = accountDeck.slice(accountDeck.indexOf('function pY(e)'), accountDeck.indexOf('var T0e='));

test('the sidebar enables account switching when a native X column follows the history column', () => {
  const start = accountDeck.indexOf('Qe=(0,ln.useMemo)', accountDeck.indexOf('PW=('));
  const end = accountDeck.indexOf(',[sleepEnabled,setSleepEnabled]', start);
  const gate = new vm.Script(`${accountFrameEligibility} var ${accountDeck.slice(start, end)};`);
  const history = { type: 'timeline' };
  for (const [columns, disabled, reason] of [
    [[history, { type: 'home' }], false, null],
    [[history], true, 'not_iframe'],
    [[], true, 'no_columns'],
  ]) {
    const context = { ln: { useMemo: fn => fn() }, Cp: () => false, c: columns };
    gate.runInNewContext(context);
    assert.equal(context.at, disabled);
    assert.equal(context.Qe, reason);
  }
});

function setupAccountMenu(columns, visible, frames) {
  const callback = accountDeck.indexOf('Oi=(0,Ke.useCallback)(accountButton=>{');
  const callbackEnd = accountDeck.indexOf(',Hr=', callback);
  const arrived = accountDeck.indexOf('const accountMessage = ae.data;');
  const arrivedEnd = accountDeck.indexOf('if(ae.data?.type==="yomikui-autoplay-applied"', arrived);
  const dismiss = accountDeck.indexOf('function dismissAccountPicker(');
  const dismissEnd = accountDeck.indexOf('function selectAccount(', dismiss);
  const clock = new Clock();
  let picker = null;
  let pinned = null;
  let nextRequest = 0;
  const context = vm.createContext({
    ...clock.globals(),
    Ke: { useCallback: fn => fn }, Ut: { getState: () => ({ columns }) }, t: columns,
    Cp: () => false, Pe: { current: visible }, _e: { current: frames }, fe: { current: new Map() },
    pendingAccountMenu: { current: null }, accountSwitchState: null,
    setAccountPicker: value => { picker = typeof value === 'function' ? value(picker) : value; },
    setAccountMenuColumn: value => { pinned = value; },
    document: { querySelector: () => null },
    accountColumnInfo: () => ({ origin: 'https://x.com', requiresIdentity: true }),
    crypto: { randomUUID: () => `request-${++nextRequest}` },
  });
  vm.runInContext(`${accountFrameEligibility} ${accountDeck.slice(dismiss, dismissEnd)} var ${accountDeck.slice(callback, callbackEnd)};`, context);
  const acknowledge = (source, requestId, type = 'yomikui-account-switcher-accounts', accounts = []) => {
    context.ae = { source, data: { type, requestId, accounts } };
    vm.runInContext(`(() => { ${accountDeck.slice(arrived, arrivedEnd)} })()`, context);
  };
  return { click: context.Oi, acknowledge, clock, get picker() { return picker; }, get pinned() { return pinned; } };
}

test('the account menu waits for a native X column to mount when only history is on screen', async () => {
  const history = { postMessage: () => assert.fail('history has no native account menu') };
  const messages = [];
  const feed = { postMessage: message => messages.push(message) };
  const frames = new Map([['saved', history]]);
  const columns = [{ id: 'saved', type: 'timeline' }, { id: 'feed', type: 'home' }];
  const menu = setupAccountMenu(columns, { saved: true }, frames);
  const { click, acknowledge, clock } = menu;

  click();
  assert.equal(menu.pinned, 'feed');
  assert.equal(menu.picker.loading, true);
  assert.equal(messages.length, 0);
  frames.set('feed', feed);
  await clock.advance(250);
  assert.equal(messages[0].type, 'yomikui-open-account-switcher');
  assert.equal(messages[0].mode, 'list');

  acknowledge(history, messages[0].requestId);
  await clock.advance(250);
  assert.equal(messages[1].requestId, messages[0].requestId);
  acknowledge(feed, messages[0].requestId, undefined, [{ screenName: 'reader' }]);
  await clock.advance(1000);
  assert.equal(messages.length, 2);
  assert.equal(menu.picker.accounts[0].screenName, 'reader');
});

test('the account menu retries while the mounted X frame is loading', async () => {
  const messages = [];
  let ready = false;
  const feed = { postMessage: message => { if (ready) messages.push(message); } };
  const columns = [{ id: 'feed', type: 'home' }];
  const { click, acknowledge, clock } = setupAccountMenu(columns, { feed: true }, new Map([['feed', feed]]));

  click();
  assert.equal(messages.length, 0);
  ready = true;
  await clock.advance(250);
  assert.deepEqual(messages.map(message => message.type), ['yomikui-open-account-switcher']);
  acknowledge(feed, messages[0].requestId);
  await clock.advance(1000);
  assert.equal(messages.length, 1);
});

test('the sidebar closes the original account popup even after another column comes into view', () => {
  const homeMessages = [];
  const searchMessages = [];
  const home = { postMessage: message => homeMessages.push(message) };
  const search = { postMessage: message => searchMessages.push(message) };
  const columns = [{ id: 'home', type: 'home' }, { id: 'search', type: 'search' }];
  const visible = { home: true, search: false };
  const { click, acknowledge } = setupAccountMenu(columns, visible, new Map([['home', home], ['search', search]]));

  click();
  acknowledge(home, homeMessages[0].requestId);
  Object.assign(visible, { home: false, search: true });
  click();
  assert.equal(homeMessages[1].type, 'yomikui-close-account-switcher');
  assert.equal(homeMessages[1].requestId, homeMessages[0].requestId);
  assert.equal(searchMessages.length, 0);

  click();
  acknowledge(search, searchMessages[0].requestId);
  acknowledge(search, searchMessages[0].requestId, 'yomikui-account-switcher-closed');
  click();
  assert.equal(searchMessages[1].type, 'yomikui-open-account-switcher');
});


