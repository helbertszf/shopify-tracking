const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');

const tracker = readFileSync(join(__dirname, '..', 'tracking.js'), 'utf8');
const sessionId = 'f5ee62fa-4e72-4fc3-9786-40e190d2c72f';
const settle = () => new Promise(resolve => setImmediate(resolve));

function storage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
  };
}

function boot({ url, referrer, provider = 'shopify', themeVersion, session = storage(),
  local = storage(), actionStatuses = [], claimEnabled = false, fetchOverride, XMLHttpRequest, historyAvailable = true, shopify = { customerPrivacy: { analyticsProcessingAllowed: () => true, marketingAllowed: () => true } } }) {
  const sent = [];
  const requests = [];
  const requestOptions = [];
  const listeners = new Map();
  const timers = new Map();
  let timerId = 0;
  const window = {
    Shopify: shopify,
    XMLHttpRequest,
    __KORA_TRACKER_CONFIG__: {
      provider, tracking_version: themeVersion, backend_url: 'https://api.example',
      events_path: '/events', contact_link_claim_enabled: claimEnabled, shop: { domain: 'example.myshopify.com' },
    },
    location: new URL(url),
    history: {
      replaceState(_state, _title, path) {
        if (!historyAvailable) throw new Error("history unavailable");
        window.location = new URL(path, window.location.href);
      },
    },
    crypto: { randomUUID },
    fetch: async (path, options) => {
      requests.push(path);
      requestOptions.push({ path, referrerPolicy: options?.referrerPolicy });
      const response = fetchOverride?.(path, options);
      if (response !== undefined) return response;
      if (path === 'https://api.example/events') {
        sent.push(options.body);
        const status = actionStatuses.shift() ?? 200;
        if (status instanceof Error) throw status;
        return { status, ok: status === 200 };
      }
      if (path === '/cart.js') {
        return { ok: true, json: async () => ({ total_price: 3000, item_count: 1 }) };
      }
      return { ok: true };
    },
  };
  runInNewContext(tracker, {
    window, URL, localStorage: local, sessionStorage: session,
    document: {
      readyState: 'complete', referrer,
      cookie: '_kora_uid=returning.visitor; _shopify_y=original-alias',
      getElementById: () => null,
      addEventListener: (event, handler) => listeners.set(event, handler),
    },
    console: { log() {}, warn() {}, error() {} },
    fetch: (...args) => window.fetch(...args),
    setTimeout: (handler, delay) => {
      timers.set(++timerId, { handler, delay });
      return timerId;
    },
    clearTimeout: id => timers.delete(id),
  });
  return {
    sent, requests, requestOptions, listeners, window,
    runTimer(delay) {
      const timer = Array.from(timers).find(([, value]) => value.delay === delay);
      assert.ok(timer, `expected timer after ${delay} ms`);
      timers.delete(timer[0]);
      timer[1].handler();
    },
    countTimer(delay) {
      return Array.from(timers.values()).filter(timer => timer.delay === delay).length;
    },
  };
}

test('V2 keeps visitor, Shopify alias, session and original attribution across navigation', async () => {
  const session = storage({ _kora_sid: sessionId });
  const landing = 'https://paccostore.com.br/?utm_source=campaign';
  const originalReferrer = 'https://referral.example/';
  const first = boot({ url: landing, referrer: originalReferrer, session });
  await settle();
  assert.deepEqual(first.requests, ['/cart.js', 'https://api.example/events']);
  const visit = JSON.parse(first.sent[0]);
  assert.equal(visit.action_type, 'site_visit');
  assert.equal(visit.user_id, 'returning.visitor');
  assert.equal(visit.shopify_client_id, 'original-alias');
  assert.equal(visit.session_id, sessionId);
  assert.equal(visit.shop_domain, 'paccostore.com.br');
  assert.equal(visit.tracking_version, 2);
  assert.equal(visit.platform, 'shopify');
  assert.equal(visit.source, 'shopify_app_embed');

  const second = boot({ url: 'https://paccostore.com.br/cart', referrer: landing, session });
  await settle();
  const cart = JSON.parse(second.sent[0]);
  assert.equal(cart.action_type, 'view_cart');
  assert.equal(cart.session_id, sessionId);
  assert.equal(cart.landing_page_url, landing);
  assert.equal(cart.page_url, 'https://paccostore.com.br/cart');
  assert.equal(cart.referrer, originalReferrer);
  assert.equal(cart.session_started_at, visit.session_started_at);
  assert.ok(Date.parse(cart.occurred_at) >= Date.parse(visit.occurred_at));
  assert.notEqual(cart.client_event_id, visit.client_event_id);
});

