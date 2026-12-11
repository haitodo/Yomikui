import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import { Clock, Events, settle } from './helpers.mjs';

const clone = value => JSON.parse(JSON.stringify(value));
const source = readFileSync(new URL('../floatingControls.js', import.meta.url), 'utf8');
const scroll = readFileSync(new URL('../homeScroll.js', import.meta.url), 'utf8');
const key = 'yomikui_reading_targets_v1';
function setup() {
  const clock = new Clock(), window = new Events();
  const { document, window: dom } = parseHTML('<html><body></body></html>');
  Object.assign(window, { innerWidth: 1000, innerHeight: 800 });
  const saved = {};
  const chrome = { storage: { local: {
    async get(key) { return { [key]: saved[key] }; }, async set(value) { Object.assign(saved, clone(value)); },
  } } };
  const context = vm.createContext({ ...clock.globals(), document, window, chrome });
  vm.runInContext(scroll, context);
  vm.runInContext(source, context);
  return { api: context.YomikuiFloatingControls, saved, clock, document, dom };
}

function panel(env, options = {}) {
  const { hideEmpty = true, target = ['recommended'], selectionMode = 'single',
    phase = 'idle', reading = false, ready = true, workspaceId = 'workspace', selectedWorkspaceId = workspaceId,
    kinds = { one: 'recommended' }, lastAction = 'selection', settingsOpen = false, results = [],
    color = 'bluegray', transparency = 0, columns = [{ id: 'one', type: 'home', title: 'Home' }], visible = ['one'],
    minimized = false, loaded = true,
  } = options;
  const initialMinimized = typeof minimized === 'object' && minimized !== null
    ? minimized
    : minimized === true
      ? { [workspaceId]: true }
      : {};
  const states = [env.api.preferences({ hideEmpty, color, transparency, minimized: initialMinimized }),
    { workspaceId: selectedWorkspaceId, value: env.api.selectionPreferences({ selectionMode, single: target[0], multiple: target, multipleReady: true }), ready },
    new Set(visible), lastAction, settingsOpen, loaded];
  let index, nodes, effects = [], layoutEffects = [];
  const refs = [];
  let refIndex;
  const React = {
    useState() { const slot = index++; return [states[slot], value => { states[slot] = typeof value === 'function' ? value(states[slot]) : value; }]; },
    useRef(current) { const slot = refIndex++; return refs[slot] ??= { current }; },
    useCallback: fn => fn, useEffect(fn) { effects.push(fn); }, useLayoutEffect(fn) { layoutEffects.push(fn); },
  };
  const element = (type, props) => ({ type, props });
  let currentOptions = { ...options };
  const render = (patch = {}) => {
    Object.assign(currentOptions, patch);
    const activeWorkspace = currentOptions.workspaceId ?? workspaceId;
    index = 0; refIndex = 0; nodes = []; effects = []; layoutEffects = [];
    const tree = env.api.Panel({ React, jsx: { jsx: element, jsxs: element }, columns, kinds,
      workspaceId: activeWorkspace,
      view: { phase, results, done: 0, total: results.length }, reading: { busy: reading, results: [], message: '' },
      canRefresh: true, refreshText: '操作結果', refreshDetails: '列ごとの結果',
      onRefresh() {}, onNavigate() {}, ...currentOptions, reading: { busy: reading, results: [], message: '' },
    });
    const visit = node => { if (!node || typeof node !== 'object') return; nodes.push(node); for (const child of [node.props?.children].flat()) visit(child); };
    visit(tree);
    return tree;
  };
  render();
  return { render, nodes: () => nodes, find: predicate => nodes.find(predicate), states,
    runEffects: () => effects.splice(0).map(effect => effect()),
    runLayoutEffects: () => layoutEffects.splice(0).map(effect => effect()),
    byClass: name => nodes.find(node => node.props?.className === name),
    target: name => nodes.find(node => node.props?.['data-target'] === name),
    mode: mode => nodes.find(node => node.type === 'button' && node.props?.children === (mode === 'single' ? '切り替え' : '複数選択')),
  };
}

