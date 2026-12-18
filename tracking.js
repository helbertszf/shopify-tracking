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
    "callmyclassics.com.br", "circletime.com.br", "fiezzo.com", "floravieonline.com.br", "friga.com.br",
    "guarirobaloja.com.br",
    "jubijufinas.com.br", "lindaflormodafeminina.com.br", "loibrasil.com.br", "useluminus.com.br",
    "lojalunaire.com", "paccostore.com.br", "reginasarkis.com.br", "sleepo.com.br",
    "somosplus.com.br", "svarts.com.br", "villeneuve.com.br", "vilmamirian.com.br", "usevivazz.com"
  ];
  var sharedStorefrontV2 = sharedV2Storefronts.indexOf(storefrontHostname) !== -1;
  var bridgeRequested = CONFIG.shopify_pixel_bridge === true;
  var trackingV2 = provider.toLowerCase() === "shopify" && (bridgeRequested || sharedStorefrontV2 || CONFIG.tracking_version === 2);
  // Keep the storefront checkout marker until the checkout pixel completes its own cutover.
  var checkoutByPixel = trackingV2 && (bridgeRequested || !sharedStorefrontV2 || storefrontHostname === "paccostore.com.br");
  var recoveryRequested = CONFIG.shopify_cart_recovery === true;
  var started = false;
  var previouslyAllowed = false;
  var consentRevision = 0;
  var tracker;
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
    tracker = startTracker(CONFIG, provider, trackingV2, checkoutByPixel, permittedConsentRevision, linkToken, recoveryRequested);
  }

  function permittedConsentRevision() {
    return trackingAllowed() ? consentRevision : null;
  }

  function onConsentChange() {
    if (!trackingAllowed()) {
      if (previouslyAllowed) {
        consentRevision++;
        tracker?.clearPixelBridge();
        tracker?.resetCartRecovery();
      }
      previouslyAllowed = false;
    } else if (!started) {
      startIfAllowed();
    } else if (!previouslyAllowed) {
      previouslyAllowed = true;
      tracker?.sendInitialEvents();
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
})(function (CONFIG, provider, trackingV2, checkoutByPixel, permittedConsentRevision, linkToken, recoveryRequested) {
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
  var recoveryShopDomain = typeof shopDomain === "string" ? shopDomain.trim().toLowerCase() : "";
  var cartRecoveryEnabled = trackingV2 && recoveryRequested && !!eventsUrl &&
    /^[a-z0-9][a-z0-9-]*[.]myshopify[.]com$/.test(recoveryShopDomain);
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

  // Only an empty signal crosses the public event bus. Session storage
  // belongs to this origin and tab, namespaced by Shopify's permanent domain.
  var permanentDomain = String(CONFIG.shop?.permanent_domain || shopDomain || "").trim().toLowerCase();
  var bridgeHost = window.location.hostname.toLowerCase();
  var sharedBridge = trackingV2 && CONFIG.shopify_pixel_bridge === true &&
    /^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/.test(permanentDomain);
  var legacyFriga = trackingV2 && CONFIG.friga_pixel_bridge === true &&
    /^(www\.)?friga\.com\.br$/i.test(window.location.hostname);
  var pixelBridge = sharedBridge || legacyFriga;
  var bridgeKey = sharedBridge ? "__kora_shopify_v1:" + permanentDomain : "__kora_friga_v1";
  var bridgeRequest = null;

  function confirmedStore(saved) {
    if (!isNonEmptyString(saved?.schema)) return false;
    if (!sharedBridge) return saved.schema === "friga";
    var host = bridgeHost.replace(/^www\./, "");
    return isNonEmptyString(saved.domain_used) &&
      saved.domain_used.toLowerCase().replace(/^www\./, "") === host &&
      (!isNonEmptyString(CONFIG.tenant_slug) || CONFIG.tenant_slug.trim() === saved.schema);
  }

  function clearPixelBridge() {
    if (!pixelBridge) return;
    bridgeRequest = null;
    shopifyClientId = null;
    try {
      ["", ":answer", ":cycle", ":accepted"].forEach(function (suffix) {
        sessionStorage.removeItem(bridgeKey + suffix);
      });
    } catch (_e) {}
  }

  function requestPixel() {
    if (!pixelBridge || !trackingAllowed() || !V2_SESSION_ID.test(userId) || !V2_SESSION_ID.test(sessionId)) return;
    try {
      var cycle = JSON.parse(sessionStorage.getItem(bridgeKey + ":cycle") || "null");
      var now = Date.now();
      if (!cycle || !V2_SESSION_ID.test(cycle.id) || cycle.uid !== userId || cycle.sid !== sessionId ||
          (sharedBridge && cycle.host !== bridgeHost) ||
          !(now >= cycle.at && now - cycle.at < 1800000)) {
        cycle = { uid: userId, sid: sessionId, at: now, id: generateUuid() };
        if (sharedBridge) cycle.host = bridgeHost;
        sessionStorage.setItem(bridgeKey + ":cycle", JSON.stringify(cycle));
        sessionStorage.removeItem(bridgeKey + ":accepted");
      }
      bridgeRequest = { nonce: generateUuid(), cycle: cycle.id, at: now };
      if (sharedBridge) bridgeRequest.host = bridgeHost;
      sessionStorage.setItem(bridgeKey, JSON.stringify(bridgeRequest));
      signalPixel();
    } catch (_e) { clearPixelBridge(); }
  }

  function signalPixel() {
    try {
      var published = window.Shopify.analytics.publish("kora:visitor_ready", {});
      if (published && published.catch) published.catch(function () {});
    } catch (_e) {}
  }

  function pixelAlias() {
    try {
      if (!bridgeRequest || !trackingAllowed() ||
          localStorage.getItem(localStorageKeyUserId) !== userId ||
          sessionStorage.getItem(sessionStorageKeySessionId) !== sessionId) return null;
      var current = JSON.parse(sessionStorage.getItem(bridgeKey));
      if (current?.nonce !== bridgeRequest.nonce || current.cycle !== bridgeRequest.cycle) return null;
      var answer = JSON.parse(sessionStorage.getItem(bridgeKey + ":answer"));
      var cycle = JSON.parse(sessionStorage.getItem(bridgeKey + ":cycle"));
      if (answer && cycle && !cycle.closed && Date.now() >= cycle.at && cycle.uid === userId && cycle.sid === sessionId &&
          (!sharedBridge || cycle.host === bridgeHost) &&
          cycle.id === bridgeRequest.cycle && Date.now() - cycle.at < 1800000 &&
          answer.nonce === bridgeRequest.nonce && typeof answer.alias === "string" && /^kf1\.[a-f0-9]{64}$/.test(answer.alias)) {
        return answer.alias;
      }
    } catch (_e) {}
    return null;
  }

  function getShopifyClientId() {
    if (pixelBridge) return pixelAlias();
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

  // All keepalive requests share the browser's 64 KiB in-flight budget.
  // Multi-adds carry the other lines on each event. Leave headroom for
  // other scripts and send overflow normally, without discarding any lines.
  var pendingEventBytes = 0;
  async function postEvent(options, size) {
    if (size == null) size = typeof Blob === "function" ? new Blob([options.body]).size : options.body.length * 3;
    options.keepalive = pendingEventBytes + size < 48000;
    if (!options.keepalive) return fetch(eventsUrl, options);
    pendingEventBytes += size;
    try {
      return await fetch(eventsUrl, options);
    } finally {
      pendingEventBytes -= size;
    }
  }

  function sendEvent(actionType, extraData) {
    var revision = permittedConsentRevision();
    if (!eventsUrl || revision === null) return;

    // Refresh each event. Never retain a previous pixel answer across identity changes.
    try {
      var latestClientId = getShopifyClientId();
      if (pixelBridge || (latestClientId && latestClientId !== shopifyClientId)) {
        shopifyClientId = latestClientId;
      }
    } catch (_e) {}

    if (pixelBridge) {
      try {
        if (actionType !== "product_view") {
          // Preserve same-journey exit criteria. The legacy checkout marker
          // and pixel share the server's existing checkout deduplication.
          var accepted = sessionStorage.getItem(bridgeKey + ":accepted");
          if (!bridgeRequest || (actionType !== "add_to_cart" && actionType !== "begin_checkout") ||
              accepted !== shopifyClientId) shopifyClientId = null;
        }
      } catch (_e) { shopifyClientId = null; }
    }
    var payload = buildBasePayload();
    payload.action_type = actionType;

    if (extraData && typeof extraData === "object") {
      for (var k in extraData) {
        if (Object.prototype.hasOwnProperty.call(extraData, k)) {
          payload[k] = extraData[k];
        }
      }
    }

    if (provider.toLowerCase() === "shopify" && (actionType === "product_view" || actionType === "add_to_cart")) {
      payload.platform = "shopify";
      // The Shopify embed and cart response supply a real SKU or null, never an ID fallback.
      payload.sku_is_fallback = false;
    }

    if (trackingV2 && actionType !== "begin_checkout") {
      payload.tracking_version = 2;
      if (sharedBridge) payload.shopify_session_bridge = true;
      payload.platform = "shopify";
      payload.source = "shopify_app_embed";
      payload.shop_domain = window.location.hostname;
      payload.client_event_id = generateUuid();
      payload.occurred_at = new Date().toISOString();
      payload.session_started_at = sessionAttribution.startedAt;
      payload.page_url = redactContactLinkUrl(payload.page_url);
      payload.landing_page_url = redactContactLinkUrl(sessionAttribution.landingPageUrl);
      payload.referrer = redactContactLinkUrl(sessionAttribution.referrer);
      var body = safeJsonStringify(payload);
      if (cartRecoveryEnabled && actionType === "site_visit") {
        if (!recoveryVisitV2Body) recoveryVisitV2Body = body;
        body = recoveryVisitV2Body;
      }
      var sent = sendTrackingV2(body, 0, revision);
      if (!pixelBridge || actionType !== "product_view" || !payload.shopify_client_id) return sent;
      return Promise.resolve(sent).then(async function (response) {
        if (!response || !response.ok || !sameConsent(revision)) return;
        var saved = await response.json();
        if (sameConsent(revision) && confirmedStore(saved) &&
            saved.shopify_client_id === payload.shopify_client_id &&
            pixelAlias() === payload.shopify_client_id) {
          sessionStorage.setItem(bridgeKey + ":accepted", payload.shopify_client_id);
        }
      }).catch(function () {});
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
      return postEvent({
        method: "POST",
        referrerPolicy: trackingV2 ? "strict-origin" : undefined,
        headers: { "Content-Type": "application/json" },
        body: safeJsonStringify(payload)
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
        return new Promise(function (resolve) {
          setTimeout(function () {
            resolve(sendTrackingV2(body, attempt + 1, revision));
          }, 1000 * Math.pow(2, attempt));
        });
      }
    }

    try {
      return postEvent({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body,
        referrerPolicy: "strict-origin"
      }).then(function (response) {
        if (response.status === 408 || response.status === 429 || response.status >= 500) return retry();
        return response;
      }, retry);
    } catch (_e) {
      return retry();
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
      return true;
    } catch (_e) { return false; }
  }

  var SITE_VISIT_SENT_KEY = "__kora_site_visit_sent__";
  var BEGIN_CHECKOUT_SENT_KEY = "__kora_begin_checkout_sent__";
  var VIEW_CART_SENT_KEY = "__kora_view_cart_sent__";

  // ============================================================
  // 7) Cart helpers
  // ============================================================
  function storefrontUrl(value) {
    try {
      var url = new URL(value, window.location.href);
      return url.origin === window.location.origin ? url : null;
    } catch (_e) {
      return null;
    }
  }

  function storefrontCheckoutUrl(value) {
    var url = storefrontUrl(value);
    return !!url && /\/checkouts?(?:\/|$)/.test(url.pathname);
  }

  function getCartJsonUrl() {
    var root = window.Shopify && window.Shopify.routes && window.Shopify.routes.root;
    var localized = typeof root === "string" && root.endsWith("/") && storefrontUrl(root + "cart.js");
    return localized ? localized.pathname : "/cart.js";
  }

  function cartMutation(value, method) {
    var url = storefrontUrl(value);
    if (!url) return null;
    var verb = String(method || "GET").toUpperCase();
    if (verb === "POST" && /\/cart\/add(?:\.js(?:on)?)?\/?$/.test(url.pathname)) return "add";
    var action = /\/cart\/(change|update|clear)(?:\.js)?\/?$/.exec(url.pathname);
    if (action && (verb === "POST" || (verb === "GET" && action[1] === "change"))) return action[1];
    if (verb === "POST" && /\/cart\/?$/.test(url.pathname)) return "update";
    return null;
  }

  function fetchCartJson(timeoutMs, fresh) {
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
        fetch(fresh ? getCartJsonUrl() : "/cart.js", {
          method: "GET",
          headers: { Accept: "application/json" },
          credentials: "same-origin",
          cache: fresh ? "no-store" : undefined,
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

  function productCode(value) {
    if (Number.isSafeInteger(value)) return String(value);
    return safeTrim(value) || null;
  }

  function normalizeProductObject(productObj) {
    if (!productObj || typeof productObj !== "object") return null;

    var id = null;
    var sku = productCode(productObj.sku);
    var name = null;
    var category = null;
    var price = null;
    var variantId = null;
    var brand = null;

    if (productObj.id !== undefined && productObj.id !== null) {
      id = productCode(productObj.id);
    }
    if (productObj.product_id !== undefined && productObj.product_id !== null) {
      id = productCode(productObj.product_id);
    }
    if (productObj.productId !== undefined && productObj.productId !== null) {
      id = productCode(productObj.productId);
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
  var recoveryVisitRequest = null;
  var recoveryVisitRepairRevision = null;
  var recoveryVisitConfirmedRevision = null;
  var recoveryVisitV2Body = null;

  function visitCartFields(cartJson) {
    var cartInfo = normalizeCartForEvent(cartJson);
    return { cart_value: cartInfo.cart_value, items_count: cartInfo.items_count };
  }

  function registerRecoveryVisit(revision, cartJson, repair) {
    if (!repair && recoveryVisitRequest?.revision === revision) return recoveryVisitRequest.ready;
    var request = { revision: revision };
    recoveryVisitRequest = request;
    var response = Promise.resolve(cartJson).then(function (cart) {
      if (sameConsent(revision)) return sendEvent("site_visit", visitCartFields(cart));
    }).then(function (response) {
      if (sameConsent(revision) && response?.status === 200) {
        recoveryVisitConfirmedRevision = revision;
        setSessionFlag(SITE_VISIT_SENT_KEY, "1");
      }
    }).finally(function () {
      if (recoveryVisitRequest === request) recoveryVisitRequest = null;
    });
    request.ready = new Promise(function (resolve) {
      // Let a slow visit register first without tying cart updates to its network lifetime.
      var deadline = setTimeout(resolve, 1500);
      function finish() {
        clearTimeout(deadline);
        resolve();
      }
      response.then(finish, finish);
    });
    return request.ready;
  }

  async function repairUnconfirmedRecoveryVisit(response, snapshot, revision) {
    if (response?.status !== 409 || !sameConsent(revision) || recoveryVisitRepairRevision === revision) return;
    var rejection;
    try { rejection = await response.json(); } catch (_e) { return; }
    if (!sameConsent(revision) || rejection?.code !== "SHOPIFY_CART_SESSION_UNCONFIRMED" ||
        recoveryVisitRepairRevision === revision) return;
    if (recoveryVisitRequest?.revision === revision) await recoveryVisitRequest.ready;
    if (!sameConsent(revision) || recoveryVisitConfirmedRevision === revision ||
        recoveryVisitRepairRevision === revision) return;

    recoveryVisitRepairRevision = revision;
    await registerRecoveryVisit(revision, {
      total_price: snapshot.total_price,
      item_count: snapshot.items.reduce(function (count, item) { return count + item.quantity; }, 0)
    }, true);
  }

  function sendSiteVisitOnce(cartJson) {
    var revision = permittedConsentRevision();
    if (revision === null || getSessionFlag(SITE_VISIT_SENT_KEY) === "1") return;
    if (siteVisitRevision === revision) return recoveryVisitRequest?.ready;
    siteVisitRevision = revision;

    if (cartRecoveryEnabled) {
      return registerRecoveryVisit(revision, cartJson);
    }
    fetchCartJson(2000).then(function (cartJson) {
      if (!sameConsent(revision)) return;
      sendEvent("site_visit", visitCartFields(cartJson));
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

  function sendViewCartOnceIfCartPage(cartJson) {
    var revision = permittedConsentRevision();
    if (revision === null || !isCartPage() || viewCartRevision === revision ||
        getSessionFlag(VIEW_CART_SENT_KEY) === "1") return;
    viewCartRevision = revision;

    var cart = cartRecoveryEnabled ? Promise.resolve(cartJson) : fetchCartJson(2500);
    cart.then(function (cartJson) {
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
  function sendBeginCheckoutOnce(extra, sameStorefront) {
    if (!trackingAllowed()) return;
    if (cartRecoveryEnabled && sameStorefront) queueCheckoutIntent();
    if (checkoutByPixel) return;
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

            var href = el.getAttribute && el.getAttribute("href");
            sendBeginCheckoutOnce({ trigger: "click" }, !href || storefrontCheckoutUrl(href));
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

            var checkoutButton = cartRecoveryEnabled && ev.submitter && ev.submitter.name === "checkout";
            if (action.indexOf("/checkout") !== -1 || checkoutButton) {
              var sameStorefront = checkoutButton ? !action || !!storefrontUrl(action) : storefrontCheckoutUrl(action);
              sendBeginCheckoutOnce({ trigger: "form_submit" }, sameStorefront);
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
              sendBeginCheckoutOnce({ trigger: "location_assign" }, storefrontCheckoutUrl(url));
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
              sendBeginCheckoutOnce({ trigger: "location_replace" }, storefrontCheckoutUrl(url));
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
  function normalizeAddToCartResponseToItems(json, responseUrl) {
    // A redirect to /cart.js returns every line, including older purchases.
    if (responseUrl && cartMutation(responseUrl, "POST") !== "add") return [];
    if (!json || typeof json !== "object") return [];
    if (Array.isArray(json)) return json;
    if ("item_count" in json || "total_price" in json || "token" in json) return [];
    if ("items" in json) return Array.isArray(json.items) ? json.items : [];
    return [json];
  }

  function additionFields(item) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return;

    var productId = productCode(item.product_id);
    var variantId = productCode(item.variant_id);
    var sku = productCode(item.sku);
    var name = pickFirstNonEmptyString([item.product_title, item.title, item.name]);
    if (!productId && !variantId && !sku && !name) return;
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

    return {
      product_category: pickFirstNonEmptyString([item.product_type, item.product_category]),
      product_id: productId,
      product_variant_id: variantId,
      product_sku: sku,
      product_name: name,
      product_price: price,
      product_size: variantTitle,
      quantity: quantity
    };
  }

  function sendAdditions(items) {
    // Preserve per-line analytics and positive matches. Exclusions need the
    // other lines of this operation, never the rest of the pre-existing cart.
    var lines = items.map(additionFields);
    lines.forEach(function (line, index) {
      if (!line) return;
      line.addition_size = lines.length;
      if (lines.length > 12) {
        line.addition_incomplete = true;
      } else if (lines.length > 1) {
        line.addition_siblings = lines.map(function (other, i) {
          if (i === index || !other) return null;
          return {
            product_id: other.product_id, product_sku: other.product_sku, sku_is_fallback: false,
            product_name: other.product_name, product_category: other.product_category
          };
        }).filter(Boolean);
        if (line.addition_siblings.length !== lines.length - 1) line.addition_incomplete = true;
      }
      sendEvent("add_to_cart", line);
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
        var mutation;
        try {
          url = String(args[0]?.url || args[0] || "");
          mutation = cartMutation(url, args[1]?.method || args[0]?.method);
        } catch (_e) {}

        return originalFetch.apply(this, args).then(function (response) {
          if (!sameConsent(revision)) return response;
          try {
            // Shopify may add the available stock while rejecting the full quantity.
            if (cartRecoveryEnabled && mutation && (response.ok || response.status === 422)) {
              queueCartSnapshot(true);
            }
            if (mutation === "add" && response.ok) {
              var clone = response.clone();
              clone
                .json()
                .then(function (json) {
                  if (!sameConsent(revision)) return;
                  sendAdditions(normalizeAddToCartResponseToItems(json, response.url));
                })
                .catch(function () {});
            }

            if (!mutation && response.ok && storefrontCheckoutUrl(url)) {
              sendBeginCheckoutOnce({ trigger: "fetch_checkout" }, true);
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
        var requestMethod;
        var revision = null;
        var originalSend = xhr.send;
        xhr.send = function () {
          revision = permittedConsentRevision();
          return originalSend.apply(xhr, arguments);
        };

        var originalOpen = xhr.open;
        xhr.open = function (method, url) {
          requestMethod = method;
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

            var succeeded = xhr.status >= 200 && xhr.status < 300;
            var mutation = cartMutation(requestUrl, requestMethod);
            if (cartRecoveryEnabled && mutation && (succeeded || xhr.status === 422)) {
              queueCartSnapshot(true);
            }
            if (mutation === "add" && succeeded) {
              var json = xhr.responseType === "json" ? xhr.response : JSON.parse(xhr.responseText);
              sendAdditions(normalizeAddToCartResponseToItems(json, xhr.responseURL));
            }

            if (!mutation && succeeded && storefrontCheckoutUrl(requestUrl)) {
              sendBeginCheckoutOnce({ trigger: "xhr_checkout" }, true);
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
  // Shopify cart recovery
  // ============================================================
  var cartReadInFlight = false;
  var cartReadGeneration = 0;
  var cartReadPending = false;
  var cartReadAfterMutation = false;
  var cartReadTimer = null;
  var lastCartSnapshot = null;
  var lastCartObservation = 0;
  var lastSnapshotSignature = null;
  var lastCheckoutCartToken = null;
  var lastCheckoutIntentAt = 0;
  var checkoutPendingAt = 0;
  var cartObservationEvents = {};
  var cartTokenStorageKey = "__kora_cart_token__:" + recoveryShopDomain + ":" + userId + ":" + sessionId;
  var priorCartToken = null;
  var cartTokenObservedAt = 0;
  var checkoutCartCurrency = null;
  var loadedCartTokenState;
  var pendingCartRetirements = [];
  var retirementReplayTimer = null;
  var retirementReplayDelay = 30000;
  var MAX_PENDING_CART_RETIREMENTS = 32;
  var CART_RETIREMENT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
  var CART_CONFIRMATION_MAX_AGE_MS = 5 * 60 * 1000;
  var CART_READ_INTENT_MAX_AGE_MS = 5000;
  // Leave space below the server's five-minute tolerance for clock skew.
  var CART_CLOCK_FUTURE_LIMIT_MS = 60000;
  var MAX_STORAGE_KEYS_FOR_CART_DEDUP = 500;
  var MAX_STORED_CART_SIGNATURE_LENGTH = 8192;
  var cartObservationMarkerKey = "__kora_cart_observation__:" + JSON.stringify([recoveryShopDomain, eventsUrl]);
  var cartCacheGenerationKey = cartObservationMarkerKey + ":generation";
  var cartReadIntentKeyPrefix = cartObservationMarkerKey + ":pending:";
  var cartPublicationKeyPrefix = cartObservationMarkerKey + ":published:";

  function opaqueCartToken(value) {
    if (typeof value !== "string") return null;
    var token = value.split("?")[0];
    return /^[A-Za-z0-9._:+/=-]{8,255}$/.test(token) ? token : null;
  }

  function currentCartRetirement(event) {
    return event && typeof event.token === "string" && opaqueCartToken(event.token) === event.token && /^[A-Z]{3}$/.test(event.currency) &&
      typeof event.eventId === "string" && /^[0-9a-f-]{36}$/i.test(event.eventId) &&
      Date.parse(event.occurredAt) > Date.now() - CART_RETIREMENT_MAX_AGE_MS &&
      Date.parse(event.occurredAt) <= Date.now() + 300000;
  }

  function readCartTokenState() {
    var saved = getSessionFlag(cartTokenStorageKey);
    if (saved === loadedCartTokenState) return;
    loadedCartTokenState = saved;
    var previousObservation = cartTokenObservedAt;
    cartTokenObservedAt = 0;
    checkoutCartCurrency = null;
    // Existing pages may have only the old token in sessionStorage.
    priorCartToken = opaqueCartToken(saved);
    pendingCartRetirements = [];
    if (!saved || priorCartToken) return;
    try {
      var state = JSON.parse(saved);
      priorCartToken = opaqueCartToken(state.token);
      cartTokenObservedAt = Date.parse(state.observedAt) || 0;
      checkoutCartCurrency = typeof state.checkoutCurrency === "string" && /^[A-Z]{3}$/.test(state.checkoutCurrency)
        ? state.checkoutCurrency : null;
      lastCartObservation = Math.max(lastCartObservation, cartTokenObservedAt);
      if (cartTokenObservedAt !== previousObservation) {
        lastSnapshotSignature = null;
        lastCartSnapshot = null;
        lastCheckoutCartToken = null;
      }
      if (Array.isArray(state.pendingRetirements)) {
        pendingCartRetirements = state.pendingRetirements.filter(currentCartRetirement).slice(0, MAX_PENDING_CART_RETIREMENTS);
        pendingCartRetirements.forEach(function (event) {
          lastCartObservation = Math.max(lastCartObservation, Date.parse(event.occurredAt));
        });
      }
    } catch (_e) {}
  }

  function saveCartTokenState() {
    var serialized = JSON.stringify({ token: priorCartToken,
      observedAt: cartTokenObservedAt ? new Date(cartTokenObservedAt).toISOString() : null,
      checkoutCurrency: checkoutCartCurrency,
      pendingRetirements: pendingCartRetirements });
    if (setSessionFlag(cartTokenStorageKey, serialized)) loadedCartTokenState = serialized;
  }

  function usableCartClockTime(value, now) {
    return Number.isFinite(value) && value <= now + CART_CLOCK_FUTURE_LIMIT_MS ? value : 0;
  }

  function readCartCacheGuard() {
    try {
      var value = localStorage.getItem(cartCacheGenerationKey);
      var parts = /^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}):(\d{13})$/i.exec(value || "");
      var floor = parts ? usableCartClockTime(Number(parts[2]), Date.now()) : 0;
      return floor ? { generation: parts[1], floor: floor } : null;
    } catch (_e) { return null; }
  }

  function cartCacheLocks() {
    try {
      var locks = window.navigator?.locks;
      return typeof locks?.request === "function" ? locks : null;
    } catch (_e) { return null; }
  }

  async function withCartCacheLock(locks, update) {
    try { return await locks.request(cartCacheGenerationKey, update); } catch (_e) { return null; }
  }

  function rotateCartCacheGeneration(floor) {
    var generation = generateUuid();
    try {
      // The fixed-size value can be replaced even when a new key won't fit.
      localStorage.setItem(cartCacheGenerationKey, generation + ":" + String(floor).padStart(13, "0"));
      return { generation: generation, floor: floor };
    } catch (_e) { return null; }
  }

  function announceCartObservation(eventId, occurredAt, read) {
    // Publish before removing the read intent. Independent keys let concurrent
    // tabs record their observations without overwriting one another.
    var publication = JSON.stringify({ eventId: eventId, occurredAt: occurredAt, generation: read?.generation || null });
    try {
      localStorage.setItem(cartPublicationKeyPrefix + generateUuid(), publication);
    } catch (_e) {
      if (cartTokenStorageKey) setSessionFlag(cartTokenStorageKey + ":confirmed", "null");
      if (!read?.key) return;
      // If storage is full, retain the evidence using this read's reserved
      // space. Only this writer can replace its unique intent with a POST.
      read.retainIntent = true;
      try { localStorage.setItem(read.key, publication); } catch (_ignored) {}
    }
  }

  function readCartActivity(currentReadKey) {
    var now = Date.now();
    var latestPostTime = 0;
    var activity = { marker: null, latestTime: 0, currentRead: false, foreignRead: false, legacyActivity: false };
    var expired = [];
    try {
      // Read one snapshot of key names. If a listed intent disappears while
      // reading it, a newer publication might exist outside that snapshot.
      var keys = Object.keys(localStorage).filter(function (key) {
        return key === cartObservationMarkerKey || key.indexOf(cartReadIntentKeyPrefix) === 0 ||
          key.indexOf(cartPublicationKeyPrefix) === 0;
      });
      for (var i = 0; i < Math.min(keys.length, MAX_STORAGE_KEYS_FOR_CART_DEDUP); i++) {
        var key = keys[i];
        var entry = JSON.parse(localStorage.getItem(key));
        var observedAt = Date.parse(entry?.occurredAt);
        if (!Number.isFinite(observedAt)) return null;
        var isRead = key.indexOf(cartReadIntentKeyPrefix) === 0 && typeof entry.eventId !== "string";
        var expiresAt = isRead ? entry.expiresAt : observedAt + CART_CONFIRMATION_MAX_AGE_MS;
        if (!Number.isFinite(expiresAt)) return null;
        if (expiresAt <= now) {
          // A previous tracker can still overwrite its single mutable key.
          if (key !== cartObservationMarkerKey) expired.push(key);
          continue;
        }
        var usableTime = usableCartClockTime(observedAt, now);
        activity.latestTime = Math.max(activity.latestTime, usableTime);
        if (key === cartObservationMarkerKey) {
          activity.legacyActivity = true;
        } else if (isRead) {
          if (key === currentReadKey) activity.currentRead = true;
          else activity.foreignRead = true;
        } else if (usableTime && observedAt >= latestPostTime) {
          activity.marker = observedAt === latestPostTime
            ? { eventId: null, occurredAt: entry.occurredAt } : entry;
          latestPostTime = observedAt;
        }
      }
      expired.forEach(function (key) { localStorage.removeItem(key); });
      activity.generation = readCartCacheGuard()?.generation;
      return keys.length <= MAX_STORAGE_KEYS_FOR_CART_DEDUP ? activity : null;
    } catch (_e) { return null; }
  }

  async function startCartRead(revision) {
    var locks = cartCacheLocks();
    var guard = locks && readCartCacheGuard();
    if (locks && !guard) {
      guard = await withCartCacheLock(locks, function () {
        return sameConsent(revision) && (readCartCacheGuard() || rotateCartCacheGeneration(Date.now()));
      });
    }
    if (!sameConsent(revision)) return null;
    var generation = guard?.generation || null;
    readCartTokenState();
    var now = Date.now();
    var occurredAt = nextCartObservation();
    var key = cartReadIntentKeyPrefix + generateUuid();
    var expiresAt = now + CART_READ_INTENT_MAX_AGE_MS;
    function reserve() {
      // A unique key keeps overlapping reads visible. Pad it for promotion if storage fills.
      localStorage.setItem(key,
        JSON.stringify({ occurredAt: occurredAt, expiresAt: expiresAt, generation: generation }) + " ".repeat(32));
    }
    try {
      reserve();
    } catch (_e) {
      // Publish this observation's time as a shared floor before reading. A
      // later tab can then supersede it even if the wall clock moved backward.
      var rotated = locks && await withCartCacheLock(locks, function () {
        if (!sameConsent(revision)) return null;
        readCartTokenState();
        var stamp = nextCartObservation();
        return { stamp: stamp, guard: rotateCartCacheGeneration(Date.parse(stamp)) };
      });
      if (!sameConsent(revision)) return null;
      now = Date.now();
      occurredAt = rotated?.stamp || nextCartObservation();
      expiresAt = now + CART_READ_INTENT_MAX_AGE_MS;
      generation = rotated?.guard?.generation || null;
      if (cartTokenStorageKey) setSessionFlag(cartTokenStorageKey + ":confirmed", "null");
      try {
        reserve();
      } catch (_retry) {
        key = null;
        generation = null;
      }
    }
    return { key: key, occurredAt: occurredAt, expiresAt: expiresAt, generation: generation };
  }

  function finishCartRead(read) {
    if (!read?.key || read.retainIntent) return;
    try { localStorage.removeItem(read.key); } catch (_e) {}
  }

  function isRecentCartObservation(marker, eventId, generation) {
    if (!generation || !marker || marker.eventId !== eventId || marker.generation !== generation) return false;
    var age = Date.now() - Date.parse(marker.occurredAt);
    return age >= 0 && age < CART_CONFIRMATION_MAX_AGE_MS;
  }

  function isRecentlyConfirmedCart(signature, marker, generation) {
    if (!cartTokenStorageKey || !generation || !marker) return false;
    try {
      var confirmed = JSON.parse(getSessionFlag(cartTokenStorageKey + ":confirmed"));
      return confirmed && confirmed.signature === signature && confirmed.generation === generation &&
        isRecentCartObservation(marker, confirmed.eventId, generation);
    } catch (_e) { return false; }
  }

  function rememberConfirmedCart(signature, eventId, read) {
    if (!cartTokenStorageKey || !signature || signature.length > MAX_STORED_CART_SIGNATURE_LENGTH ||
        !read?.generation) return;
    var activity = readCartActivity();
    if (activity?.generation !== read.generation || activity.marker?.eventId !== eventId ||
        activity.marker.generation !== read.generation) return;
    setSessionFlag(cartTokenStorageKey + ":confirmed",
      JSON.stringify({ eventId: eventId, signature: signature, generation: read.generation }));
  }

  function cartText(value, maxLength) {
    return safeTrim(value).slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, "") || null;
  }

  function cartId(value) {
    if (typeof value === "number" && Number.isSafeInteger(value)) value = String(value);
    return typeof value === "string" && /^[0-9]{1,32}$/.test(value) ? value : null;
  }

  function cartMoney(value) {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }

  function cartAssetUrl(value, sameOrigin) {
    if (!isNonEmptyString(value)) return null;
    try {
      var url = new URL(value, window.location.href);
      if (url.protocol !== "https:" || url.username || url.password ||
          (sameOrigin && url.origin !== window.location.origin)) return null;
      url.hash = "";
      var variant = sameOrigin ? url.searchParams.get("variant") : null;
      url.search = "";
      if (cartId(variant)) url.searchParams.set("variant", variant);
      return url.href.length <= 2048 ? url.href : null;
    } catch (_e) {
      return null;
    }
  }

  function normalizeCartSnapshot(cart) {
    if (!cart || !Array.isArray(cart.items) || cart.items.length > 100) return null;
    // The Shopify cart secret never leaves the storefront.
    var token = opaqueCartToken(cart.token) || (cart.items.length === 0 ? priorCartToken : null);
    if (!token ||
        !/^[A-Z]{3}$/.test(cart.currency) || cartMoney(cart.total_price) === null) return null;
    var items = [];
    for (var i = 0; i < cart.items.length; i += 1) {
      var line = cart.items[i];
      if (!line) return null;
      var productId = cartId(line.product_id);
      var variantId = cartId(line.variant_id);
      var name = cartText(line.product_title, 250) || cartText(line.title, 250);
      var unitPrice = cartMoney(line.final_price ?? line.price);
      var linePrice = cartMoney(line.final_line_price ?? line.line_price);
      if (!productId || !variantId || !name || !Number.isSafeInteger(line.quantity) ||
          line.quantity <= 0 || unitPrice === null || linePrice === null) return null;
      items.push({
        product_id: productId,
        variant_id: variantId,
        product_name: name,
        variant_title: cartText(line.variant_title, 250),
        sku: cartText(line.sku, 250),
        quantity: line.quantity,
        unit_price: unitPrice,
        line_price: linePrice,
        image: cartAssetUrl(line.image || (line.featured_image && line.featured_image.url), false),
        url: cartAssetUrl(line.url, true)
      });
    }
    return { cart_token: token, currency: cart.currency, total_price: cart.total_price, items: items };
  }

  function nextCartObservation() {
    var now = Date.now();
    var sharedTime = readCartActivity()?.latestTime || 0;
    var floor = readCartCacheGuard()?.floor || 0;
    lastCartObservation = Math.max(now, usableCartClockTime(lastCartObservation, now),
      usableCartClockTime(cartTokenObservedAt, now), sharedTime, floor) + 1;
    return new Date(lastCartObservation).toISOString();
  }

  function replayCartRetirements(revision) {
    if (!sameConsent(revision)) return;
    readCartTokenState();
    var valid = pendingCartRetirements.filter(currentCartRetirement);
    if (valid.length !== pendingCartRetirements.length) {
      pendingCartRetirements = valid;
      saveCartTokenState();
    }
    pendingCartRetirements.forEach(function (event) {
      postCartSnapshot({ cart_token: event.token, currency: event.currency, total_price: 0, items: [] },
        event.occurredAt, "retired", revision, event);
    });
  }

  function postCartSnapshot(snapshot, occurredAt, kind, revision, retirement, signature, read) {
    if (!sameConsent(revision)) return false;
    var eventKey = retirement ? "retired:" + retirement.eventId : kind;
    if (retirement && cartObservationEvents[eventKey]) return false;
    var eventId = retirement ? retirement.eventId : generateUuid();
    var payload = {
      action_type: "shopify_cart_snapshot",
      platform: "shopify",
      shop_domain: recoveryShopDomain,
      page_url: window.location.origin + "/",
      user_id: userId,
      session_id: sessionId,
      client_event_id: eventId,
      occurred_at: occurredAt,
      cart_snapshot: snapshot
    };
    if (kind === "checkout") payload.checkout_started = true;
    var body = JSON.stringify(payload);
    var size = new Blob([body]).size;
    if (size >= 60 * 1024) return false;

    cartObservationEvents[eventKey] = eventId;
    announceCartObservation(eventId, occurredAt, read);

    function isCurrent() {
      return sameConsent(revision) && cartObservationEvents[eventKey] === eventId;
    }

    function isPendingRetirement() {
      return pendingCartRetirements.some(function (event) { return event.eventId === eventId; });
    }

    function finish(terminal) {
      if (retirement) {
        delete cartObservationEvents[eventKey];
        if (terminal) {
          readCartTokenState();
          if (isPendingRetirement()) {
            pendingCartRetirements = pendingCartRetirements.filter(function (event) { return event.eventId !== eventId; });
            saveCartTokenState();
          }
        }
      } else if (kind === "checkout") {
        lastCheckoutCartToken = null;
      } else {
        lastSnapshotSignature = null;
      }
    }

    async function send(attempt) {
      if (!isCurrent()) return;
      if (retirement) {
        readCartTokenState();
        if (!currentCartRetirement(retirement) || !isPendingRetirement()) {
          finish(true);
          return;
        }
      }
      var response;
      try {
        response = await postEvent({
          method: "POST",
          credentials: "omit",
          referrerPolicy: "strict-origin",
          headers: { "Content-Type": "application/json" },
          body: body
        }, size);
      } catch (_e) {}
      if (!isCurrent()) return;
      if (response?.ok) {
        if (retirement) finish(true);
        if (kind === "snapshot") {
          if (response.headers?.get("X-Kora-Cart-Observation") === eventId) {
            rememberConfirmedCart(signature, eventId, read);
          } else finish(true);
        }
        return;
      }
      var retryable = !response || [408, 409, 429].includes(response.status) || response.status >= 500;
      if (retryable && attempt < 2) {
        await repairUnconfirmedRecoveryVisit(response, snapshot, revision);
        if (!isCurrent()) return;
        setTimeout(function () { send(attempt + 1); }, attempt === 0 ? 500 : 2000);
        return;
      }
      finish(!retryable);
      if (retryable && retirement && retirementReplayTimer === null && isPendingRetirement()) {
        retirementReplayTimer = setTimeout(function () {
          retirementReplayTimer = null;
          replayCartRetirements(revision);
        }, retirementReplayDelay);
        retirementReplayDelay = Math.min(retirementReplayDelay * 2, 300000);
      }
    }
    send(0);
    return true;
  }

  function recordCheckoutIntent(snapshot, occurredAt, revision) {
    if (snapshot && !snapshot.items.length) return;
    // A restored page may have only the token and currency while the read is pending.
    if (!snapshot && Date.now() - cartTokenObservedAt >= CART_RETIREMENT_MAX_AGE_MS) return;
    var token = snapshot ? snapshot.cart_token : priorCartToken;
    var currency = snapshot ? snapshot.currency : checkoutCartCurrency;
    if (!token || !currency) return;
    var now = Date.now();
    // Coalesce click and submit for this navigation. A newer observation may have reopened the cart.
    if (token === lastCheckoutCartToken && now - lastCheckoutIntentAt < 1000 &&
        readCartActivity()?.marker?.eventId === cartObservationEvents.checkout) return;
    var marker = { cart_token: token, currency: currency, total_price: 0, items: [] };
    if (postCartSnapshot(marker, occurredAt, "checkout", revision)) {
      lastCheckoutCartToken = token;
      lastCheckoutIntentAt = now;
    }
  }

  async function readCartSnapshot(attempt, revision) {
    if (!sameConsent(revision)) return;
    var readGeneration = ++cartReadGeneration;
    cartReadTimer = null;
    cartReadPending = false;
    var afterMutation = cartReadAfterMutation;
    cartReadAfterMutation = false;
    cartReadInFlight = true;
    var read;
    try {
      read = await startCartRead(revision);
      if (!read || !sameConsent(revision) || readGeneration !== cartReadGeneration) return;
      var cart = await fetchCartJson(2000, true);
      if (!sameConsent(revision) || readGeneration !== cartReadGeneration) return;
      var now = Date.now();
      if (now >= read.expiresAt || !usableCartClockTime(Date.parse(read.occurredAt), now)) cart = null;
      var visitRegistration = sendSiteVisitOnce(cart);
      sendViewCartOnceIfCartPage(cart);
      cartReadInFlight = false;
      if (cartReadPending) {
        queueCartSnapshot(afterMutation);
        return;
      }
      if (!cart && attempt < 2) {
        cartReadAfterMutation = afterMutation;
        cartReadTimer = setTimeout(function () { readCartSnapshot(attempt + 1, revision); }, attempt === 0 ? 500 : 2000);
        return;
      }
      readCartTokenState();
      var occurredAt = read?.occurredAt;
      if (Date.parse(occurredAt) <= usableCartClockTime(cartTokenObservedAt, Date.now())) {
        // A different document in this browser tab observed the cart while this read was pending.
        queueCartSnapshot(afterMutation);
        return;
      }
      var snapshot = normalizeCartSnapshot(cart);
      if (!snapshot) {
        replayCartRetirements(revision);
        return;
      }
      pendingCartRetirements = pendingCartRetirements.filter(function (event) {
        // A real nonempty observation takes precedence if Shopify reuses a token.
        return currentCartRetirement(event) && (!snapshot.items.length || event.token !== snapshot.cart_token);
      });
      if (priorCartToken && priorCartToken !== snapshot.cart_token) {
        // Keep the old cart and its retirement together across navigations.
        if (pendingCartRetirements.length >= MAX_PENDING_CART_RETIREMENTS) {
          replayCartRetirements(revision);
            return;
        }
        pendingCartRetirements.push({ token: priorCartToken, currency: snapshot.currency, eventId: generateUuid(),
          occurredAt: occurredAt });
      }
      priorCartToken = snapshot.cart_token;
      cartTokenObservedAt = Date.parse(occurredAt);
      checkoutCartCurrency = snapshot.items.length ? snapshot.currency : null;
      saveCartTokenState();
      replayCartRetirements(revision);
      lastCartSnapshot = snapshot;
      if (snapshot.items.length === 0) lastCheckoutCartToken = null;
      var signature = JSON.stringify(snapshot);
      var activity = readCartActivity(read?.key);
      var marker = activity?.marker;
      var generation = read?.generation;
      var sameLocalObservation = signature === lastSnapshotSignature &&
        isRecentCartObservation(marker, cartObservationEvents.snapshot, generation);
      var uncontestedRead = generation && activity?.generation === generation &&
        activity.currentRead && !activity.foreignRead && !activity.legacyActivity;
      if (afterMutation || !uncontestedRead ||
          (!sameLocalObservation && !isRecentlyConfirmedCart(signature, marker, generation))) {
        if (visitRegistration) {
          await visitRegistration;
          if (!sameConsent(revision) || readGeneration !== cartReadGeneration || cartReadPending) return;
          if (Date.now() >= read.expiresAt) {
            queueCartSnapshot(afterMutation);
            return;
          }
        }
        if (postCartSnapshot(snapshot, occurredAt, "snapshot", revision, null, signature, read)) {
          lastSnapshotSignature = signature;
        }
      }
      if (checkoutPendingAt && Date.now() - checkoutPendingAt < 3000) {
        recordCheckoutIntent(snapshot, nextCartObservation(), revision);
      }
      checkoutPendingAt = 0;
    } finally {
      finishCartRead(read);
    }
  }

  function queueCartSnapshot(afterMutation) {
    var revision = permittedConsentRevision();
    if (!cartRecoveryEnabled || revision === null) return;
    cartReadPending = true;
    cartReadAfterMutation = cartReadAfterMutation || afterMutation === true;
    if (!cartReadInFlight && cartReadTimer === null) {
      cartReadTimer = setTimeout(function () { readCartSnapshot(0, revision); }, 75);
    }
  }

  function queueCheckoutIntent() {
    var revision = permittedConsentRevision();
    if (revision === null) return;
    readCartTokenState();
    recordCheckoutIntent(lastCartSnapshot, nextCartObservation(), revision);
    if (!lastCartSnapshot || !lastCartSnapshot.items.length || cartReadInFlight || cartReadPending) {
      checkoutPendingAt = Date.now();
      if (!cartReadInFlight) queueCartSnapshot();
    }
  }

  function resetCartRecovery() {
    if (!cartRecoveryEnabled) return;
    if (cartReadTimer !== null) clearTimeout(cartReadTimer);
    if (retirementReplayTimer !== null) clearTimeout(retirementReplayTimer);
    cartReadTimer = null;
    cartReadInFlight = false;
    cartReadPending = false;
    cartReadAfterMutation = false;
    retirementReplayTimer = null;
    retirementReplayDelay = 30000;
    checkoutPendingAt = 0;
    lastCartSnapshot = null;
    lastCheckoutCartToken = null;
    lastCheckoutIntentAt = 0;
    lastSnapshotSignature = null;
    cartObservationEvents = {};
    recoveryVisitV2Body = null;
    priorCartToken = null;
    cartTokenObservedAt = 0;
    checkoutCartCurrency = null;
    pendingCartRetirements = [];
    setSessionFlag(cartTokenStorageKey, "null");
    setSessionFlag(cartTokenStorageKey + ":confirmed", "null");
    loadedCartTokenState = getSessionFlag(cartTokenStorageKey);
  }

  // ============================================================
  // 13) Bootstrap
  // ============================================================
  function sendInitialEvents() {
    var revision = permittedConsentRevision();
    if (revision === null) return;

    requestPixel();
    claimContactLinkIdentity();
    if (cartRecoveryEnabled) {
      queueCartSnapshot();
    } else {
      sendSiteVisitOnce();
      sendViewCartOnceIfCartPage();
    }
    setTimeout(function () {
      if (!sameConsent(revision)) return;
      if (!bridgeRequest || pixelAlias() || !isLikelyProductPage()) return sendProductViewIfPossible();
      // Give a late pixel a bounded chance, then keep the anonymous view.
      signalPixel();
      var tries = 0;
      function flush() {
        if (!sameConsent(revision)) return;
        if (pixelAlias() || ++tries >= 8) return sendProductViewIfPossible();
        setTimeout(flush, 100);
      }
      setTimeout(flush, 100);
    }, 250);
  }

  function init() {
    try {
      sendInitialEvents();

      // 4) interceptores e listeners
      installFetchInterceptor();
      installXmlHttpRequestInterceptor();
      if (!checkoutByPixel || cartRecoveryEnabled) attachBeginCheckoutListeners();
      if (cartRecoveryEnabled) {
        window.addEventListener("pageshow", function (event) {
          if (event.persisted) queueCartSnapshot();
        });
      }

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

  return { clearPixelBridge: clearPixelBridge, sendInitialEvents: sendInitialEvents, resetCartRecovery: resetCartRecovery };
});
