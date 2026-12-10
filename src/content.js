// Page layer: on youtube.com/feed/subscriptions, hides YouTube's own sections
// and shows one grid of uploads, newest first.
'use strict';

(() => {
  const YCS = globalThis.YCS;
  const PAGE = '/feed/subscriptions';
  const PAGE_SIZE = 48;
  const HOST_SELECTOR = 'ytd-browse[page-subtype="subscriptions"]';
  const LAST_SEEN_KEY = 'ycs_lastSeen';
  const FORCE_KEY = 'ycs_forceRefresh';

  let settings = { ...YCS.DEFAULTS };
  let channels = [];
  let cache = {};
  let list = [];
  let shown = 0;
  let refreshing = false;
  let lastRefresh = 0;
  let lastSeen = 0;
  let navToken = 0;
  let wasActive = false;

  let root = null;
  let grid = null;
  let statusEl = null;
  let sentinel = null;
  let observer = null;

  const lang = document.documentElement.lang || undefined;
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
  const compact = new Intl.NumberFormat(lang, { notation: 'compact', maximumFractionDigits: 1 });
  const fullDate = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' });

  const isSubsPage = () => location.pathname === PAGE;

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
    refreshBtn.title = 'Re-check every channel now';
    refreshBtn.addEventListener('click', () => loadAndRender(true));

    const nativeBtn = el('button', 'ycs-btn ycs-native-toggle', "Show YouTube's version");
    nativeBtn.addEventListener('click', () => {
      const on = document.documentElement.classList.toggle('ycs-native');
      nativeBtn.textContent = on ? 'Show sorted feed' : "Show YouTube's version";
    });
    header.append(refreshBtn, nativeBtn);

    grid = el('div');
    grid.id = 'ycs-grid';

    sentinel = el('div');
    sentinel.id = 'ycs-more';

    root.append(header, grid, sentinel);

    observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) appendMore();
      },
      { rootMargin: '1200px 0px' }
    );
    observer.observe(sentinel);
  }

  function mount(host) {
    if (!root) buildRoot();
    for (const old of document.querySelectorAll('[ycs-host]')) {
      if (old !== host) old.removeAttribute('ycs-host');
    }
    host.setAttribute('ycs-host', '');
    if (root.parentElement !== host || host.firstElementChild !== root) host.prepend(root);
  }

  function setStatus(text, isError = false) {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.classList.toggle('ycs-error', isError);
  }

  // ---------- rendering ----------

  function card(v) {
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

    const parts = [];
    if (v.views != null && v.views > 0) parts.push(`${compact.format(v.views)} views`);
    parts.push(ago(v.published));
    const meta = el('div', 'ycs-meta', parts.join(' • '));
    meta.title = fullDate.format(v.published);

    text.append(title, chan, meta);
    details.append(avatar, text);
    c.append(thumb, details);
    return c;
  }

  function appendMore() {
    if (!grid || shown >= list.length) return;
    const next = Math.min(list.length, shown + PAGE_SIZE);
    const frag = document.createDocumentFragment();
    for (let i = shown; i < next; i++) frag.append(card(list[i]));
    grid.append(frag);
    shown = next;
  }

  function render() {
    if (!grid) return;
    list = YCS.buildList(channels, cache, settings);
    const keep = Math.max(PAGE_SIZE, shown);
    grid.replaceChildren();
    shown = 0;
    if (!list.length) {
      const msg = refreshing || !channels.length ? 'Checking your channels…' : 'No uploads in this time range.';
      grid.append(el('div', 'ycs-empty', msg));
      return;
    }
    while (shown < Math.min(keep, list.length)) appendMore();
  }

  function summary(result) {
    const n = channels.length;
    let s = `${list.length} uploads from ${n} channel${n === 1 ? '' : 's'}`;
    if (settings.maxAgeDays > 0) s += ` · last ${settings.maxAgeDays} days`;
    if (result?.failed) s += ` · ${result.failed} channel${result.failed === 1 ? '' : 's'} failed, will retry`;
    return s;
  }

  // ---------- data ----------

  async function loadAndRender(force = false) {
    if (refreshing) return;
    refreshing = true;
    try {
      setStatus(force ? 'Reloading your channel list…' : 'Loading…');
      const ch = await YCS.getChannels(force);
      channels = ch.list;
      cache = await YCS.getCachedFeeds();
      render();
      const hadData = list.length > 0;
      if (hadData) setStatus(summary());

      let lastPaint = Date.now();
      const result = await YCS.refreshFeeds(channels, settings, {
        force,
        onProgress: (done, total, c) => {
          cache = c;
          setStatus(`Checking channels ${done}/${total}…`);
          if (!hadData && Date.now() - lastPaint > 1500) {
            lastPaint = Date.now();
            render();
          }
        },
      });
      cache = result.cache;
      lastRefresh = Date.now();
      render();
      setStatus(summary(result) + (ch.partial ? ' · channel list may be incomplete' : ''));
    } catch (e) {
      console.error('[Subscriptions, Sorted]', e);
      setStatus(`Error: ${e.message}`, true);
    } finally {
      refreshing = false;
    }
  }

  async function markVisit() {
    const stored = (await chrome.storage.local.get(LAST_SEEN_KEY))[LAST_SEEN_KEY] || 0;
    // Keep the previous visit's time for this page view so NEW badges stay put.
    lastSeen = stored;
    await chrome.storage.local.set({ [LAST_SEEN_KEY]: Date.now() });
  }

  // ---------- navigation ----------

  async function onNavigate() {
    const token = ++navToken;
    settings = await YCS.getSettings();
    const html = document.documentElement;
    const active = settings.enabled && isSubsPage();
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
    render();
    await loadAndRender();
  }

  document.addEventListener('yt-navigate-finish', onNavigate);
  window.addEventListener('popstate', () => setTimeout(onNavigate, 0));

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync') {
      onNavigate();
    } else if (area === 'local' && changes[FORCE_KEY] && isSubsPage() && settings.enabled) {
      loadAndRender(true);
    }
  });

  // Keep the page fresh while it's open.
  setInterval(() => {
    if (!isSubsPage() || !settings.enabled || document.hidden || refreshing) return;
    if (Date.now() - lastRefresh > settings.refreshMinutes * 60 * 1000) loadAndRender();
  }, 60 * 1000);

  onNavigate();
})();
