import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import { Clock, Events, settle } from './helpers.mjs';

const source = readFileSync(new URL('../floatingControls.js', import.meta.url), 'utf8');
const scroll = readFileSync(new URL('../homeScroll.js', import.meta.url), 'utf8');
const PREFIX = 'yomikui-home-refresh-';
const clone = value => JSON.parse(JSON.stringify(value));

function setup() {
  const clock = new Clock();
  const { document, window: dom } = parseHTML('<html><body></body></html>');
  document.hidden = false;
  const window = new Events();
  Object.assign(window, { innerWidth: 1000, innerHeight: 800, location: { origin: 'https://x.com' } });
  const saved = {}, writes = [];
  const chrome = { storage: { local: {
    async get(key) { return { [key]: saved[key] }; },
    async set(value) { writes.push(clone(value)); Object.assign(saved, clone(value)); },
  } } };
  const observers = [];
  class ResizeObserver {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe() {}
    disconnect() { this.disconnected = true; }
  }
  const context = vm.createContext({ ...clock.globals(), document, window, chrome, ResizeObserver, crypto: { randomUUID } });
  vm.runInContext(scroll, context);
  vm.runInContext(source, context);
  return { clock, document, dom, window, saved, writes, observers, context, api: context.YomikuiFloatingControls };
}

function readingSetup({ quiet = false, origins = {}, smoothMotion = false } = {}) {
  const env = setup();
  const motion = { matches: smoothMotion };
  env.window.matchMedia = () => motion;
  const columns = [
    { id: 'one', type: 'home', title: 'One' }, { id: 'two', type: 'home', title: 'Two' },
    { id: 'offscreen', type: 'home' }, { id: 'live', type: 'home', liveFeed: true },
    { id: 'history', type: 'timeline' }, { id: 'following', type: 'following' },
  ];
  const state = { columns, activeWorkspaceId: 'workspace', columnComposing: {} };
  const visible = new Set(['one', 'two', 'live', 'history', 'following']);
  const frames = new Map(), messages = [], views = [], activity = [];
  const kinds = new Map(columns.map(column => [column.id, column.type === 'following' ? 'following' : 'recommended']));
  const wheelScopes = new Map(columns.map(column => [column.id, `scope-${column.id}`]));
  const contextRequests = [], contextViews = [];
  state.markColumnActivity = id => activity.push(id);
  for (const column of columns) {
    const frame = { postMessage(data, origin) {
      if (data.type === PREFIX + 'describe') {
        contextRequests.push(column.id);
        env.window.emit('message', { source: frame, origin, data: {
          type: PREFIX + 'context', columnId: column.id, kind: kinds.get(column.id), wheelScope: wheelScopes.get(column.id),
        } });
        return;
      }
      messages.push({ ...clone(data), origin });
      if (!quiet && data.type !== PREFIX + 'scroll') env.clock.setTimeout(() => env.window.emit('message', {
        source: frame, origin, data: { ...data, type: PREFIX + 'navigated', status: 'moved' },
      }), 10);
    } };
    frames.set(column.id, frame);
  }
  const controller = new env.api.ReadingController({
    getState: () => state,
    getVisibleIds: () => visible,
    getFrame: id => ({ window: frames.get(id), origin: origins[id] ?? 'https://x.com' }),
    onChange: view => views.push(clone(view)),
    onContext: value => contextViews.push(clone(value)),
  });
  const report = (id, kind, wheelScope = wheelScopes.get(id)) => {
    kinds.set(id, kind);
    wheelScopes.set(id, wheelScope);
    env.window.emit('message', { source: frames.get(id), origin: origins[id] ?? 'https://x.com', data: { type: PREFIX + 'context', columnId: id, kind, wheelScope } });
  };
  return { ...env, state, visible, frames, messages, views, activity, controller, kinds, contextRequests, contextViews, report, motion };
}

test('unanimated wheel input reaches all selected visible columns without cooldowns or UI updates', async () => {
  const env = readingSetup();
  for (const deltaY of [10.25, 9.5, 5.25, 5]) {
    assert.equal(env.controller.wheel({ target: 'group:recommended', deltaY }), true);
    assert.deepEqual(env.messages.slice(-2).map(message => [message.columnId, message.deltaY, message.group]),
      [['one', deltaY, 'recommended'], ['two', deltaY, 'recommended']]);
  }
  assert.ok(env.messages.every(message => message.type === PREFIX + 'scroll' && message.deltaMode === 0));
  assert.equal(env.views.length, 0, 'scrolling does not rerender or move the panel under the pointer');
  assert.deepEqual(env.activity, ['one', 'two'], 'activity updates are throttled');
  await env.clock.advance(10000);
  assert.equal(env.messages.length, 8);
  assert.equal(env.clock.frames.size, 0);
  assert.equal(env.clock.timers.size, 0);
  env.controller.dispose();
});

test('one wheel gesture can scroll a same-origin column directly and a cross-origin column by message', async () => {
  const env = readingSetup({ origins: { two: 'https://twitter.com' } });
  const direct = [];
  env.frames.get('one').YomikuiHomeRefresh = { scrollFrame(source, action) {
    assert.equal(source, env.window);
    direct.push(clone(action));
    return true;
  } };
  let crossOriginProbes = 0;
  Object.defineProperty(env.frames.get('two'), 'YomikuiHomeRefresh', { get() { crossOriginProbes++; } });
  const send = deltaY => env.controller.wheel({ target: ['recommended'], deltaY });
  assert.equal(send(72), true);
  assert.deepEqual(direct, [{ columnId: 'one', mode: 'wheel', deltaY: 72, deltaMode: 0, group: 'recommended' }]);
  assert.deepEqual(env.messages.map(({ columnId, deltaY, origin, sentAt, wheelScope }) => [columnId, deltaY, origin, sentAt, wheelScope]),
    [['two', 72, 'https://twitter.com', 0, 'scope-two']]);
  assert.equal(crossOriginProbes, 0);
  await env.clock.advance(8);
  send(24);
  assert.equal(direct.length, 2);
  assert.equal(direct.at(-1).deltaY, 24);
  assert.equal(env.messages.at(-1).deltaY, 24);
  assert.equal(env.messages.at(-1).sentAt, 8);
  env.controller.dispose();
});

