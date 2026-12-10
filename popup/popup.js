'use strict';

(async () => {
  const YCS = globalThis.YCS;
  const msg = document.getElementById('msg');
  const settings = await YCS.getSettings();

  document.getElementById('version').textContent = 'v' + chrome.runtime.getManifest().version;
  document.getElementById('report').href = `${YCS.REPO_URL}/issues/new/choose`;
  const update = (await chrome.storage.local.get(YCS.KEYS.update))[YCS.KEYS.update];
  if (update?.available) {
    const link = document.getElementById('update');
    link.textContent = `Version ${update.latest} is available. How to update →`;
    link.href = YCS.UPDATE_GUIDE_URL;
    link.hidden = false;
  }

  for (const [key, value] of Object.entries(settings)) {
    const input = document.getElementById(key);
    if (!input) continue;
    if (input.type === 'checkbox') input.checked = Boolean(value);
    else input.value = value;

    input.addEventListener('change', async () => {
      let v = input.type === 'checkbox' ? input.checked : Number(input.value);
      if (input.type === 'number') {
        const min = Number(input.min);
        const max = Number(input.max);
        if (!Number.isFinite(v)) v = YCS.DEFAULTS[key];
        v = Math.min(max, Math.max(min, Math.round(v)));
        input.value = v;
      }
      await chrome.storage.sync.set({ [key]: v });
      msg.textContent = 'Saved.';
    });
  }

  document.getElementById('refresh').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'ycs-refresh', force: true });
    msg.textContent = 'Re-checking every channel…';
  });

  document.getElementById('clear').addEventListener('click', async () => {
    await YCS.clearCache();
    // Open subscriptions pages re-read the channel list and start over.
    await chrome.storage.local.set({ [YCS.KEYS.force]: Date.now() });
    msg.textContent = 'Cache cleared. Open the subscriptions page to rebuild it.';
  });
})();
