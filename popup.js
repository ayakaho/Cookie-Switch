/**
 * @file popup.js
 * @description UI logic for the Cookie Switch extension popup.
 *
 * Responsibilities:
 *   - Tab navigation (Cookies / Profiles / Storage)
 *   - Rendering live cookies, saved profiles, and global storage
 *   - Handling all user interactions (save, load, delete, export, import)
 *   - Proxying cookie operations to background.js via chrome.runtime.sendMessage
 *   - Reading / writing profiles to chrome.storage.local
 *
 * All chrome.cookies.* calls go through background.js (MV3 requirement).
 * Profiles are keyed by domain: { [domain: string]: Profile[] }
 *
 * @module popup
 */

'use strict';

// ═══════════════════════════════════════════════════════════════════════════════
//  Module-level State
// ═══════════════════════════════════════════════════════════════════════════════

/** @type {string} Hostname of the currently active tab (e.g. "example.com") */
let currentDomain = '';

/** @type {SerializedCookie[]} Live cookies for currentDomain, refreshed on each tab switch */
let liveCookies = [];

/**
 * The cookie being edited in the modal.
 * null  → Add mode (new cookie)
 * object → Edit mode (existing cookie)
 * @type {SerializedCookie | null}
 */
let editingCookie = null;

/**
 * Which cookie source the export modal should use.
 * 'cookies'  → live browser cookies
 * 'profiles' → flattened cookies from all saved profiles on this domain
 * @type {'cookies' | 'profiles'}
 */
let exportTarget = 'cookies';

// ═══════════════════════════════════════════════════════════════════════════════
//  Initialisation
// ═══════════════════════════════════════════════════════════════════════════════

document.addEventListener('DOMContentLoaded', async () => {
  currentDomain = await getActiveDomain();
  document.getElementById('currentDomain').textContent = currentDomain || 'Unknown';

  // Wire up every section before rendering anything
  initTabs();
  initCookieTab();
  initProfilesTab();
  initStorageTab();
  initModal();
  initExportModal();
  initImport();

  // Default tab: Cookies
  await refreshCookies();
});

// ═══════════════════════════════════════════════════════════════════════════════
//  Tab Navigation
// ═══════════════════════════════════════════════════════════════════════════════

/** Attach click handlers to every .tab button. */
function initTabs() {
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
}

/**
 * Activate the named tab panel and trigger its data-load function.
 *
 * @param {'cookies' | 'profiles' | 'storage'} name
 */
async function switchTab(name) {
  document.querySelectorAll('.tab').forEach((b) =>
    b.classList.toggle('active', b.dataset.tab === name)
  );
  document.querySelectorAll('.tab-panel').forEach((p) =>
    p.classList.toggle('active', p.id === `tab-${name}`)
  );

  if (name === 'cookies')  await refreshCookies();
  if (name === 'profiles') await renderProfiles();
  if (name === 'storage')  await renderStorage();
}

// ═══════════════════════════════════════════════════════════════════════════════
//  Tab: Cookies  — live browser cookies for the active domain
// ═══════════════════════════════════════════════════════════════════════════════

/** Attach all event listeners for the Cookies tab toolbar. */
function initCookieTab() {
  document.getElementById('addCookieBtn').addEventListener('click', () => openModal(null));
  document.getElementById('clearAllBtn').addEventListener('click', onClearAll);
  document.getElementById('exportCookiesBtn').addEventListener('click', () => openExportModal('cookies'));
  document.getElementById('importCookiesBtn').addEventListener('click', () => {
    document.getElementById('importFileInput').click();
  });
  document.getElementById('cookieSearch').addEventListener('input', renderCookieList);
}

/**
 * Fetch fresh cookies from the service worker, update the badge count,
 * and re-render the list.
 *
 * @returns {Promise<void>}
 */
async function refreshCookies() {
  if (!currentDomain) return;
  liveCookies = await msg('getCookies', { domain: currentDomain });
  renderCookieList();
  document.getElementById('cookieBadge').textContent = liveCookies.length;
}

/**
 * Render (or re-render) the cookie list, applying the current search filter.
 * Existing rows are removed and replaced on each call.
 */
function renderCookieList() {
  const query    = document.getElementById('cookieSearch').value.trim().toLowerCase();
  const filtered = query
    ? liveCookies.filter(
        (c) =>
          c.name.toLowerCase().includes(query) ||
          c.value.toLowerCase().includes(query)
      )
    : liveCookies;

  const list  = document.getElementById('cookieList');
  const empty = document.getElementById('cookieEmpty');

  // Remove all cookie rows, preserving the static #cookieEmpty element
  Array.from(list.children).forEach((el) => {
    if (!el.id) list.removeChild(el);
  });

  if (filtered.length === 0) {
    empty.classList.remove('hidden');
    return;
  }

  empty.classList.add('hidden');
  filtered.forEach((cookie) => list.appendChild(buildCookieRow(cookie)));
}

/**
 * Build a collapsible row element for a single live cookie.
 * Clicking the summary row toggles the detail field table.
 *
 * @param {SerializedCookie} cookie
 * @returns {HTMLDivElement}
 */