test('smooth scrolling off sends each wheel delta immediately in input order with no pending paint', () => {
  const env = readingSetup({ smoothMotion: true });
  const direct = [];
  env.frames.get('one').YomikuiHomeRefresh = { scrollFrame(source, { deltaY, deltaMode }) {
    direct.push([deltaY, deltaMode]);
    return true;
  } };
  const inputs = [[120, 0], [30.25, 0], [-7.5, 0], [-.25, 0], [1, 1]];
  for (const [index, [deltaY, deltaMode]] of inputs.entries()) {
    assert.equal(env.controller.wheel({ target: 'one', deltaY, deltaMode, smoothWheel: false }), true);
    assert.deepEqual(direct, inputs.slice(0, index + 1));
  }
  assert.equal(env.clock.frames.size, 0);
  env.clock.frame(250);
  assert.deepEqual(direct, inputs);
  env.controller.dispose();
});

test('large notches start immediately and distribute the full distance across paints at different refresh rates', () => {
  for (const frameTime of [8, 16, 32]) {
    const env = readingSetup({ smoothMotion: true });
    const wheel = deltaY => env.controller.wheel({ target: 'one', deltaY, smoothWheel: true });
    const distance = () => env.messages.reduce((total, message) => total + message.deltaY, 0);
    wheel(120);
    assert.equal(env.messages.length, 1);
    assert.ok(env.messages[0].deltaY > 0 && env.messages[0].deltaY < 120);
    wheel(120);
    assert.equal(env.clock.frames.size, 1);
    while (env.clock.now < 80) env.clock.frame(frameTime);
    assert.ok(distance() < 240, 'smoothing continues beyond the previous 80 ms animation');
    while (env.clock.now < 160) env.clock.frame(frameTime);
    const steps = env.messages.map(message => message.deltaY);
    assert.ok(steps.length > 2 && steps.every(step => step > 0 && Number.isInteger(step)));
    assert.equal(distance(), 240);
    assert.deepEqual(env.activity, ['one']);
    assert.equal(env.clock.frames.size, 0);
    wheel(2.75);
    assert.equal(env.messages.at(-1).deltaY, 2.75);
    env.controller.dispose();
  }
});

test('smooth scrolling distributes medium fractional deltas and the off setting applies them immediately', () => {
  for (const deltaY of [52.25, -52.25]) {
    const env = readingSetup({ smoothMotion: true });
    const wheel = smoothWheel => env.controller.wheel({ target: 'one', deltaY, smoothWheel });
    assert.equal(wheel(false), true);
    assert.deepEqual(env.messages.map(message => message.deltaY), [deltaY]);
    env.clock.frame(160);
    assert.equal(env.messages.length, 1);
    env.messages.length = 0;

    assert.equal(wheel(true), true);
    assert.equal(env.messages.length, 1);
    assert.ok(Math.abs(env.messages[0].deltaY) < Math.abs(deltaY));
    while (env.clock.now < 320) env.clock.frame(16);
    const steps = env.messages.map(message => message.deltaY);
    assert.ok(steps.length > 1 && steps.every(step => Math.sign(step) === Math.sign(deltaY)));
    assert.equal(steps.reduce((total, step) => total + step, 0), deltaY);
    assert.equal(env.clock.frames.size, 0);
    env.controller.dispose();
  }
});

test('fine input in the same direction joins an active smooth scroll without a jump', () => {
  const env = readingSetup({ smoothMotion: true });
  const wheel = deltaY => env.controller.wheel({ target: 'one', deltaY, smoothWheel: true });
  const distance = () => env.messages.reduce((total, message) => total + message.deltaY, 0);
  wheel(120);
  env.clock.frame(16);
  const beforeFineInput = distance();
  assert.ok(beforeFineInput > 0 && beforeFineInput < 120);

  wheel(4);
  wheel(2.75);
  assert.equal(distance(), beforeFineInput, 'fine input does not flush the undrawn distance');
  env.clock.frame(16);
  assert.ok(distance() > beforeFineInput && distance() < 126.75);
  for (let elapsed = 0; elapsed < 160; elapsed += 16) env.clock.frame(16);
  assert.equal(distance(), 126.75);
  assert.equal(env.clock.frames.size, 0);
  env.controller.dispose();
});

test('smooth scrolling resumes over several paints after a missed frame', () => {
  const env = readingSetup({ smoothMotion: true });
  const distance = () => env.messages.reduce((total, message) => total + message.deltaY, 0);
  let callbackDelay = 0;
  env.context.performance = { now: () => env.clock.now + callbackDelay };
  env.controller.wheel({ target: 'one', deltaY: 120, smoothWheel: true });
  env.clock.frame(16);
  const regularStep = env.messages.at(-1).deltaY;

  callbackDelay = 32;
  env.clock.frame(16);
  assert.ok(env.messages.at(-1).deltaY <= regularStep, 'time spent in other callbacks does not change the paint timestamp');
  callbackDelay = 0;
  const beforeGap = distance();
  const lastStep = env.messages.at(-1).deltaY;

  env.clock.frame(192);
  assert.ok(distance() > beforeGap && distance() < 120);
  assert.ok(env.messages.at(-1).deltaY <= 2 * lastStep, 'a delayed paint moves at most about two regular paints');
  for (let elapsed = 0; elapsed < 160; elapsed += 16) env.clock.frame(16);
  assert.equal(distance(), 120);
  assert.equal(env.clock.frames.size, 0);
  env.controller.dispose();
});