test('workspace selections persist without losing concurrent writes and legacy choices migrate to groups', async () => {
  const env = setup();
  assert.equal((await env.api.loadTarget('first')).single, 'recommended');
  env.saved[key] = { old: 'all', search: 'group:search', removed: 'column-id' };
  assert.deepEqual(clone(await env.api.loadTarget('old')).multiple, ['recommended', 'following', 'search', 'explore']);
  assert.equal((await env.api.loadTarget('search')).single, 'search');
  assert.equal((await env.api.loadTarget('removed')).single, 'recommended');
  const one = env.api.saveTarget('first', { selectionMode: 'multiple', single: 'following', multiple: ['search', 'recommended', 'search', 'invalid'], multipleReady: true });
  const two = env.api.saveTarget('second', 'group:search');
  const during = env.api.loadTarget('first');
  await Promise.all([one, two]);
  assert.deepEqual(clone(await during), { selectionMode: 'multiple', single: 'following', multiple: ['search', 'recommended'], multipleReady: true });
  assert.equal((await env.api.loadTarget('second')).single, 'search');
  await env.api.saveTarget('first', { selectionMode: 'multiple', multiple: [] });
  assert.deepEqual(clone((await env.api.loadTarget('first')).multiple), [], 'an intentional empty selection never becomes all columns');
});

test('single and multiple modes remember independent choices and switching targets never runs an action', async () => {
  const env = setup(), actions = [];
  const available = panel(env, { target: ['recommended', 'search'], selectionMode: 'multiple',
    onRefresh: action => actions.push(action), onNavigate: action => actions.push(action),
    columns: [{ id: 'one', type: 'home' }, { id: 'two', type: 'search' }], visible: ['one', 'two'], kinds: { one: 'recommended', two: 'search' } });
  available.mode('single').props.onClick(); available.render();
  available.target('search').props.onClick(); available.render();
  assert.equal(available.target('search').props['aria-pressed'], true);
  assert.equal(available.target('recommended').props['aria-pressed'], false);
  available.mode('multiple').props.onClick(); available.render();
  assert.equal(available.target('recommended').props['aria-pressed'], true);
  assert.equal(available.target('search').props['aria-pressed'], true);
  available.target('recommended').props.onClick(); available.render();
  available.target('search').props.onClick(); available.render();
  assert.equal(available.byClass('yf-top').props.disabled, true);
  assert.equal(available.byClass('yf-refresh').props.disabled, true);
  assert.deepEqual(actions, []);
  await settle();
  assert.deepEqual(clone((await env.api.loadTarget('workspace')).multiple), []);
});

test('the panel places only top and refresh under the targets and exposes the remaining settings', () => {
  const ui = panel(setup());
  assert.ok(ui.target('recommended'));
  assert.equal(ui.target('recommended').props.hidden, false);
  assert.ok(!ui.nodes().some(node => node.props?.children === '表示中すべて' || node.props?.label === '個別の列' || node.props?.className === 'yf-summary'));
  assert.ok(!ui.nodes().some(node => node.type === 'select' && node.props?.['aria-label'] === '対象の列'));
  const body = ui.byClass('yf-body').props.children;
  assert.equal(body[1].props.className, 'yf-targets');
  assert.equal(body[2].props.className, 'yf-actions');
  assert.deepEqual(clone(ui.byClass('yf-actions').props.children.map(node => node.props.className)), ['yf-top', 'yf-refresh']);
  assert.deepEqual(clone(ui.byClass('yf-header').props.children.map(node => node.props.className)), ['yf-handle', 'yf-settings-toggle', 'yf-minimize']);
  assert.equal(ui.byClass('yf-fields').props.hidden, true);
  ui.byClass('yf-settings-toggle').props.onClick(); ui.render();
  assert.equal(ui.byClass('yf-fields').props.hidden, false);
  assert.deepEqual(ui.nodes().filter(node => node.type === 'select').map(node => node.props['aria-label']), ['背景色']);
});

