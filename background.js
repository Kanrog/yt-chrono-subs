// Background worker: keeps the cached feeds fresh on a timer, so the
// subscriptions page is ready the moment you open it. It is the only part
// that writes the feed cache; the page asks it to refresh and redraws when
// the cache changes.
'use strict';

importScripts('src/feed.js');

const YCS = self.YCS;
const ALARM = 'ycs-refresh';
const ALARM_MINUTES = 5;

let running = null;
let pendingForce = false;

function setProgress(p) {
  return chrome.storage.local.set({ [YCS.KEYS.progress]: { ...p, at: Date.now() } });
}

async function doRefresh(force) {
  const settings = await YCS.getSettings();
  if (!settings.enabled) return;
  const channels = (await chrome.storage.local.get(YCS.KEYS.channels))[YCS.KEYS.channels]?.list;
  // The channel list needs your YouTube cookies, so the page fetches it.
  // Until you've opened the subscriptions page once there is nothing to do.
  if (!channels?.length) return;

  let lastProgress = 0;
  try {
    const result = await YCS.refreshFeeds(channels, settings, {
      force,
      onProgress: async (done, total, failed) => {
        if (Date.now() - lastProgress < 400) return;
        lastProgress = Date.now();
        await setProgress({ running: true, done, total, failed });
      },
    });
    await setProgress({
      running: false,
      done: result.checked,
      total: result.checked,
      failed: result.failed,
      throttled: result.throttled,
      finishedAt: Date.now(),
    });
  } catch (e) {
    console.error('[Subscriptions, Sorted]', e);
    await setProgress({ running: false, error: e.message, finishedAt: Date.now() });
  }
}

async function refresh(force = false) {
  if (running) {
    if (force) pendingForce = true;
    return running;
  }
  running = doRefresh(force);
  try {
    await running;
  } finally {
    running = null;
  }
  if (pendingForce) {
    pendingForce = false;
    return refresh(true);
  }
}

// ---------- update check (testers install from GitHub, so Chrome won't auto-update) ----------

const UPDATE_CHECK_MS = 12 * 60 * 60 * 1000;

function isNewer(latest, current) {
  const a = latest.split('.').map(Number);
  const b = current.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

async function checkForUpdate() {
  const prev = (await chrome.storage.local.get(YCS.KEYS.update))[YCS.KEYS.update];
  if (prev?.checkedAt && Date.now() - prev.checkedAt < UPDATE_CHECK_MS) return;
  const current = chrome.runtime.getManifest().version;
  try {
    const res = await fetch('https://api.github.com/repos/Kanrog/yt-chrono-subs/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) throw new Error(`GitHub ${res.status}`);
    const release = await res.json();
    const latest = String(release.tag_name || '').replace(/^v/, '');
    await chrome.storage.local.set({
      [YCS.KEYS.update]: {
        checkedAt: Date.now(),
        latest,
        available: /^\d+(\.\d+)*$/.test(latest) && isNewer(latest, current),
      },
    });
  } catch (e) {
    console.warn('[Subscriptions, Sorted] update check failed:', e.message);
    await chrome.storage.local.set({ [YCS.KEYS.update]: { ...prev, checkedAt: Date.now() } });
  }
}

async function ensureAlarm() {
  if (!(await chrome.alarms.get(ALARM))) {
    await chrome.alarms.create(ALARM, { periodInMinutes: ALARM_MINUTES, delayInMinutes: 1 });
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) {
    refresh(false);
    checkForUpdate();
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'ycs-refresh') {
    refresh(Boolean(msg.force));
    sendResponse({ ok: true });
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  // A fresh install or update: forget the old "update available" result.
  await chrome.storage.local.remove(YCS.KEYS.update);
  await ensureAlarm();
  checkForUpdate();
});
chrome.runtime.onStartup.addListener(ensureAlarm);
ensureAlarm();