function buildCookieRow(cookie) {
  const row = document.createElement('div');
  row.className = 'cookie-row';

  // ─── Summary line (always visible) ────────────────────────────────────────

  const summary = document.createElement('div');
  summary.className = 'cookie-summary';

  const chevron = document.createElement('span');
  chevron.className = 'chevron';
  chevron.innerHTML = `<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2">
    <polyline points="3,4 6,8 9,4"/>
  </svg>`;

  const nameEl = document.createElement('span');
  nameEl.className = 'cookie-name';
  nameEl.textContent = cookie.name || '(empty name)';

  const valueEl = document.createElement('span');
  valueEl.className = 'cookie-value-preview';
  valueEl.textContent = truncate(cookie.value, 55);

  // Flag badges: S = Secure, H = HttpOnly, Session = no expiry
  const badges = document.createElement('span');
  badges.className = 'cookie-badges';
  if (cookie.secure)   badges.appendChild(mkBadge('S',       'badge-secure',  'Secure'));
  if (cookie.httpOnly) badges.appendChild(mkBadge('H',       'badge-http',    'HttpOnly'));
  if (cookie.session)  badges.appendChild(mkBadge('Session', 'badge-session', 'Session cookie'));

  // Edit / delete action buttons (visible on hover via CSS)
  const actions = document.createElement('div');
  actions.className = 'row-actions';

  const editBtn = document.createElement('button');
  editBtn.className = 'btn btn-icon-xs';
  editBtn.title = 'Edit cookie';
  editBtn.innerHTML = `<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8">
    <path d="M9.5 2.5l2 2-7 7H2.5v-2l7-7z"/>
  </svg>`;
  editBtn.addEventListener('click', (e) => {
    e.stopPropagation(); // prevent row expand/collapse
    openModal(cookie);
  });

  const delBtn = document.createElement('button');
  delBtn.className = 'btn btn-icon-xs btn-icon-danger';
  delBtn.title = 'Delete cookie';
  delBtn.innerHTML = `<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8">
    <line x1="3" y1="3" x2="11" y2="11"/>
    <line x1="11" y1="3" x2="3" y2="11"/>
  </svg>`;
  delBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    onDeleteCookie(cookie);
  });

  actions.appendChild(editBtn);
  actions.appendChild(delBtn);

  summary.appendChild(chevron);
  summary.appendChild(nameEl);
  summary.appendChild(valueEl);
  summary.appendChild(badges);
  summary.appendChild(actions);

  // ─── Detail panel (hidden by default) ─────────────────────────────────────

  const detail = document.createElement('div');
  detail.className = 'cookie-detail hidden';
  detail.appendChild(buildFieldTable([
    ['Name',     cookie.name],
    ['Value',    cookie.value],
    ['Domain',   cookie.domain],
    ['Path',     cookie.path],
    ['Expires',  cookie.session ? 'Session' : formatExpiry(cookie.expirationDate)],
    ['SameSite', cookie.sameSite || '—'],
    ['Secure',   cookie.secure   ? 'Yes' : 'No'],
    ['HttpOnly', cookie.httpOnly ? 'Yes' : 'No'],
    ['HostOnly', cookie.hostOnly ? 'Yes' : 'No'],
  ]));

  summary.addEventListener('click', () => {
    const isOpen = !detail.classList.contains('hidden');
    detail.classList.toggle('hidden', isOpen);
    chevron.classList.toggle('open', !isOpen);
    row.classList.toggle('expanded', !isOpen);
  });

  row.appendChild(summary);
  row.appendChild(detail);
  return row;
}

/**
 * Build a two-column key/value table for displaying cookie fields.
 *
 * @param {Array<[string, string | undefined]>} rows  - [label, value] pairs
 * @returns {HTMLTableElement}
 */
function buildFieldTable(rows) {
  const table = document.createElement('table');
  table.className = 'field-table';

  rows.forEach(([key, value]) => {
    const tr  = document.createElement('tr');
    const tdK = document.createElement('td');
    const tdV = document.createElement('td');

    tdK.className   = 'field-key';
    tdK.textContent = key;
    tdV.className   = 'field-val';
    tdV.textContent = value ?? '—';

    tr.appendChild(tdK);
    tr.appendChild(tdV);
    table.appendChild(tr);
  });

  return table;
}

/**
 * Create a small flag badge element.
 *
 * @param {string} text  - Badge label
 * @param {string} cls   - CSS modifier class
 * @param {string} title - Tooltip text
 * @returns {HTMLSpanElement}
 */
function mkBadge(text, cls, title) {
  const span = document.createElement('span');
  span.className   = `badge ${cls}`;
  span.textContent = text;
  span.title       = title;
  return span;
}

/**
 * Delete a single live cookie after confirming with the user.
 *
 * @param {SerializedCookie} cookie
 * @returns {Promise<void>}
 */
async function onDeleteCookie(cookie) {
  const ok = await confirmDialog(`Delete cookie "${cookie.name}"?`, 'Delete Cookie');
  if (!ok) return;

  await msg('deleteCookie', { cookie, domain: currentDomain });
  showToast(`Deleted "${cookie.name}"`, 'success');
  await refreshCookies();
}

/**
 * Clear all live cookies for the current domain after confirming with the user.
 *
 * @returns {Promise<void>}
 */
async function onClearAll() {
  const ok = await confirmDialog(
    `Clear ALL cookies for ${currentDomain}?\nThis will log you out of this site.`,
    'Clear Cookies'
  );
  if (!ok) return;

  const count = await msg('clearCookies', { domain: currentDomain });
  showToast(`Cleared ${count} cookies`, 'success');
  await refreshCookies();
}

