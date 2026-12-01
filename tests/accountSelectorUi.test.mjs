import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

const source = readFileSync(new URL('../accountSelector.js', import.meta.url), 'utf8');

function render(props = {}) {
  const { document, window } = parseHTML(`<html><body>
    <button aria-controls="yomikui-account-selector"><img alt=""></button>
    <section id="yomikui-account-selector"><button>menu item</button></section>
    <p>outside</p>
  </body></html>`);
  const context = vm.createContext({ document, window });
  vm.runInContext(source, context);
  const effects = [];
  const React = { useRef: current => ({ current }), useEffect: effect => effects.push(effect) };
  const element = (type, attributes, key) => ({ type, props: attributes, key });
  const Panel = context.YomikuiAccountSelector.Panel;
  const actions = [];
  const popup = document.querySelector('section');
  const trigger = document.querySelector('button');
  let focused = null;
  Object.defineProperty(document, 'activeElement', { get: () => focused });
  popup.focus = () => { focused = popup; };
  trigger.focus = () => { focused = trigger; };
  const tree = Panel({
    React, jsx: { jsx: element, jsxs: element },
    onSelect: account => actions.push(account.screenName),
    onDismiss: () => actions.push('dismiss'),
    onOpenNative: () => actions.push('manage'),
    ...props,
  });
  tree.props.ref.current = popup;
  const nodes = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    nodes.push(node);
    for (const child of [node.props?.children].flat()) visit(child);
  }
  visit(tree);
  return {
    tree, document, window, popup, trigger, actions,
    node: predicate => nodes.find(predicate),
    mount: () => effects[0](),
    focus: element => { focused = element; },
  };
}

const current = { screenName: 'current', name: 'Current account', current: true };
const alternate = {
  screenName: 'alternate', name: 'Alternate account', current: false, avatarUrl: 'https://pbs.twimg.com/avatar/a.jpg',
};

test('the profile selector shows the active account and lets users select an alternate or open X management', () => {
  const ui = render({ accounts: [current, alternate], anchor: { right: 43, bottom: 700 } });
  assert.equal(ui.tree.props.role, 'dialog');
  assert.equal(ui.tree.props.style['--ya-anchor-right'], '55px');
  assert.equal(ui.tree.props.style['--ya-anchor-bottom'], '700px');
  assert.equal(ui.node(node => node.type === 'h2').props.id, ui.tree.props['aria-labelledby']);
  const activeRow = ui.node(node => node.props?.['aria-current'] === true);
  assert.equal(activeRow.key, current.screenName);
  assert.equal(activeRow.props.children.type, 'div');
  assert.equal(ui.node(node => node.props?.className === 'ya-current').props.children, '使用中');
  assert.equal(ui.node(node => node.type === 'img').props.src, alternate.avatarUrl);
  const alternateRow = ui.node(node => node.key === alternate.screenName);
  assert.equal(alternateRow.props.children.type, 'button');
  alternateRow.props.children.props.onClick();
  ui.node(node => node.props?.className === 'ya-manage').props.onClick();
  assert.deepEqual(ui.actions, ['alternate', 'manage']);
});

test('loading and unavailable choices are explained while preserving the X management action', () => {
  const waiting = render({ accounts: [alternate], loading: true });
  assert.equal(waiting.node(node => node.props?.role === 'status').props.children, 'アカウントを読み込み中…');
  assert.equal(waiting.node(node => node.key === alternate.screenName).props.children.props.disabled, true);
  const error = render({ error: true, labels: { error: 'Accounts unavailable' } });
  assert.equal(error.node(node => node.props?.role === 'status').props.children, 'Accounts unavailable');
  error.node(node => node.props?.className === 'ya-manage').props.onClick();
  assert.deepEqual(error.actions, ['manage']);
  const empty = render({ accounts: [current] });
  assert.equal(empty.node(node => node.props?.role === 'status').props.children, 'ほかに切り替えられるアカウントはありません');
});

test('the panel focuses itself and supports Escape and outside clicks without racing the opener', () => {
  const ui = render();
  const cleanup = ui.mount();
  assert.equal(ui.document.activeElement, ui.popup);

  const pointer = () => new ui.window.Event('pointerdown', { bubbles: true });
  ui.popup.querySelector('button').dispatchEvent(pointer());
  ui.trigger.querySelector('img').dispatchEvent(pointer());
  assert.deepEqual(ui.actions, []);

  const escape = new ui.window.Event('keydown', { bubbles: true, cancelable: true });
  escape.key = 'Escape';
  ui.popup.dispatchEvent(escape);
  assert.equal(escape.defaultPrevented, true);
  assert.equal(ui.document.activeElement, ui.trigger);
  assert.deepEqual(ui.actions, ['dismiss']);

  ui.document.querySelector('p').dispatchEvent(pointer());
  assert.deepEqual(ui.actions, ['dismiss', 'dismiss']);
  cleanup();
  ui.document.querySelector('p').dispatchEvent(pointer());
  assert.deepEqual(ui.actions, ['dismiss', 'dismiss']);
});

test('leaving the dashboard for a column iframe dismisses the panel', async () => {
  const ui = render();
  const cleanup = ui.mount();
  const frame = ui.document.createElement('iframe');
  ui.document.body.append(frame);
  ui.focus(frame);
  ui.window.dispatchEvent(new ui.window.Event('blur'));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(ui.actions, ['dismiss']);
  cleanup();
});