test('a store with a migrated pixel never sends storefront begin_checkout', async () => {
  const page = boot({ url: 'https://paccostore.com.br/' });
  await page.window.fetch('/checkout');
  await settle();
  assert.equal(page.listeners.has('click'), false);
  assert.equal(page.listeners.has('submit'), false);
  assert.deepEqual(page.sent.map(body => JSON.parse(body).action_type), ['site_visit']);
});

test('an eligible storefront with a legacy pixel keeps one checkout marker under V2 consent', async () => {
  let marketingAllowed = true;
  const page = boot({
    url: 'https://www.svarts.com.br/cart?kora_contact_token=Ab123Cd456',
    referrer: 'https://referral.example/?kora_contact_token=Ab123Cd456',
    session: storage({ _kora_sid: sessionId, '_kora_sid:attribution:v2': JSON.stringify({
      sessionId,
      startedAt: new Date(Date.now() - 60_000).toISOString(),
      landingPageUrl: 'https://www.svarts.com.br/?utm_source=campaign',
      referrer: 'https://referral.example/?kora_contact_token=Ab123Cd456',
    }) }),
    shopify: { customerPrivacy: { analyticsProcessingAllowed: () => true, marketingAllowed: () => marketingAllowed } },
  });
  marketingAllowed = false;
  page.listeners.get('visitorConsentCollected')();
  await page.window.fetch('/checkout');
  marketingAllowed = true;
  page.listeners.get('visitorConsentCollected')();
  page.listeners.get('submit')({ target: { getAttribute: () => '/checkout' } });
  await page.window.fetch('/checkout');
  await settle();
  const events = page.sent.map(JSON.parse);
  const visit = events.find(event => event.action_type === 'site_visit');
  const checkout = events.filter(event => event.action_type === 'begin_checkout');
  assert.equal(visit.tracking_version, 2);
  assert.equal(checkout.length, 1);
  assert.equal(checkout[0].provider, 'shopify');
  assert.equal(checkout[0].source, 'shopify_app_embed');
  assert.equal(checkout[0].shop_domain, 'www.svarts.com.br');
  assert.equal(checkout[0].session_id, visit.session_id);
  assert.equal(checkout[0].preserve_session_attribution, true);
  assert.equal(checkout[0].session_started_at, visit.session_started_at);
  assert.equal(checkout[0].landing_page_url, 'https://www.svarts.com.br/?utm_source=campaign');
  assert.equal(checkout[0].referrer, 'https://referral.example/');
  assert.equal(checkout[0].shopify_client_id, visit.shopify_client_id);
  assert.equal(checkout[0].tracking_version, undefined);
  assert.equal(checkout[0].client_event_id, undefined);
  assert.doesNotMatch(JSON.stringify(checkout[0]), /Ab123Cd456/);
  assert.ok(page.requestOptions.filter(request => request.path === 'https://api.example/events')
    .every(request => request.referrerPolicy === 'strict-origin'));
});

test('an unlisted Shopify storefront stays on the current legacy default', async () => {
  const page = boot({ url: 'https://svarts.com.br.example/', shopify: null });
  await settle();
  assert.equal(JSON.parse(page.sent[0]).tracking_version, undefined);
  assert.equal(page.listeners.has('submit'), true);
});

test('a different provider keeps legacy checkout handling without a version request', async () => {
  const page = boot({ url: 'https://paccostore.com.br/', provider: 'nuvemshop', shopify: null });
  page.listeners.get('click')({ target: { closest: () => ({}) } });
  page.listeners.get('submit')({ target: { getAttribute: () => '/checkout' } });
  await page.window.fetch('/checkout');
  await settle();
  const events = page.sent.map(JSON.parse);
  const checkout = events.filter(event => event.action_type === 'begin_checkout');
  assert.equal(checkout.length, 1);
  assert.equal(checkout[0].shop_domain, 'example.myshopify.com');
  assert.equal(checkout[0].tracking_version, undefined);
  assert.equal(checkout[0].client_event_id, undefined);
  assert.ok(page.requests.every(path => ['/cart.js', 'https://api.example/events', '/checkout'].includes(path)));
});

test('an older theme configuration already loading this script uses Shopify V2 by default', async () => {
  const page = boot({ url: 'https://paccostore.com.br/', provider: 'SHOPIFY', themeVersion: 1 });
  await settle();
  assert.deepEqual(page.requests, ['/cart.js', 'https://api.example/events']);
  assert.equal(JSON.parse(page.sent[0]).tracking_version, 2);
  assert.equal(page.listeners.has('click'), false);
});