// ═══════════════════════════════════════════════════════════════════════════════
//  Cookie Edit Modal  — add or edit a single cookie
// ═══════════════════════════════════════════════════════════════════════════════

/** Attach event listeners for the cookie edit modal. */
function initModal() {
  document.getElementById('modalClose').addEventListener('click', closeModal);
  document.getElementById('modalCancel').addEventListener('click', closeModal);
  document.getElementById('modalSave').addEventListener('click', onModalSave);
  document.getElementById('modalBackdrop').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeModal();
  });
}

/**
 * Open the cookie edit modal.
 *
 * @param {SerializedCookie | null} cookie  null → Add mode; object → Edit mode
 */
function openModal(cookie) {
  editingCookie = cookie;
  document.getElementById('modalTitle').textContent = cookie ? 'Edit Cookie' : 'Add Cookie';

  // Pre-fill form fields
  document.getElementById('f-name').value      = cookie?.name             ?? '';
  document.getElementById('f-value').value     = cookie?.value            ?? '';
  document.getElementById('f-domain').value    = cookie?.domain           ?? currentDomain;
  document.getElementById('f-path').value      = cookie?.path             ?? '/';
  document.getElementById('f-expires').value   = cookie?.expirationDate
    ? String(cookie.expirationDate)
    : '';
  document.getElementById('f-samesite').value  = cookie?.sameSite         ?? 'unspecified';
  document.getElementById('f-secure').checked  = cookie?.secure           ?? false;
  document.getElementById('f-httponly').checked = cookie?.httpOnly        ?? false;
  document.getElementById('f-hostonly').checked = cookie?.hostOnly        ?? false;

  document.getElementById('modalBackdrop').classList.remove('hidden');
  document.getElementById('f-name').focus();
}

/** Close the cookie edit modal and reset editing state. */
function closeModal() {
  document.getElementById('modalBackdrop').classList.add('hidden');
  editingCookie = null;
}

/**
 * Read the modal form, validate it, then create or update the cookie.
 * When editing an existing cookie, the old one is deleted first.
 *
 * @returns {Promise<void>}
 */
