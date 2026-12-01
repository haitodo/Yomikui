import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import { Clock, Events } from './helpers.mjs';

const origin = 'https://x.com';
const source = readFileSync(new URL('../contentIframe.js', import.meta.url), 'utf8');
const currentAccount = 'li[data-testid="UserCell"]';
const alternateAccount = 'button[data-testid="UserCell"]';
const hoverCardWrapper = '[data-testid="hoverCardParent"]';
const hoverCard = '[data-testid="HoverCard"]';

function setup({ clock = new Clock(), onParentMessage } = {}) {
  const { document, MutationObserver } = parseHTML('<html><body><div id="layers"></div></body></html>');
  const messages = [];
  const window = {
    parent: { postMessage: (message, targetOrigin) => {
      messages.push({ ...message, targetOrigin });
      onParentMessage?.(message);
    } },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    innerHeight: 600,
    innerWidth: 400,
    getComputedStyle: element => element.style,
    MutationObserver,
  };
  const context = vm.createContext({ document, window, MutationObserver, URL, Os: candidate => candidate === origin });
  const start = source.indexOf('const nativeAccountSwitcherButton =');
  const end = source.indexOf('var ev=new WeakSet', start);
  assert.ok(start >= 0 && end > start);
  vm.runInContext(source.slice(start, end), context);
  const listener = source.indexOf('function j7(e)');
  const listenerEnd = source.indexOf('function MQ(e)', listener);
  vm.runInContext(source.slice(listener, listenerEnd), context);

  function showAccounts({ dismissDelay = 0 } = {}) {
    document.querySelector('#layers').insertAdjacentHTML('beforeend', `
      <div id="account-layer">
        <div id="account-backdrop" style="position: fixed; top: 0px; right: 0px; bottom: 0px; left: 0px"></div>
        <div data-testid="hoverCardParent" id="account-popup" style="position: absolute; top: 10px">
          <div data-testid="HoverCard">
            <ul>
              <li role="listitem" data-testid="UserCell">
                <div data-testid="UserAvatar-Container-current"><img src="https://pbs.twimg.com/profile_images/1/example.jpg"></div>
                <div dir="ltr">Current account</div><span dir="ltr">@current</span>
              </li>
              <li><button data-testid="UserCell">
                <div data-testid="UserAvatar-Container-other"><img src="https://not-x.test/example.jpg"></div>
                <div dir="ltr">Other account</div><span dir="ltr">@other</span>
              </button></li>
            </ul>
            <a data-testid="AccountSwitcher_ManageAccounts_Button">Manage accounts</a>
            <a data-testid="AccountSwitcher_AddAccount_Button">Add an account</a>
            <a data-testid="AccountSwitcher_Logout_Button">Log out</a>
          </div>
        </div>
      </div>`);
    const layer = document.querySelector('#account-layer');
    layer.querySelector('#account-backdrop').addEventListener('click', () => {
      clock.setTimeout(() => layer.remove(), dismissDelay);
    });
    const popup = layer.querySelector('#account-popup');
    const getDefaultRect = popup.getBoundingClientRect.bind(popup);
    popup.getBoundingClientRect = () => popup.style.display === 'none'
      ? getDefaultRect()
      : { left: 20, top: 300, right: 280, bottom: 540, width: 260, height: 240 };
    return popup;
  }

  function showProfileHoverCard() {
    document.querySelector('#layers').insertAdjacentHTML('afterbegin', `
      <div data-testid="hoverCardParent" id="profile-hover-card">
        <div data-testid="HoverCard">
          <button data-testid="UserCell"><span>@suggested</span></button>
        </div>
      </div>`);
    return document.querySelector('#profile-hover-card');
  }

  function mountTrigger(onClick) {
    const trigger = document.createElement('button');
    trigger.setAttribute('data-testid', 'SideNav_AccountSwitcher_Button');
    trigger.addEventListener('click', onClick);
    document.body.prepend(trigger);
    return trigger;
  }

  function send(type, requestId, detail) {
    context.j7({ source: window.parent, origin, data: { type, requestId, ...detail } });
  }

  return {
    clock, context, document, messages, mountTrigger, showAccounts, showProfileHoverCard, window, send,
    open(requestId, mode) {
      send('yomikui-open-account-switcher', requestId, { mode });
    },
    close(requestId) {
      send('yomikui-close-account-switcher', requestId);
    },
    showNative(requestId) {
      send('yomikui-show-native-account-switcher', requestId);
    },
    select(requestId, screenName) {
      send('yomikui-select-account', requestId, { screenName });
    },
  };
}

