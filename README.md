# Subscriptions, Sorted

A Chrome extension that turns YouTube's subscriptions page back into what it should be:
**every upload from the channels you follow, newest first.** No "Latest" row, no
"Most relevant" row, no Shorts shelf.

## Install (unpacked)

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick this folder.
4. Open <https://www.youtube.com/feed/subscriptions>.

The first visit checks every channel you subscribe to, so it can take a little while with
hundreds of subscriptions (the most active channels are checked first, so the top of the
list fills in quickly). After that the extension keeps the list fresh in the background,
and the page shows it instantly.

After changing the code, press the reload icon on the extension's card in
`chrome://extensions` and refresh the YouTube tab.

## How it works

YouTube's own subscriptions feed is ranked by an algorithm, which is why the newest upload
can be missing. This extension doesn't use it.

1. **Your channel list.** It reads `youtube.com/feed/channels` (the "All subscriptions"
   page) while you're signed in, and pages through it the same way YouTube's page does.
   Cached for 12 hours, or until you press **Refresh**.
2. **Each channel's uploads.** Every channel has auto-generated playlists:
   `UULF…` (videos only), `UUSH…` (Shorts only), `UULV…` (livestreams only), made by
   swapping the `UC` at the start of the channel ID. The extension reads their public feeds
   (`/feeds/videos.xml?playlist_id=…`), which list the latest 15 uploads with exact publish
   times. Shorts are left out simply by not fetching the `UUSH` playlist.
3. **One list.** Everything is merged, de-duplicated and sorted by publish time, newest first.
4. **The page.** On `/feed/subscriptions` YouTube's own sections are hidden and the sorted
   grid is shown in their place. A button switches back to YouTube's version if you ever need it.

### Keeping it fast

- **Background refresh.** A background worker wakes every 5 minutes and re-checks the
  channels that are due, so the page never has to wait for a full check.
- **Per-channel schedule.** How often a channel is checked depends on when it last posted:
  posted in the last day, every 15 minutes (the popup setting); in the last week, every hour;
  longer ago, every 6 hours.
- **Active channels first.** Each check starts with the channels that posted most recently.
- **12 requests at a time**, dropping to 4 if YouTube answers "too many requests".
- **No full redraws.** Cards are reused when new uploads arrive, so the grid doesn't flash.

Nothing leaves your browser: all requests go to `www.youtube.com`, and the cache lives in
`chrome.storage.local`.

## Settings (toolbar popup)

| Setting | Default |
| --- | --- |
| Replace the subscriptions page | on |
| Include Shorts | off |
| Include livestreams | off |
| Show uploads from the last N days (0 = all) | 30 |
| Re-check active channels every N minutes | 15 |

**Refresh now** re-checks every channel. **Clear cache** forgets the channel list and all
feeds; open the subscriptions page to rebuild them.

## Limitations

- Each feed holds a channel's last 15 uploads, so a channel that posts more than 15 videos
  within your time range only shows its newest 15.
- No watched-progress bars: the feeds don't say what you've watched. A **NEW** badge marks
  uploads published since your previous visit.
- A brand-new upload can take a few minutes to appear in YouTube's feeds.
- Upcoming premieres may appear (with no view count), since the feeds list them like uploads.
- Clicking a video does a normal page load rather than YouTube's in-page navigation.
- If YouTube changes how the "All subscriptions" page is built, reading the channel list may
  break; the cached list is kept and used in that case.

## Files

```
manifest.json       Manifest V3
background.js       background refresh on a 5-minute timer; the only writer of the feed cache
src/feed.js         channel list, feed fetching, scheduling, cache, sorting
src/content.js      hides YouTube's sections, draws the grid, infinite scroll
src/styles.css      grid styling using YouTube's own colour variables (dark and light)
popup/              settings popup
icons/              toolbar icons
```