test('the panel settings toggle saves smooth scrolling and applies it to the next wheel event', async () => {
  const env = setup(), actions = [];
  let cancellations = 0;
  const ui = panel(env, {
    onWheel: action => { actions.push(clone(action)); return true; },
    onCancelWheel: () => { cancellations++; },
  });
  const section = env.document.createElement('section');
  Object.defineProperties(section, { offsetWidth: { value: 246 }, offsetHeight: { value: 140 } });
  const handle = section.appendChild(env.document.createElement('button'));
  env.document.body.appendChild(section);
  const tree = ui.render();
  tree.props.ref.current = section;
  ui.byClass('yf-handle').props.ref.current = handle;
  const [unmount] = ui.runLayoutEffects();
  const wheel = () => {
    const event = new env.dom.Event('wheel', { bubbles: true, cancelable: true });
    Object.assign(event, { deltaY: 120, deltaMode: 0 });
    section.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
  };

  ui.byClass('yf-settings-toggle').props.onClick(); ui.render();
  const control = () => ui.byClass('yf-fields').props.children
    .find(node => node.props.htmlFor === 'yomikui-panel-smooth-wheel').props.children[0].props;
  assert.equal(control().type, 'checkbox');
  assert.equal(control().checked, true);
  wheel();
  control().onChange({ currentTarget: { checked: false } });
  assert.equal(cancellations, 1);
  wheel();
  ui.render();
  assert.equal(control().checked, false);
  await settle();
  assert.equal((await env.api.loadPreferences()).smoothWheel, false);
  control().onChange({ currentTarget: { checked: true } });
  assert.equal(cancellations, 2);
  wheel();
  assert.deepEqual(actions, [true, false, true].map(smoothWheel => ({ target: ['recommended'], deltaY: 120, deltaMode: 0, smoothWheel })));
  await settle();
  assert.equal((await env.api.loadPreferences()).smoothWheel, true);
  unmount();
});

test('zero-column groups can be hidden without clearing selection; restoring another workspace disables actions', async () => {
  const env = setup();
  const ui = panel(env, { selectionMode: 'multiple', target: ['search'] });
  assert.equal(ui.target('search').props.hidden, true);
  assert.equal(ui.target('search').props['aria-pressed'], true);
  assert.equal(ui.byClass('yf-top').props.disabled, true);
  const checkbox = ui.find(node => node.type === 'input' && node.props.type === 'checkbox');
  checkbox.props.onChange({ currentTarget: { checked: false } }); ui.render();
  assert.equal(ui.target('search').props.hidden, false);
  assert.equal(ui.target('search').props['aria-pressed'], true);
  assert.equal(ui.target('search').props.disabled, false, 'a selected empty group can be deselected');
  await settle();
  assert.equal((await env.api.loadPreferences()).hideEmpty, false);
  for (const options of [{ ready: false }, { selectedWorkspaceId: 'previous' }, { kinds: {} }]) {
    const restoring = panel(env, options);
    assert.equal(restoring.byClass('yf-refresh').props.disabled, true);
    assert.equal(restoring.byClass('yf-top').props.disabled, true);
  }
});

test('top and refresh use the same group selection', () => {
  const env = setup(), moves = [], refreshes = [];
  const ui = panel(env, { target: ['recommended', 'search'], selectionMode: 'multiple',
    onNavigate: action => moves.push(clone(action)), onRefresh: action => refreshes.push(clone(action)) });
  ui.byClass('yf-top').props.onClick();
  ui.byClass('yf-refresh').props.onClick();
  assert.deepEqual(moves, [{ target: ['recommended', 'search'], mode: 'top' }]);
  assert.deepEqual(refreshes, [{ target: ['recommended', 'search'] }]);
  assert.match(ui.byClass('yf-refresh').props.title, /先頭へ戻して/);
});

test('the refresh button indicates a full reload before submitting search or Explore', () => {
  const env = setup();
  const options = {
    columns: [{ id: 'one', type: 'home' }, { id: 'two', type: 'search' }, { id: 'three', type: 'explore' }],
    visible: ['one', 'two', 'three'],
    kinds: { one: 'recommended', two: 'search', three: 'explore' },
    selectionMode: 'multiple',
  };
  const reload = panel(env, { ...options, target: ['search', 'explore'] }).byClass('yf-refresh').props;
  assert.equal(reload.children[1], '再読み込み');
  assert.match(reload.title, /検索結果 1列を再読み込みします/);
  const mixed = panel(env, { ...options, target: ['recommended', 'explore'] }).byClass('yf-refresh').props;
  assert.equal(mixed.children[1], '再読込あり');
  assert.match(mixed.title, /おすすめ 1列の新着を読み込みます/);
  assert.match(mixed.title, /話題を検索 1列を再読み込みします/);
});

