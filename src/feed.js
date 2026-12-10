// Data layer: reads your subscription list, fetches each channel's public
// upload feed, caches everything in chrome.storage.local and builds one
// list sorted newest first.
'use strict';

(() => {
  const YCS = (globalThis.YCS = globalThis.YCS || {});

  YCS.DEFAULTS = {
    enabled: true,
    showShorts: false,
    showLive: false,
    maxAgeDays: 30, // 0 = no limit
    refreshMinutes: 20,
  };

  const ORIGIN = 'https://www.youtube.com';
  const CHANNELS_KEY = 'ycs_channels';
  const FEEDS_KEY = 'ycs_feeds';
  const CHANNELS_TTL = 12 * 60 * 60 * 1000;
  const CONCURRENCY = 6;

  // Every channel has auto-generated playlists derived from its ID:
  // UULF = long-form videos only, UUSH = Shorts only, UULV = livestreams only.
  const PLAYLIST_PREFIX = { videos: 'UULF', shorts: 'UUSH', live: 'UULV' };

  const NS = {
    atom: 'http://www.w3.org/2005/Atom',
    yt: 'http://www.youtube.com/xml/schemas/2015',
    media: 'http://search.yahoo.com/mrss/',
  };

  YCS.getSettings = async () => ({
    ...YCS.DEFAULTS,
    ...(await chrome.storage.sync.get(Object.keys(YCS.DEFAULTS))),
  });

  YCS.wantedKinds = (settings) => {
    const kinds = ['videos'];
    if (settings.showShorts) kinds.push('shorts');
    if (settings.showLive) kinds.push('live');
    return kinds;
  };

  // ---------- helpers ----------

  // Pulls one JSON object out of an HTML page, starting at the first "{"
  // after `from`. Handles braces inside strings.
  function extractJsonObject(text, from) {
    const start = text.indexOf('{', from);
    if (start < 0) return null;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  function extractInitialData(html) {
    for (const marker of ['var ytInitialData = ', 'window["ytInitialData"] = ', 'ytInitialData = ']) {
      const at = html.indexOf(marker);
      if (at >= 0) {
        const data = extractJsonObject(html, at + marker.length);
        if (data) return data;
      }
    }
    return null;
  }

  function extractYtcfg(html) {
    const cfg = {};
    let at = 0;
    while ((at = html.indexOf('ytcfg.set({', at)) >= 0) {
      const obj = extractJsonObject(html, at + 'ytcfg.set('.length);
      if (obj) Object.assign(cfg, obj);
      at += 10;
    }
    return cfg;
  }

  function walk(node, visit) {
    const stack = [node];
    while (stack.length) {
      const cur = stack.pop();
      if (Array.isArray(cur)) {
        for (const x of cur) if (x && typeof x === 'object') stack.push(x);
      } else if (cur && typeof cur === 'object') {
        for (const key in cur) {
          const v = cur[key];
          visit(key, v, cur);
          if (v && typeof v === 'object') stack.push(v);
        }
      }
    }
  }

  function textOf(t) {
    if (!t) return '';
    if (typeof t === 'string') return t;
    if (t.simpleText) return t.simpleText;
    if (Array.isArray(t.runs)) return t.runs.map((r) => r.text).join('');
    if (t.content) return t.content;
    return '';
  }

  function bestThumb(thumb) {
    const list = thumb?.thumbnails;
    if (!Array.isArray(list) || !list.length) return '';
    const url = list[list.length - 1].url || '';
    return url.startsWith('//') ? 'https:' + url : url;
  }

  const CHANNEL_ID = /^UC[\w-]{22}$/;

  function collectChannels(data, primary, fallback) {
    walk(data, (key, v) => {
      if (!v || typeof v !== 'object') return;
      if (key === 'channelRenderer' && CHANNEL_ID.test(v.channelId || '')) {
        primary.set(v.channelId, {
          id: v.channelId,
          title: textOf(v.title),
          avatar: bestThumb(v.thumbnail),
        });
      } else if (typeof v.channelId === 'string' && CHANNEL_ID.test(v.channelId) && v.title) {
        // Fallback in case YouTube renames channelRenderer.
        if (!fallback.has(v.channelId)) {
          fallback.set(v.channelId, {
            id: v.channelId,
            title: textOf(v.title),
            avatar: bestThumb(v.thumbnail || v.avatar),
          });
        }
      }
    });
  }

  function findContinuation(data) {
    let token = null;
    walk(data, (key, v) => {
      if (!token && key === 'continuationCommand' && v && typeof v.token === 'string') token = v.token;
    });
    return token;
  }

  function readCookie(name) {
    const m = document.cookie.match(new RegExp('(?:^|;\\s*)' + name.replace(/[-[\]/{}()*+?.\\^$|]/g, '\\$&') + '=([^;]*)'));
    return m ? m[1] : null;
  }

  // The same Authorization header youtube.com sends from its own pages.
  async function authHeader() {
    const sapisid = readCookie('SAPISID') || readCookie('__Secure-3PAPISID');
    if (!sapisid) return null;
    const ts = Math.floor(Date.now() / 1000);
    const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(`${ts} ${sapisid} ${ORIGIN}`));
    const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    return `SAPISIDHASH ${ts}_${hex}`;
  }

  async function innertubeBrowse(cfg, continuation) {
    const client = cfg.INNERTUBE_CONTEXT?.client || {};
    const headers = {
      'Content-Type': 'application/json',
      'X-Origin': ORIGIN,
      'X-Youtube-Client-Name': String(cfg.INNERTUBE_CONTEXT_CLIENT_NAME ?? 1),
      'X-Youtube-Client-Version': String(cfg.INNERTUBE_CLIENT_VERSION || client.clientVersion || ''),
      'X-Goog-AuthUser': String(cfg.SESSION_INDEX ?? 0),
    };
    const auth = await authHeader();
    if (auth) headers.Authorization = auth;
    if (cfg.DELEGATED_SESSION_ID) headers['X-Goog-PageId'] = String(cfg.DELEGATED_SESSION_ID);
    if (client.visitorData) headers['X-Goog-Visitor-Id'] = client.visitorData;

    const key = cfg.INNERTUBE_API_KEY ? `key=${encodeURIComponent(cfg.INNERTUBE_API_KEY)}&` : '';
    const res = await fetch(`${ORIGIN}/youtubei/v1/browse?${key}prettyPrint=false`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({ context: cfg.INNERTUBE_CONTEXT, continuation }),
    });
    if (!res.ok) throw new Error(`YouTube returned ${res.status} while paging the channel list`);
    return res.json();
  }

  async function pool(items, n, fn) {
    let i = 0;
    const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    });
    await Promise.all(workers);
  }

  // ---------- subscription list ----------

  async function fetchChannelList() {
    const res = await fetch(`${ORIGIN}/feed/channels`, { credentials: 'include' });
    if (!res.ok) throw new Error(`Could not open your channel list (${res.status})`);
    const html = await res.text();
    const data = extractInitialData(html);
    if (!data) throw new Error('Could not read your channel list from YouTube');
    const cfg = extractYtcfg(html);

    const primary = new Map();
    const fallback = new Map();
    collectChannels(data, primary, fallback);

    let partial = false;
    let token = findContinuation(data);
    const seen = new Set();
    while (token && !seen.has(token) && seen.size < 200 && cfg.INNERTUBE_CONTEXT) {
      seen.add(token);
      try {
        const json = await innertubeBrowse(cfg, token);
        collectChannels(json, primary, fallback);
        token = findContinuation(json);
      } catch (e) {
        console.warn('[Subscriptions, Sorted]', e);
        partial = true;
        break;
      }
    }

    const list = [...(primary.size ? primary : fallback).values()];
    return { list, partial };
  }

  YCS.getChannels = async (force = false) => {
    const stored = (await chrome.storage.local.get(CHANNELS_KEY))[CHANNELS_KEY];
    if (!force && stored?.list?.length && Date.now() - stored.fetchedAt < CHANNELS_TTL) return stored;
    try {
      const { list, partial } = await fetchChannelList();
      if (!list.length) {
        if (stored?.list?.length) return stored;
        throw new Error('No subscriptions found. Are you signed in to YouTube?');
      }
      const entry = { fetchedAt: Date.now(), list, partial };
      await chrome.storage.local.set({ [CHANNELS_KEY]: entry });
      return entry;
    } catch (e) {
      if (stored?.list?.length) {
        console.warn('[Subscriptions, Sorted] using cached channel list:', e);
        return stored;
      }
      throw e;
    }
  };

  // ---------- upload feeds ----------

  function tagText(parent, ns, name) {
    return parent.getElementsByTagNameNS(ns, name)[0]?.textContent?.trim() || '';
  }

  async function fetchPlaylistFeed(playlistId, kind) {
    const res = await fetch(`${ORIGIN}/feeds/videos.xml?playlist_id=${playlistId}`, { credentials: 'omit' });
    // 404 = the channel has nothing of this kind (e.g. no Shorts).
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`feed ${playlistId}: ${res.status}`);
    const doc = new DOMParser().parseFromString(await res.text(), 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error(`feed ${playlistId}: bad XML`);
    const out = [];
    for (const entry of doc.getElementsByTagNameNS(NS.atom, 'entry')) {
      const id = tagText(entry, NS.yt, 'videoId');
      const published = Date.parse(tagText(entry, NS.atom, 'published'));
      if (!id || Number.isNaN(published)) continue;
      const views = entry.getElementsByTagNameNS(NS.media, 'statistics')[0]?.getAttribute('views');
      out.push({
        id,
        title: tagText(entry, NS.atom, 'title'),
        published,
        views: views == null ? null : Number(views),
        kind,
      });
    }
    return out;
  }

  YCS.getCachedFeeds = async () => (await chrome.storage.local.get(FEEDS_KEY))[FEEDS_KEY] || {};

  YCS.refreshFeeds = async (channels, settings, { force = false, onProgress } = {}) => {
    const cache = await YCS.getCachedFeeds();
    const kinds = YCS.wantedKinds(settings);
    const ttl = Math.max(1, Number(settings.refreshMinutes) || 20) * 60 * 1000;
    const started = Date.now();

    const isStale = (e) => force || !e || !e.fetchedAt || started - e.fetchedAt > ttl;
    const todo = channels.filter((c) => {
      const e = cache[c.id];
      return isStale(e) || kinds.some((k) => !e.kinds?.[k]);
    });

    let done = 0;
    let failed = 0;
    await pool(todo, CONCURRENCY, async (c) => {
      const entry = cache[c.id] || { kinds: {} };
      entry.kinds = entry.kinds || {};
      const stale = isStale(entry);
      let ok = true;
      for (const kind of kinds) {
        if (!stale && entry.kinds[kind]) continue;
        try {
          entry.kinds[kind] = await fetchPlaylistFeed(PLAYLIST_PREFIX[kind] + c.id.slice(2), kind);
        } catch (e) {
          console.warn('[Subscriptions, Sorted]', c.title, e.message);
          ok = false;
        }
      }
      if (ok && stale) entry.fetchedAt = Date.now();
      if (!ok) failed++;
      cache[c.id] = entry;
      done++;
      if (done % 40 === 0) await chrome.storage.local.set({ [FEEDS_KEY]: cache });
      onProgress?.(done, todo.length, cache);
    });

    // Forget channels you've unsubscribed from.
    const ids = new Set(channels.map((c) => c.id));
    for (const id of Object.keys(cache)) if (!ids.has(id)) delete cache[id];

    await chrome.storage.local.set({ [FEEDS_KEY]: cache });
    return { cache, failed, checked: todo.length };
  };

  YCS.buildList = (channels, cache, settings) => {
    const kinds = YCS.wantedKinds(settings);
    const maxAge = Number(settings.maxAgeDays) > 0 ? Number(settings.maxAgeDays) * 86400000 : Infinity;
    const now = Date.now();
    const seen = new Set();
    const out = [];
    for (const ch of channels) {
      const entry = cache[ch.id];
      if (!entry?.kinds) continue;
      for (const kind of kinds) {
        for (const v of entry.kinds[kind] || []) {
          if (seen.has(v.id) || now - v.published > maxAge) continue;
          seen.add(v.id);
          out.push({ ...v, channel: ch });
        }
      }
    }
    out.sort((a, b) => b.published - a.published);
    return out;
  };

  YCS.clearCache = () => chrome.storage.local.remove([CHANNELS_KEY, FEEDS_KEY]);
})();