test('a smooth scroll reverses immediately and drops pending movement in the old direction', () => {
  for (const reversedDelta of [-5, -120]) {
    const env = readingSetup({ smoothMotion: true });
    const wheel = deltaY => env.controller.wheel({ target: 'one', deltaY, smoothWheel: true });
    wheel(120);
    env.clock.frame(16);
    const sentBeforeReverse = env.messages.length;
    const distanceBeforeReverse = env.messages.reduce((total, message) => total + message.deltaY, 0);
    assert.ok(distanceBeforeReverse > 0 && distanceBeforeReverse < 120);

    wheel(reversedDelta);
    const immediate = env.messages.slice(sentBeforeReverse).map(message => message.deltaY);
    assert.equal(immediate.length, 1);
    assert.ok(immediate[0] < 0);
    if (reversedDelta === -5) assert.equal(immediate[0], reversedDelta);
    for (let elapsed = 0; elapsed < 160; elapsed += 16) env.clock.frame(16);
    const steps = env.messages.slice(sentBeforeReverse).map(message => message.deltaY);
    assert.ok(steps.every(step => step < 0));
    assert.equal(steps.reduce((total, step) => total + step, 0), reversedDelta);
    assert.equal(env.clock.frames.size, 0);
    env.controller.dispose();
  }
});

test('wheel motion respects reduced motion, unit changes, and cancellation before the next paint', () => {
  const env = readingSetup({ smoothMotion: true });
  const wheel = (deltaY, deltaMode = 0) => env.controller.wheel({ target: 'one', deltaY, deltaMode });
  wheel(-120);
  wheel(3, 1);
  assert.equal(env.messages.filter(message => message.deltaMode === 0).reduce((sum, step) => sum + step.deltaY, 0), -120);
  assert.equal(env.messages.at(-1).deltaY, 1);
  env.motion.matches = false;
  const sentBeforeReducedMotion = env.messages.length;
  env.clock.frame(8);
  assert.equal(env.messages.length, sentBeforeReducedMotion, 'enabling reduced motion drops the undrawn tail');
  assert.equal(env.clock.frames.size, 0);
  wheel(120);
  assert.equal(env.messages.at(-1).deltaY, 120);
  env.motion.matches = true;
  wheel(120);
  const sent = env.messages.length;
  env.controller.clearWheel();
  env.clock.frame(80);
  assert.equal(env.messages.length, sent);
  assert.equal(env.clock.frames.size, 0);
  env.controller.dispose();
});

test('a smooth scroll tail cannot cross into a different page in the same frame', () => {
  const env = readingSetup({ smoothMotion: true });
  const wheel = () => env.controller.wheel({ target: 'one', deltaY: 120 });
  wheel();
  assert.equal(env.messages.length, 1);
  env.report('one', 'recommended', 'replacement-page');
  env.clock.frame(16);
  assert.equal(env.messages.length, 1);
  assert.equal(env.clock.frames.size, 0);
  wheel();
  assert.equal(env.messages.at(-1).wheelScope, 'replacement-page');
  env.controller.dispose();
});

test('the remainder of a notch stays with its original visible frames', () => {
  const env = readingSetup({ smoothMotion: true });
  env.visible.delete('two');
  const wheel = () => env.controller.wheel({ target: ['recommended'], deltaY: 120 });
  wheel();
  assert.deepEqual(env.messages.map(message => message.columnId), ['one']);
  env.visible.add('two');
  env.clock.frame(16);
  assert.deepEqual(env.messages.map(message => message.columnId), ['one', 'one']);
  const oldFrame = env.frames.get('one');
  env.frames.set('one', { postMessage: oldFrame.postMessage });
  env.report('one', 'recommended');
  env.clock.frame(16);
  assert.equal(env.messages.length, 2);
  assert.equal(env.clock.frames.size, 0, 'the animation ends when none of its original recipients remain');
  wheel();
  assert.deepEqual(env.messages.slice(2).map(message => message.columnId), ['one', 'two']);
  env.controller.dispose();
});

test('wheel reversals and unit changes retain their order, and a new target discards an old pending delta', () => {
  const env = readingSetup();
  env.controller.wheel({ target: 'one', deltaY: 100 });
  env.controller.wheel({ target: 'one', deltaY: 10 });
  env.controller.wheel({ target: 'one', deltaY: -20 });
  env.controller.wheel({ target: 'one', deltaY: -5 });
  env.controller.wheel({ target: 'one', deltaY: 3, deltaMode: 1 });
  env.clock.frame(16);
  assert.deepEqual(env.messages.map(message => [message.deltaY, message.deltaMode]), [[100, 0], [10, 0], [-20, 0], [-5, 0], [3, 1]]);
  env.motion.matches = true;
  env.controller.wheel({ target: 'one', deltaY: 200 });
  env.controller.wheel({ target: 'one', deltaY: 30 });
  env.controller.wheel({ target: 'two', deltaY: 40 });
  env.clock.frame(16);
  assert.deepEqual(env.messages.slice(5).map(message => message.columnId), ['one', 'two']);
  assert.ok(env.messages[5].deltaY > 0 && env.messages[5].deltaY < 200);
  assert.equal(env.messages[6].deltaY, 40);
  env.controller.dispose();
});