test('the refresh button follows changes to the warning on visible Home columns', () => {
  const ui = panel(setup(), {
    columns: ['one', 'two', 'offscreen'].map(id => ({ id, type: 'home' })),
    visible: ['one', 'two'], kinds: { one: 'recommended', two: 'recommended', offscreen: 'recommended' },
    highTweetLoadIds: new Set(['offscreen']),
  });
  const refresh = () => ui.byClass('yf-refresh').props;
  assert.equal(refresh().children[1], '更新');
  assert.match(refresh().title, /おすすめ 2列の新着を読み込みます/);
  ui.render({ highTweetLoadIds: new Set(['one', 'offscreen']) });
  assert.equal(refresh().children[1], '再読込あり');
  assert.match(refresh().title, /おすすめ 1列を再読み込みします/);
  assert.match(refresh().title, /おすすめ 1列の新着を読み込みます/);
  ui.render({ highTweetLoadIds: new Set(['one', 'two']) });
  assert.equal(refresh().children[1], '再読み込み');
  assert.match(refresh().title, /おすすめ 2列を再読み込みします/);
  ui.render({ highTweetLoadIds: new Set() });
  assert.equal(refresh().children[1], '更新');
});

test('results stay inside the refresh button with a live announcement and no layout row', () => {
  const env = setup();
  const initial = panel(env);
  assert.equal(initial.byClass('yf-refresh').props.children[1], '更新');
  assert.equal(initial.byClass('yf-refresh').props.translate, 'no');
  assert.equal(initial.find(node => node.props?.className === 'yomikui-floating-panel').props.translate, 'no');
  for (const [status, label] of [['updated', '完了'], ['reloaded', '完了'], ['requested', '未確認'], ['failed', '未確認'], ['skipped', '対象外']]) {
    const ui = panel(env, { lastAction: 'refresh', phase: 'cooldown', results: [{ status }] });
    assert.equal(ui.byClass('yf-refresh').props.children[1], label);
    assert.equal(ui.find(node => node.props?.role === 'status').props.className, 'yf-sr-only');
    assert.match(ui.byClass('yf-refresh').props.title, /列ごとの結果/);
    assert.equal(ui.byClass('yf-top').props.disabled, false);
    assert.equal(ui.byClass('yf-refresh').props.disabled, true);
  }
  let cancelled = 0;
  const running = panel(env, { phase: 'running', onCancelRefresh: () => cancelled++ });
  assert.equal(running.byClass('yf-top').props.disabled, true);
  assert.equal(running.target('recommended').props.disabled, true);
  assert.equal(running.byClass('yf-refresh').props.disabled, false);
  running.byClass('yf-refresh').props.onClick();
  assert.equal(cancelled, 1);
  const moving = panel(env, { reading: true });
  assert.equal(moving.byClass('yf-refresh').props.disabled, true);
  assert.equal(moving.target('recommended').props.disabled, true);
});

test('a temporary unknown page during a reload does not move or hide its target button', () => {
  const env = setup(), view = { phase: 'idle', results: [] }, kinds = { one: 'recommended' };
  const ui = panel(env, { view, kinds });
  view.phase = 'running'; kinds.one = null; ui.render();
  assert.equal(ui.target('recommended').props.hidden, false);
  assert.equal(ui.target('recommended').props.children.at(-1).props.children, '1列');
  assert.equal(ui.byClass('yf-top').props.disabled, true, 'stable display counts never authorize an operation');
  view.phase = 'idle'; ui.render();
  assert.equal(ui.target('recommended').props.hidden, true);
});

test('color and transparency survive preference changes', async () => {
  const env = setup();
  const ui = panel(env, { color: 'sage', transparency: 35 });
  ui.find(node => node.type === 'select' && node.props['aria-label'] === '背景色').props.onChange({ currentTarget: { value: 'gray' } });
  ui.find(node => node.type === 'input' && node.props.type === 'range').props.onChange({ currentTarget: { value: '60' } });
  await settle();
  const prefs = await env.api.loadPreferences();
  assert.deepEqual([prefs.color, prefs.transparency], ['gray', 60]);
});

