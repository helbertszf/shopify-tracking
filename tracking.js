(function (startTracker) {
  "use strict";

  // ============================================================
  // 0) Guard - evita inicializar duas vezes
  // ============================================================
  try {
    if (window.__KORA_TRACKER_INITIALIZED__) {
      return;
    }
    window.__KORA_TRACKER_INITIALIZED__ = true;
  } catch (_e) {
    // segue
  }

  // ============================================================
  // 1) Config
  // ============================================================
  var CONFIG = window.__KORA_TRACKER_CONFIG__ || {};
  var provider = typeof CONFIG.provider === "string" && CONFIG.provider.trim()
    ? CONFIG.provider : "shopify";
  var storefrontHostname = window.location.hostname.toLowerCase().replace(/^www\./, "");
  var sharedV2Storefronts = [
    "alastra.com.br", "anasatelie.com.br", "brunaerler.com.br", "bottegavera.com.br",
    "callmyclassics.com.br", "circletime.com.br", "fiezzo.com", "floravieonline.com.br",
    "jubijufinas.com.br", "lindaflormodafeminina.com.br", "loibrasil.com.br", "useluminus.com.br",
    "lojalunaire.com", "paccostore.com.br", "reginasarkis.com.br", "sleepo.com.br",
    "somosplus.com.br", "svarts.com.br", "vilmamirian.com.br"
  ];
  var sharedStorefrontV2 = sharedV2Storefronts.indexOf(storefrontHostname) !== -1;
  var trackingV2 = provider.toLowerCase() === "shopify" && (sharedStorefrontV2 || CONFIG.tracking_version === 2);
  // Keep the storefront checkout marker until the checkout pixel completes its own cutover.
  var checkoutByPixel = trackingV2 && (!sharedStorefrontV2 || storefrontHostname === "paccostore.com.br");
  var started = false;
  var previouslyAllowed = false;
  var consentRevision = 0;
  var resumeTracker;
  var initialLinkToken = null;
  if (trackingV2) {
    try {
      var pageUrl = new URL(window.location.href);
      if (pageUrl.searchParams.has("kora_contact_token")) {
        if (CONFIG.contact_link_claim_enabled === true) {
          initialLinkToken = pageUrl.searchParams.get("kora_contact_token");
        }
        pageUrl.searchParams.delete("kora_contact_token");
        window.history.replaceState(window.history.state, "", pageUrl.pathname + pageUrl.search + pageUrl.hash);
      }
    } catch (_e) {}
  }

  function trackingAllowed() {
    if (!trackingV2) return true;
    try {
      var privacy = window.Shopify && window.Shopify.customerPrivacy;
      return !!privacy && privacy.analyticsProcessingAllowed() === true &&
        privacy.marketingAllowed() === true;
    } catch (_e) {
      return false;
    }
  }

  function startIfAllowed() {
    if (started || (trackingV2 && document.readyState === "loading") || !trackingAllowed()) return;
    started = true;
    previouslyAllowed = true;
    var linkToken = initialLinkToken;
    initialLinkToken = null;
    resumeTracker = startTracker(CONFIG, provider, trackingV2, checkoutByPixel, permittedConsentRevision, linkToken);
  }

  function permittedConsentRevision() {
    return trackingAllowed() ? consentRevision : null;
  }

  function onConsentChange() {
    if (!trackingAllowed()) {
      if (previouslyAllowed) consentRevision++;
      previouslyAllowed = false;
    } else if (!started) {
      startIfAllowed();
    } else if (!previouslyAllowed) {
      previouslyAllowed = true;
      resumeTracker();
    }
  }

  if (trackingV2) {
    document.addEventListener("visitorConsentCollected", onConsentChange);
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", startIfAllowed, { once: true });
    }
    var shopify = window.Shopify;
    if (shopify && typeof shopify.loadFeatures === "function" &&
        (!shopify.customerPrivacy || typeof shopify.customerPrivacy.analyticsProcessingAllowed !== "function")) {
      shopify.loadFeatures([{ name: "consent-tracking-api", version: "1.0" }], function (error) {
        if (!error) startIfAllowed();
      });
    }
  }
  startIfAllowed();
})(function (CONFIG, provider, trackingV2, checkoutByPixel, permittedConsentRevision, linkToken) {
  "use strict";

  function trackingAllowed() {
    return permittedConsentRevision() !== null;
  }

  function sameConsent(revision) {
    return revision !== null && revision === permittedConsentRevision();
  }

  function isNonEmptyString(value) {
    return typeof value === "string" && value.trim().length > 0;
  }

  function safeTrim(value) {
    return isNonEmptyString(value) ? value.trim() : "";
  }

  function normalizeBaseUrl(url) {
    var s = safeTrim(url);
    if (!s) return "";
    return s.replace(/\/+$/, "");
  }

  function joinUrl(base, path) {
    var b = normalizeBaseUrl(base);
    var p = safeTrim(path);

    if (!b) return "";
    if (!p) return b;

    if (p.charAt(0) !== "/") {
      p = "/" + p;
    }
    return b + p;
  }

  var backendUrl = normalizeBaseUrl(CONFIG.backend_url);
  var eventsUrl = joinUrl(backendUrl, CONFIG.events_path);
  var leadsUrl = joinUrl(backendUrl, CONFIG.leads_path);
  var contactLinkClaimPath = isNonEmptyString(CONFIG.contact_link_claim_path)
    ? CONFIG.contact_link_claim_path.trim()
    : "/api/tracking/contact-links/claim";
  var contactLinkClaimUrl = joinUrl(backendUrl, contactLinkClaimPath);
  var contactLinkClaimEnabled = CONFIG.contact_link_claim_enabled === true;

  var cookieNameUserId = isNonEmptyString(CONFIG.cookie_name_user_id)
    ? CONFIG.cookie_name_user_id.trim()
    : "_kora_uid";

  var localStorageKeyUserId = isNonEmptyString(CONFIG.local_storage_key_user_id)
    ? CONFIG.local_storage_key_user_id.trim()
    : "_kora_uid";

  var sessionStorageKeySessionId = isNonEmptyString(CONFIG.session_storage_key_session_id)
    ? CONFIG.session_storage_key_session_id.trim()
    : "_kora_sid";

  var source = isNonEmptyString(CONFIG.source) ? CONFIG.source : "shopify_app_embed";
  var V2_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  // Page type: hoje você manda via data-attribute no root.
  function getPageType() {
    try {
      if (CONFIG.page_type) {
        return CONFIG.page_type;
      }
      var root = document.getElementById("kora-tracking-root");
      if (root && root.dataset && root.dataset.pageType) {
        return root.dataset.pageType;
      }
    } catch (_e) {}
    return null;
  }

  function getShopDomain() {
    try {
      if (CONFIG.shop && CONFIG.shop.domain) return CONFIG.shop.domain;
      var root = document.getElementById("kora-tracking-root");
      if (root && root.dataset && root.dataset.shopDomain) {
        return root.dataset.shopDomain;
      }
    } catch (_e) {}
    return null;
  }

  var shopDomain = getShopDomain();
  var pageType = getPageType();

  var CONTACT_LINK_TOKEN_PARAMETER = "kora_contact_token";
  var CONTACT_LINK_TOKEN_STORAGE_KEY = "kora_contact_token";
  var CONTACT_LINK_TOKEN_PATTERN = /^(?:[A-Za-z0-9]{10}|[A-Za-z0-9_-]{22})$/;

  function redactContactLinkUrl(value) {
    if (!value) return value;
    try {
      var url = new URL(value);
      if (url.searchParams.has(CONTACT_LINK_TOKEN_PARAMETER)) {
        url.searchParams.delete(CONTACT_LINK_TOKEN_PARAMETER);
        return url.toString();
      }
    } catch (_e) {}
    return value;
  }

  function captureContactLinkToken() {
    var urls = [window.location.href];
    try {
      var navigation = window.performance && window.performance.getEntriesByType("navigation")[0];
      if (navigation && navigation.name) urls.push(navigation.name);
    } catch (_e) {}

    var token = CONTACT_LINK_TOKEN_PATTERN.test(linkToken || "") ? linkToken : "";
    for (var i = 0; !token && i < urls.length; i++) {
      try {
        var candidateUrl = new URL(urls[i]);
        if (candidateUrl.origin !== window.location.origin) continue;
        var candidate = safeTrim(candidateUrl.searchParams.get(CONTACT_LINK_TOKEN_PARAMETER));
        if (CONTACT_LINK_TOKEN_PATTERN.test(candidate)) {
          token = candidate;
          break;
        }
      } catch (_e) {}
    }

    if (token) {
      try {
        localStorage.setItem(CONTACT_LINK_TOKEN_STORAGE_KEY, token);
        var tenant = String(CONFIG.tenant_slug || CONFIG.tenant || "storefront").trim().toLowerCase();
        var domain = String(shopDomain || window.location.hostname || "store").trim().toLowerCase();
        localStorage.setItem(
          CONTACT_LINK_TOKEN_STORAGE_KEY + ":" + encodeURIComponent(tenant) + ":" + encodeURIComponent(domain),
          token
        );
      } catch (_e) {}
    }
    try {
      var url = new URL(window.location.href);
      if (url.searchParams.has(CONTACT_LINK_TOKEN_PARAMETER)) {
        url.searchParams.delete(CONTACT_LINK_TOKEN_PARAMETER);
        window.history.replaceState(
          window.history.state,
          "",
          url.pathname + url.search + url.hash
        );
      }
    } catch (_e) {}
    return token;
  }

  var contactLinkToken = contactLinkClaimEnabled ? captureContactLinkToken() : "";

  if (!eventsUrl) {
    console.warn("[KoraTracker] backend_url/events_path não configurado corretamente.");
  }

  // ============================================================
  // 2) UUID
  // ============================================================
  function generateUuid() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === "function") {
        return window.crypto.randomUUID();
      }
    } catch (_e) {}

    // fallback
    var template = "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx";
    return template.replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      var v = c === "x" ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  // ============================================================
  // 3) Cookie helpers
  // ============================================================
  function getCookieRaw(name) {
    try {
      var nameEq = name + "=";
      var parts = document.cookie.split(";");
      for (var i = 0; i < parts.length; i++) {
        var c = parts[i];
        while (c.charAt(0) === " ") {
          c = c.substring(1);
        }
        if (c.indexOf(nameEq) === 0) {
          return c.substring(nameEq.length);
        }
      }
    } catch (_e) {}
    return null;
  }

  function safeDecodeURIComponent(value) {
    if (!isNonEmptyString(value)) return value;
    try {
      return decodeURIComponent(value);
    } catch (_e) {
      return value;
    }
  }

  function getCookie(name) {
    var raw = getCookieRaw(name);
    if (!isNonEmptyString(raw)) return null;
    return safeDecodeURIComponent(raw);
  }

  function setCookie(name, value, days) {
    try {
      var v = String(value || "");
      var maxAge = 0;

      if (typeof days === "number" && days > 0) {
        maxAge = Math.floor(days * 24 * 60 * 60);
      } else {
        // default 365 dias
        maxAge = 365 * 24 * 60 * 60;
      }

      var secureFlag = "";
      try {
        if (window.location && window.location.protocol === "https:") {
          secureFlag = "; Secure";
        }
      } catch (_e) {}

      // SameSite=Lax + path=/
      document.cookie =
        name +
        "=" +
        encodeURIComponent(v) +
        "; Max-Age=" +
        maxAge +
        "; Path=/" +
        "; SameSite=Lax" +
        secureFlag;
    } catch (_e) {}
  }

  // ============================================================
  // 4) Identify user_id and session_id
  // ============================================================
  function sanitizeId(value) {
    if (!isNonEmptyString(value)) return null;
    var v = value.trim();
    if (!v) return null;

    var lower = v.toLowerCase();
    if (lower === "null" || lower === "undefined" || lower === "nan") {
      return null;
    }
    return v;
  }

  function getOrCreateUserId() {
    var cookieValue = sanitizeId(getCookie(cookieNameUserId));
    if (cookieValue) {
      try {
        localStorage.setItem(localStorageKeyUserId, cookieValue);
      } catch (_e) {}
      return cookieValue;
    }

    var storageValue = null;
    try {
      storageValue = sanitizeId(localStorage.getItem(localStorageKeyUserId));
    } catch (_e) {}

    if (storageValue) {
      setCookie(cookieNameUserId, storageValue, 365);
      return storageValue;
    }

    var newId = generateUuid();
    setCookie(cookieNameUserId, newId, 365);
    try {
      localStorage.setItem(localStorageKeyUserId, newId);
    } catch (_e) {}
    return newId;
  }

  function getOrCreateSessionId() {
    var storageValue = null;
    try {
      storageValue = sanitizeId(sessionStorage.getItem(sessionStorageKeySessionId));
    } catch (_e) {}

    if (storageValue && (!trackingV2 || V2_SESSION_ID.test(storageValue))) return storageValue;

    var newId = generateUuid();
    try {
      sessionStorage.setItem(sessionStorageKeySessionId, newId);
    } catch (_e) {}
    return newId;
  }

  var userId = getOrCreateUserId();
  var sessionId = getOrCreateSessionId();

  function getSessionAttribution() {
    var key = sessionStorageKeySessionId + ":attribution:v2";
    var now = Date.now();
    try {
      var previous = JSON.parse(sessionStorage.getItem(key));
      if (previous && previous.sessionId === sessionId) {
        var started = Date.parse(previous.startedAt);
        if (started <= now && started >= now - 30 * 86400000 &&
            new URL(previous.landingPageUrl).origin === window.location.origin) {
          return previous;
        }
      }
    } catch (_e) {}

    var attribution = {
      sessionId: sessionId,
      startedAt: new Date(now).toISOString(),
      landingPageUrl: redactContactLinkUrl(window.location.href),
      referrer: redactContactLinkUrl(document.referrer || null)
    };
    try {
      sessionStorage.setItem(key, JSON.stringify(attribution));
    } catch (_e) {}
    return attribution;
  }

  var sessionAttribution = trackingV2 ? getSessionAttribution() : null;

  // ============================================================
  // 4.1) Shopify clientId (best-effort via cookies)
  // ============================================================
  var SHOPIFY_CLIENT_ID_CACHE_KEY = "__kora_shopify_client_id__";

  function normalizeShopifyClientId(value) {
    if (!isNonEmptyString(value)) return null;
    var v = value.trim();
    if (!v) return null;

    // remove aspas se vier com quotes
    if ((v.charAt(0) === '"' && v.charAt(v.length - 1) === '"') ||
        (v.charAt(0) === "'" && v.charAt(v.length - 1) === "'")) {
      v = v.substring(1, v.length - 1).trim();
    }

    if (!v) return null;

    var lower = v.toLowerCase();
    if (lower === "null" || lower === "undefined" || lower === "nan") return null;

    return v;
  }

  function getShopifyClientIdFromCookies() {
    // Ordem de tentativa (best-effort). O mais comum para identificação persistente é _shopify_y.
    var candidates = [
      "_shopify_y",
      "_shopify_sa_p",
      "_shopify_sa_t",
      "_shopify_s"
    ];

    for (var i = 0; i < candidates.length; i++) {
      var name = candidates[i];
      var val = normalizeShopifyClientId(getCookie(name));
      if (val) return val;
    }
    return null;
  }

  function getCachedShopifyClientId() {
    try {
      return normalizeShopifyClientId(sessionStorage.getItem(SHOPIFY_CLIENT_ID_CACHE_KEY));
    } catch (_e) {
      return null;
    }
  }

  function setCachedShopifyClientId(value) {
    try {
      if (value) {
        sessionStorage.setItem(SHOPIFY_CLIENT_ID_CACHE_KEY, value);
      }
    } catch (_e) {}
  }

  function getShopifyClientId() {
    // cache em sessionStorage para não ficar lendo/parsing de cookies o tempo todo
    var cached = getCachedShopifyClientId();
    if (cached) return cached;

    var fromCookie = getShopifyClientIdFromCookies();
    if (fromCookie) {
      setCachedShopifyClientId(fromCookie);
      return fromCookie;
    }

    return null;
  }

  var shopifyClientId = getShopifyClientId();

  // ============================================================
  // 5) Send to backend
  // ============================================================
  function buildBasePayload() {
    return {
      user_id: userId,
      session_id: sessionId,

      // NOVO: shopify_client_id (best-effort)
      shopify_client_id: shopifyClientId || null,

      provider: provider,
      source: source,
      shop_domain: shopDomain || null,
      page_type: pageType || null,
      page_url: typeof window !== "undefined" && window.location ? window.location.href : null,
      referrer: typeof document !== "undefined" ? document.referrer : null,
      user_agent: typeof navigator !== "undefined" ? navigator.userAgent : null
    };
  }

  function safeJsonStringify(obj) {
    try {
      return JSON.stringify(obj);
    } catch (_e) {
      return "{}";
    }
  }

  var CONTACT_LINK_CLAIMED_STORAGE_KEY = "__kora_contact_link_claimed__";
  var contactLinkClaimAttempted = false;

  function wasContactLinkClaimedInSession() {
    try {
      var claimed = JSON.parse(
        sessionStorage.getItem(CONTACT_LINK_CLAIMED_STORAGE_KEY) || "null"
      );
      return !!(
        claimed &&
        claimed.token === contactLinkToken &&
        claimed.user_id === userId &&
        claimed.session_id === sessionId
      );
    } catch (_e) {
      return false;
    }
  }

  function markContactLinkClaimedInSession() {
    try {
      sessionStorage.setItem(
        CONTACT_LINK_CLAIMED_STORAGE_KEY,
        safeJsonStringify({
          token: contactLinkToken,
          user_id: userId,
          session_id: sessionId
        })
      );
    } catch (_e) {}
  }

  function claimContactLinkIdentity() {
    if (
      !trackingAllowed() ||
      !contactLinkClaimEnabled ||
      contactLinkClaimAttempted ||
      !contactLinkToken ||
      !contactLinkClaimUrl ||
      !window.fetch ||
      wasContactLinkClaimedInSession()
    ) {
      return;
    }
    contactLinkClaimAttempted = true;
    var revision = permittedConsentRevision();

    try {
      var pageUrl = new URL(window.location.href);
      pageUrl.searchParams.delete(CONTACT_LINK_TOKEN_PARAMETER);
      fetch(contactLinkClaimUrl, {
        method: "POST",
        mode: "cors",
        credentials: "omit",
        referrerPolicy: trackingV2 ? "strict-origin" : undefined,
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: safeJsonStringify({
          token: contactLinkToken,
          user_id: userId,
          session_id: sessionId,
          platform: provider || "shopify",
          page_url: pageUrl.toString()
        })
      }).then(function (response) {
        if (response.ok && sameConsent(revision)) {
          markContactLinkClaimedInSession();
        }
      }).catch(function () {});
    } catch (_e) {}
  }

  function sendEvent(actionType, extraData) {
    var revision = permittedConsentRevision();
    if (!eventsUrl || revision === null) return;

    // atualiza o clientId antes de cada envio (se o cookie aparecer depois)
    // sem isso, em alguns cenários ele poderia ser null na primeira página.
    try {
      var latestClientId = getShopifyClientId();
      if (latestClientId && latestClientId !== shopifyClientId) {
        shopifyClientId = latestClientId;
      }
    } catch (_e) {}

    var payload = buildBasePayload();
    payload.action_type = actionType;

    if (extraData && typeof extraData === "object") {
      for (var k in extraData) {
        if (Object.prototype.hasOwnProperty.call(extraData, k)) {
          payload[k] = extraData[k];
        }
      }
    }

    if (trackingV2 && actionType !== "begin_checkout") {
      payload.tracking_version = 2;
      payload.platform = "shopify";
      payload.source = "shopify_app_embed";
      payload.shop_domain = window.location.hostname;
      payload.client_event_id = generateUuid();
      payload.occurred_at = new Date().toISOString();
      payload.session_started_at = sessionAttribution.startedAt;
      payload.page_url = redactContactLinkUrl(payload.page_url);
      payload.landing_page_url = redactContactLinkUrl(sessionAttribution.landingPageUrl);
      payload.referrer = redactContactLinkUrl(sessionAttribution.referrer);
      sendTrackingV2(safeJsonStringify(payload), 0, revision);
      return;
    }

    if (trackingV2) {
      payload.provider = "shopify";
      payload.source = "shopify_app_embed";
      payload.shop_domain = window.location.hostname;
      payload.page_url = redactContactLinkUrl(payload.page_url);
      payload.preserve_session_attribution = true;
      payload.session_started_at = sessionAttribution.startedAt;
      payload.landing_page_url = redactContactLinkUrl(sessionAttribution.landingPageUrl);
      payload.referrer = redactContactLinkUrl(sessionAttribution.referrer);
    }
    try {
      fetch(eventsUrl, {
        method: "POST",
        referrerPolicy: trackingV2 ? "strict-origin" : undefined,
        headers: { "Content-Type": "application/json" },
        body: safeJsonStringify(payload),
        keepalive: true
      }).catch(function (e) {
        console.error("[KoraTracker] Erro ao enviar evento:", actionType, e);
      });
    } catch (e) {
      console.error("[KoraTracker] Falha ao executar fetch do evento:", actionType, e);
    }
  }

  function sendTrackingV2(body, attempt, revision) {
    if (!sameConsent(revision)) return;

    function retry() {
      if (attempt < 2) {
        setTimeout(function () { sendTrackingV2(body, attempt + 1, revision); }, 1000 * Math.pow(2, attempt));
      }
    }

    try {
      fetch(eventsUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body,
        referrerPolicy: "strict-origin",
        keepalive: true
      }).then(function (response) {
        if (response.status === 408 || response.status === 429 || response.status >= 500) retry();
      }, retry);
    } catch (_e) {
      retry();
    }
  }

  // ============================================================
  // 6) Dedupe helpers
  // ============================================================
  function getSessionFlag(key) {
    try {
      return sessionStorage.getItem(key);
    } catch (_e) {
      return null;
    }
  }

  function setSessionFlag(key, value) {
    try {
      sessionStorage.setItem(key, value);
    } catch (_e) {}
  }

  var SITE_VISIT_SENT_KEY = "__kora_site_visit_sent__";
  var BEGIN_CHECKOUT_SENT_KEY = "__kora_begin_checkout_sent__";
  var VIEW_CART_SENT_KEY = "__kora_view_cart_sent__";

  // ============================================================
  // 7) Cart helpers
  // ============================================================
  function fetchCartJson(timeoutMs) {
    return new Promise(function (resolve) {
      var done = false;

      function finish(value) {
        if (done) return;
        done = true;
        resolve(value);
      }

      var timeout = setTimeout(function () {
        finish(null);
      }, typeof timeoutMs === "number" ? timeoutMs : 2500);

      try {
        fetch("/cart.js", {
          method: "GET",
          headers: { Accept: "application/json" },
          credentials: "same-origin",
          referrerPolicy: trackingV2 ? "strict-origin" : undefined
        })
          .then(function (r) {
            if (!r || !r.ok) return null;
            return r.json();
          })
          .then(function (json) {
            clearTimeout(timeout);
            finish(json || null);
          })
          .catch(function () {
            clearTimeout(timeout);
            finish(null);
          });
      } catch (_e) {
        clearTimeout(timeout);
        finish(null);
      }
    });
  }

  function normalizeMoneyToNumber(value) {
    if (value === null || value === undefined) return null;
    var num = Number(value);
    if (!Number.isFinite(num)) return null;
    return num;
  }

  function normalizeCartForEvent(cartJson) {
    if (!cartJson || typeof cartJson !== "object") {
      return { cart_value: null, items_count: null };
    }

    var totalPriceCents = normalizeMoneyToNumber(cartJson.total_price);
    var itemCount = normalizeMoneyToNumber(cartJson.item_count);

    var cartValue = null;
    if (totalPriceCents !== null) {
      cartValue = totalPriceCents / 100;
    }

    return {
      cart_value: cartValue,
      items_count: itemCount
    };
  }

  // ============================================================
  // 8) Product detection
  // ============================================================
  function toNumber(value) {
    var n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function pickFirstNonEmptyString(values) {
    for (var i = 0; i < values.length; i++) {
      if (isNonEmptyString(values[i])) return values[i].trim();
    }
    return null;
  }

  function getMetaContent(selector) {
    try {
      var el = document.querySelector(selector);
      if (!el) return null;
      var v = el.getAttribute("content");
      return isNonEmptyString(v) ? v.trim() : null;
    } catch (_e) {
      return null;
    }
  }

  function tryGetProductFromConfig() {
    try {
      if (CONFIG && CONFIG.product && typeof CONFIG.product === "object") {
        return CONFIG.product;
      }
    } catch (_e) {}
    return null;
  }

  function tryGetProductFromShopifyAnalytics() {
    try {
      if (window.ShopifyAnalytics && window.ShopifyAnalytics.meta) {
        var meta = window.ShopifyAnalytics.meta;

        if (meta.product) {
          return meta.product;
        }

        if (meta.page && meta.page.pageType === "product" && meta.page.resourceId) {
          return {
            id: String(meta.page.resourceId)
          };
        }
      }
    } catch (_e) {}
    return null;
  }

  function tryGetProductFromJsonLd() {
    try {
      var scripts = document.querySelectorAll('script[type="application/ld+json"]');
      for (var i = 0; i < scripts.length; i++) {
        var text = scripts[i] ? scripts[i].textContent : null;
        if (!isNonEmptyString(text)) continue;

        var json = null;
        try {
          json = JSON.parse(text);
        } catch (_e) {
          continue;
        }

        var candidates = [];

        if (Array.isArray(json)) {
          candidates = json;
        } else if (json && typeof json === "object") {
          if (Array.isArray(json["@graph"])) {
            candidates = json["@graph"];
          } else {
            candidates = [json];
          }
        }

        for (var j = 0; j < candidates.length; j++) {
          var node = candidates[j];
          if (!node || typeof node !== "object") continue;

          var type = node["@type"];
          if (type === "Product") {
            return node;
          }
        }
      }
    } catch (_e) {}
    return null;
  }

  function normalizeProductObject(productObj) {
    if (!productObj || typeof productObj !== "object") return null;

    var id = null;
    var sku = null;
    var name = null;
    var category = null;
    var price = null;
    var variantId = null;
    var brand = null;

    if (productObj.id !== undefined && productObj.id !== null) {
      id = String(productObj.id);
    }
    if (productObj.product_id !== undefined && productObj.product_id !== null) {
      id = String(productObj.product_id);
    }
    if (productObj.productId !== undefined && productObj.productId !== null) {
      id = String(productObj.productId);
    }

    if (productObj.sku !== undefined && productObj.sku !== null) {
      sku = String(productObj.sku);
    }

    name = pickFirstNonEmptyString([
      productObj.title,
      productObj.name,
      productObj.product_title,
      productObj.product_name
    ]);

    category = pickFirstNonEmptyString([
      productObj.type,
      productObj.category,
      productObj.product_type
    ]);

    if (productObj.variant_id !== undefined && productObj.variant_id !== null) {
      variantId = String(productObj.variant_id);
    }
    if (productObj.variantId !== undefined && productObj.variantId !== null) {
      variantId = String(productObj.variantId);
    }

    if (!name && isNonEmptyString(productObj.name)) {
      name = productObj.name.trim();
    }
    if (!brand && productObj.brand) {
      if (typeof productObj.brand === "string") brand = productObj.brand;
      if (productObj.brand.name) brand = productObj.brand.name;
    }

    if (price === null) {
      if (productObj.price !== undefined && productObj.price !== null) {
        price = toNumber(productObj.price);
      }
    }
    if (price === null && productObj.offers) {
      var offers = productObj.offers;
      if (offers && typeof offers === "object") {
        if (offers.price !== undefined && offers.price !== null) {
          price = toNumber(offers.price);
        } else if (Array.isArray(offers) && offers.length && offers[0] && offers[0].price !== undefined) {
          price = toNumber(offers[0].price);
        }
      }
    }

    if (!name) {
      name = getMetaContent('meta[property="og:title"]');
    }
    if (price === null) {
      var ogPrice = getMetaContent('meta[property="product:price:amount"]');
      if (ogPrice) {
        price = toNumber(ogPrice);
      }
    }
    if (!brand) {
      brand = getMetaContent('meta[property="product:brand"]');
    }

    return {
      product_id: id,
      product_sku: sku,
      product_name: name,
      product_category: category,
      product_price: price,
      product_variant_id: variantId,
      product_brand: brand
    };
  }

  function isLikelyProductPage() {
    try {
      var pt = pageType;
      if (pt && String(pt).toLowerCase() === "product") return true;

      var path = window.location && window.location.pathname ? window.location.pathname : "";
      if (typeof path === "string" && path.indexOf("/products/") !== -1) return true;
    } catch (_e) {}
    return false;
  }

  function sendProductViewIfPossible() {
    if (!trackingAllowed() || !isLikelyProductPage()) return;

    var pageUrl = window.location && window.location.href ? window.location.href : "";
    var key = "__kora_pv__" + (trackingV2 ? redactContactLinkUrl(pageUrl) : pageUrl);
    if (getSessionFlag(key) === "1") return;

    var rawProduct = tryGetProductFromConfig();
    if (!rawProduct) rawProduct = tryGetProductFromShopifyAnalytics();
    if (!rawProduct) rawProduct = tryGetProductFromJsonLd();

    var normalized = normalizeProductObject(rawProduct);

    if (!normalized) return;
    if (!normalized.product_id && !normalized.product_name) return;

    sendEvent("product_view", normalized);
    setSessionFlag(key, "1");
  }

  // ============================================================
  // 9) site_visit (1x por sessão)
  // ============================================================
  var siteVisitRevision = null;

  function sendSiteVisitOnce() {
    var revision = permittedConsentRevision();
    if (revision === null || siteVisitRevision === revision || getSessionFlag(SITE_VISIT_SENT_KEY) === "1") return;
    siteVisitRevision = revision;

    fetchCartJson(2000).then(function (cartJson) {
      if (!sameConsent(revision)) return;
      var cartInfo = normalizeCartForEvent(cartJson);
      sendEvent("site_visit", {
        cart_value: cartInfo.cart_value,
        items_count: cartInfo.items_count
      });
      setSessionFlag(SITE_VISIT_SENT_KEY, "1");
    });
  }

  // ============================================================
  // 10) view_cart (na página /cart, 1x por sessão)
  // ============================================================
  function isCartPage() {
    try {
      var path = window.location && window.location.pathname ? window.location.pathname : "";
      if (!path) return false;
      return path === "/cart" || path.indexOf("/cart") === 0;
    } catch (_e) {}
    return false;
  }

  var viewCartRevision = null;

  function sendViewCartOnceIfCartPage() {
    var revision = permittedConsentRevision();
    if (revision === null || !isCartPage() || viewCartRevision === revision ||
        getSessionFlag(VIEW_CART_SENT_KEY) === "1") return;
    viewCartRevision = revision;

    fetchCartJson(2500).then(function (cartJson) {
      if (!sameConsent(revision)) return;
      var cartInfo = normalizeCartForEvent(cartJson);
      sendEvent("view_cart", {
        cart_value: cartInfo.cart_value,
        items_count: cartInfo.items_count
      });
      setSessionFlag(VIEW_CART_SENT_KEY, "1");
    });
  }

  // ============================================================
  // 11) begin_checkout (1x por sessão)
  // ============================================================
  function sendBeginCheckoutOnce(extra) {
    if (checkoutByPixel || !trackingAllowed()) return;
    if (getSessionFlag(BEGIN_CHECKOUT_SENT_KEY) === "1") return;

    var payload = extra && typeof extra === "object" ? extra : {};
    sendEvent("begin_checkout", payload);
    setSessionFlag(BEGIN_CHECKOUT_SENT_KEY, "1");
  }

  function attachBeginCheckoutListeners() {
    try {
      document.addEventListener(
        "click",
        function (ev) {
          try {
            var target = ev.target;
            if (!target) return;

            var el = target.closest
              ? target.closest(
                  'a[href*="/checkout"], button[name="checkout"], input[name="checkout"], button[type="submit"][name="checkout"], [data-checkout]'
                )
              : null;

            if (!el) return;

            sendBeginCheckoutOnce({ trigger: "click" });
          } catch (_e) {}
        },
        true
      );

      document.addEventListener(
        "submit",
        function (ev) {
          try {
            var form = ev.target;
            if (!form) return;

            var action = "";
            try {
              action = form.getAttribute("action") || "";
            } catch (_e) {}

            if (typeof action === "string" && action.indexOf("/checkout") !== -1) {
              sendBeginCheckoutOnce({ trigger: "form_submit" });
            }
          } catch (_e) {}
        },
        true
      );

      try {
        var originalAssign = window.location.assign;
        window.location.assign = function (url) {
          try {
            if (typeof url === "string" && url.indexOf("/checkout") !== -1) {
              sendBeginCheckoutOnce({ trigger: "location_assign" });
            }
          } catch (_e) {}
          return originalAssign.apply(window.location, arguments);
        };
      } catch (_e) {}

      try {
        var originalReplace = window.location.replace;
        window.location.replace = function (url) {
          try {
            if (typeof url === "string" && url.indexOf("/checkout") !== -1) {
              sendBeginCheckoutOnce({ trigger: "location_replace" });
            }
          } catch (_e) {}
          return originalReplace.apply(window.location, arguments);
        };
      } catch (_e) {}
    } catch (e) {
      console.error("[KoraTracker] Erro attachBeginCheckoutListeners:", e);
    }
  }

  // ============================================================
  // 12) add_to_cart (fetch + XHR)
  // ============================================================
  function normalizeAddToCartResponseToItems(json) {
    if (!json) return [];

    if (Array.isArray(json)) return json;
    if (json.items && Array.isArray(json.items)) return json.items;

    return [json];
  }

  function sendAddToCartFromItem(item) {
    if (!item || typeof item !== "object") return;

    var productId = item.product_id !== undefined && item.product_id !== null ? String(item.product_id) : null;
    var variantId = item.variant_id !== undefined && item.variant_id !== null ? String(item.variant_id) : null;

    var sku = null;
    if (item.sku !== undefined && item.sku !== null) {
      sku = String(item.sku);
    }

    var name = pickFirstNonEmptyString([item.product_title, item.title, item.name]);
    var quantity = item.quantity !== undefined && item.quantity !== null ? Number(item.quantity) : null;
    if (!Number.isFinite(quantity)) quantity = null;

    var price = null;
    if (item.price !== undefined && item.price !== null) {
      var priceCents = Number(item.price);
      if (Number.isFinite(priceCents)) {
        price = priceCents / 100;
      }
    }

    var variantTitle = pickFirstNonEmptyString([item.variant_title]);
    if (variantTitle === "Default Title") {
      variantTitle = null;
    }

    sendEvent("add_to_cart", {
      product_id: productId,
      product_variant_id: variantId,
      product_sku: sku,
      product_name: name,
      product_price: price,
      product_size: variantTitle,
      quantity: quantity
    });
  }

  function installFetchInterceptor() {
    if (!window.fetch) return;

    try {
      var originalFetch = window.fetch;

      window.fetch = function () {
        var args = arguments;
        var revision = permittedConsentRevision();
        var url = "";
        try {
          url = args && args[0] ? String(args[0]) : "";
        } catch (_e) {}

        return originalFetch.apply(this, args).then(function (response) {
          if (!sameConsent(revision)) return response;
          try {
            if (url.indexOf("/cart/add") !== -1) {
              var clone = response.clone();
              clone
                .json()
                .then(function (json) {
                  if (!sameConsent(revision)) return;
                  var items = normalizeAddToCartResponseToItems(json);
                  for (var i = 0; i < items.length; i++) {
                    sendAddToCartFromItem(items[i]);
                  }
                })
                .catch(function () {});
            }

            if (url.indexOf("/checkout") !== -1) {
              sendBeginCheckoutOnce({ trigger: "fetch_checkout" });
            }
          } catch (_e) {}

          return response;
        });
      };
    } catch (e) {
      console.error("[KoraTracker] Erro installFetchInterceptor:", e);
    }
  }

  function installXmlHttpRequestInterceptor() {
    if (!window.XMLHttpRequest) return;

    try {
      var OriginalXHR = window.XMLHttpRequest;

      function XhrProxy() {
        var xhr = new OriginalXHR();
        var requestUrl = "";
        var revision = null;
        var originalSend = xhr.send;
        xhr.send = function () {
          revision = permittedConsentRevision();
          return originalSend.apply(xhr, arguments);
        };

        var originalOpen = xhr.open;
        xhr.open = function (method, url) {
          try {
            requestUrl = typeof url === "string" ? url : String(url);
          } catch (_e) {
            requestUrl = "";
          }
          return originalOpen.apply(xhr, arguments);
        };

        xhr.addEventListener("load", function () {
          try {
            if (!requestUrl || !sameConsent(revision)) return;

            if (requestUrl.indexOf("/cart/add") !== -1) {
              var text = xhr.responseText;
              if (!isNonEmptyString(text)) return;

              var json = null;
              try {
                json = JSON.parse(text);
              } catch (_e) {
                return;
              }

              var items = normalizeAddToCartResponseToItems(json);
              for (var i = 0; i < items.length; i++) {
                sendAddToCartFromItem(items[i]);
              }
            }

            if (requestUrl.indexOf("/checkout") !== -1) {
              sendBeginCheckoutOnce({ trigger: "xhr_checkout" });
            }
          } catch (_e) {}
        });

        return xhr;
      }

      window.XMLHttpRequest = XhrProxy;
    } catch (e) {
      console.error("[KoraTracker] Erro installXmlHttpRequestInterceptor:", e);
    }
  }

  // ============================================================
  // 13) Bootstrap
  // ============================================================
  function sendInitialEvents() {
    var revision = permittedConsentRevision();
    if (revision === null) return;

    claimContactLinkIdentity();
    sendSiteVisitOnce();
    setTimeout(function () {
      if (sameConsent(revision)) sendProductViewIfPossible();
    }, 250);
    sendViewCartOnceIfCartPage();
  }

  function init() {
    try {
      sendInitialEvents();

      // 4) interceptores e listeners
      installFetchInterceptor();
      installXmlHttpRequestInterceptor();
      if (!checkoutByPixel) attachBeginCheckoutListeners();

      console.log("[KoraTracker] Storefront tracking inicializado.", {
        shop_domain: shopDomain,
        page_type: pageType,
        user_id: userId,
        session_id: sessionId,
        shopify_client_id: shopifyClientId || null,
        events_url: eventsUrl,
        leads_url: leadsUrl
      });
    } catch (e) {
      console.error("[KoraTracker] Erro na inicialização:", e);
    }
  }

  // DOM Ready
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  return sendInitialEvents;
});