test('multiple groups form a unique visible union for reading and wheel input with per-frame group guards', async () => {
  const env = readingSetup();
  const target = ['recommended', 'following', 'recommended'];
  const move = env.controller.move({ target, mode: 'top' });
  assert.deepEqual(env.messages.map(message => [message.columnId, message.group]), [['one', 'recommended'], ['two', 'recommended'], ['following', 'following']]);
  await env.clock.advance(300); await move;
  env.messages.length = 0;
  env.controller.wheel({ target, deltaY: 10 });
  env.controller.wheel({ target: ['following', 'recommended'], deltaY: 20 });
  env.clock.frame(16);
  assert.deepEqual(env.messages.map(message => message.deltaY), [10, 10, 10, 20, 20, 20]);
  env.messages.length = 0;
  assert.equal(env.controller.wheel({ target: [], deltaY: 30 }), false);
  await env.controller.move({ target: [], mode: 'top' });
  assert.deepEqual(env.messages, []);
  env.controller.dispose();
});

test('wheel batches recheck visibility and drafts and skip unmounted columns', () => {
  const env = readingSetup({ smoothMotion: true });
  env.visible.delete('one');
  env.state.columnComposing.two = true;
  env.controller.wheel({ target: 'all', deltaY: 120 });
  assert.deepEqual(env.messages.map(message => message.columnId), ['following']);
  env.controller.wheel({ target: 'all', deltaY: 120 });
  env.frames.delete('following');
  env.clock.frame(16);
  assert.equal(env.messages.length, 1);
  env.controller.dispose();
});

test('unanimated wheel input measures only its candidates at input time and cannot move a newly visible column later', () => {
  const env = readingSetup();
  const rack = env.document.createElement('div');
  rack.className = 'rd-rack';
  rack.getBoundingClientRect = () => ({ left: 0, right: 300, top: 0, bottom: 600 });
  const measured = [];
  let scrollLeft = 0;
  for (const [index, column] of env.state.columns.entries()) {
    const element = env.document.createElement('div');
    element.dataset.columnId = column.id;
    element.getBoundingClientRect = () => {
      measured.push(column.id);
      const left = index * 300 - scrollLeft;
      return { left, right: left + 300, top: 0, bottom: 600 };
    };
    rack.appendChild(element);
  }
  env.document.body.appendChild(rack);
  env.controller.getVisibleIds = env.api.visibleColumnIds;

  const wheel = deltaY => env.controller.wheel({ target: ['recommended'], deltaY, smoothWheel: false });
  wheel(20);
  wheel(40);
  scrollLeft = 300;
  env.clock.frame(250);

  assert.deepEqual(measured, ['one', 'two', 'one', 'two']);
  assert.deepEqual(env.messages.map(({ columnId, deltaY }) => [columnId, deltaY]), [['one', 20], ['one', 40]]);
  wheel(-6.5);
  assert.equal(env.messages.at(-1).columnId, 'two');
  assert.equal(env.messages.at(-1).deltaY, -6.5);
  env.controller.dispose();
});

test('queued wheel input is cancelled on workspace changes, hiding, pagehide and disposal', () => {
  for (const cause of ['workspace', 'hidden', 'pagehide', 'dispose']) {
    const env = readingSetup({ smoothMotion: true });
    env.controller.wheel({ target: 'group:recommended', deltaY: 120 });
    assert.equal(env.messages.length, 2);
    env.messages.length = 0;
    env.controller.wheel({ target: 'group:recommended', deltaY: 30 });
    if (cause === 'workspace') { env.state.activeWorkspaceId = 'new'; env.controller.syncState(); }
    if (cause === 'hidden') { env.document.hidden = true; env.document.dispatchEvent(new env.dom.Event('visibilitychange')); }
    if (cause === 'pagehide') env.window.emit('pagehide');
    if (cause === 'dispose') env.controller.dispose();
    env.clock.frame(16);
    assert.equal(env.messages.length, 0, cause);
    assert.equal(env.clock.frames.size, 0);
    assert.equal(env.clock.timers.size, 0);
    env.controller.dispose();
  }
});

test('wheel input takes over a pending top command, and a later top command cancels queued wheel input', async () => {
  const env = readingSetup();
  const firstTop = env.controller.move({ target: 'one', mode: 'top' });
  env.controller.wheel({ target: 'one', deltaY: 20 });
  env.controller.wheel({ target: 'one', deltaY: 20 });
  env.clock.frame(16);
  await firstTop;
  assert.deepEqual(env.messages.map(message => message.type), [PREFIX + 'navigate', PREFIX + 'scroll', PREFIX + 'scroll']);
  assert.deepEqual(env.messages.slice(1).map(message => message.deltaY), [20, 20]);
  assert.equal(env.views.at(-1).busy, false);
  env.motion.matches = true;
  env.controller.wheel({ target: 'one', deltaY: 120 });
  env.controller.wheel({ target: 'one', deltaY: 80 });
  const top = env.controller.move({ target: 'one', mode: 'top' });
  env.clock.frame(16);
  await env.clock.advance(300); await top;
  assert.equal(env.messages.length, 5);
  assert.ok(env.messages.at(-2).deltaY > 0 && env.messages.at(-2).deltaY < 120, 'only the smooth scroll lead was sent');
  assert.equal(env.messages.at(-1).mode, 'top');
  env.controller.dispose();
});

test('a same-origin top command cannot arrive after a subsequent direct wheel movement', async () => {
  const env = readingSetup();
  const frame = env.frames.get('one');
  let top = 800;
  const postMessage = frame.postMessage;
  frame.postMessage = (data, origin) => {
    if (data.type === PREFIX + 'navigate') env.clock.setTimeout(() => { top = 0; }, 10);
    postMessage(data, origin);
  };
  frame.YomikuiHomeRefresh = {
    navigateFrame(source, action) {
      assert.equal(source, env.window);
      assert.equal(action.mode, 'top');
      top = 0;
      return { status: 'moved' };
    },
    scrollFrame(source, { deltaY }) { top += deltaY; return true; },
  };
  const toTop = env.controller.move({ target: 'one', mode: 'top' });
  env.controller.wheel({ target: 'one', deltaY: 120, smoothWheel: false });
  await env.clock.advance(300);
  await toTop;
  assert.equal(top, 120);
  assert.equal(env.messages.length, 0);
  env.controller.dispose();
});