function sidebar(env, parts = {}) {
  const states = [];
  let index, button;
  const React = {
    useState(initial) { const slot = index++; if (!(slot in states)) states[slot] = typeof initial === 'function' ? initial() : initial; return [states[slot], value => { states[slot] = value; }]; },
    useRef: current => ({ current }), useEffect(fn) { fn(); },
  };
  const element = (type, props) => ({ type, props });
  const render = () => {
    index = 0;
    const tree = env.api.SidebarButton({ React, jsx: { jsx: element, jsxs: element }, ...parts });
    button = tree?.type === 'Tooltip' ? tree.props.children[0].props.children : tree;
    return tree;
  };
  return { render, button: () => button };
}

test('minimizing hides the panel, keeps a running refresh, persists and is restored from the sidebar', async () => {
  const env = setup();
  let wheelCancels = 0, refreshCancels = 0;
  const ui = panel(env, { phase: 'running', onCancelWheel: () => wheelCancels++, onCancelRefresh: () => refreshCancels++ });
  ui.runEffects();
  assert.equal(env.api.dock.get().available, true);
  assert.equal(env.api.dock.get().phase, 'running');
  const minimize = ui.byClass('yf-minimize');
  assert.equal(minimize.props['aria-label'], '閲覧・更新パネルを最小化');
  minimize.props.onClick();
  assert.equal(ui.render(), null, 'a minimized panel renders nothing');
  ui.runEffects();
  assert.equal(env.api.dock.get().minimized, true);
  assert.equal(wheelCancels, 1, 'queued wheel input is released');
  assert.equal(refreshCancels, 0, 'minimizing is not hiding and never cancels the refresh');
  await settle();
  assert.deepEqual(clone((await env.api.loadPreferences()).minimized), { workspace: true });
  env.api.dock.toggle();
  assert.ok(ui.render(), 'the sidebar toggle restores the panel');
  await settle();
  assert.deepEqual(clone((await env.api.loadPreferences()).minimized), { workspace: false });
});

test('the panel waits for saved preferences so a minimized panel never flashes open', () => {
  const env = setup();
  assert.equal(panel(env, { loaded: false }).render(), null);
  assert.equal(panel(env, { minimized: true }).render(), null);
  assert.ok(panel(env).render());
});

test('the sidebar button mirrors the panel state, refresh progress and uses dashboard parts', () => {
  const env = setup(), dock = env.api.dock, toggles = [];
  const ui = sidebar(env, { Button: 'Button', Tooltip: 'Tooltip', TooltipTrigger: 'Trigger', TooltipContent: 'Content' });
  assert.equal(ui.render(), null, 'hidden while no panel is available');
  const disconnect = dock.connect(value => toggles.push(value));
  dock.publish({ available: true, minimized: true, phase: 'idle', feedback: null });
  const tree = ui.render();
  assert.equal(tree.type, 'Tooltip');
  assert.equal(tree.props.children[0].props.asChild, true);
  assert.equal(ui.button().type, 'Button');
  assert.equal(ui.button().props['aria-pressed'], false);
  assert.equal(ui.button().props['aria-label'], '閲覧・更新パネルを表示');
  assert.equal(tree.props.children[1].props.side, 'right');
  ui.button().props.onClick();
  assert.deepEqual(toggles, [false]);
  dock.publish({ minimized: false, phase: 'running' });
  ui.render();
  assert.equal(ui.button().props['aria-pressed'], true);
  assert.match(ui.button().props['aria-label'], /最小化（更新中）/);
  assert.equal(ui.button().props.children[1].props['data-tone'], 'running');
  for (const [feedback, tone] of [['完了', 'success'], ['未確認', 'warning'], ['中止済', 'muted']]) {
    dock.publish({ phase: 'cooldown', feedback });
    ui.render();
    assert.equal(ui.button().props.children[1].props['data-tone'], tone);
  }
  dock.publish({ phase: 'idle', feedback: null });
  ui.render();
  assert.equal(ui.button().props.children[1], null);
  disconnect();
  ui.button().props.onClick();
  assert.deepEqual(toggles, [false], 'a disconnected panel receives no toggles');
  const plain = sidebar(env);
  plain.render();
  assert.equal(plain.button().type, 'button');
  assert.equal(plain.button().props.title, '閲覧・更新パネルを最小化');
});

