/**
 * @file background.js
 * @description Service worker for Cookie Switch (Manifest V3).
 *
 * All chrome.cookies.* API calls must originate from the service worker —
 * the popup page does not have direct cookie access under MV3. The popup
 * communicates via chrome.runtime.sendMessage, and this file handles every
 * inbound message action.
 *
 * Supported message actions:
 *   getCookies    { domain: string }          → { cookies: Cookie[] }
 *   clearCookies  { domain: string }          → number (count removed)
 *   setCookie     { cookie: Cookie }          → { success: boolean }
 *   deleteCookie  { cookie: Cookie,
 *                   domain?: string }         → { success: boolean }
 *
 * @module background
 */

'use strict';

// ═══════════════════════════════════════════════════════════════════════════════
//  Message Router
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Map of action names to their async handler functions.
 * Each handler receives the full message object and returns a Promise.
 *
 * @type {Record<string, (msg: object) => Promise<unknown>>}
 */
const HANDLERS = {
  getCookies:    ({ domain })         => handleGetCookies(domain),
  clearCookies:  ({ domain })         => handleClearCookies(domain),
  setCookie:     ({ cookie })         => handleSetCookie(cookie),
  deleteCookie:  ({ cookie, domain }) => handleDeleteCookie(cookie, domain),
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const handler = HANDLERS[message.action];

  if (!handler) {
    sendResponse({ error: `Unknown action: ${message.action}` });
    return false;
  }

  handler(message)
    .then(sendResponse)
    .catch((err) => {
      console.error(`[CookieSwitch] ${message.action} error:`, err);
      sendResponse({ error: String(err) });
    });

  // Return true to keep the message channel open for the async response.
  return true;
});

// ═══════════════════════════════════════════════════════════════════════════════
//  Handler: getCookies
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Collect all cookies for the given domain, deduplicating across URL and
 * domain-based queries so that httpOnly / Secure-flagged cookies are included.
 *
 * @param {string} domain - Hostname without protocol (e.g. "example.com")
 * @returns {Promise<{ cookies: SerializedCookie[] }>}
 */
async function handleGetCookies(domain) {
  const cookies = await getAllCookiesForDomain(domain);
  return { cookies };
}

/**
 * Query cookies using both URL variants and domain name variants to ensure
 * complete coverage:
 *   - URL query  → catches most cookies including Secure ones served via HTTPS
 *   - Domain query → catches httpOnly cookies that URL queries can miss
 *
 * Deduplication is keyed on `domain|name|path` to avoid returning the same
 * logical cookie twice.
 *
 * @param {string} domain
 * @returns {Promise<SerializedCookie[]>}
 */