async function onModalSave() {
  const name     = document.getElementById('f-name').value.trim();
  const value    = document.getElementById('f-value').value;
  const domain   = document.getElementById('f-domain').value.trim() || currentDomain;
  const path     = document.getElementById('f-path').value.trim()   || '/';
  const expires  = document.getElementById('f-expires').value.trim();
  const sameSite = document.getElementById('f-samesite').value;
  const secure   = document.getElementById('f-secure').checked;
  const httpOnly = document.getElementById('f-httponly').checked;
  const hostOnly = document.getElementById('f-hostonly').checked;

  if (!name) {
    showToast('Name is required.', 'error');
    return;
  }

  /** @type {SerializedCookie} */
  const cookie = {
    name,
    value,
    domain,
    path,
    secure,
    httpOnly,
    hostOnly,
    sameSite,
    session:        !expires,
    expirationDate: expires ? parseFloat(expires) : undefined,
  };

  // When editing, remove the old entry before writing the new one
  if (editingCookie) {
    await msg('deleteCookie', { cookie: editingCookie, domain: currentDomain });
  }

  const success = await msg('setCookie', { cookie });

  if (success) {
    showToast(editingCookie ? `Updated "${name}"` : `Added "${name}"`, 'success');
    closeModal();
    await refreshCookies();
  } else {
    showToast('Failed to save cookie. Check the domain and Secure flag.', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
//  Tab: Profiles  — named cookie snapshots for the active domain
// ═══════════════════════════════════════════════════════════════════════════════

/** Attach event listeners for the Profiles tab. */
function initProfilesTab() {
  document.getElementById('saveBtn').addEventListener('click', onSaveProfile);
  document.getElementById('profileName').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') onSaveProfile();
  });
  document.getElementById('exportProfilesBtn').addEventListener('click', () =>
    openExportModal('profiles')
  );
  document.getElementById('importProfilesBtn').addEventListener('click', () => {
    document.getElementById('importProfilesInput').click();
  });
}

/**
 * Re-render the profile list for the current domain.
 * Clears existing cards (excluding the static #profileEmpty element) and rebuilds.
 *
 * @returns {Promise<void>}
 */
async function renderProfiles() {
  const allProfiles   = await loadAllProfiles();
  const domainList    = allProfiles[currentDomain] || [];
  const listEl        = document.getElementById('profileList');
  const emptyEl       = document.getElementById('profileEmpty');

  document.getElementById('profileBadge').textContent = domainList.length;

  // Clear dynamic cards, keep the static #profileEmpty node
  Array.from(listEl.children).forEach((c) => {
    if (!c.id) listEl.removeChild(c);
  });

  if (domainList.length === 0) {
    emptyEl.classList.remove('hidden');
    return;
  }

  emptyEl.classList.add('hidden');
  domainList.forEach((profile, idx) =>
    listEl.appendChild(buildProfileCard(profile, idx))
  );
}

/**
 * Build a collapsible card for a saved profile.
 * The cookie detail table is rendered lazily on first expand.
 *
 * @param {Profile}  profile
 * @param {number}   idx     - Index within the current domain's profile array
 * @returns {HTMLDivElement}
 */
function buildProfileCard(profile, idx) {
  const card = document.createElement('div');
  card.className = 'profile-card';

  // ─── Header row ───────────────────────────────────────────────────────────

  const header = document.createElement('div');
  header.className = 'profile-header';

  const chevron = document.createElement('span');
  chevron.className = 'chevron';
  chevron.innerHTML = `<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2">
    <polyline points="3,4 6,8 9,4"/>
  </svg>`;

  const info = document.createElement('div');
  info.className = 'profile-info';

  const nameEl = document.createElement('span');
  nameEl.className   = 'profile-name';
  nameEl.textContent = profile.name;

  const meta = document.createElement('span');
  meta.className   = 'profile-meta';
  meta.textContent = `${profile.cookies.length} cookies · ${formatDate(new Date(profile.savedAt))}`;

  info.appendChild(nameEl);
  info.appendChild(meta);

  const actions = document.createElement('div');
  actions.className = 'profile-actions';
  actions.appendChild(makeBtn('Load',   'btn-sm btn-success',                () => onLoadProfile(idx)));
  actions.appendChild(makeBtn('Export', 'btn-sm btn-ghost',                  () => onExportSingleProfile(profile)));
  actions.appendChild(makeBtn('Delete', 'btn-sm btn-ghost btn-danger-text',  () => onDeleteProfile(idx)));

  header.appendChild(chevron);
  header.appendChild(info);
  header.appendChild(actions);

  // ─── Expandable cookie table (lazy) ───────────────────────────────────────

  const detail   = document.createElement('div');
  detail.className = 'profile-detail hidden';

  let tableRendered = false;

  header.addEventListener('click', (e) => {
    // Don't expand/collapse when an action button is clicked
    if (e.target.closest('.profile-actions')) return;

    const isOpen = !detail.classList.contains('hidden');
    detail.classList.toggle('hidden', isOpen);
    chevron.classList.toggle('open', !isOpen);
    card.classList.toggle('expanded', !isOpen);

    // Render the table on first open only
    if (!isOpen && !tableRendered) {
      tableRendered = true;
      detail.appendChild(buildProfileCookieTable(profile.cookies));
    }
  });

  card.appendChild(header);
  card.appendChild(detail);
  return card;
}

/**
 * Build a searchable table of cookies inside an expanded profile card.
 *
 * @param {SerializedCookie[]} cookies
 * @returns {HTMLDivElement}
 */
function buildProfileCookieTable(cookies) {
  const wrap = document.createElement('div');
  wrap.className = 'profile-cookie-table-wrap';

  // Inline search filter
  const search = document.createElement('input');
  search.type        = 'text';
  search.className   = 'search-input search-input-sm';
  search.placeholder = 'Filter cookies…';

  const table = document.createElement('table');
  table.className = 'profile-cookie-table';
  table.innerHTML = `<thead><tr>
    <th>Name</th><th>Value</th><th>Domain</th><th>Path</th><th>Flags</th>
  </tr></thead>`;

  const tbody = document.createElement('tbody');

  /**
   * Render cookie rows, optionally filtered by a query string.
   * @param {SerializedCookie[]} list
   */
  function renderRows(list) {
    tbody.innerHTML = '';
    list.forEach((c) => {
      const tr = document.createElement('tr');
      const flags = [c.secure && 'S', c.httpOnly && 'H'].filter(Boolean).join(' ');
      tr.innerHTML = `
        <td class="cell-name">${escHtml(c.name)}</td>
        <td class="cell-value" title="${escHtml(c.value)}">${escHtml(truncate(c.value, 30))}</td>
        <td>${escHtml(c.domain)}</td>
        <td>${escHtml(c.path)}</td>
        <td>${flags}</td>
      `;
      tbody.appendChild(tr);
    });
  }

  renderRows(cookies);

  search.addEventListener('input', () => {
    const q = search.value.toLowerCase();
    renderRows(
      q
        ? cookies.filter(
            (c) =>
              c.name.toLowerCase().includes(q) ||
              c.value.toLowerCase().includes(q)
          )
        : cookies
    );
  });

  table.appendChild(tbody);
  wrap.appendChild(search);
  wrap.appendChild(table);
  return wrap;
}

/**
 * Save the current live cookies as a named profile for the active domain.
 * If a profile with the same name already exists, it is overwritten.
 *
 * @returns {Promise<void>}
 */
async function onSaveProfile() {
  const input = document.getElementById('profileName');
  const name  = input.value.trim();

  if (!name) {
    showToast('Enter a profile name.', 'error');
    input.focus();
    return;
  }

  const btn = document.getElementById('saveBtn');
  btn.disabled    = true;
  btn.textContent = 'Saving…';

  try {
    const cookies = await msg('getCookies', { domain: currentDomain });

    if (cookies.length === 0) {
      showToast('No cookies found — nothing to save.', 'error');
      return;
    }

    const all = await loadAllProfiles();
    if (!all[currentDomain]) all[currentDomain] = [];

    /** @type {Profile} */
    const entry = { name, cookies, savedAt: Date.now() };
    const existing = all[currentDomain].findIndex((p) => p.name === name);

    if (existing !== -1) {
      all[currentDomain][existing] = entry;
      showToast(`Profile "${name}" updated.`, 'success');
    } else {
      all[currentDomain].push(entry);
      showToast(`Saved "${name}" — ${cookies.length} cookies.`, 'success');
    }

    await saveAllProfiles(all);
    input.value = '';
    await renderProfiles();
  } finally {
    btn.disabled    = false;
    btn.textContent = 'Save';
  }
}

/**
 * Load a saved profile: clear the live cookie jar, then restore the
 * profile's cookies one by one.
 *
 * @param {number} idx - Index in the current domain's profile array
 * @returns {Promise<void>}
 */
async function onLoadProfile(idx) {
  const all     = await loadAllProfiles();
  const profile = (all[currentDomain] || [])[idx];
  if (!profile) return;

  const ok = await confirmDialog(
    `Load "${profile.name}"?\n\nThis will replace all current cookies for ${currentDomain}.`,
    'Load Profile'
  );
  if (!ok) return;

  await msg('clearCookies', { domain: currentDomain });

  let restored = 0;
  for (const cookie of profile.cookies) {
    if (await msg('setCookie', { cookie })) restored++;
  }

  showToast(
    `Loaded "${profile.name}" — ${restored}/${profile.cookies.length} cookies restored.`,
    'success'
  );
  await refreshCookies();
}

/**
 * Permanently delete a saved profile after confirming with the user.
 *
 * @param {number} idx
 * @returns {Promise<void>}
 */
async function onDeleteProfile(idx) {
  const all     = await loadAllProfiles();
  const profile = (all[currentDomain] || [])[idx];
  if (!profile) return;

  const ok = await confirmDialog(`Delete profile "${profile.name}"?`, 'Delete Profile');
  if (!ok) return;

  all[currentDomain].splice(idx, 1);
  await saveAllProfiles(all);
  await renderProfiles();
  showToast(`Deleted "${profile.name}"`, 'success');
}

/**
 * Export a single profile as a JSON file.
 *
 * @param {Profile} profile
 */
function onExportSingleProfile(profile) {
  downloadJSON([profile], `${currentDomain}_${profile.name}.json`);
}

// ═══════════════════════════════════════════════════════════════════════════════
//  Tab: Storage  — global view of all domains with saved profiles
// ═══════════════════════════════════════════════════════════════════════════════

/** Attach event listeners for the Storage tab. */
function initStorageTab() {
  document.getElementById('storageSearch').addEventListener('input', renderStorage);
  document.getElementById('clearAllStorageBtn').addEventListener('click', onClearAllStorage);
  document.getElementById('exportAllBtn').addEventListener('click', onExportAllStorage);
}

/**
 * Re-render the Storage tab, optionally filtered by the search query.
 * Domains are sorted alphabetically.
 *
 * @returns {Promise<void>}
 */
async function renderStorage() {
  const all     = await loadAllProfiles();
  const query   = document.getElementById('storageSearch').value.trim().toLowerCase();
  const listEl  = document.getElementById('storageList');
  const emptyEl = document.getElementById('storageEmpty');

  // Clear dynamic cards
  Array.from(listEl.children).forEach((c) => {
    if (!c.id) listEl.removeChild(c);
  });

  const domains = Object.keys(all)
    .filter((d) => all[d].length > 0)
    .filter((d) => !query || d.toLowerCase().includes(query))
    .sort();

  if (domains.length === 0) {
    emptyEl.classList.remove('hidden');
    return;
  }

  emptyEl.classList.add('hidden');
  domains.forEach((domain) =>
    listEl.appendChild(buildStorageDomainCard(domain, all[domain]))
  );
}

/**
 * Build a collapsible card for a single domain in the Storage tab.
 * Each profile within the domain gets its own Load / Delete row.
 *
 * @param {string}    domain
 * @param {Profile[]} profiles
 * @returns {HTMLDivElement}
 */
function buildStorageDomainCard(domain, profiles) {
  const card = document.createElement('div');
  card.className = 'storage-card';

  // ─── Domain header ─────────────────────────────────────────────────────────

  const header = document.createElement('div');
  header.className = 'storage-header';

  const chevron = document.createElement('span');
  chevron.className = 'chevron';
  chevron.innerHTML = `<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2">
    <polyline points="3,4 6,8 9,4"/>
  </svg>`;

  const domainEl = document.createElement('span');
  domainEl.className   = 'storage-domain';
  domainEl.textContent = domain;

  const countEl = document.createElement('span');
  countEl.className   = 'badge badge-neutral';
  countEl.textContent = `${profiles.length} profile${profiles.length !== 1 ? 's' : ''}`;

  // Per-domain export button
  const exportBtn = document.createElement('button');
  exportBtn.className = 'btn btn-icon-xs';
  exportBtn.title     = `Export all profiles for ${domain}`;
  exportBtn.innerHTML = `<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8">
    <path d="M7 2v7M4.5 6.5L7 9l2.5-2.5"/>
    <path d="M2 10.5v1a.5.5 0 00.5.5h9a.5.5 0 00.5-.5v-1"/>
  </svg>`;
  exportBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    downloadJSON(profiles, `${domain}_profiles.json`);
  });

  // Per-domain delete button
  const deleteBtn = document.createElement('button');
  deleteBtn.className = 'btn btn-icon-xs btn-icon-danger';
  deleteBtn.title     = `Delete all profiles for ${domain}`;
  deleteBtn.innerHTML = `<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8">
    <polyline points="2.5,3.5 3.5,12.5 10.5,12.5 11.5,3.5"/>
    <line x1="1" y1="3.5" x2="13" y2="3.5"/>
    <path d="M5 3.5V2h4v1.5"/>
  </svg>`;
  deleteBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    onDeleteDomainStorage(domain);
  });

  header.appendChild(chevron);
  header.appendChild(domainEl);
  header.appendChild(countEl);
  header.appendChild(exportBtn);
  header.appendChild(deleteBtn);

  // ─── Expandable profile list ───────────────────────────────────────────────

  const detail = document.createElement('div');
  detail.className = 'storage-detail hidden';

  profiles.forEach((profile, pidx) => {
    const row = document.createElement('div');
    row.className = 'storage-profile-row';

    const pName = document.createElement('span');
    pName.className   = 'storage-profile-name';
    pName.textContent = profile.name;

    const pMeta = document.createElement('span');
    pMeta.className   = 'storage-profile-meta';
    pMeta.textContent = `${profile.cookies.length} cookies · ${formatDate(new Date(profile.savedAt))}`;

    const pActions = document.createElement('div');
    pActions.className = 'row-actions';

    pActions.appendChild(makeBtn('Load', 'btn-xs btn-success', async () => {
      const ok = await confirmDialog(
        `Load "${profile.name}" for ${domain}?\nThis will replace current cookies on that domain.`,
        'Load Profile'
      );
      if (!ok) return;

      await msg('clearCookies', { domain });
      let restored = 0;
      for (const c of profile.cookies) {
        if (await msg('setCookie', { cookie: c })) restored++;
      }
      showToast(`Loaded "${profile.name}" — ${restored}/${profile.cookies.length} restored.`, 'success');

      // Refresh the live Cookies tab if the loaded domain is the active one
      if (domain === currentDomain) await refreshCookies();
    }));

    pActions.appendChild(makeBtn('Del', 'btn-xs btn-ghost btn-danger-text', async () => {
      const ok = await confirmDialog(
        `Delete profile "${profile.name}" from ${domain}?`,
        'Delete Profile'
      );
      if (!ok) return;

      const all = await loadAllProfiles();
      all[domain].splice(pidx, 1);
      await saveAllProfiles(all);
      await renderStorage();
      showToast(`Deleted "${profile.name}"`, 'success');
    }));

    row.appendChild(pName);
    row.appendChild(pMeta);
    row.appendChild(pActions);
    detail.appendChild(row);
  });

  header.addEventListener('click', () => {
    const isOpen = !detail.classList.contains('hidden');
    detail.classList.toggle('hidden', isOpen);
    chevron.classList.toggle('open', !isOpen);
    card.classList.toggle('expanded', !isOpen);
  });

  card.appendChild(header);
  card.appendChild(detail);
  return card;
}

