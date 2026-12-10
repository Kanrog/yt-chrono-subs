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

async function ensureAlarm() {
  if (!(await chrome.alarms.get(ALARM))) {
    await chrome.alarms.create(ALARM, { periodInMinutes: ALARM_MINUTES, delayInMinutes: 1 });
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) refresh(false);
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'ycs-refresh') {
    refresh(Boolean(msg.force));
    sendResponse({ ok: true });
  }
});

chrome.runtime.onInstalled.addListener(ensureAlarm);
chrome.runtime.onStartup.addListener(ensureAlarm);
ensureAlarm();