test('panel wheel forwarding preserves native settings, zoom, horizontal gestures and panel overflow', () => {
  const env = setup();
  const panel = env.document.createElement('section');
  panel.innerHTML = '<button>先頭</button><select><option>おすすめ</option></select><input type="range">';
  env.document.body.appendChild(panel);
  const actions = [];
  const dispose = env.api.installWheel(panel, action => { actions.push(clone(action)); return true; });
  const send = (target, values = {}) => {
    const event = new env.dom.Event('wheel', { bubbles: true, cancelable: true });
    Object.assign(event, { deltaY: 120, deltaX: 0, deltaMode: 0, ...values });
    target.dispatchEvent(event);
    return event;
  };
  assert.equal(send(panel.querySelector('button'), { deltaY: 2.5 }).defaultPrevented, true);
  assert.deepEqual(actions, [{ deltaY: 2.5, deltaMode: 0 }]);
  for (const values of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { deltaX: 200 }, { deltaY: 0 }]) assert.equal(send(panel, values).defaultPrevented, false);
  for (const selector of ['select', 'input']) assert.equal(send(panel.querySelector(selector)).defaultPrevented, false);
  Object.defineProperties(panel, { scrollHeight: { value: 200 }, clientHeight: { value: 100 } });
  assert.equal(send(panel).defaultPrevented, false);
  assert.equal(actions.length, 1);
  dispose();
  send(panel.querySelector('button'));
  assert.equal(actions.length, 1);
});

test('reading groups address the current content instead of the saved column type', async () => {
  const env = readingSetup();
  env.report('two', 'search');
  env.report('following', 'recommended');
  const recommended = env.controller.move({ target: 'group:recommended', mode: 'top' });
  assert.deepEqual(env.messages.map(message => message.columnId), ['one', 'following']);
  assert.ok(env.messages.every(message => message.group === 'recommended'));
  await env.clock.advance(300); await recommended;
  env.report('one', 'following');
  const following = env.controller.move({ target: 'group:following', mode: 'top' });
  assert.deepEqual(env.messages.slice(2).map(message => message.columnId), ['one']);
  await env.clock.advance(300); await following;
  const top = env.controller.move({ target: 'group:search', mode: 'top' });
  assert.deepEqual(env.messages.slice(3).map(message => message.columnId), ['two']);
  assert.equal(env.messages[3].mode, 'top');
  await env.clock.advance(300); await top;
  env.visible.delete('two');
  await env.controller.move({ target: 'group:search', mode: 'top' });
  assert.equal(env.messages.length, 4, 'an empty group never falls back to all columns');
  env.controller.dispose();
});

test('context reports validate the actual frame and unknown or replaced frames cannot join a group', async () => {
  const env = readingSetup();
  const data = { type: PREFIX + 'context', columnId: 'one', kind: 'search' };
  for (const event of [
    { source: {}, origin: 'https://x.com', data },
    { source: env.frames.get('one'), origin: 'https://evil.example', data },
    { source: env.frames.get('one'), origin: 'https://x.com', data: { ...data, kind: 'invented' } },
    { source: env.frames.get('two'), origin: 'https://x.com', data },
  ]) env.window.emit('message', event);
  assert.equal(env.controller.kinds().one, 'recommended');
  const requests = env.contextRequests.length;
  env.controller.syncState();
  assert.equal(env.contextRequests.length, requests, 'unchanged store updates do not keep querying frames');
  const previous = env.frames.get('one');
  env.frames.set('one', { postMessage() {} });
  env.controller.syncState();
  env.window.emit('message', { source: previous, origin: 'https://x.com', data });
  assert.equal(env.controller.kinds().one, null);
  await env.controller.move({ target: 'group:search', mode: 'top' });
  assert.equal(env.messages.length, 0);
  const replacement = env.frames.get('one');
  replacement.postMessage = data => {
    if (data.type === PREFIX + 'describe') env.window.emit('message', { source: replacement, origin: 'https://x.com', data: { type: PREFIX + 'context', columnId: 'one', kind: 'search' } });
  };
  env.window.emit('message', { source: replacement, origin: 'https://x.com', data: { type: 'yomikui-frame-ready', columnId: 'one' } });
  assert.equal(env.controller.kinds().one, 'search', 'a later frame-ready signal recovers a probe sent before startup');
  env.controller.dispose();
});

test('one reading action addresses only visible native columns and includes Following', async () => {
  const env = readingSetup();
  const run = env.controller.move({ mode: 'top' });
  assert.deepEqual(env.messages.map(message => message.columnId), ['one', 'two', 'following']);
  await env.controller.move({ mode: 'top' });
  assert.equal(env.messages.length, 3, 'a rapid second action is not queued');
  await env.clock.advance(300);
  await run;
  assert.equal(env.views.at(-1).message, '移動 3列');
  assert.deepEqual(env.activity, ['one', 'two', 'following']);
  assert.equal(env.clock.timers.size, 0);
  env.controller.dispose();
});

test('returning to the top uses the current all-visible or individual target', async () => {
  const env = readingSetup();
  const all = env.controller.move({ mode: 'top' });
  assert.deepEqual(env.messages.map(message => message.columnId), ['one', 'two', 'following']);
  assert.ok(env.messages.every(message => message.mode === 'top'));
  await env.clock.advance(300);
  await all;
  const selected = env.controller.move({ target: 'two', mode: 'top' });
  assert.deepEqual(env.messages.slice(3).map(message => message.columnId), ['two']);
  await env.clock.advance(300);
  await selected;
  assert.equal(env.views.at(-1).message, '移動 1列');
  env.controller.dispose();
});