test('a retried request opens the native accounts after the X trigger mounts', async () => {
  const { clock, document, messages, mountTrigger, showAccounts, open } = setup();
  open('first');
  assert.deepEqual(messages, []);

  let clicks = 0;
  mountTrigger(() => {
    clicks++;
    clock.setTimeout(() => { showAccounts().style.display = 'none'; }, 500);
  });
  open('first');
  assert.deepEqual(messages, []);

  await clock.advance(250);
  open('first');
  assert.equal(clicks, 1);
  assert.deepEqual(messages, []);
  await clock.advance(250);
  assert.equal(document.querySelector(`${alternateAccount} span`).textContent, '@other');

  const popup = document.querySelector('#account-popup');
  open('first');
  assert.deepEqual(messages, []);

  popup.style.display = '';
  open('first');
  assert.deepEqual(messages, [{ type: 'yomikui-account-switcher-opened', requestId: 'first', targetOrigin: origin }]);
  assert.equal(clicks, 1);
});

test('the native selection, account reporter and fresh columns complete one shared switch', async () => {
  const clock = new Clock();
  const events = [];
  const frames = [];
  const navigation = vm.createContext({ ...clock.globals(), URL });
  vm.runInContext(readFileSync(new URL('../columnNavigation.js', import.meta.url), 'utf8'), navigation);
  let nonce = 0;
  const transition = vm.createContext({ ...clock.globals(), window: clock, crypto: { randomUUID: () => `check-${++nonce}` } });
  vm.runInContext(readFileSync(new URL('../accountTransition.js', import.meta.url), 'utf8'), transition);
  const controller = transition.YomikuiAccountTransition.create({
    getFrames: () => frames,
    onState: state => events.push(state?.phase ?? 'visible'),
    onCommit: account => events.push(`confirmed:${account.screenName}`),
    reloadColumns: () => {
      events.push('reload');
      frames.splice(0, 2, makeFrame('home', 'other'), makeFrame('search', 'other', false));
    },
  });
  function makeFrame(id, screenName, hasContent = true) {
    const reporter = new Events();
    const frame = { postMessage(data) {
      clock.setTimeout(() => {
        if (data.type === 'yomikui-request-account-info') reporter.emit('message', { source: reporter.parent, origin, data });
        else env.send(data.type, data.requestId, data);
      }, 0);
    } };
    const env = setup({ clock, onParentMessage: data => {
      clock.setTimeout(() => controller.handleMessage({ source: frame, origin, data }), 0);
    } });
    reporter.parent = env.window.parent;
    const trigger = env.mountTrigger(() => {
      env.showAccounts().querySelector(alternateAccount).addEventListener('click', () => {
        events.push('native-select');
        trigger.textContent = '@other';
      });
    });
    trigger.textContent = `@${screenName}`;
    if (hasContent) env.document.body.append(env.document.createElement('main'));
    navigation.YomikuiColumnNavigation.installAccountReporter(env.document, reporter);
    return { frame, id, origin, visible: true, requiresIdentity: true, env };
  }

  frames.push(makeFrame('home', 'current'), makeFrame('search', 'current'));
  const oldHome = frames[0];
  oldHome.env.open('picker', 'list');
  const accounts = oldHome.env.messages.find(message => message.type === 'yomikui-account-switcher-accounts').accounts;
  assert.ok(controller.start({ frame: oldHome.frame, origin, requestId: 'picker', account: accounts.find(account => !account.current) }));
  clock.frame(16);
  await clock.advance(0);
  assert.deepEqual(events, ['selecting']);
  clock.frame(16);
  await clock.advance(300);
  assert.deepEqual(events, ['selecting', 'native-select', 'reloading', 'reload']);
  assert.notEqual(frames[0].frame, oldHome.frame);

  frames[1].env.document.body.append(frames[1].env.document.createElement('main'));
  await clock.advance(250);
  assert.deepEqual(events, ['selecting', 'native-select', 'reloading', 'reload', 'confirmed:other', 'visible']);
});

test('closing the current request dismisses the native popup and waits for its disappearance', async () => {
  const { clock, document, messages, mountTrigger, showAccounts, open, close } = setup();
  let activations = 0;
  mountTrigger(() => {
    activations++;
    showAccounts({ dismissDelay: 25 });
  });
  open('first');
  await clock.advance(0);
  const popup = document.querySelector('#account-popup');
  assert.deepEqual(messages, [{ type: 'yomikui-account-switcher-opened', requestId: 'first', targetOrigin: origin }]);
  let dismissals = 0;
  document.querySelector('#account-backdrop').addEventListener('click', () => { dismissals++; });

  close('stale');
  assert.equal(dismissals, 0);
  assert.ok(popup.isConnected);

  close('first');
  assert.equal(dismissals, 1);
  await clock.advance(24);
  assert.ok(popup.isConnected);
  assert.ok(!messages.some(({ type }) => type === 'yomikui-account-switcher-closed'));

  await clock.advance(1);
  assert.ok(!popup.isConnected);
  assert.deepEqual(messages.at(-1), { type: 'yomikui-account-switcher-closed', requestId: 'first', targetOrigin: origin });

  open('first');
  assert.equal(activations, 1);
  assert.equal(document.querySelector('#account-popup'), null);
});

