'use strict';

(async () => {
  const YCS = globalThis.YCS;
  const msg = document.getElementById('msg');
  const settings = await YCS.getSettings();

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
    await chrome.storage.local.set({ ycs_forceRefresh: Date.now() });
    msg.textContent = 'Refreshing open subscriptions pages…';
  });

  document.getElementById('clear').addEventListener('click', async () => {
    await YCS.clearCache();
    await chrome.storage.local.set({ ycs_forceRefresh: Date.now() });
    msg.textContent = 'Cache cleared. Open subscriptions pages will reload everything.';
  });
})();