/**
 * Delete all saved profiles for a specific domain.
 *
 * @param {string} domain
 * @returns {Promise<void>}
 */
async function onDeleteDomainStorage(domain) {
  const ok = await confirmDialog(
    `Delete ALL profiles for "${domain}"?\nThis cannot be undone.`,
    'Delete Domain'
  );
  if (!ok) return;

  const all = await loadAllProfiles();
  delete all[domain];
  await saveAllProfiles(all);
  await renderStorage();
  showToast(`Removed all profiles for ${domain}`, 'success');
}

/**
 * Delete every profile across all domains.
 *
 * @returns {Promise<void>}
 */
async function onClearAllStorage() {
  const all   = await loadAllProfiles();
  const total = Object.values(all).reduce((n, arr) => n + arr.length, 0);

  if (total === 0) {
    showToast('Nothing to clear.', 'info');
    return;
  }

  const ok = await confirmDialog(
    `Delete ALL ${total} profiles across every domain?\nThis cannot be undone.`,
    'Clear All Storage'
  );
  if (!ok) return;

  await saveAllProfiles({});
  await renderStorage();
  showToast('All profiles deleted.', 'success');
}

/**
 * Export the entire storage object (all domains, all profiles) as JSON.
 *
 * @returns {Promise<void>}
 */