test('a chosen column that leaves the screen never falls back to moving other columns', async () => {
  const env = readingSetup();
  env.visible.delete('one');
  await env.controller.move({ target: 'one', mode: 'top' });
  assert.equal(env.messages.length, 0);
  assert.match(env.views.at(-1).message, /画面内/);
  const run = env.controller.move({ target: 'two', mode: 'top' });
  await env.clock.advance(300);
  await run;
  assert.deepEqual(env.messages.map(message => message.columnId), ['two']);
  assert.equal(env.messages[0].mode, 'top');
  env.controller.dispose();
});

test('reading skips composing or unmounted columns without trying to mount or retry them', async () => {
  const env = readingSetup();
  env.state.columnComposing.one = true;
  env.frames.delete('two');
  const run = env.controller.move({ mode: 'top' });
  await env.clock.advance(300);
  await run;
  assert.deepEqual(env.messages.map(message => message.columnId), ['following']);
  assert.deepEqual(env.views.at(-1).results.map(result => result.status), ['skipped', 'skipped', 'moved']);
  env.controller.dispose();
});

test('spoofed navigation results are ignored and a missing frame response has a bounded timeout', async () => {
  const env = readingSetup({ quiet: true });
  const run = env.controller.move({ target: 'one', mode: 'top' });
  const response = { source: env.frames.get('one'), origin: 'https://x.com', data: { ...env.messages[0], type: PREFIX + 'navigated', status: 'moved' } };
  for (const event of [
    { ...response, source: {} }, { ...response, origin: 'https://evil.example' },
    { ...response, data: { ...response.data, columnId: 'two' } },
    { ...response, data: { ...response.data, requestId: 'stale' } },
    { ...response, data: { ...response.data, status: 'invented' } },
  ]) env.window.emit('message', event);
  assert.equal(env.views.at(-1).busy, true);
  await env.clock.advance(1200);
  await run;
  assert.equal(env.views.at(-1).results[0].reason, 'timeout');
  assert.equal(env.messages.length, 1);
  assert.equal(env.clock.timers.size, 0);
  env.controller.dispose();
});

for (const cause of ['workspace', 'hidden', 'pagehide', 'dispose']) {
  test(`reading cancellation on ${cause} releases all deadlines`, async () => {
    const env = readingSetup({ quiet: true });
    const run = env.controller.move({ mode: 'top' });
    if (cause === 'workspace') { env.state.activeWorkspaceId = 'new'; env.controller.syncState(); }
    if (cause === 'hidden') { env.document.hidden = true; env.document.dispatchEvent(new env.dom.Event('visibilitychange')); }
    if (cause === 'pagehide') env.window.emit('pagehide');
    if (cause === 'dispose') env.controller.dispose();
    await run;
    assert.equal(env.clock.timers.size, 0);
    assert.equal(env.controller.pending.size, 0);
    env.controller.dispose();
    assert.ok([...env.window.listeners.values()].every(listeners => listeners.length === 0));
  });
}

test('rack visibility excludes the preload margin, clipped rows and zero-size columns', () => {
  const env = setup();
  const rack = env.document.createElement('div');
  rack.className = 'rd-rack';
  rack.getBoundingClientRect = () => ({ left: 60, right: 900, top: 20, bottom: 800 });
  const bounds = [
    ['left', 0, 50, 20, 800], ['visible', 60, 400, 20, 800],
    ['partial', 850, 1100, 20, 800], ['preloaded', 1000, 1300, 20, 800],
    ['below', 60, 400, 810, 1000], ['empty', 400, 400, 20, 800],
    ['rounding-sliver', 899.96, 1200, 20, 800],
  ];
  for (const [id, left, right, top, bottom] of bounds) {
    const element = env.document.createElement('div');
    element.setAttribute('data-column-id', id);
    element.getBoundingClientRect = () => ({ left, right, top, bottom, width: right - left, height: bottom - top });
    rack.appendChild(element);
  }
  env.document.body.appendChild(rack);
  assert.deepEqual([...env.api.visibleColumnIds()], ['visible', 'partial']);
});

function positionSetup() {
  const env = setup();
  const panel = env.document.createElement('section');
  const handle = env.document.createElement('button');
  panel.appendChild(handle);
  env.document.body.appendChild(panel);
  let panelHeight = 280;
  Object.defineProperty(panel, 'offsetWidth', { get: () => Math.min(286, env.window.innerWidth - 16) });
  Object.defineProperty(panel, 'offsetHeight', { get: () => panelHeight });
  handle.focus = () => {};
  handle.setPointerCapture = () => {};
  handle.releasePointerCapture = () => {};
  const commits = [];
  const position = new env.api.PanelPosition({ panel, handle, position: {}, onCommit: value => commits.push(clone(value)) });
  const emit = (type, fields) => {
    const event = new env.dom.Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, fields);
    handle.dispatchEvent(event);
  };
  const pointer = (type, x, y, id = 1) => emit(type, { clientX: x, clientY: y, pointerId: id, button: 0 });
  return { ...env, panel, handle, commits, position, emit, pointer, setHeight: value => { panelHeight = value; } };
}