async function getAllCookiesForDomain(domain) {
  const seen   = new Set();
  const result = [];

  /**
   * Add a cookie to the result if it has not been seen before.
   * @param {chrome.cookies.Cookie} c
   */
  const addIfNew = (c) => {
    const key = `${c.domain}|${c.name}|${c.path}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(serializeCookie(c));
    }
  };

  // Pass 1: query by full URL (http + https, with and without www)
  for (const url of buildUrls(domain)) {
    (await chrome.cookies.getAll({ url })).forEach(addIfNew);
  }

  // Pass 2: query by domain name to capture any remaining httpOnly / Secure cookies
  for (const d of getDomainVariants(domain)) {
    (await chrome.cookies.getAll({ domain: d })).forEach(addIfNew);
  }

  return result;
}

/**
 * Serialize a chrome.cookies.Cookie into a plain object suitable for
 * JSON storage and later restoration.
 *
 * @param {chrome.cookies.Cookie} c
 * @returns {SerializedCookie}
 */
function serializeCookie(c) {
  return {
    name:           c.name,
    value:          c.value,
    domain:         c.domain,
    path:           c.path,
    secure:         c.secure,
    httpOnly:       c.httpOnly,
    sameSite:       c.sameSite,
    expirationDate: c.expirationDate, // Unix seconds; undefined for session cookies
    hostOnly:       c.hostOnly,
    session:        c.session,
    storeId:        c.storeId,
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
//  Handler: clearCookies
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Remove all cookies for the given domain and return the number removed.
 * The popup receives the bare number (not an object) for this action.
 *
 * @param {string} domain
 * @returns {Promise<number>} Count of cookies successfully removed
 */
async function handleClearCookies(domain) {
  const cookies = await getAllCookiesForDomain(domain);
  let count = 0;

  for (const cookie of cookies) {
    if (await removeCookie(cookie)) count++;
  }

  return count;
}

/**
 * Attempt to remove a single cookie by trying multiple URL variants.
 * The Chrome API requires a matching URL; we try secure/insecure and
 * www-prefixed variants until one succeeds.
 *
 * @param {SerializedCookie} cookie
 * @returns {Promise<boolean>} true if the cookie was removed
 */
async function removeCookie(cookie) {
  for (const url of buildUrlsForCookie(cookie)) {
    try {
      const result = await chrome.cookies.remove({ url, name: cookie.name });
      if (result) return true;
    } catch {
      // This URL variant did not match — try the next one
    }
  }
  return false;
}

// ═══════════════════════════════════════════════════════════════════════════════
//  Handler: setCookie
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * @param {SerializedCookie} cookie
 * @returns {Promise<{ success: boolean }>}
 */
async function handleSetCookie(cookie) {
  const success = await setCookie(cookie);
  return { success };
}

/**
 * Reconstruct a cookie from a serialized snapshot and write it to the browser.
 *
 * Handles two edge cases:
 *   1. Host-only cookies must NOT include the `domain` field in the API call
 *   2. If the first attempt fails (e.g. domain mismatch), retry without domain
 *
 * @param {SerializedCookie} cookie
 * @returns {Promise<boolean>} true if chrome.cookies.set() succeeded
 */
async function setCookie(cookie) {
  const base   = stripDot(cookie.domain);
  const scheme = cookie.secure ? 'https' : 'http';
  const url    = `${scheme}://${base}${cookie.path || '/'}`;

  /** @type {chrome.cookies.SetDetails} */
  const details = {
    url,
    name:     cookie.name,
    value:    cookie.value,
    path:     cookie.path || '/',
    secure:   cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: normalizeSameSite(cookie.sameSite),
  };

  // Only set domain for non-host-only cookies
  if (!cookie.hostOnly && cookie.domain) {
    details.domain = cookie.domain;
  }

  // Only set expiry for persistent (non-session) cookies
  if (!cookie.session && cookie.expirationDate) {
    details.expirationDate = cookie.expirationDate;
  }

  // First attempt with domain included
  try {
    const result = await chrome.cookies.set(details);
    if (result) return true;
  } catch {
    // Fall through to retry without domain constraint
  }

  // Second attempt: drop domain to handle host-only edge cases
  try {
    delete details.domain;
    const result = await chrome.cookies.set(details);
    return result !== null;
  } catch (err) {
    console.warn('[CookieSwitch] setCookie failed:', cookie.name, err.message);
    return false;
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  Handler: deleteCookie
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Delete a single cookie. If the cookie object has its own domain, that takes
 * precedence over the fallback `domain` parameter from the caller.
 *
 * @param {SerializedCookie} cookie
 * @param {string} [domain] - Fallback domain if cookie.domain is absent
 * @returns {Promise<{ success: boolean }>}
 */
async function handleDeleteCookie(cookie, domain) {
  const target = cookie.domain
    ? { ...cookie }
    : { ...cookie, domain };

  const success = await removeCookie(target);
  return { success };
}

// ═══════════════════════════════════════════════════════════════════════════════
//  URL & Domain Utilities
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Remove a leading dot from a domain string (e.g. ".example.com" → "example.com").
 *
 * @param {string | undefined} domain
 * @returns {string}
 */
function stripDot(domain) {
  return domain?.startsWith('.') ? domain.slice(1) : (domain || '');
}

/**
 * Build the set of URLs used to query cookies for a domain.
 * Includes both http/https and www/non-www variants for maximum coverage.
 *
 * @param {string} domain
 * @returns {string[]}
 */
function buildUrls(domain) {
  const base = stripDot(domain);
  return [
    `https://${base}`,
    `http://${base}`,
    `https://www.${base}`,
    `http://www.${base}`,
  ];
}

/**
 * Return both the bare domain and the dot-prefixed variant used by the
 * chrome.cookies.getAll({ domain }) API.
 *
 * @param {string} domain
 * @returns {string[]}
 */
function getDomainVariants(domain) {
  const base = stripDot(domain);
  return [base, `.${base}`];
}

/**
 * Build URL candidates for removing a specific cookie, respecting its
 * Secure flag and trying www variants as a fallback.
 *
 * @param {SerializedCookie} cookie
 * @returns {string[]}
 */
function buildUrlsForCookie(cookie) {
  const base   = stripDot(cookie.domain);
  const scheme = cookie.secure ? 'https' : 'http';
  const alt    = cookie.secure ? 'http'  : 'https';
  const path   = cookie.path || '/';

  return [
    `${scheme}://${base}${path}`,
    `${alt}://${base}${path}`,
    `${scheme}://www.${base}${path}`,
  ];
}

/**
 * Normalize a SameSite value from various representations to the string
 * accepted by the chrome.cookies API.
 *
 * Chrome accepts: "no_restriction" | "lax" | "strict" | "unspecified"
 *
 * @param {string | undefined} value
 * @returns {"no_restriction" | "lax" | "strict" | "unspecified"}
 */
function normalizeSameSite(value) {
  switch ((value || '').toLowerCase()) {
    case 'no_restriction':
    case 'none':
      return 'no_restriction';
    case 'lax':
      return 'lax';
    case 'strict':
      return 'strict';
    default:
      return 'unspecified';
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  Type Definitions (JSDoc only — no runtime cost)
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * @typedef {object} SerializedCookie
 * @property {string}  name
 * @property {string}  value
 * @property {string}  domain
 * @property {string}  path
 * @property {boolean} secure
 * @property {boolean} httpOnly
 * @property {string}  sameSite
 * @property {number}  [expirationDate] - Unix timestamp in seconds
 * @property {boolean} hostOnly
 * @property {boolean} session
 * @property {string}  [storeId]
 */