async function onExportAllStorage() {
  const all = await loadAllProfiles();
  downloadJSON(all, 'cookie_switch_all.json');
}

// ═══════════════════════════════════════════════════════════════════════════════
//  Export Modal  — choose format before downloading
// ═══════════════════════════════════════════════════════════════════════════════

/** Attach event listeners for the export format picker modal. */
function initExportModal() {
  document.getElementById('exportModalClose').addEventListener('click', closeExportModal);
  document.getElementById('exportBackdrop').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeExportModal();
  });
  document.getElementById('exportJson').addEventListener('click', onExportJson);
  document.getElementById('exportNetscape').addEventListener('click', onExportNetscape);
  document.getElementById('exportHeaderString').addEventListener('click', onExportHeaderString);
}

/**
 * Open the export modal and record the source of cookies to export.
 *
 * @param {'cookies' | 'profiles'} target
 */
function openExportModal(target) {
  exportTarget = target;
  document.getElementById('exportBackdrop').classList.remove('hidden');
}

/** Close the export format picker modal. */
function closeExportModal() {
  document.getElementById('exportBackdrop').classList.add('hidden');
}

/**
 * Resolve the cookie array to export based on exportTarget:
 *   'cookies'  → liveCookies (current browser state)
 *   'profiles' → union of all saved profile cookies for this domain
 *
 * @returns {Promise<SerializedCookie[]>}
 */