test('V2 rotates malformed legacy session IDs and retries with the same serialized event', async () => {
  const session = storage({ _kora_sid: 'legacy-session' });
  const page = boot({
    url: 'https://paccostore.com.br/', session,
    actionStatuses: [503, new Error('lost response'), 503],
  });
  await settle();
  page.runTimer(1000);
  await settle();
  page.runTimer(2000);
  await settle();
  const event = JSON.parse(page.sent[0]);
  assert.equal(event.session_id, session.getItem('_kora_sid'));
  assert.notEqual(event.session_id, 'legacy-session');
  assert.equal(event.user_id, 'returning.visitor');
  assert.match(event.client_event_id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(page.sent, [page.sent[0], page.sent[0], page.sent[0]]);
  assert.equal(page.countTimer(4000), 0);
});

test('V2 does not retry a permanent rejection', async () => {
  const page = boot({ url: 'https://paccostore.com.br/', actionStatuses: [409] });
  await settle();
  assert.equal(page.sent.length, 1);
  assert.equal(page.countTimer(1000), 0);
});

test('Shopify V2 waits for analytics permission before storing identity or sending a visit', async () => {
  let allowed = false;
  const local = storage();
  const session = storage();
  const page = boot({
    url: 'https://paccostore.com.br/', local, session,
    shopify: { customerPrivacy: { analyticsProcessingAllowed: () => allowed, marketingAllowed: () => true } },
  });
  await settle();
  assert.deepEqual(page.requests, []);
  assert.equal(local.getItem('_kora_uid'), null);
  assert.equal(session.getItem('_kora_sid'), null);

  allowed = true;
  page.listeners.get('visitorConsentCollected')();
  page.listeners.get('visitorConsentCollected')();
  await settle();
  assert.deepEqual(page.sent.map(body => JSON.parse(body).action_type), ['site_visit']);
  assert.equal(local.getItem('_kora_uid'), 'returning.visitor');
  assert.ok(session.getItem('_kora_sid'));
});

test('Shopify V2 starts when the asynchronously loaded privacy API allows analytics', async () => {
  let loaded;
  const shopify = {
    loadFeatures(features, callback) {
      assert.equal(features[0].name, 'consent-tracking-api');
      assert.equal(features[0].version, '1.0');
      assert.equal(loaded, undefined);
      loaded = callback;
    },
  };
  const page = boot({ url: 'https://paccostore.com.br/', shopify });
  await settle();
  assert.deepEqual(page.requests, []);
  shopify.customerPrivacy = { analyticsProcessingAllowed: () => true, marketingAllowed: () => true };
  loaded();
  await settle();
  assert.deepEqual(page.sent.map(body => JSON.parse(body).action_type), ['site_visit']);
});

test('Shopify V2 drops a scheduled retry after analytics permission is withdrawn', async () => {
  let allowed = true;
  const page = boot({
    url: 'https://paccostore.com.br/', actionStatuses: [503],
    shopify: { customerPrivacy: { analyticsProcessingAllowed: () => allowed, marketingAllowed: () => true } },
  });
  await settle();
  assert.equal(page.sent.length, 1);
  allowed = false;
  page.listeners.get('visitorConsentCollected')();
  page.runTimer(1000);
  await settle();
  assert.equal(page.sent.length, 1);
  assert.equal(page.countTimer(2000), 0);
});

test('Shopify removes the contact token from the URL and claims it only after analytics permission', async () => {
  let allowed = false;
  const local = storage();
  const page = boot({
    url: 'https://paccostore.com.br/?kora_contact_token=abcdefghij&utm_source=example',
    local, claimEnabled: true,
    shopify: { customerPrivacy: { analyticsProcessingAllowed: () => allowed, marketingAllowed: () => true } },
  });
  await settle();
  assert.equal(page.window.location.search, '?utm_source=example');
  assert.equal(local.getItem('kora_contact_token'), null);
  assert.deepEqual(page.requests, []);

  allowed = true;
  page.listeners.get('visitorConsentCollected')();
  await settle();
  assert.equal(local.getItem('kora_contact_token'), 'abcdefghij');
  assert.equal(page.requests.filter(url => url.endsWith('/contact-links/claim')).length, 1);
  assert.equal(new URL(JSON.parse(page.sent[0]).page_url).search, '?utm_source=example');
});

test('Shopify requires marketing permission before sending actions that can trigger Flows or link a contact', async () => {
  const local = storage();
  const page = boot({
    url: 'https://paccostore.com.br/?kora_contact_token=abcdefghij', local, claimEnabled: true,
    shopify: { customerPrivacy: { analyticsProcessingAllowed: () => true, marketingAllowed: () => false } },
  });
  await settle();
  assert.deepEqual(page.requests, []);
  assert.equal(local.getItem('_kora_uid'), null);
  assert.equal(local.getItem('kora_contact_token'), null);
});

test('Shopify drops a retry from before revocation even if consent returns before its timer', async () => {
  let allowed = true;
  const page = boot({
    url: 'https://paccostore.com.br/', actionStatuses: [503],
    shopify: { customerPrivacy: { analyticsProcessingAllowed: () => allowed, marketingAllowed: () => true } },
  });
  await settle();
  allowed = false;
  page.listeners.get('visitorConsentCollected')();
  allowed = true;
  page.listeners.get('visitorConsentCollected')();
  page.runTimer(1000);
  await settle();
  assert.equal(page.sent.length, 1);
});

test('Shopify retries an unsent initial visit after new consent without reinstalling interceptors', async () => {
  let allowed = true;
  const pending = [];
  const page = boot({
    url: 'https://paccostore.com.br/',
    shopify: { customerPrivacy: { analyticsProcessingAllowed: () => allowed, marketingAllowed: () => true } },
    fetchOverride: path => path === '/cart.js' ? new Promise(resolve => pending.push(resolve)) : undefined,
  });
  const installedFetch = page.window.fetch;
  allowed = false;
  page.listeners.get('visitorConsentCollected')();
  allowed = true;
  page.listeners.get('visitorConsentCollected')();
  assert.equal(page.window.fetch, installedFetch);
  assert.equal(pending.length, 2);
  pending[0]({ ok: true, json: async () => ({ total_price: 100, item_count: 1 }) });
  await settle();
  assert.deepEqual(page.sent, []);
  pending[1]({ ok: true, json: async () => ({ total_price: 200, item_count: 1 }) });
  await settle();
  assert.equal(page.sent.length, 1);
  assert.equal(JSON.parse(page.sent[0]).cart_value, 2);
});

test('Shopify drops fetch and XHR cart actions that start during revocation and finish after new consent', async () => {
  let allowed = true;
  let finishFetch;
  class Xhr {
    open() {}
    send() {}
    addEventListener(_name, handler) { this.load = handler; }
  }
  const cartItem = { id: 123, product_id: 456, title: 'Example', price: 100, quantity: 1 };
  const page = boot({
    url: 'https://paccostore.com.br/', XMLHttpRequest: Xhr,
    shopify: { customerPrivacy: { analyticsProcessingAllowed: () => allowed, marketingAllowed: () => true } },
    fetchOverride: path => path === '/cart/add.js' ? new Promise(resolve => { finishFetch = resolve; }) : undefined,
  });
  await settle();
  allowed = false;
  page.listeners.get('visitorConsentCollected')();
  const blockedFetch = page.window.fetch('/cart/add.js');
  const blockedXhr = new page.window.XMLHttpRequest();
  blockedXhr.open('POST', '/cart/add.js');
  blockedXhr.send();
  allowed = true;
  page.listeners.get('visitorConsentCollected')();
  const cartResponse = { clone: () => ({ json: async () => cartItem }) };
  finishFetch(cartResponse);
  await blockedFetch;
  blockedXhr.responseText = JSON.stringify(cartItem);
  blockedXhr.load();
  await settle();
  assert.deepEqual(page.sent.map(body => JSON.parse(body).action_type), ['site_visit']);

  const allowedFetch = page.window.fetch('/cart/add.js');
  finishFetch(cartResponse);
  await allowedFetch;
  const allowedXhr = new page.window.XMLHttpRequest();
  allowedXhr.open('POST', '/cart/add.js');
  allowedXhr.send();
  allowedXhr.responseText = JSON.stringify(cartItem);
  allowedXhr.load();
  await settle();
  assert.deepEqual(page.sent.map(body => JSON.parse(body).action_type), ['site_visit', 'add_to_cart', 'add_to_cart']);
});

test('Shopify strips tokens from the URL when the contact claim is disabled', async () => {
  const local = storage();
  const page = boot({ url: 'https://paccostore.com.br/?kora_contact_token=abcdefghij', local });
  await settle();
  assert.equal(page.window.location.search, '');
  assert.equal(local.getItem('kora_contact_token'), null);
  assert.equal(JSON.parse(page.sent[0]).page_url, 'https://paccostore.com.br/');
  assert.equal(JSON.parse(page.sent[0]).landing_page_url, 'https://paccostore.com.br/');
});

test('Shopify strips tokens from outgoing and stored attribution even if history cannot be replaced', async () => {
  const session = storage();
  const page = boot({
    url: 'https://paccostore.com.br/?kora_contact_token=abcdefghij&utm_source=example',
    referrer: 'https://ref.example/?kora_contact_token=abcdefghij',
    historyAvailable: false, session, claimEnabled: true,
  });
  await settle();
  const event = JSON.parse(page.sent[0]);
  assert.equal(event.page_url, 'https://paccostore.com.br/?utm_source=example');
  assert.equal(event.landing_page_url, event.page_url);
  assert.equal(event.referrer, 'https://ref.example/');
  assert.equal(page.requestOptions.length, 3);
  assert.ok(page.requestOptions.every(request => request.referrerPolicy === 'strict-origin'));
  assert.doesNotMatch(session.getItem('_kora_sid:attribution:v2'), /kora_contact_token/);
});