test('the dashboard sidebar renders the panel button above the account button', () => {
  const deck = readFileSync(new URL('../contentDeck.js', import.meta.url), 'utf8');
  const call = '(0,ee.jsx)(globalThis.YomikuiFloatingControls.SidebarButton,{React:ln,jsx:ee,Button:Bt,Tooltip:yr,TooltipTrigger:wr,TooltipContent:lr})';
  assert.equal(deck.split(call).length, 2);
  assert.ok(deck.indexOf(call) < deck.indexOf('rd-sidebar-account-btn'));
  const anchor = '(0,ee.jsx)(RW,{tutorialOpen:Ft?Yt==="workspaces":void 0,tutorialDismissKey:Fn}),';
  assert.equal(deck.indexOf(call), deck.indexOf(anchor) + anchor.length, 'placed right after the workspace control');
});

test('minimizing is tracked independently per workspace and switching workspaces restores the respective state', async () => {
  const env = setup();
  const ui = panel(env, { workspaceId: 'ws1' });
  ui.runEffects();
  assert.ok(ui.render(), 'ws1 starts shown');
  assert.equal(env.api.dock.get().minimized, false);

  // Minimize ws1
  ui.byClass('yf-minimize').props.onClick();
  assert.equal(ui.render(), null, 'ws1 is now minimized');
  ui.runEffects();
  assert.equal(env.api.dock.get().minimized, true);

  // Switch to ws2 (which was never minimized)
  assert.ok(ui.render({ workspaceId: 'ws2' }), 'ws2 is shown because it was not minimized');
  ui.runEffects();
  assert.equal(env.api.dock.get().minimized, false, 'dock mirrors ws2 not being minimized');

  // Minimize ws2
  ui.byClass('yf-minimize').props.onClick();
  assert.equal(ui.render({ workspaceId: 'ws2' }), null, 'ws2 is now minimized');
  ui.runEffects();
  assert.equal(env.api.dock.get().minimized, true);

  // Switch back to ws1 (still minimized)
  assert.equal(ui.render({ workspaceId: 'ws1' }), null, 'ws1 remains minimized');
  ui.runEffects();
  assert.equal(env.api.dock.get().minimized, true);

  // Restore ws1 via dock toggle
  env.api.dock.toggle();
  assert.ok(ui.render({ workspaceId: 'ws1' }), 'ws1 is restored');
  ui.runEffects();
  assert.equal(env.api.dock.get().minimized, false);

  // Switch to ws2 (should still be minimized)
  assert.equal(ui.render({ workspaceId: 'ws2' }), null, 'ws2 is still minimized after ws1 was restored');
  ui.runEffects();
  assert.equal(env.api.dock.get().minimized, true);

  // Verify persistence
  await settle();
  const saved = await env.api.loadPreferences();
  assert.deepEqual(clone(saved.minimized), { ws1: false, ws2: true });
});