async function getExportCookies() {
  if (exportTarget === 'cookies') return liveCookies;

  if (exportTarget === 'profiles') {
    const all = await loadAllProfiles();
    return (all[currentDomain] || []).flatMap((p) => p.cookies);
  }

  return [];
}

/**
 * Export cookies as a JSON array file.
 * @returns {Promise<void>}
 */
async function onExportJson() {
  const cookies = await getExportCookies();
  downloadJSON(cookies, `${currentDomain}_cookies.json`);
  closeExportModal();
  showToast('Exported as JSON', 'success');
}

/**
 * Export cookies in Netscape format (compatible with curl --cookie-jar).
 * @returns {Promise<void>}
 */
async function onExportNetscape() {
  const cookies = await getExportCookies();

  const lines = [
    '# Netscape HTTP Cookie File',
    '# Generated by Cookie Switch — https://github.com/YOUR_USERNAME/cookie-switch',
    '',
    ...cookies.map((c) => {
      const domain = c.domain || currentDomain;
      const flag   = domain.startsWith('.') ? 'TRUE' : 'FALSE';
      const path   = c.path || '/';
      const secure = c.secure ? 'TRUE' : 'FALSE';
      const expiry = c.session ? '0' : String(Math.floor(c.expirationDate || 0));
      return [domain, flag, path, secure, expiry, c.name, c.value].join('\t');
    }),
  ].join('\n');

  downloadText(lines, `${currentDomain}_cookies.txt`);
  closeExportModal();
  showToast('Exported as Netscape format', 'success');
}

/**
 * Copy cookies as a ready-to-paste Cookie header string to the clipboard.
 * Format: "name1=value1; name2=value2"
 * @returns {Promise<void>}
 */
async function onExportHeaderString() {
  const cookies     = await getExportCookies();
  const headerValue = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  await navigator.clipboard.writeText(headerValue);
  closeExportModal();
  showToast('Cookie header string copied to clipboard!', 'success');
}

// ═══════════════════════════════════════════════════════════════════════════════
//  Import  — load cookies or profiles from a JSON file
// ═══════════════════════════════════════════════════════════════════════════════

/** Attach change handlers to the two hidden file inputs. */
function initImport() {
  // ─── Import raw cookies into the browser ──────────────────────────────────
  document.getElementById('importFileInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = ''; // allow re-selecting the same file

    try {
      const text    = await file.text();
      const cookies = JSON.parse(text);

      if (!Array.isArray(cookies)) {
        throw new Error('Expected a JSON array of cookie objects');
      }

      const ok = await confirmDialog(
        `Import ${cookies.length} cookies into ${currentDomain}?\nExisting cookies will NOT be cleared.`,
        'Import Cookies'
      );
      if (!ok) return;

      let imported = 0;
      for (const cookie of cookies) {
        if (await msg('setCookie', { cookie })) imported++;
      }

      showToast(`Imported ${imported}/${cookies.length} cookies.`, 'success');
      await refreshCookies();
    } catch (err) {
      showToast(`Import failed: ${err.message}`, 'error');
    }
  });

  // ─── Import profile snapshots into local storage ───────────────────────────
  document.getElementById('importProfilesInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = '';

    try {
      const text     = await file.text();
      const data     = JSON.parse(text);
      const profiles = Array.isArray(data) ? data : null;

      if (!profiles) {
        throw new Error('Expected a JSON array of profile objects');
      }

      const all = await loadAllProfiles();
      if (!all[currentDomain]) all[currentDomain] = [];

      let added = 0;
      for (const profile of profiles) {
        if (!profile.name || !Array.isArray(profile.cookies)) continue;

        const existing = all[currentDomain].findIndex((p) => p.name === profile.name);
        if (existing !== -1) {
          // Silently overwrite profiles with the same name
          all[currentDomain][existing] = profile;
        } else {
          all[currentDomain].push(profile);
          added++;
        }
      }

      await saveAllProfiles(all);
      await renderProfiles();
      showToast(`Imported ${added} new profile(s).`, 'success');
    } catch (err) {
      showToast(`Import failed: ${err.message}`, 'error');
    }
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
//  Messaging  — communicate with background.js
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Send a message to background.js and return the normalised response.
 *
 * Response normalisation per action:
 *   getCookies    → SerializedCookie[]  (falls back to [])
 *   clearCookies  → number             (falls back to 0)
 *   setCookie     → boolean            (falls back to false)
 *   deleteCookie  → boolean            (falls back to false)
 *   other         → raw response object
 *
 * @param {string} action
 * @param {object} [payload={}]
 * @returns {Promise<unknown>}
 */
function msg(action, payload = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ action, ...payload }, (res) => {
      if (chrome.runtime.lastError) {
        console.error('[CookieSwitch] sendMessage error:', chrome.runtime.lastError.message);
        resolve(null);
        return;
      }

      switch (action) {
        case 'getCookies':    resolve(res?.cookies  ?? []);    break;
        case 'clearCookies':  resolve(res?.count    ?? 0);     break;
        case 'setCookie':     resolve(res?.success  ?? false); break;
        case 'deleteCookie':  resolve(res?.success  ?? false); break;
        default:              resolve(res);
      }
    });
  });
}

// ═══════════════════════════════════════════════════════════════════════════════
//  Storage  — chrome.storage.local helpers
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Load the full profiles map from chrome.storage.local.
 *
 * @returns {Promise<ProfileStorage>}
 */