test('panel dragging clamps to the viewport, shields frames and saves only a completed drag', async () => {
  const env = positionSetup();
  assert.equal(env.panel.style.left, '357px');
  assert.equal(env.panel.style.top, '260px');
  env.pointer('pointerdown', 360, 270);
  assert.equal(env.document.body.children.length, 2, 'the drag shield covers underlying frames');
  env.pointer('pointermove', 362, 271);
  env.pointer('pointerup', 362, 271);
  assert.equal(env.commits.length, 0);
  assert.equal(env.document.body.children.length, 1);
  env.pointer('pointerdown', 360, 270);
  env.pointer('pointermove', -5000, -5000);
  env.pointer('pointerup', -5000, -5000);
  assert.equal(env.panel.style.left, '8px');
  assert.equal(env.panel.style.top, '8px');
  assert.deepEqual(env.commits, [{ x: 0, y: 0 }]);
  // Reversing direction immediately moves the panel without getting stuck at edges
  env.pointer('pointerdown', 10, 10);
  env.pointer('pointermove', -1000, -1000); // Hit top-left edge
  assert.equal(env.panel.style.left, '8px');
  assert.equal(env.panel.style.top, '8px');
  env.pointer('pointermove', -995, -995); // Move 5px inwards
  assert.equal(env.clock.frames.size, 1);
  env.clock.frame(16);
  assert.equal(env.panel.style.transform, 'translate3d(5px, 5px, 0)');
  assert.equal(env.panel.style.left, '8px', 'moving the pointer does not relayout the panel');
  env.pointer('pointerup', -995, -995);
  // Double-clicking immediately after dragging is ignored to avoid accidental reset
  env.emit('dblclick', { button: 0 });
  assert.equal(env.panel.style.left, '13px');
  // Double-clicking after drag settles resets position to viewport center
  await env.clock.advance(600);
  env.emit('dblclick', { button: 0 });
  assert.equal(env.panel.style.left, '357px');
  assert.equal(env.panel.style.top, '260px');
  assert.deepEqual(env.commits.at(-1), { x: null, y: null });
  env.position.dispose();
});

test('a drag paints the latest pointer once per frame and saves the release position before a pending paint', () => {
  const env = positionSetup();
  env.pointer('pointerdown', 710, 520);
  env.pointer('pointermove', 680, 500);
  env.pointer('pointermove', 608, 422);
  assert.equal(env.clock.frames.size, 1);
  assert.equal(env.panel.style.left, '357px');
  env.clock.frame(8);
  assert.equal(env.panel.style.transform, 'translate3d(-102px, -98px, 0)');
  env.pointer('pointermove', 590, 401);
  env.pointer('pointerup', 580, 400);
  assert.equal(env.clock.frames.size, 0);
  assert.equal(env.panel.style.transform, '');
  assert.equal(env.panel.style.left, '227px');
  assert.equal(env.panel.style.top, '140px');
  assert.equal(env.commits.length, 1);
  env.position.dispose();
});

test('Escape, lost capture and disposal cancel dragging without persisting a partial move', () => {
  for (const cause of ['escape', 'capture', 'dispose']) {
    const env = positionSetup();
    const before = env.panel.style.left;
    env.pointer('pointerdown', 710, 520);
    env.pointer('pointermove', 100, 100);
    env.clock.frame(8);
    env.pointer('pointermove', 80, 80);
    if (cause === 'escape') env.emit('keydown', { key: 'Escape' });
    if (cause === 'capture') env.pointer('lostpointercapture', 100, 100);
    if (cause === 'dispose') env.position.dispose();
    assert.equal(env.panel.style.left, before);
    assert.equal(env.panel.style.transform, '');
    assert.equal(env.clock.frames.size, 0);
    assert.equal(env.commits.length, 0);
    assert.equal(env.document.body.children.length, 1);
    env.position.dispose();
    assert.ok(env.observers.every(observer => observer.disconnected));
  }
});

test('keyboard movement and viewport or panel resizing keep controls reachable', () => {
  const centered = positionSetup();
  centered.window.innerWidth = 600;
  centered.window.innerHeight = 500;
  centered.window.emit('resize');
  assert.equal(centered.panel.style.left, '157px');
  assert.equal(centered.panel.style.top, '110px');
  centered.setHeight(180);
  centered.observers[0].callback();
  assert.equal(centered.panel.style.top, '160px', 'an unmoved panel stays centered when its height changes');
  centered.position.dispose();

  const env = positionSetup();
  env.emit('keydown', { key: 'ArrowLeft', shiftKey: false });
  assert.equal(env.panel.style.left, '347px');
  assert.equal(env.commits.length, 1);
  env.window.innerWidth = 320;
  env.window.innerHeight = 400;
  env.window.emit('resize');
  assert.ok(parseFloat(env.panel.style.left) + env.panel.offsetWidth <= 312);
  assert.ok(parseFloat(env.panel.style.top) + env.panel.offsetHeight <= 392);
  env.setHeight(180);
  env.observers[0].callback();
  assert.ok(parseFloat(env.panel.style.top) + env.panel.offsetHeight <= 392);
  env.position.dispose();
});

test('viewport changes during a drag clamp the next paint and release to the current bounds', () => {
  const env = positionSetup();
  env.pointer('pointerdown', 360, 270);
  env.pointer('pointermove', 340, 250);
  env.window.innerWidth = 400;
  env.window.innerHeight = 500;
  env.window.emit('resize');
  env.clock.frame(16);
  env.pointer('pointerup', 332, 240);
  assert.equal(env.panel.style.left, '98px');
  assert.equal(env.panel.style.top, '202px');
  assert.equal(env.commits.length, 1);
  assert.equal(env.clock.frames.size, 0);
  env.position.dispose();
});

test('a dragged header stays in place when folding or status text changes the panel height', () => {
  const env = positionSetup();
  env.pointer('pointerdown', 360, 270);
  env.pointer('pointermove', 200, 150);
  env.pointer('pointerup', 200, 150);
  const original = { left: env.panel.style.left, top: env.panel.style.top };
  env.setHeight(180);
  env.observers[0].callback();
  assert.equal(env.panel.style.left, original.left);
  assert.equal(env.panel.style.top, original.top);
  env.position.dispose();
  const reloaded = new env.api.PanelPosition({ panel: env.panel, handle: env.handle, position: env.commits.at(-1), onCommit() {} });
  assert.equal(env.panel.style.top, original.top);
  reloaded.dispose();
});