test('panel visibility observer stays attached across column updates and dock effect declares dependencies', () => {
  const env = setup();
  const { document } = parseHTML('<html><body><div class="rd-rack"></div></body></html>');
  let observerCount = 0, scrollListeners = 0, visibleReports = 0;
  const rack = document.querySelector('.rd-rack');
  rack.getBoundingClientRect = () => ({ left: 0, right: 900, top: 0, bottom: 700 });
  const origAdd = rack.addEventListener.bind(rack);
  rack.addEventListener = (type, fn, opts) => { if (type === 'scroll') scrollListeners++; return origAdd(type, fn, opts); };
  class ResizeObserver { constructor() { observerCount++; } observe() {} disconnect() {} }
  const clock = new Clock(), window = new Events();
  Object.assign(window, { innerWidth: 1000, innerHeight: 800 });
  const chrome = { storage: { local: { async get() { return {}; }, async set() {} } } };
  const context = vm.createContext({ ...clock.globals(), document, window, chrome, ResizeObserver });
  vm.runInContext(scroll, context);
  vm.runInContext(source, context);
  const api = context.YomikuiFloatingControls;
  const states = [
    api.preferences({}),
    { workspaceId: 'ws', value: api.selectionPreferences({}), ready: true },
    new Set(), 'selection', false, true,
  ];
  const refs = [], hookEffects = [];
  let stateIndex, refIndex, effectIndex;
  const sameDeps = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const React = {
    useState() { const s = stateIndex++; return [states[s], v => { states[s] = typeof v === 'function' ? v(states[s]) : v; }]; },
    useRef(initial) { const s = refIndex++; return refs[s] ??= { current: initial }; },
    useCallback: fn => fn,
    useLayoutEffect() {},
    useEffect(fn, deps) {
      const s = effectIndex++;
      const prev = hookEffects[s];
      if (!prev || !deps || !sameDeps(prev.deps, deps)) {
        prev?.cleanup?.();
        hookEffects[s] = { deps, cleanup: fn() };
      }
    },
  };
  const element = (type, props) => ({ type, props });
  const onVisibleChange = () => { visibleReports++; };
  const renderWith = columns => {
    stateIndex = 0; refIndex = 0; effectIndex = 0;
    return api.Panel({
      React, jsx: { jsx: element, jsxs: element }, columns, kinds: { one: 'recommended' }, workspaceId: 'ws',
      view: { phase: 'idle', results: [], done: 0, total: 0 }, reading: { busy: false, results: [], message: '' },
      canRefresh: true, refreshText: '', refreshDetails: '', onRefresh() {}, onNavigate() {}, onVisibleChange,
    });
  };
  renderWith([{ id: 'one', type: 'home' }]);
  assert.equal(observerCount, 1);
  assert.equal(scrollListeners, 1);
  assert.equal(visibleReports, 1);
  assert.ok(hookEffects.every(entry => Array.isArray(entry.deps)), 'every Panel effect declares explicit dependencies');
  renderWith([{ id: 'one', type: 'home' }, { id: 'two', type: 'search' }]);
  assert.equal(observerCount, 1, 'updating columns reuses the existing ResizeObserver');
  assert.equal(scrollListeners, 1, 'updating columns reuses the existing rack scroll listener');
  assert.equal(visibleReports, 2, 'column changes still trigger a visibility refresh');
  for (const entry of hookEffects) entry.cleanup?.();
});

test('panel styles keep compact spacing, light-theme elevation, and active settings feedback', () => {
  const env = setup();
  const { document } = parseHTML('<html><head><style id="yomikui-styles"></style></head><body></body></html>');
  const context = vm.createContext({ document, window: new Events() });
  vm.runInContext(scroll, context);
  vm.runInContext(source, context);
  assert.equal(context.YomikuiFloatingControls.installStyles(), true);
  const css = document.getElementById('yomikui-styles').textContent;
  assert.match(css, /#yomikui-root \.yomikui-floating-panel\{position:fixed;[^}]*width:246px/);
  assert.doesNotMatch(css.match(/#yomikui-root \.yomikui-floating-panel\{[^}]+\}/)[0], /backdrop-filter/);
  assert.match(css, /#yomikui-root \.yomikui-floating-panel\[data-translucent\]\{[^}]*backdrop-filter:blur\(/);
  assert.match(css, /\.yf-actions button\{min-height:29px/);
  assert.match(css, /\.yf-target\{[^}]*min-height:26px/);
  assert.match(css, /#yomikui-root\[data-theme="light"\] \.yomikui-floating-panel\{/);
  assert.doesNotMatch(css, /#yomikui-root\[data-theme="light"\] #yomikui-root/);
  const ui = panel(env);
  assert.equal(ui.render().props['data-translucent'], undefined);
  assert.equal(panel(env, { transparency: 35 }).render().props['data-translucent'], true);
  const targetChildren = ui.target('recommended').props.children;
  assert.equal(targetChildren[0].props.className, 'yf-mark');
  assert.equal(targetChildren[1].props.className, 'yf-target-label');
  assert.equal(targetChildren[2].props.className, 'yf-count');
});