function loadAllProfiles() {
  return new Promise((resolve) =>
    chrome.storage.local.get(['cookieProfiles'], (result) =>
      resolve(result.cookieProfiles || {})
    )
  );
}

/**
 * Persist the full profiles map to chrome.storage.local.
 *
 * @param {ProfileStorage} data
 * @returns {Promise<void>}
 */
function saveAllProfiles(data) {
  return new Promise((resolve) =>
    chrome.storage.local.set({ cookieProfiles: data }, resolve)
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
//  UI Utilities
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Show a self-dismissing toast notification.
 *
 * @param {string} message
 * @param {'success' | 'error' | 'info'} [type='info']
 */
let toastTimer = null;

function showToast(message, type = 'info') {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className   = `toast toast-${type} show`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3000);
}

/**
 * Show a modal confirmation dialog and return a Promise that resolves to
 * true (confirmed) or false (cancelled).
 *
 * Replaces window.confirm(), which is blocked in MV3 extension contexts.
 *
 * @param {string} message - Body text (supports \n for line breaks)
 * @param {string} [title='Confirm'] - Dialog title
 * @returns {Promise<boolean>}
 */
function confirmDialog(message, title = 'Confirm') {
  return new Promise((resolve) => {
    const backdrop = document.getElementById('confirmBackdrop');
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmMsg').textContent   = message;
    backdrop.classList.remove('hidden');

    const okBtn     = document.getElementById('confirmOk');
    const cancelBtn = document.getElementById('confirmCancel');
    const closeBtn  = document.getElementById('confirmClose');

    /** Clean up listeners and resolve the promise. */
    function finish(result) {
      backdrop.classList.add('hidden');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      closeBtn.removeEventListener('click', onCancel);
      backdrop.removeEventListener('click', onBackdropClick);
      resolve(result);
    }

    const onOk            = ()  => finish(true);
    const onCancel        = ()  => finish(false);
    const onBackdropClick = (e) => { if (e.target === backdrop) finish(false); };

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    closeBtn.addEventListener('click', onCancel);
    backdrop.addEventListener('click', onBackdropClick);
  });
}

/**
 * Create a button element with text, CSS classes, and a click handler.
 *
 * @param {string}   text    - Button label
 * @param {string}   cls     - Space-separated CSS class names (appended after 'btn')
 * @param {Function} onClick - Click event handler
 * @returns {HTMLButtonElement}
 */
function makeBtn(text, cls, onClick) {
  const btn = document.createElement('button');
  btn.className   = `btn ${cls}`;
  btn.textContent = text;
  btn.addEventListener('click', onClick);
  return btn;
}

// ═══════════════════════════════════════════════════════════════════════════════
//  Pure Utilities  — no DOM or Chrome API dependencies
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Get the hostname of the currently active browser tab.
 *
 * @returns {Promise<string>} Hostname (e.g. "example.com") or empty string on failure
 */
async function getActiveDomain() {
  return new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (!tabs?.[0]?.url) return resolve('');
      try {
        resolve(new URL(tabs[0].url).hostname);
      } catch {
        resolve('');
      }
    });
  });
}

/**
 * Truncate a string to at most n characters, appending '…' if cut.
 *
 * @param {string | undefined} str
 * @param {number} n
 * @returns {string}
 */
function truncate(str, n) {
  if (!str) return '';
  return str.length > n ? str.slice(0, n) + '…' : str;
}

/**
 * Escape HTML special characters to prevent XSS when injecting cookie
 * names/values into innerHTML.
 *
 * @param {string | undefined} str
 * @returns {string}
 */
function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g,  '&amp;')
    .replace(/</g,  '&lt;')
    .replace(/>/g,  '&gt;')
    .replace(/"/g,  '&quot;');
}

/**
 * Format a Date object as "YYYY-MM-DD HH:MM".
 *
 * @param {Date} date
 * @returns {string}
 */
function formatDate(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    ` ${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

/**
 * Format a Unix timestamp (seconds) as a human-readable date string.
 *
 * @param {number | undefined} timestamp - Unix seconds
 * @returns {string}
 */
function formatExpiry(timestamp) {
  if (!timestamp) return '—';
  return formatDate(new Date(timestamp * 1000));
}

/**
 * Trigger a file download in the browser.
 *
 * @param {Blob}   blob
 * @param {string} filename
 */
function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a   = document.createElement('a');
  a.href     = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Download data as a pretty-printed JSON file.
 *
 * @param {unknown} data
 * @param {string}  filename
 */
function downloadJSON(data, filename) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  triggerDownload(blob, filename);
}

/**
 * Download a plain-text string as a file.
 *
 * @param {string} text
 * @param {string} filename
 */
function downloadText(text, filename) {
  const blob = new Blob([text], { type: 'text/plain' });
  triggerDownload(blob, filename);
}

// ═══════════════════════════════════════════════════════════════════════════════
//  Type Definitions (JSDoc only)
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
 * @property {number}  [expirationDate]
 * @property {boolean} hostOnly
 * @property {boolean} session
 * @property {string}  [storeId]
 */

/**
 * @typedef {object} Profile
 * @property {string}             name      - User-defined label
 * @property {number}             savedAt   - Unix milliseconds
 * @property {SerializedCookie[]} cookies
 */

/**
 * @typedef {Object.<string, Profile[]>} ProfileStorage
 * Keyed by domain hostname (e.g. "example.com").
 */
