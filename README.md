<p align="center">
  <img src="icons/icon128.png" width="128" height="128" alt="Subscription Cleaner icon">
</p>

# Subscriptions, Sorted

A browser extension that turns YouTube's subscriptions page back into what it should be:
**every upload from the channels you follow, newest first.**
No "Latest" row, no "Most relevant" row, no Shorts shelf.

> **Testing version.** This isn't in the Chrome Web Store yet, so it's installed by hand.
> It takes about two minutes. Works in Chrome, Edge, Brave, Opera and Vivaldi.

## Install

### 1. Download

**[⬇ Download subscriptions-sorted.zip](https://github.com/Kanrog/yt-chrono-subs/releases/latest/download/subscriptions-sorted.zip)**

### 2. Unzip it somewhere it can stay

- **Windows:** right-click the zip → **Extract All…** → **Extract**.
- **Mac:** double-click the zip.

You get a folder called `subscriptions-sorted`. Move it somewhere permanent, for example
your **Documents** folder. **Don't delete it later:** the browser runs the extension from
this folder.

### 3. Add it to your browser

1. Open a new tab and go to the extensions page:

   | Browser | Type this in the address bar |
   | --- | --- |
   | Chrome | `chrome://extensions` |
   | Edge | `edge://extensions` |
   | Brave | `brave://extensions` |
   | Opera | `opera://extensions` |
   | Vivaldi | `vivaldi://extensions` |

2. Turn on **Developer mode**. In Chrome and Brave it's a switch in the top-right corner;
   in Edge it's in the left-hand menu.
3. Click **Load unpacked**.
4. Pick the `subscriptions-sorted` folder (the one with `manifest.json` directly inside it)
   and click **Select Folder**.

"Subscriptions, Sorted" now appears in your list of extensions.

### 4. Pin it (optional)

Click the puzzle-piece icon next to the address bar and the pin next to
**Subscriptions, Sorted**. Its red icon then sits in your toolbar, where you open its settings.

### 5. Try it

Make sure you're signed in to YouTube, then open
**[youtube.com/feed/subscriptions](https://www.youtube.com/feed/subscriptions)**.

The first time, it reads your list of channels and checks each one, so with lots of
subscriptions it can take a minute. The most active channels are checked first, so the top
of the list fills in quickly. After that the list is kept fresh in the background and shows
up instantly.

## Updating

Because it isn't from the Web Store, the browser won't update it for you. When there's a new
version you'll see **"Update … available"** at the top of the subscriptions page and in the
extension's popup.

1. [Download the new zip](https://github.com/Kanrog/yt-chrono-subs/releases/latest/download/subscriptions-sorted.zip).
2. Extract it **into the same `subscriptions-sorted` folder**, replacing the old files.
   On Windows: right-click the zip → **Extract All…** → **Browse…**, pick your existing
   `subscriptions-sorted` folder, click **Extract** and choose to replace the files.
   (Or delete the old files inside the folder and copy the new ones in.)
3. Go to the extensions page and click the **reload** icon (circular arrow) on the
   Subscriptions, Sorted card.
4. Refresh any open YouTube tabs.

Your settings and cached list are kept, as long as it's the same folder.

## Found a problem?

[**Report it here**](https://github.com/Kanrog/yt-chrono-subs/issues/new/choose) (needs a free
GitHub account), or just tell me directly. The most useful things to include are the text
next to "Subscriptions" at the top of the page (for example an `Error: …` message) and a
screenshot.

If the page ever looks broken, click **Show YouTube's version** at the top to get the normal
page back, or turn the extension off in its popup.

## Settings

Click the extension's icon in the toolbar.

| Setting | Default |
| --- | --- |
| Replace the subscriptions page | on |
| Include Shorts | off |
| Include livestreams | off |
| Show uploads from the last N days (0 = all) | 30 |
| Re-check active channels every N minutes | 15 |

**Refresh now** re-checks every channel. **Clear cache** forgets the channel list and all
feeds; open the subscriptions page to rebuild them.

## Privacy

- Everything stays in your browser. The extension has no server and collects nothing.
- It only talks to `www.youtube.com` (your channel list and each channel's public upload
  feed) and, twice a day, to `api.github.com` to see whether a newer version is out.
- Your channel list and the cached uploads are stored in the browser's extension storage.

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
   grid is shown in their place.

### Keeping it fast

- **Background refresh.** A background worker wakes every 5 minutes and re-checks the
  channels that are due, so the page never has to wait for a full check.
- **Per-channel schedule.** How often a channel is checked depends on when it last posted:
  posted in the last day, every 15 minutes (the popup setting); in the last week, every hour;
  longer ago, every 6 hours.
- **Active channels first.** Each check starts with the channels that posted most recently.
- **12 requests at a time**, dropping to 4 if YouTube answers "too many requests".
- **No full redraws.** Cards are reused when new uploads arrive, so the grid doesn't flash.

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

## For the developer

### Making a release

1. Bump `version` in `manifest.json` (e.g. `1.2.0` → `1.3.0`) and commit.
2. Tag and push:

   ```
   git tag v1.3.0
   git push origin main v1.3.0
   ```

GitHub Actions ([release.yml](.github/workflows/release.yml)) checks that the tag matches
`manifest.json`, builds `subscriptions-sorted.zip` and publishes the release. The download
link above always points to the newest release, and installed copies show an update notice
within 12 hours.

### Files

```
manifest.json       Manifest V3
background.js       background refresh on a 5-minute timer; update check; the only writer of the feed cache
src/feed.js         channel list, feed fetching, scheduling, cache, sorting
src/content.js      hides YouTube's sections, draws the grid, infinite scroll
src/styles.css      grid styling using YouTube's own colour variables (dark and light)
popup/              settings popup
icons/              toolbar icons
.github/            release workflow, release notes, bug-report template
```