test('panel preferences persist locally in order and normalize invalid values', async () => {
  const env = setup();
  assert.deepEqual(clone(await env.api.loadPreferences()), { x: null, y: null, hideEmpty: true, smoothWheel: true, color: 'bluegray', transparency: 0, minimized: {} });
  env.saved.yomikui_floating_controls_v1 = { x: .3, y: .6, collapsed: true, mode: 'page' };
  assert.deepEqual(clone(await env.api.loadPreferences()), { x: .3, y: .6, hideEmpty: true, smoothWheel: true, color: 'bluegray', transparency: 0, minimized: {} }, 'older preferences retain the position and use the default scroll setting');
  env.saved.yomikui_floating_controls_v1 = { x: .3, y: .6, mode: 'page', minimized: true };
  assert.deepEqual(clone(await env.api.loadPreferences()).minimized, { default: true }, 'legacy boolean minimized state migrates to default workspace');
  const first = env.api.savePreferences({ x: -20, y: 3, collapsed: true, mode: 'page', hideEmpty: true, smoothWheel: 'false', color: 'invalid', transparency: 110, minimized: { ws1: true, ws2: false, bad: 'ignore' } });
  const last = env.api.savePreferences({ x: .4, y: .2, collapsed: false, mode: 'post', hideEmpty: true, smoothWheel: false, color: 'lavender', transparency: 35, minimized: { ws1: false, ws3: true } });
  await Promise.all([first, last]);
  assert.deepEqual(env.writes[0].yomikui_floating_controls_v1, { x: 0, y: 1, hideEmpty: true, smoothWheel: true, color: 'bluegray', transparency: 80, minimized: { ws1: true, ws2: false } });
  assert.deepEqual(clone(await env.api.loadPreferences()), { x: .4, y: .2, hideEmpty: true, smoothWheel: false, color: 'lavender', transparency: 35, minimized: { ws1: false, ws3: true } });
  for (const transparency of [-20, NaN, Infinity, '60']) assert.equal(env.api.preferences({ transparency }).transparency, 0);
  for (const color of ['invalid', '__proto__', 'toString', '#123456', null]) assert.equal(env.api.preferences({ color }).color, 'bluegray');
});

test('the floating helper is included before the dashboard and is safe to load twice', () => {
  const env = setup();
  vm.runInContext(source, env.context);
  assert.equal(env.context.YomikuiFloatingControls, env.api);
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  const entry = manifest.content_scripts.find(script => script.js.includes('contentDeck.js'));
  assert.ok(entry.js.indexOf('floatingControls.js') > entry.js.indexOf('homeScroll.js'));
  assert.ok(entry.js.indexOf('floatingControls.js') < entry.js.indexOf('contentDeck.js'));
});

test('panel CSS survives the shipped dashboard stylesheet cleanup without duplicate styles', async () => {
  const env = setup();
  const deck = readFileSync(new URL('../contentDeck.js', import.meta.url), 'utf8');
  const start = deck.indexOf('function swe(){');
  const end = deck.indexOf('function lwe(){', start);
  assert.ok(start > 0 && end > start);
  Object.assign(env.context, {
    P4: 'Yomikui', owe() {}, Hee: '#yomikui-root { display: flex; }',
    MutationObserver: env.dom.MutationObserver,
    chrome: { runtime: { getURL: value => value } },
  });
  vm.runInContext(deck.slice(start, end), env.context);
  const maintenance = env.context.swe();
  const core = env.document.getElementById('yomikui-styles');
  const original = core.textContent;
  try {
    assert.equal(env.api.installStyles(), true);
    assert.ok(core.textContent.startsWith(original));
    assert.match(core.textContent, /#yomikui-root \.yomikui-floating-panel\{position:fixed/);
    const installed = core.textContent;
    env.api.installStyles();
    assert.equal(core.textContent, installed, 'mounting again must not duplicate the rules');
    const separate = env.document.createElement('style');
    separate.textContent = '.unprotected { position: fixed; }';
    env.document.body.appendChild(separate);
    env.document.head.appendChild(env.document.createElement('meta'));
    await settle();
    assert.equal(separate.isConnected, false, 'the real cleanup must run in this test');
    assert.equal(core.isConnected, true);
    assert.equal(core.textContent, installed);
    assert.equal(env.document.querySelectorAll('style').length, 1);
  } finally {
    maintenance.headObserver.disconnect();
    maintenance.titleObserver?.disconnect();
  }
});

test('frame lifecycle events only measure the reporting column instead of scanning the entire rack', () => {
  const env = readingSetup();
  const rack = env.document.createElement('div');
  rack.className = 'rd-rack';
  rack.getBoundingClientRect = () => ({ left: 0, right: 900, top: 0, bottom: 600 });
  const measured = [];
  for (const [index, column] of env.state.columns.entries()) {
    const element = env.document.createElement('div');
    element.setAttribute('data-column-id', column.id);
    element.getBoundingClientRect = () => {
      measured.push(column.id);
      return { left: index * 300, right: (index + 1) * 300, top: 0, bottom: 600 };
    };
    rack.appendChild(element);
  }
  env.document.body.appendChild(rack);
  env.controller.getVisibleIds = env.api.visibleColumnIds;
  env.window.emit('message', {
    source: env.frames.get('two'), origin: 'https://x.com',
    data: { type: 'yomikui-path-change', columnId: 'two' },
  });
  assert.deepEqual(measured, ['two']);
  env.controller.dispose();
});
