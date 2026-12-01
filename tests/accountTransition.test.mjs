import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { Clock } from './helpers.mjs';

const source = readFileSync(new URL('../accountTransition.js', import.meta.url), 'utf8');
const origin = 'https://x.com';
const account = { screenName: 'other', name: 'Other account' };

function createFrame(id, options = {}) {
  const messages = [];
  const frame = { postMessage: (data, targetOrigin) => messages.push({ ...data, targetOrigin }) };
  return { id, frame, visible: true, requiresIdentity: true, origin, messages, ...options };
}

function setup(frames) {
  const clock = new Clock();
  const timeline = [];
  let nonce = 0;
  const context = vm.createContext({ ...clock.globals(), window: clock, crypto: { randomUUID: () => `check-${++nonce}` } });
  vm.runInContext(source, context);
  const controller = context.YomikuiAccountTransition.create({
    getFrames: () => frames,
    onState: next => timeline.push(next?.phase ?? 'shown'),
    reloadColumns: () => timeline.push('reload-columns'),
    onCommit: selected => timeline.push(`commit:${selected.screenName}`),
  });
  return { controller, clock, timeline };
}

function open(controller, entry) {
  return controller.start({ frame: entry.frame, origin: entry.origin, requestId: 'picker', account });
}

function painted(clock) {
  clock.frame(16);
  clock.frame(16);
}

function report(controller, entry, screenName = account.screenName, overrides = {}) {
  const asked = entry.messages.findLast(message => message.type === 'yomikui-request-account-info');
  const data = { type: 'yomikui-account-info-response', requestId: asked?.requestId, account: { screenName } };
  controller.handleMessage({ source: entry.frame, origin: entry.origin, data, ...overrides });
}

function reportReady(controller, entry) {
  controller.handleMessage({ source: entry.frame, origin: entry.origin, data: { type: 'yomikui-frame-ready', columnId: entry.id } });
}

function publish(controller, entry, screenName) {
  return controller.acceptAccount({ source: entry.frame, origin: entry.origin, data: { type: 'yomikui-current-account-info', account: { screenName } } });
}

test('a switch masks the source before clicking and releases all visible columns together', async () => {
  const owner = createFrame('home');
  const search = createFrame('search');
  const chat = createFrame('chat', { requiresIdentity: false });
  const hidden = createFrame('hidden', { visible: false });
  const frames = [owner, search, chat, hidden];
  const { controller, clock, timeline } = setup(frames);

  assert.equal(publish(controller, owner, 'old'), true);
  assert.equal(publish(controller, createFrame('stray'), 'old'), false);
  assert.equal(open(controller, owner), true);
  assert.deepEqual(timeline, ['selecting']);
  clock.frame(16);
  assert.equal(owner.messages.length, 0);
  clock.frame(16);
  assert.deepEqual(owner.messages.map(message => message.type), ['yomikui-select-account', 'yomikui-request-account-info']);
  assert.equal(publish(controller, owner, 'other'), false);

  report(controller, owner, 'other', { origin: 'https://twitter.com' });
  report(controller, owner, 'old');
  report(controller, search, 'other', { data: { type: 'yomikui-account-info-response', requestId: 'check-1', account } });
  assert.deepEqual(timeline, ['selecting']);
  report(controller, owner, 'Other');
  assert.deepEqual(timeline, ['selecting', 'reloading', 'reload-columns']);

  const freshOwner = createFrame('home');
  const freshSearch = createFrame('search');
  const freshChat = createFrame('chat', { requiresIdentity: false });
  frames.splice(0, 3, freshOwner, { ...freshSearch, frame: null }, freshChat);
  await clock.advance(250);
  report(controller, freshOwner);
  reportReady(controller, chat);
  reportReady(controller, freshChat);
  assert.equal(timeline.at(-1), 'reload-columns');

  frames[1] = freshSearch;
  await clock.advance(250);
  report(controller, freshSearch, 'old');
  assert.equal(timeline.at(-1), 'reload-columns');
  report(controller, freshSearch);
  assert.deepEqual(timeline, ['selecting', 'reloading', 'reload-columns', 'commit:other', 'shown']);
  assert.equal(publish(controller, freshSearch, 'other'), true);
  assert.equal(publish(controller, hidden, 'old'), false);
  assert.equal(clock.timers.size, 0);
});

test('a verification timeout can retry the source without clicking the account twice', async () => {
  const owner = createFrame('home');
  const { controller, clock, timeline } = setup([owner]);
  publish(controller, owner, 'old');
  open(controller, owner);
  painted(clock);
  report(controller, owner, 'old');
  await clock.advance(15000);
  assert.equal(timeline.at(-1), 'error');

  assert.equal(controller.retry(), true);
  assert.deepEqual(owner.messages.filter(message => message.type === 'yomikui-select-account').map(message => message.requestId), ['picker']);
  assert.equal(timeline.at(-1), 'selecting');
  report(controller, owner, 'old');
  await clock.advance(15000);
  assert.equal(controller.dismiss(), true);
  assert.equal(timeline.at(-1), 'shown');
});

test('a native selection rejection can be dismissed, but a stale rejection cannot dismiss it', () => {
  const owner = createFrame('home');
  const { controller, clock, timeline } = setup([owner]);
  open(controller, owner);
  painted(clock);
  const event = { source: owner.frame, origin, data: { type: 'yomikui-account-switch-unavailable', requestId: 'prior-picker' } };
  controller.handleMessage(event);
  assert.equal(controller.dismiss(), false);
  event.data.requestId = 'picker';
  controller.handleMessage(event);
  assert.equal(controller.dismiss(), true);
  assert.deepEqual(timeline, ['selecting', 'error', 'shown']);
});

test('recovery after the source disappears requires the target from fresh visible columns', async () => {
  const owner = createFrame('home');
  const replacement = createFrame('home');
  const frames = [owner];
  const { controller, clock, timeline } = setup(frames);
  open(controller, owner);
  painted(clock);
  frames[0] = replacement;
  await clock.advance(15000);
  assert.equal(controller.dismiss(), false);
  assert.equal(controller.retry(), true);
  assert.equal(timeline.at(-1), 'reload-columns');

  const fresh = createFrame('home');
  frames[0] = fresh;
  await clock.advance(250);
  report(controller, fresh, 'old');
  assert.equal(timeline.at(-1), 'reload-columns');
  report(controller, fresh);
  assert.deepEqual(timeline.slice(-2), ['commit:other', 'shown']);
});

test('a confirmed switch keeps the mask on timeout and verifies the next reload generation', async () => {
  const owner = createFrame('home');
  const firstReload = createFrame('home');
  const frames = [owner];
  const { controller, clock, timeline } = setup(frames);
  open(controller, owner);
  painted(clock);
  report(controller, owner);
  frames[0] = firstReload;
  await clock.advance(15000);
  assert.equal(timeline.at(-1), 'error');
  assert.equal(controller.dismiss(), false);

  assert.equal(controller.retry(), true);
  report(controller, firstReload);
  assert.equal(timeline.at(-1), 'reload-columns');
  const retryFrame = createFrame('home');
  frames[0] = retryFrame;
  await clock.advance(250);
  report(controller, retryFrame);
  assert.deepEqual(timeline.slice(-4), ['reloading', 'reload-columns', 'commit:other', 'shown']);
});
