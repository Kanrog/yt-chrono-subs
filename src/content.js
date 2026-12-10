// Page layer: on youtube.com/feed/subscriptions, hides YouTube's own sections
// and shows one grid of uploads, newest first. Feeds are fetched by the
// background worker; this script reads the cache and redraws when it changes.
'use strict';

(() => {
  const YCS = globalThis.YCS;
  const K = YCS.KEYS;
  const PAGE = '/feed/subscriptions';
  const PAGE_SIZE = 48;
  const HOST_SELECTOR = 'ytd-browse[page-subtype="subscriptions"]';
  const STALE_PROGRESS_MS = 2 * 60 * 1000;

  let settings = { ...YCS.DEFAULTS };
  let channels = [];
  let partial = false;
  let cache = {};
  let progress = null;
  let list = [];
  let shown = 0;
  let loadingChannels = false;
  let lastSeen = 0;
  let navToken = 0;
  let wasActive = false;
  let renderQueued = false;

  // Cards are kept and reused between redraws so images don't reload and
  // the grid doesn't flash when new uploads arrive.
  const cards = new Map();

  let root = null;
  let grid = null;
  let statusEl = null;
  let sentinel = null;

  const lang = document.documentElement.lang || undefined;
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
  const compact = new Intl.NumberFormat(lang, { notation: 'compact', maximumFractionDigits: 1 });
  const fullDate = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' });

  const isSubsPage = () => location.pathname === PAGE;
  const isActive = () => settings.enabled && isSubsPage();
  const isRunning = () => Boolean(progress?.running && Date.now() - (progress.at || 0) < STALE_PROGRESS_MS);

  // ---------- formatting ----------

  function ago(ts) {
    const diff = (ts - Date.now()) / 1000;
    const units = [
      ['year', 31536000],
      ['month', 2592000],
      ['week', 604800],
      ['day', 86400],
      ['hour', 3600],
      ['minute', 60],
    ];
    for (const [unit, sec] of units) {
      if (Math.abs(diff) >= sec) return rtf.format(Math.round(diff / sec), unit);
    }
    return rtf.format(0, 'minute');
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // ---------- page mount ----------

  function waitForHost(token) {
    return new Promise((resolve) => {
      const started = Date.now();
      const tick = () => {
        if (token !== navToken || !isSubsPage()) return resolve(null);
        const host =
          document.querySelector(HOST_SELECTOR) ||
          document.querySelector('ytd-page-manager > ytd-browse:not([hidden])');
        if (host) return resolve(host);
        if (Date.now() - started > 15000) return resolve(null);
        setTimeout(tick, 100);
      };
      tick();
    });
  }

  function buildRoot() {
    root = el('div');
    root.id = 'ycs-root';

    const header = el('div');
    header.id = 'ycs-header';
    header.append(el('h2', null, 'Subscriptions'));
    statusEl = el('span');
    statusEl.id = 'ycs-status';
    header.append(statusEl);

    const refreshBtn = el('button', 'ycs-btn', 'Refresh');
    refreshBtn.title = 'Re-read your channel list and re-check every channel now';
    refreshBtn.addEventListener('click', () => load(true));

    const nativeBtn = el('button', 'ycs-btn ycs-native-toggle', "Show YouTube's version");
    nativeBtn.addEventListener('click', () => {
      const on = document.documentElement.classList.toggle('ycs-native');
      nativeBtn.textContent = on ? 'Show sorted feed' : "Show YouTube's version";
    });
    const updateLink = el('a', 'ycs-update');
    updateLink.id = 'ycs-update';
    updateLink.target = '_blank';
    updateLink.rel = 'noopener';
    updateLink.href = YCS.UPDATE_GUIDE_URL;
    updateLink.hidden = true;

    header.append(updateLink, refreshBtn, nativeBtn);
    chrome.storage.local.get(K.update).then((s) => showUpdate(s[K.update]));

    grid = el('div');
    grid.id = 'ycs-grid';

    sentinel = el('div');
    sentinel.id = 'ycs-more';

    root.append(header, grid, sentinel);

    new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) appendMore();
      },
      { rootMargin: '1200px 0px' }
    ).observe(sentinel);
  }

  function mount(host) {
    if (!root) buildRoot();
    for (const old of document.querySelectorAll('[ycs-host]')) {
      if (old !== host) old.removeAttribute('ycs-host');
    }
    host.setAttribute('ycs-host', '');
    if (root.parentElement !== host || host.firstElementChild !== root) host.prepend(root);
  }

  function showUpdate(update) {
    const link = root?.querySelector('#ycs-update');
    if (!link) return;
    link.hidden = !update?.available;
    if (update?.available) link.textContent = `Update ${update.latest} available`;
  }

  function setStatus(text, isError = false) {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.classList.toggle('ycs-error', isError);
  }

  function updateStatus() {
    if (!statusEl) return;
    if (loadingChannels && !channels.length) return setStatus('Loading your channel list…');
    if (isRunning()) {
      const { done = 0, total = 0 } = progress;
      return setStatus(total ? `Checking channels ${done}/${total}…` : 'Checking channels…');
    }
    if (progress?.error) return setStatus(`Error: ${progress.error}`, true);

    const n = channels.length;
    const parts = [`${list.length} uploads from ${n} channel${n === 1 ? '' : 's'}`];
    if (settings.maxAgeDays > 0) parts.push(`last ${settings.maxAgeDays} days`);
    if (progress?.finishedAt) parts.push(`checked ${ago(progress.finishedAt)}`);
    if (progress?.throttled) parts.push('YouTube asked to slow down, will retry soon');
    else if (progress?.failed) parts.push(`${progress.failed} channel${progress.failed === 1 ? '' : 's'} failed, will retry`);
    if (partial) parts.push('channel list may be incomplete');
    setStatus(parts.join(' · '));
  }

  // ---------- rendering ----------

  function buildCard(v) {
    const href = v.kind === 'shorts' ? `/shorts/${v.id}` : `/watch?v=${v.id}`;
    const channelHref = `/channel/${v.channel.id}`;

    const c = el('div', 'ycs-card');

    const thumb = el('a', 'ycs-thumb');
    thumb.href = href;
    const img = el('img');
    img.loading = 'lazy';
    img.alt = '';
    img.src = `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`;
    thumb.append(img);
    if (v.kind === 'shorts') thumb.append(el('span', 'ycs-badge', 'SHORTS'));
    if (v.kind === 'live') thumb.append(el('span', 'ycs-badge', 'LIVE'));
    if (lastSeen && v.published > lastSeen) thumb.append(el('span', 'ycs-badge ycs-new', 'NEW'));

    const details = el('div', 'ycs-details');

    const avatar = el('a', 'ycs-avatar');
    avatar.href = channelHref;
    avatar.title = v.channel.title;
    if (v.channel.avatar) {
      const a = el('img');
      a.loading = 'lazy';
      a.alt = '';
      a.src = v.channel.avatar;
      avatar.append(a);
    }

    const text = el('div', 'ycs-text');
    const title = el('a', 'ycs-title', v.title);
    title.href = href;
    title.title = v.title;
    const chan = el('a', 'ycs-channel', v.channel.title);
    chan.href = channelHref;
    const meta = el('div', 'ycs-meta');
    meta.title = fullDate.format(v.published);

    text.append(title, chan, meta);
    details.append(avatar, text);
    c.append(thumb, details);
    return { node: c, meta };
  }

  function cardFor(v) {
    let entry = cards.get(v.id);
    if (!entry) {
      entry = buildCard(v);
      cards.set(v.id, entry);
    }
    // Views and "x hours ago" change over time; update them in place.
    const parts = [];
    if (v.views != null && v.views > 0) parts.push(`${compact.format(v.views)} views`);
    parts.push(ago(v.published));
    const text = parts.join(' • ');
    if (entry.meta.textContent !== text) entry.meta.textContent = text;
    return entry.node;
  }

  function appendMore() {
    if (!grid || shown >= list.length) return;
    const next = Math.min(list.length, shown + PAGE_SIZE);
    const frag = document.createDocumentFragment();
    for (let i = shown; i < next; i++) frag.append(cardFor(list[i]));
    grid.append(frag);
    shown = next;
  }

  function render() {
    if (!grid) return;
    list = YCS.buildList(channels, cache, settings);
    if (!list.length) {
      shown = 0;
      const msg =
        loadingChannels || isRunning() || !channels.length ? 'Checking your channels…' : 'No uploads in this time range.';
      grid.replaceChildren(el('div', 'ycs-empty', msg));
      updateStatus();
      return;
    }
    const count = Math.min(list.length, Math.max(PAGE_SIZE, shown));
    const nodes = new Array(count);
    for (let i = 0; i < count; i++) nodes[i] = cardFor(list[i]);
    // Skip DOM work when nothing moved.
    const current = grid.children;
    let same = current.length === count;
    for (let i = 0; same && i < count; i++) same = current[i] === nodes[i];
    if (!same) grid.replaceChildren(...nodes);
    shown = count;

    if (cards.size > 4000) {
      const keep = new Set(list.map((v) => v.id));
      for (const id of cards.keys()) if (!keep.has(id)) cards.delete(id);
    }
    updateStatus();
  }

  // Coalesce bursts of storage updates into one redraw per frame.
  function queueRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      if (isActive()) render();
    });
  }

  // ---------- data ----------

  async function askBackgroundToRefresh(force) {
    try {
      await chrome.runtime.sendMessage({ type: 'ycs-refresh', force });
    } catch (e) {
      // Happens after the extension is reloaded while this tab stays open.
      setStatus('Extension was updated. Reload this tab.', true);
    }
  }

  async function load(force = false) {
    if (loadingChannels) return;
    loadingChannels = true;
    try {
      const stored = await chrome.storage.local.get([K.feeds, K.progress, K.channels]);
      cache = stored[K.feeds] || {};
      progress = stored[K.progress] || null;
      if (stored[K.channels]?.list) {
        channels = stored[K.channels].list;
        partial = Boolean(stored[K.channels].partial);
      }
      render(); // instant, from cache

      const ch = await YCS.getChannels(force);
      channels = ch.list;
      partial = Boolean(ch.partial);
      loadingChannels = false;
      render();
      await askBackgroundToRefresh(force);
    } catch (e) {
      console.error('[Subscriptions, Sorted]', e);
      setStatus(`Error: ${e.message}`, true);
    } finally {
      loadingChannels = false;
    }
  }

  async function markVisit() {
    // Keep the previous visit's time for this page view so NEW badges stay put.
    lastSeen = (await chrome.storage.local.get(K.lastSeen))[K.lastSeen] || 0;
    cards.clear();
    await chrome.storage.local.set({ [K.lastSeen]: Date.now() });
  }

  // ---------- navigation ----------

  async function onNavigate() {
    const token = ++navToken;
    settings = await YCS.getSettings();
    const html = document.documentElement;
    const active = isActive();
    html.classList.toggle('ycs-on', active);
    if (!active) {
      wasActive = false;
      html.classList.remove('ycs-native');
      const toggle = root?.querySelector('.ycs-native-toggle');
      if (toggle) toggle.textContent = "Show YouTube's version";
      return;
    }

    const host = await waitForHost(token);
    if (!host || token !== navToken) return;
    mount(host);
    if (!wasActive) {
      wasActive = true;
      await markVisit();
    }
    await load();
  }

  document.addEventListener('yt-navigate-finish', onNavigate);
  window.addEventListener('popstate', () => setTimeout(onNavigate, 0));

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync') {
      cards.clear();
      onNavigate();
      return;
    }
    if (area !== 'local') return;
    if (changes[K.feeds]) cache = changes[K.feeds].newValue || {};
    if (changes[K.channels]?.newValue?.list) channels = changes[K.channels].newValue.list;
    if (changes[K.progress]) progress = changes[K.progress].newValue || null;
    if (changes[K.update]) showUpdate(changes[K.update].newValue);
    if (!isActive()) return;
    if (changes[K.force]) load(true);
    else if (changes[K.feeds] || changes[K.channels]) queueRender();
    else if (changes[K.progress]) updateStatus();
  });

  // Keep "x minutes ago" current.
  setInterval(() => {
    if (isActive() && !document.hidden) render();
  }, 60 * 1000);

  onNavigate();
})();