test('a close request survives delayed native popup creation', async () => {
  const { clock, document, messages, mountTrigger, showAccounts, open, close } = setup();
  mountTrigger(() => clock.setTimeout(showAccounts, 50));

  open('pending');
  close('pending');
  assert.deepEqual(messages, []);
  await clock.advance(50);

  assert.equal(document.querySelector('#account-popup'), null);
  assert.deepEqual(messages, [{ type: 'yomikui-account-switcher-closed', requestId: 'pending', targetOrigin: origin }]);
});

test('the native switcher waits for the dashboard to replay the selected account', async () => {
  const { clock, document, messages, mountTrigger, showAccounts, showProfileHoverCard, open, select } = setup();
  const profileHoverCard = showProfileHoverCard();
  mountTrigger(showAccounts);
  document.body.insertAdjacentHTML('afterbegin', '<button data-testid="UserCell">@suggested</button>');
  open('select');

  const accountPopup = document.querySelector('#account-popup');
  assert.equal(accountPopup.style.position, 'absolute');
  assert.ok(!profileHoverCard.style.position);
  document.body.firstElementChild.click();
  profileHoverCard.querySelector(alternateAccount).click();
  accountPopup.querySelector(currentAccount).click();
  await clock.advance(200);
  assert.deepEqual(messages.map(({ type }) => type), ['yomikui-account-switcher-opened']);

  const row = accountPopup.querySelector(alternateAccount);
  const activation = new document.defaultView.Event('click', { bubbles: true, cancelable: true });
  row.querySelector('span').dispatchEvent(activation);
  assert.equal(activation.defaultPrevented, true);
  const { account, ...selection } = messages.at(-1);
  assert.deepEqual(selection, { type: 'yomikui-account-switch-selected', requestId: 'select', targetOrigin: origin });
  assert.equal(account.screenName, 'other');
  let nativeClicks = 0;
  row.addEventListener('click', () => { nativeClicks++; });
  select('stale', 'other');
  assert.equal(nativeClicks, 0);
  select('select', 'OTHER');
  assert.equal(nativeClicks, 1);
});

test('the dashboard reads the native list in place and can reveal its management actions', () => {
  const { document, messages, mountTrigger, showAccounts, open, showNative } = setup();
  mountTrigger(() => {
    assert.ok(document.documentElement.hasAttribute('data-yomikui-account-probe'));
    showAccounts();
  });
  open('list', 'list');
  const { accounts, ...message } = messages.at(-1);
  assert.deepEqual(message, { type: 'yomikui-account-switcher-accounts', requestId: 'list', targetOrigin: origin });
  assert.deepEqual(JSON.parse(JSON.stringify(accounts)), [
    { screenName: 'current', name: 'Current account', avatarUrl: 'https://pbs.twimg.com/profile_images/1/example.jpg', current: true },
    { screenName: 'other', name: 'Other account', avatarUrl: '', current: false },
  ]);
  assert.ok(document.querySelector('#account-backdrop').hasAttribute('data-yomikui-account-probe-part'));
  showNative('list');
  assert.equal(document.documentElement.hasAttribute('data-yomikui-account-probe'), false);
  assert.equal(document.querySelector('#account-backdrop').hasAttribute('data-yomikui-account-probe-part'), false);
  assert.ok(document.querySelector('[data-testid="AccountSwitcher_ManageAccounts_Button"]'));
});

test('the account popup is anchored at the bottom by the stylesheet from its first render', () => {
  const { context, showAccounts, showProfileHoverCard } = setup();
  const profilePopup = showProfileHoverCard();
  const accountPopup = showAccounts();
  const start = source.indexOf('function lJ(e)');
  const end = source.indexOf('function YH()', start);
  assert.ok(start >= 0 && end > start);
  const css = vm.runInContext(`${source.slice(start, end)}\nlJ({})`, context);
  const hiddenSelectors = [...css.matchAll(/([^{}]+)\{\s*display:\s*none\s*!important;\s*\}/g)]
    .map(([, selector]) => selector.trim())
    .filter(selector => selector.includes(hoverCard) || selector.includes(hoverCardWrapper));
  const isHidden = element => hiddenSelectors.some(selector => element.matches(selector));

  assert.ok(isHidden(profilePopup));
  assert.ok(isHidden(profilePopup.querySelector(hoverCard)));
  assert.equal(isHidden(accountPopup), false);
  assert.equal(isHidden(accountPopup.querySelector(hoverCard)), false);

  const [positionRule] = [...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)].filter(([, selector, declarations]) =>
    selector.includes(hoverCardWrapper) && declarations.includes('position: fixed !important'));
  assert.ok(positionRule);
  const [, selector, declarations] = positionRule;
  assert.ok(accountPopup.matches(selector.trim()));
  assert.ok(!profilePopup.matches(selector.trim()));
  assert.ok(!accountPopup.querySelector(hoverCard).matches(selector.trim()));
  assert.match(declarations, /top:\s*auto\s*!important/);
  assert.match(declarations, /right:\s*auto\s*!important/);
  assert.match(declarations, /bottom:\s*12px\s*!important/);
  assert.match(declarations, /left:\s*8px\s*!important/);
  assert.match(declarations, /transform:\s*none\s*!important/);
});
