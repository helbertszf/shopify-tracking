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
  const values = Object.assign(Object.create(null), initial);
  return Object.defineProperties(values, {
    getItem: { value: key => values[key] ?? null },
    setItem: { value: (key, value) => { values[key] = String(value); } },
    removeItem: { value: key => { delete values[key]; } },
  });
}

function boot({ url, pilot = false, bridge = false, permanent, tenant, uid = "returning.visitor", referrer, provider = 'shopify', themeVersion, recovery, product, shopDomain = "example.myshopify.com", rootShopDomain, locks, session = storage(),
  local = storage(), actionStatuses = [], claimEnabled = false, fetchOverride, XMLHttpRequest, historyAvailable = true, shopify = { customerPrivacy: { analyticsProcessingAllowed: () => true, marketingAllowed: () => true } } }) {
  const sent = [];
  const requests = [];
  const requestOptions = [];
  const listeners = new Map();
  const timers = new Map();
  let timerId = 0;
  const window = {
    Shopify: shopify,
    navigator: { locks },
    addEventListener: (event, handler) => listeners.set(event, handler),
    XMLHttpRequest,
    __KORA_TRACKER_CONFIG__: {
      friga_pixel_bridge: pilot, shopify_pixel_bridge: bridge, tenant_slug: tenant, provider, tracking_version: themeVersion, backend_url: 'https://api.example',
      events_path: '/events', contact_link_claim_enabled: claimEnabled, shop: { domain: shopDomain, permanent_domain: permanent, url: new URL(url).origin },
      shopify_cart_recovery: recovery, product,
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
    window, URL, Blob, localStorage: local, sessionStorage: session,
    document: {
      readyState: 'complete', referrer,
      cookie: '_kora_uid=' + uid + '; _shopify_y=original-alias',
      getElementById: id => id === 'kora-tracking-root' && rootShopDomain ? { dataset: { shopDomain: rootShopDomain } } : null,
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

test('new V2 storefronts keep the legacy checkout marker during the pixel rollout', async () => {
  for (const host of ['friga.com.br', 'guarirobaloja.com.br', 'usevivazz.com', 'www.villeneuve.com.br']) {
    const page = boot({ url: `https://${host}/` });
    await page.window.fetch('/checkout');
    await settle();
    const events = page.sent.map(JSON.parse);
    assert.equal(events.find(event => event.action_type === 'site_visit').tracking_version, 2);
    const checkout = events.filter(event => event.action_type === 'begin_checkout');
    assert.equal(checkout.length, 1);
    assert.equal(checkout[0].tracking_version, undefined);
    assert.equal(checkout[0].source, 'shopify_app_embed');
  }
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

for (const [version, host] of [['V2', 'paccostore.com.br'], ['legacy', 'store.example']]) {
  test(version + ' product views preserve an actual numeric SKU even when it equals the variant ID', async () => {
    const page = boot({ url: 'https://' + host + '/products/bolsa',
      product: { id: 12, variant_id: 34, sku: '34', title: 'Bolsa', type: 'Acessórios', price: 12.5 } });
    await settle();
    page.runTimer(250);
    await settle();
    const views = page.sent.map(JSON.parse).filter(event => event.action_type === 'product_view');
    assert.equal(views.length, 1);
    const [view] = views;
    assert.equal(view.platform, 'shopify');
    assert.equal(view.tracking_version, version === 'V2' ? 2 : undefined);
    assert.equal(view.product_id, '12');
    assert.equal(view.product_variant_id, '34');
    assert.equal(view.product_sku, '34');
    assert.equal(view.sku_is_fallback, false);
    assert.equal(view.product_category, 'Acessórios');
  });

  test(version + ' preserves all lines when concurrent multi-adds exceed the keepalive quota', async () => {
    const items = Array.from({ length: 12 }, (_, i) => ({
      product_id: 100 + i, sku: 'sku' + i, product_title: 'É'.repeat(240), quantity: 1
    }));
    const requests = [];
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    const page = boot({ url: 'https://' + host + '/', fetchOverride: (path, options) => {
      if (path === '/cart/add.js') return { ok: true, clone: () => ({ json: async () => ({ items }) }) };
      if (path !== 'https://api.example/events' || JSON.parse(options.body).action_type !== 'add_to_cart') return;
      requests.push(options);
      return hold.then(() => ({ ok: true, status: 200 }));
    } });
    await settle();
    await page.window.fetch('/cart/add.js', { method: 'POST' });
    await settle();
    assert.equal(requests.length, 12);
    const bytes = batch => batch.reduce((total, request) => total + Buffer.byteLength(request.body), 0);
    assert.ok(bytes(requests) > 65536);
    assert.ok(bytes(requests.filter(req => req.keepalive)) <= 65536);
    assert.equal(requests[0].keepalive, true);
    for (const req of requests) assert.equal(JSON.parse(req.body).addition_siblings.length, 11);
    release();
    await settle();
    items.length = 1;
    await page.window.fetch('/cart/add.js', { method: 'POST' });
    await settle();
    assert.equal(requests.length, 13);
    assert.equal(requests.at(-1).keepalive, true);
  });

  test(version + ' multi-add keeps per-line analytics with the other lines of this operation only', async () => {
    const items = [
      { product_id: 10, variant_id: 100, sku: 'SKU-100', product_title: 'Bolsa', product_type: 'Acessórios', price: 1500, quantity: 2, properties: { private: 'omit' } },
      { product_id: 11, variant_id: 101, sku: 'SKU-101', title: 'Blusa', product_type: 'Roupas', price: 2000, quantity: 1 }
    ];
    const request = { url: 'https://' + host + '/pt-br/cart/add.js?sections=cart', method: 'POST' };
    const page = boot({ url: 'https://' + host + '/', fetchOverride: path => path === request
      ? { ok: true, clone: () => ({ json: async () => ({ items }) }) } : undefined });
    await settle();
    await page.window.fetch(request);
    await settle();
    const additions = page.sent.map(JSON.parse).filter(event => event.action_type === 'add_to_cart');
    assert.equal(additions.length, 2);
    for (const [i, event] of additions.entries()) {
      const item = items[i], other = items[1 - i];
      assert.equal(event.platform, 'shopify');
      assert.equal(event.tracking_version, version === 'V2' ? 2 : undefined);
      assert.equal(event.product_id, String(item.product_id));
      assert.equal(event.product_variant_id, String(item.variant_id));
      assert.equal(event.product_sku, item.sku);
      assert.equal(event.sku_is_fallback, false);
      assert.equal(event.product_category, item.product_type);
      assert.equal(event.product_price, item.price / 100);
      assert.equal(event.quantity, item.quantity);
      assert.equal(event.addition_size, 2);
      assert.equal(event.addition_incomplete, undefined);
      assert.deepEqual(event.addition_siblings, [{
        product_id: String(other.product_id), product_sku: other.sku, sku_is_fallback: false,
        product_name: other.product_title || other.title, product_category: other.product_type
      }]);
    }
    if (version === 'V2') assert.notEqual(additions[0].client_event_id, additions[1].client_event_id);
  });
}

test('XHR additions distinguish single items, invalid lines, large operations and failed attempts', async () => {
  class Xhr {
    open() {}
    send() {}
    addEventListener(_name, handler) { this.load = handler; }
  }
  const page = boot({ url: 'https://paccostore.com.br/', XMLHttpRequest: Xhr });
  await settle();
  const item = { product_id: 12, variant_id: 34, title: 'Bolsa', quantity: 2 };
  function add(response, status = 200) {
    const xhr = new page.window.XMLHttpRequest();
    xhr.open('POST', '/cart/add.js');
    xhr.send();
    Object.assign(xhr, { status, responseType: 'json', response });
    xhr.load();
  }
  add(item);
  add({ items: [item, null] });
  add({ items: Array(13).fill(item) });
  add(item, 422);
  await settle();
  const actions = page.sent.map(JSON.parse).filter(event => event.action_type === 'add_to_cart');
  assert.equal(actions.length, 15);
  assert.equal(actions[0].addition_size, 1);
  assert.equal(actions[0].product_sku, null);
  assert.equal(actions[0].addition_siblings, undefined);
  assert.equal(actions[1].addition_size, 2);
  assert.equal(actions[1].addition_incomplete, true);
  for (const line of actions.slice(2)) {
    assert.equal(line.addition_size, 13);
    assert.equal(line.addition_incomplete, true);
    assert.equal(line.addition_siblings, undefined);
  }
});

test('unsuccessful or unrelated fetch requests cannot produce cart additions', async () => {
  const page = boot({ url: 'https://paccostore.com.br/', fetchOverride: url => String(url).includes('/cart/add')
    ? { ok: !url.includes('failed'), clone: () => ({ json: async () => ({ product_id: 12 }) }) } : undefined });
  await settle();
  for (const url of ['/cart/add.js?failed', '/cart/additional', 'https://other.example/cart/add.js']) {
    await page.window.fetch(url, { method: 'POST' });
  }
  await settle();
  assert.equal(page.sent.map(JSON.parse).some(event => event.action_type === 'add_to_cart'), false);
});

class CartXhr {
  open() {}
  send() {}
  addEventListener(_name, handler) { this.load = handler; }
}

function xhrPost(page, path, body, { status = 200, responseURL = '', json = true } = {}) {
  const xhr = new page.window.XMLHttpRequest();
  xhr.open('POST', path);
  xhr.send();
  Object.assign(xhr, { status, responseURL, responseType: json ? 'json' : '', response: body, responseText: JSON.stringify(body) });
  xhr.load();
}

test('malformed SKUs cannot prove an exclusion on views, additions or sibling lines', async () => {
  const page = boot({ url: 'https://paccostore.com.br/products/bolsa', XMLHttpRequest: CartXhr,
    product: { id: 11, title: 'Bolsa', variant_id: 34, sku: { id: 34 } } });
  await settle();
  page.runTimer(250);
  const items = ['ABC', { id: 34 }, ['34'], false, ' ', 34].map((sku, i) =>
    ({ sku, product_id: 11 + i, title: 'Product ' + i }));
  xhrPost(page, '/cart/add.js', { items });
  await settle();
  const events = page.sent.map(JSON.parse);
  assert.equal(events.find(e => e.action_type === 'product_view').product_sku, null);
  const additions = events.filter(e => e.action_type === 'add_to_cart');
  assert.deepEqual(additions.map(e => e.product_sku), ['ABC', null, null, null, null, '34']);
  assert.deepEqual(additions[0].addition_siblings.map(e => e.product_sku), [null, null, null, null, '34']);
});

for (const host of ['store.example', 'svarts.com.br']) {
  test(host + ' cart return paths never consume the checkout marker', async () => {
    const path = '/cart/add.js?return_to=/checkout';
    const line = { product_id: 12, sku: 'ABC' };
    const page = boot({ url: 'https://' + host + '/', XMLHttpRequest: CartXhr,
      fetchOverride: url => url === path ? { ok: true, clone: () => ({ json: async () => line }) } : undefined });
    await settle();
    xhrPost(page, path, { message: 'rejected' }, { status: 422 });
    xhrPost(page, path, line);
    await page.window.fetch(path, { method: 'POST' });
    await settle();
    const checkouts = () => page.sent.map(JSON.parse).filter(e => e.action_type === 'begin_checkout');
    assert.equal(checkouts().length, 0);
    assert.equal(page.sent.map(JSON.parse).filter(e => e.action_type === 'add_to_cart').length, 2);
    xhrPost(page, '/checkout', {});
    await page.window.fetch('/checkout');
    await settle();
    assert.equal(checkouts().length, 1);
    assert.equal(checkouts()[0].trigger, 'xhr_checkout');
  });
}

test('full cart responses and redirects cannot create addition events', async () => {
  const path = '/cart/add?return_to=/cart.js';
  const items = [{ product_id: 30 }, { product_id: 31 }];
  const cart = { token: 'fixture', item_count: 2, total_price: 2000, items };
  const page = boot({ url: 'https://store.example/', XMLHttpRequest: CartXhr,
    fetchOverride: req => req?.url === path ? { ok: true, url: req.finalUrl, clone: () => ({ json: async () => req.data }) } : undefined });
  await settle();
  for (const [data, finalUrl] of [[cart, ''], [{ items }, 'https://store.example/cart.js'], [{ items }, 'https://other.example/cart/add.js']]) {
    xhrPost(page, path, data, { responseURL: finalUrl });
    await page.window.fetch({ url: path, method: 'POST', finalUrl, data });
  }
  await settle();
  assert.equal(page.sent.map(JSON.parse).some(e => e.action_type === 'add_to_cart'), false);
});

test('localized .json additions accept XHR text and use the original fetch method', async () => {
  const path = '/pt-br/cart/add.json?sections=drawer';
  const line = { product_id: 31, sku: 'ABC' };
  const page = boot({ url: 'https://paccostore.com.br/', XMLHttpRequest: CartXhr,
    fetchOverride: req => req?.url === path ? { ok: true, url: path, clone: () => ({ json: async () => line }) } : undefined });
  await settle();
  xhrPost(page, path, line, { json: false });
  const options = { method: 'POST' };
  const pending = page.window.fetch({ url: path, method: 'GET' }, options);
  options.method = 'GET';
  await pending;
  await page.window.fetch({ url: path, method: 'POST' }, options);
  await settle();
  assert.equal(page.sent.map(JSON.parse).filter(e => e.action_type === 'add_to_cart').length, 2);
});

test('fetch captures method and URL before the caller reuses its options', async () => {
  const request = { url: '/cart/add.js', method: 'GET' };
  const page = boot({ url: 'https://store.example/',
    fetchOverride: req => req === request ? { ok: true, clone: () => ({ json: async () => ({ product_id: 12 }) }) } : undefined });
  const options = { method: 'POST' };
  const pending = page.window.fetch(request, options);
  request.url = '/unrelated';
  options.method = 'GET';
  await pending;
  await settle();
  assert.equal(page.sent.map(JSON.parse).filter(e => e.action_type === 'add_to_cart').length, 1);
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
  const blockedFetch = page.window.fetch('/cart/add.js', { method: 'POST' });
  const blockedXhr = new page.window.XMLHttpRequest();
  blockedXhr.open('POST', '/cart/add.js');
  blockedXhr.send();
  allowed = true;
  page.listeners.get('visitorConsentCollected')();
  const cartResponse = { ok: true, clone: () => ({ json: async () => cartItem }) };
  finishFetch(cartResponse);
  await blockedFetch;
  blockedXhr.status = 200;
  blockedXhr.responseText = JSON.stringify(cartItem);
  blockedXhr.load();
  await settle();
  assert.deepEqual(page.sent.map(body => JSON.parse(body).action_type), ['site_visit']);

  const allowedFetch = page.window.fetch('/cart/add.js', { method: 'POST' });
  finishFetch(cartResponse);
  await allowedFetch;
  const allowedXhr = new page.window.XMLHttpRequest();
  allowedXhr.open('POST', '/cart/add.js');
  allowedXhr.send();
  allowedXhr.status = 200;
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

const recoverySettings = { themeVersion: 2, shopDomain: 'bags.myshopify.com', recovery: true };
const store = 'https://store.example';

function cart(token = 'cart-token-1', quantity = 1) {
  return {
    token: token ? token + '?key=private-cart-secret' : null,
    total_price: quantity * 3000,
    item_count: quantity,
    currency: 'BRL',
    items: quantity ? [{
      product_id: 12, variant_id: 34, title: 'Bolsa', quantity,
      final_price: 3000, final_line_price: quantity * 3000,
      url: '/products/bolsa?variant=34&secret=redact',
      image: 'https://cdn.example/bolsa.jpg?secret=redact',
    }] : [],
  };
}

function bootPilot(options = {}) {
  const snapshots = [];
  const visits = [];
  const sentActions = [];
  let currentCart = cart();
  const {
    snapshotStatuses = [], visitStatuses = [], visitResponse, acknowledge = true, url = store + '/products/bolsa',
    cartResponse, mutationStatus = 200, ...settings
  } = options;
  const page = boot({
    ...recoverySettings, ...settings, url,
    fetchOverride(path, init) {
      if (String(path).endsWith('/cart.js')) {
        const special = cartResponse?.(path, init);
        if (special) return special;
        const result = currentCart;
        return { ok: true, json: async () => result };
      }
      if (path === 'https://api.example/events') {
        const event = JSON.parse(init.body);
        sentActions.push(event.action_type);
        if (event.action_type !== 'shopify_cart_snapshot') {
          visits.push(event);
          const status = event.action_type === 'site_visit' ? visitStatuses.shift() ?? 200 : 200;
          if (event.action_type === 'site_visit') {
            const special = visitResponse?.(event);
            if (special) return special;
          }
          return { ok: status === 200, status };
        }
        snapshots.push({ event, body: init.body, referrerPolicy: init.referrerPolicy, keepalive: init.keepalive });
        const status = snapshotStatuses.shift() ?? 204;
        return {
          ok: status === 204, status,
          json: async () => ({ code: status === 409 ? "SHOPIFY_CART_SESSION_UNCONFIRMED" : null }),
          headers: { get: name => name === 'X-Kora-Cart-Observation' && acknowledge ? event.client_event_id : null },
        };
      }
      if (String(path?.url ?? path).includes('/cart/')) {
        const body = mutationStatus === 422 ? { status: 422, message: 'Only one item was available' } : { items: [] };
        return { ok: mutationStatus === 200, status: mutationStatus, clone: () => ({ json: async () => body }) };
      }
    },
  });
  return {
    ...page, snapshots, visits, sentActions, setCart: value => { currentCart = value; },
    async readCart(delay = 75) {
      page.runTimer(delay);
      await settle();
    },
  };
}

test('cart recovery requires opt-in, Shopify V2 and a permanent Shopify domain', async () => {
  for (const settings of [
    { recovery: undefined }, { recovery: false }, { recovery: 'true' }, { themeVersion: 1 },
    { shopDomain: 'other.example' }, { provider: 'nuvemshop' },
  ]) {
    const page = bootPilot(settings);
    await settle();
    assert.equal(page.countTimer(75), 0);
    assert.equal(page.listeners.has('pageshow'), false);
    assert.equal(page.snapshots.length, 0);
  }
});

test('Vilma Mirian keeps shared V2 tracking without default cart recovery', async () => {
  for (const url of ['https://vilmamirian.com.br/', 'https://www.vilmamirian.com.br/']) {
    const page = bootPilot({ url, recovery: undefined, themeVersion: undefined });
    await settle();
    assert.equal(page.countTimer(75), 0);
    assert.equal(page.snapshots.length, 0);
    assert.equal(page.visits.find(event => event.action_type === 'site_visit').tracking_version, 2);
  }
});

test('an older embed shares one cart read across visit, view and recovery', async () => {
  const page = bootPilot({ url: store + '/cart', shopDomain: null, rootShopDomain: 'OLDER.myshopify.com' });
  await page.readCart();
  assert.equal(page.requests.filter(path => String(path).endsWith('/cart.js')).length, 1);
  assert.deepEqual(page.sentActions, ['site_visit', 'view_cart', 'shopify_cart_snapshot']);
  assert.equal(page.snapshots.length, 1);
  assert.equal(page.snapshots[0].event.shop_domain, 'older.myshopify.com');
  for (const name of ['site_visit', 'view_cart']) {
    const event = page.visits.find(event => event.action_type === name);
    assert.equal(event.tracking_version, 2);
    assert.equal(event.items_count, 1);
  }
});

test('V2 visit and cart view still send when the initial cart request fails', async () => {
  const page = bootPilot({ url: store + '/cart', cartResponse: () => ({ ok: false, status: 503 }) });
  await page.readCart();
  assert.equal(page.countTimer(500), 1);
  assert.equal(page.snapshots.length, 0);
  assert.deepEqual(page.visits.map(event => event.action_type), ['site_visit', 'view_cart']);
  assert.ok(page.visits.every(event => event.tracking_version === 2));
});

test('recovery uses the V2 visit identity on a configured store and removes URL and cart secrets', async () => {
  const page = bootPilot({
    url: store + '/products/bolsa?kora_contact_token=AbC123dEfG',
    session: storage({ _kora_sid: sessionId }),
    shopify: {
      routes: { root: '/pt/' },
      customerPrivacy: { analyticsProcessingAllowed: () => true, marketingAllowed: () => true },
    },
  });
  await page.readCart();
  const visit = page.visits.find(event => event.action_type === 'site_visit');
  const [{ event, body, referrerPolicy }] = page.snapshots;
  assert.equal(visit.tracking_version, 2);
  assert.equal(event.tracking_version, undefined);
  assert.equal(event.tracking_proof, undefined);
  assert.equal(event.shop_domain, recoverySettings.shopDomain);
  assert.equal(event.user_id, visit.user_id);
  assert.equal(event.session_id, visit.session_id);
  assert.equal(event.session_id, sessionId);
  assert.equal(event.page_url, store + '/');
  assert.equal(event.cart_snapshot.cart_token, 'cart-token-1');
  assert.equal(event.cart_snapshot.items[0].url, store + '/products/bolsa?variant=34');
  assert.equal(event.cart_snapshot.items[0].line_price, 3000);
  assert.equal(referrerPolicy, 'strict-origin');
  assert.ok(page.requests.includes('/pt/cart.js'));
  assert.doesNotMatch(body, /secret|AbC123dEfG/);
});

test('once V2 is selected, storefront checkout marks the cart without duplicating the pixel event', async () => {
  const page = bootPilot({ themeVersion: 2 });
  await page.readCart();
  await page.window.fetch('https://different.example/checkout');
  const submit = page.listeners.get('submit');
  submit({ target: { getAttribute: () => 'https://different.example/cart' }, submitter: { name: 'checkout' } });
  assert.equal(page.snapshots.length, 1);

  submit({ target: { getAttribute: () => '/cart' }, submitter: { name: 'checkout' } });
  await page.window.fetch('/checkout');
  await settle();
  assert.equal(page.visits[0].tracking_version, 2);
  assert.ok(page.visits.every(event => event.action_type !== 'begin_checkout'));
  assert.equal(page.snapshots.length, 2);
  assert.equal(page.snapshots[1].event.checkout_started, true);
  assert.equal(page.snapshots[1].event.cart_snapshot.cart_token, 'cart-token-1');
  assert.equal(page.snapshots[1].event.session_id, page.visits[0].session_id);
});

test('recovery preserves the existing storefront checkout fallback and attribution', async () => {
  const page = bootPilot({ url: 'https://www.svarts.com.br/cart?utm_source=newsletter', themeVersion: undefined });
  await page.readCart();
  const submit = page.listeners.get('submit');
  submit({ target: { getAttribute: () => '/checkout' } });
  await settle();
  const visit = page.visits.find(event => event.action_type === 'site_visit');
  const [checkout, extra] = page.visits.filter(event => event.action_type === 'begin_checkout');
  const marker = page.snapshots.find(({ event }) => event.checkout_started)?.event;
  assert.equal(visit.tracking_version, 2);
  assert.equal(extra, undefined);
  assert.equal(checkout.tracking_version, undefined);
  assert.equal(checkout.preserve_session_attribution, true);
  assert.equal(checkout.landing_page_url, visit.landing_page_url);
  assert.equal(checkout.session_id, visit.session_id);
  assert.equal(marker.session_id, visit.session_id);
});

test('a successful cart mutation retires a rotated token and clears a cart whose token disappears', async () => {
  const page = bootPilot();
  await page.readCart();
  page.setCart(cart('cart-token-2', 2));
  await page.window.fetch({ url: store + '/pt/cart/change.js', method: 'POST' });
  await page.readCart();
  page.setCart(cart(null, 0));
  await page.window.fetch('/cart/clear.js', { method: 'POST' });
  await page.readCart();
  assert.deepEqual(page.snapshots.map(({ event }) => [
    event.cart_snapshot.cart_token, event.cart_snapshot.total_price,
  ]), [['cart-token-1', 3000], ['cart-token-1', 0], ['cart-token-2', 6000], ['cart-token-2', 0]]);
  assert.equal(new Set(page.snapshots.map(({ event }) => event.client_event_id)).size, 4);
});

test('a snapshot retries with the same body after an unconfirmed visit and a transient failure', async () => {
  const page = bootPilot({ snapshotStatuses: [409, 503, 204] });
  await page.readCart();
  await page.readCart(500);
  await page.readCart(2000);
  assert.equal(page.snapshots.length, 3);
  assert.equal(new Set(page.snapshots.map(({ body }) => body)).size, 1);
});

test('a restored page reuses only an acknowledged snapshot with no intervening cart observation', async () => {
  const locks = { request: async (_name, update) => update() };
  const local = storage();
  const session = storage({ _kora_sid: sessionId });
  const original = bootPilot({ locks, local, session });
  await original.readCart();
  await new Promise(resolve => setTimeout(resolve, 10));
  original.listeners.get('pageshow')({ persisted: true });
  await original.readCart();
  assert.equal(original.snapshots.length, 1);

  const otherTab = bootPilot({ locks, local });
  otherTab.setCart(cart('cart-token-1', 2));
  await otherTab.readCart();
  await new Promise(resolve => setTimeout(resolve, 10));
  original.listeners.get('pageshow')({ persisted: true });
  await original.readCart();
  assert.equal(original.snapshots.length, 2);

  const unacknowledged = bootPilot({ locks, acknowledge: false });
  await unacknowledged.readCart();
  await new Promise(resolve => setTimeout(resolve, 10));
  unacknowledged.listeners.get('pageshow')({ persisted: true });
  await unacknowledged.readCart();
  assert.equal(unacknowledged.snapshots.length, 2);
});

test('revocation discards an in-flight cart read and a retry even after the shopper consents again', async () => {
  let allowed = false;
  let blocker;
  let deferCartRead = true;
  const page = bootPilot({
    shopify: { customerPrivacy: { analyticsProcessingAllowed: () => allowed, marketingAllowed: () => allowed } },
    snapshotStatuses: [503],
    cartResponse(path, init) {
      if (deferCartRead && init.cache === 'no-store') return new Promise(resolve => { blocker = resolve; });
    },
  });
  assert.deepEqual(page.requests, []);
  function consent(value) {
    allowed = value;
    page.listeners.get('visitorConsentCollected')();
  }
  consent(true);
  await page.readCart();
  assert.equal(typeof blocker, 'function');
  consent(false);
  consent(true);
  blocker({ ok: true, json: async () => cart('old-cart-token') });
  await settle();
  assert.equal(page.snapshots.length, 0);

  deferCartRead = false;
  await page.readCart();
  assert.equal(page.snapshots.length, 1);
  const beforeRevocation = page.snapshots[0].event.client_event_id;
  consent(false);
  consent(true);
  await page.readCart(500);
  assert.equal(page.snapshots.length, 1);
  await page.readCart();
  assert.equal(page.snapshots.length, 2);
  assert.notEqual(page.snapshots[1].event.client_event_id, beforeRevocation);
});

test('the first unconfirmed cart repairs a failed V2 visit, then retries the same snapshot', async () => {
  const session = storage({ _kora_sid: sessionId });
  const page = bootPilot({ session, visitStatuses: [503, 503, 503, 200], snapshotStatuses: [409, 204] });
  await page.readCart();
  assert.equal(session.getItem('__kora_site_visit_sent__'), null);
  await page.readCart(1000);
  await page.readCart(2000);
  assert.equal(session.getItem('__kora_site_visit_sent__'), '1');
  assert.equal(page.visits.length, 4);
  assert.equal(new Set(page.visits.map(event => event.client_event_id)).size, 1);
  assert.equal(page.visits[3].session_id, sessionId);
  assert.equal(page.visits[3].user_id, page.snapshots[0].event.user_id);
  await page.readCart(500);
  assert.equal(page.snapshots.length, 2);
  assert.equal(page.snapshots[1].body, page.snapshots[0].body);
});

test('a stalled V2 visit cannot indefinitely block a snapshot or its session repair', async () => {
  let attempts = 0;
  const page = bootPilot({
    snapshotStatuses: [409, 204],
    visitResponse: () => ++attempts === 1 ? new Promise(() => {}) : null,
  });
  await page.readCart();
  assert.deepEqual(page.sentActions, ['site_visit']);
  await page.readCart(1500);
  assert.deepEqual(page.sentActions, ['site_visit', 'shopify_cart_snapshot', 'site_visit']);
  assert.equal(page.visits[0].client_event_id, page.visits[1].client_event_id);
  await page.readCart(500);
  assert.equal(page.snapshots.length, 2);
  assert.equal(page.snapshots[0].body, page.snapshots[1].body);
});

test('a large acknowledged cart emits a small keepalive checkout marker', async () => {
  const page = bootPilot({ themeVersion: 2 });
  const largeCart = cart();
  largeCart.items = Array.from({ length: 44 }, (_, i) => ({
    ...largeCart.items[0], variant_id: i + 100, title: 'a'.repeat(235),
    image: 'https://cdn.example/' + 'a'.repeat(800) + '.jpg',
  }));
  await settle();
  page.setCart(largeCart);
  await page.readCart();
  assert.ok(new Blob([page.snapshots[0].body]).size >= 48000);
  assert.equal(page.snapshots[0].keepalive, false);
  await page.window.fetch('/checkout');
  const marker = page.snapshots[1];
  assert.equal(marker.keepalive, true);
  assert.equal(marker.event.checkout_started, true);
  assert.deepEqual(marker.event.cart_snapshot, {
    cart_token: 'cart-token-1', currency: 'BRL', total_price: 0, items: [],
  });
});

test('a later checkout marker is allowed after another tab empties and refills the same token', async () => {
  const local = storage();
  const first = bootPilot({ local });
  const otherTab = bootPilot({ local });
  await first.readCart();
  await first.window.fetch('/checkout');
  assert.equal(first.snapshots.filter(({ event }) => event.checkout_started).length, 1);
  otherTab.setCart(cart('cart-token-1', 0));
  await otherTab.readCart();
  otherTab.setCart(cart('cart-token-1', 2));
  await otherTab.window.fetch('/cart/change.js', { method: 'POST' });
  await otherTab.readCart();

  await first.window.fetch('/checkout');
  const markers = first.snapshots.filter(({ event }) => event.checkout_started);
  assert.equal(markers.length, 2);
  assert.ok(markers[1].event.occurred_at > markers[0].event.occurred_at);
});

test('recovery never puts the contact token in the product dedupe key', async () => {
  const session = storage();
  const page = bootPilot({
    session, historyAvailable: false, product: { id: 12, title: 'Bolsa' }, url: store + '/products/bolsa?kora_contact_token=AbC123dEfG',
  });
  await page.readCart(250);
  assert.ok(Object.keys(session).some(key => key.startsWith('__kora_pv__')));
  assert.ok(Object.keys(session).every(key => !key.includes('AbC123dEfG')));
});

test('a stock-limited 422 from cart/add still refreshes the partially updated cart', async () => {
  const page = bootPilot({ mutationStatus: 422 });
  page.setCart(cart('cart-token-1', 0));
  await page.readCart();
  page.setCart(cart('cart-token-1', 2));
  const response = await page.window.fetch({ url: '/cart/add.js', method: 'POST' });
  assert.equal(response.status, 422);
  await page.readCart();
  assert.equal(page.visits.some(event => event.action_type === 'add_to_cart'), false);
  assert.equal(page.snapshots[1].event.cart_snapshot.items[0].quantity, 2);
});

const pilotUrl = 'https://www.friga.com.br/products/bolsa';
const pilotProduct = { id: 12, variant_id: 34, title: 'Bolsa' };
test('Friga pilot ignores retired cookies and cached aliases when pixel is missing', async () => {
  const session = storage({ __kora_shopify_client_id__: 'stale' });
  const page = boot({ url: pilotUrl, pilot: true, uid: randomUUID(), product: pilotProduct, session });
  page.runTimer(250);
  for (let i = 0; i < 8; i++) page.runTimer(100);
  await settle();
  const views = page.sent.map(JSON.parse).filter(e => e.action_type === 'product_view');
  assert.equal(views.length, 1);
  assert.equal(views[0].shopify_client_id, null);
  assert.equal(session.getItem('__kora_friga_v1:accepted'), null);
});

const bridgeShop = 'friga.myshopify.com';
const bridgeKey = '__kora_shopify_v1:' + bridgeShop;
test('the bridge isolates stores and rejects stale, malformed and cross-session answers', async () => {
  for (const invalid of ['nonce', 'session', 'shop', 'length', 'closed', 'expired', 'host']) {
    const session = storage();
    const page = boot({ url: pilotUrl, bridge: true, permanent: bridgeShop, uid: randomUUID(), product: pilotProduct, session });
    const request = JSON.parse(session.getItem(bridgeKey));
    const cycle = JSON.parse(session.getItem(bridgeKey + ':cycle'));
    const key = invalid === 'shop' ? '__kora_shopify_v1:other.myshopify.com' : bridgeKey;
    session.setItem(key + ':answer', JSON.stringify({
      nonce: invalid === 'nonce' ? randomUUID() : request.nonce,
      alias: 'kf1.' + 'a'.repeat(invalid === 'length' ? 63 : 64),
    }));
    if (invalid === 'session') session.setItem('_kora_sid', randomUUID());
    if (invalid === 'host') cycle.host = 'other.example';
    if (invalid === 'closed') cycle.closed = true;
    if (invalid === 'expired') cycle.at -= 1800000;
    session.setItem(bridgeKey + ':cycle', JSON.stringify(cycle));
    page.runTimer(250);
    for (let i = 0; i < 8; i++) page.runTimer(100);
    await settle();
    assert.equal(page.sent.map(JSON.parse).find(e => e.action_type === 'product_view').shopify_client_id, null);
    assert.equal(session.getItem(bridgeKey + ':accepted'), null);
  }
});

test('legacy Friga answers still work and the public signal contains no identifier', async () => {
  const session = storage();
  const key = '__kora_friga_v1';
  const alias = 'kf1.' + 'a'.repeat(64);
  const signals = [];
  const page = boot({ url: pilotUrl, pilot: true, uid: randomUUID(), product: pilotProduct, session,
    shopify: {
      customerPrivacy: { analyticsProcessingAllowed: () => true, marketingAllowed: () => true },
      analytics: { publish(name, data) { signals.push([name, JSON.stringify(data)]); } },
    },
    fetchOverride(path) {
      if (path === 'https://api.example/events') return Promise.resolve({
        status: 200, ok: true, json: async () => ({ schema: 'friga', shopify_client_id: alias }),
      });
    },
  });
  session.setItem(key + ':answer', JSON.stringify({ nonce: JSON.parse(session.getItem(key)).nonce, alias }));
  page.runTimer(250);
  await settle();
  assert.deepEqual(signals, [['kora:visitor_ready', '{}']]);
  assert.equal(session.getItem(key + ':accepted'), alias);
});

test('a delayed API acknowledgement cannot reopen a revoked, changed or superseded journey', async () => {
  for (const change of ['consent', 'uid', 'sid', 'page', 'none']) {
    const session = storage(), local = storage();
    let allowed = true, resolve;
    const response = new Promise(done => { resolve = done; });
    const alias = 'kf1.' + 'a'.repeat(64);
    const page = boot({
      url: pilotUrl, bridge: true, permanent: bridgeShop, uid: randomUUID(), product: pilotProduct, session, local,
      shopify: { customerPrivacy: { analyticsProcessingAllowed: () => allowed, marketingAllowed: () => true } },
      fetchOverride(path, options) {
        if (path === 'https://api.example/events' && JSON.parse(options.body).action_type === 'product_view') {
          return Promise.resolve({ status: 200, ok: true, json: () => response });
        }
      },
    });
    session.setItem(bridgeKey + ':answer', JSON.stringify({ nonce: JSON.parse(session.getItem(bridgeKey)).nonce, alias }));
    page.runTimer(250);
    await settle();
    if (change === 'consent') { allowed = false; page.listeners.get('visitorConsentCollected')(); }
    if (change === 'uid') local.setItem('_kora_uid', randomUUID());
    if (change === 'sid') session.setItem('_kora_sid', randomUUID());
    if (change === 'page') session.setItem(bridgeKey, JSON.stringify({ nonce: randomUUID() }));
    resolve({ domain_used: 'friga.com.br', schema: 'friga', shopify_client_id: alias });
    await settle();
    assert.equal(session.getItem(bridgeKey + ':accepted'), change === 'none' ? alias : null);
  }
});

// Point FRIGA_PIXEL at the shared checkout extension's src/index.js.
const integration = process.env.FRIGA_PIXEL ? test : test.skip;
function journey({ consent = true, confirm = true, url = pilotUrl, late = false, permanent = bridgeShop, trackingVersion, tenant, schema = 'friga', domain = new URL(url).hostname } = {}) {
  const session = storage(), local = storage(), handlers = {}, sent = [], views = [];
  const id = randomUUID();
  const storefrontActions = [];
  let change;
  const event = (clientId = id) => ({ clientId, context: { document: { location: { href: url } } },
    data: { checkout: { email: 'buyer@example.invalid' } } });
  const privacy = () => ({ marketingAllowed: consent, analyticsProcessingAllowed: true });
  const register = callback => callback({
    settings: { backend_url: 'https://api.example', actions_path: '/events', pixel_path: '/contacts', tracking_version: trackingVersion, shop_domain: permanent },
    analytics: { subscribe(name, cb) { handlers[name] = cb; } },
    browser: { sessionStorage: session, localStorage: local }, init: { customerPrivacy: privacy(), data: { shop: { myshopifyDomain: permanent, storefrontUrl: new URL(url).origin } } },
    customerPrivacy: { subscribe(name, cb) { change = cb; } },
  });
  const path = process.env.FRIGA_PIXEL;
  const { sha256 } = require('node:module').createRequire(path)('js-sha256');
  runInNewContext(readFileSync(path, 'utf8').replace(/^import .*$/gm, ''), {
    register, sha256, URL, console: { log() {}, warn() {}, error(e) { throw Error(e); } },
    fetch: async (_, options) => { sent.push(JSON.parse(options.body)); return { ok: true }; },
  });
  const page = boot({ url, product: pilotProduct, uid: randomUUID(), bridge: true, tenant, permanent, session, local,
    shopify: {
      analytics: { publish: name => late ? undefined : handlers[name](event()) },
      customerPrivacy: { analyticsProcessingAllowed: () => true, marketingAllowed: () => consent },
    },
    fetchOverride(path, options) {
      if (path !== 'https://api.example/events') return;
      const body = JSON.parse(options.body);
      storefrontActions.push(body);
      if (body.action_type === 'product_view') views.push(body);
      return Promise.resolve({ ok: true, status: 200, json: async () => ({
        schema, domain_used: domain, shopify_client_id: confirm ? body.shopify_client_id : null,
      }) });
    },
  });
  return { page, session, local, views, sent, id, storefrontActions, emit: (name, client, data) => handlers[name]({ ...event(client), ...data }),
    revoke: async () => { consent = false; page.listeners.get('visitorConsentCollected')(); await change({ customerPrivacy: privacy() }); } };
}

integration('real pixel + tracker agree only after API confirmation, even when the pixel arrives late', async () => {
  for (const late of [false, true]) {
    const j = journey({ late });
    await settle();
    j.page.runTimer(250);
    if (late) { await j.emit('page_viewed'); j.page.runTimer(100); }
    await settle();
    await j.page.window.fetch('/checkout');
    await j.emit('checkout_started');
    await j.emit('checkout_contact_info_submitted');
    assert.equal(j.views.length, 1);
    const alias = j.views[0].shopify_client_id;
    assert.match(alias, /^kf1\.[a-f0-9]{64}$/);
    assert.deepEqual(j.sent.map(e => e.shopify_client_id), [alias, alias]);
    assert.equal(j.sent[0].action_type, 'begin_checkout');
    assert.equal(j.sent[1].email, 'buyer@example.invalid');
    assert.equal(j.sent[1].user_id, undefined);
    assert.equal(JSON.stringify(j.views).includes(j.id), false);
    await j.emit('checkout_contact_info_submitted', randomUUID());
    j.local.setItem('_kora_uid', randomUUID());
    await j.emit('checkout_contact_info_submitted');
    assert.equal(j.sent.length, 2);
  }
});
integration('consent denial or withdrawal prevents pixel and tracker capture', async () => {
  for (const consent of [false, true]) {
    const j = journey({ consent });
    await settle();
    if (consent) { await j.revoke(); j.page.runTimer(250); }
    await j.emit('page_viewed');
    await j.emit('checkout_started');
    await j.emit('checkout_contact_info_submitted');
    assert.equal(j.views.length + j.sent.length, 0);
    assert.equal(j.session.getItem(bridgeKey + ':cycle'), null);
  }
});
integration('unconfirmed view or another domain never authorizes a session alias', async () => {
  for (const j of [journey({ confirm: false }), journey({ domain: 'friga.com.br.example' }), journey({ tenant: 'friga', schema: 'other' })]) {
    await settle();
    j.page.runTimer(250);
    await settle();
    await j.emit('checkout_started');
    assert.equal(j.sent[0].shopify_client_id, j.id);
    assert.equal(j.session.getItem(bridgeKey + ':accepted'), null);
  }
});


integration('checkout completion ends the journey even without an email and never falls back on repetition', async () => {
  for (const email of [true, false]) {
    const j = journey();
    await settle();
    j.page.runTimer(250);
    await settle();
    await j.emit('checkout_completed', j.id, email ? {} : { data: { checkout: {} } });
    await j.emit('checkout_completed');
    await j.emit('checkout_started');
    assert.equal(j.sent.length, email ? 1 : 0);
    if (email) assert.equal(j.sent[0].shopify_client_id, j.views[0].shopify_client_id);
    assert.equal(j.session.getItem(bridgeKey + ':accepted'), null);
    assert.ok(JSON.parse(j.session.getItem(bridgeKey + ':cycle')).closed);
  }
});

integration('new and previously supported domains bind to the permanent store and only the pixel sends checkout', async () => {
  for (const host of ['www.new-store.example', 'usevivazz.com', 'another.myshopify.com']) {
    const permanent = 'another.myshopify.com';
    const j = journey({ url: 'https://' + host + '/products/bolsa', permanent,
      domain: host.replace(/^www\./, ''), schema: 'another' });
    await settle();
    j.page.runTimer(250);
    await settle();
    const alias = j.views[0].shopify_client_id;
    assert.match(alias, /^kf1\.[a-f0-9]{64}$/);
    assert.equal(j.session.getItem('__kora_shopify_v1:' + permanent + ':accepted'), alias);
    assert.equal(j.session.getItem(bridgeKey + ':accepted'), null);
    await j.page.window.fetch('/checkout');
    await j.emit('checkout_started');
    assert.deepEqual(j.sent.map(e => e.shopify_client_id), [alias]);
    assert.ok(!j.storefrontActions.some(e => e.action_type === 'begin_checkout'));
    j.session.setItem('_kora_sid', randomUUID());
    await j.emit('checkout_contact_info_submitted');
    assert.equal(j.sent.length, 1);
  }
});

integration('keyed checkout preserves the native Shopify ID and deduplication token hash', async () => {
  for (const trackingVersion of ['2', 'legacy_keyed']) {
    const j = journey({ trackingVersion });
    await settle();
    j.page.runTimer(250);
    await settle();
    await j.emit('checkout_started', j.id, {
      id: randomUUID(), timestamp: new Date().toISOString(), data: { checkout: { token: 'private-token' } },
    });
    assert.equal(j.sent.length, 1);
    assert.equal(j.sent[0].shopify_client_id, j.id);
    assert.match(j.sent[0].client_event_id, /^shopify_checkout_token_sha256:[a-f0-9]{64}$/);
    assert.ok(!JSON.stringify(j.sent).includes('private-token'));
  }
});

test('only the explicitly enabled Shopify bridge signals its storefront admission', async () => {
  for (const bridge of [false, true]) {
    const page = boot({url:pilotUrl, bridge, permanent:bridgeShop, uid:randomUUID(), product:pilotProduct});
    await settle(); page.runTimer(250); if(bridge){ for(let n=0;n<8;n++)page.runTimer(100);}
    await settle();
    const events=page.sent.map(JSON.parse).filter(e=>e.tracking_version===2);
    assert.ok(events.some(e=>e.action_type==='product_view'), JSON.stringify({bridge,events:page.sent.map(JSON.parse).map(e=>[e.action_type,e.tracking_version])}));
    for(const event of events) assert.equal(event.shopify_session_bridge,bridge?true:undefined);
  }
});
