# Grabbit

A small open source browser extension that downloads the photos and videos in posts on **Instagram**, **X (Twitter)**, **Threads** and **Reddit** in the highest resolution available, and thumbnails from **YouTube**.
It replaces the separate Instagram Post Downloader and X Media Downloader with one extension that works the same way everywhere.
The code is fully open, so you can review it or change it. It is not made or maintained by any of these sites.

## Features

- **A download button on every photo and video** – point at one and a small pill shows up in its corner with the resolution you'll get (`4096×2731`, `1080p`, `GIF`). Next to it, **All 5** saves the whole post.
- **Always the largest version** – original uploads where the site keeps them, the highest-resolution MP4 for videos
- **Reddit videos with sound** – Reddit keeps the sound in a separate file; Grabbit joins the two into one MP4 on your computer, without re-encoding
- **A download button for whole posts** – under each post on X, next to Share; floating over the page on an open Instagram, Threads or Reddit post
- **Your choice of folders** – smart folders (only for posts with several files), a folder per post, one shared folder, or no folder at all, with a subfolder per site
- **Your own file names** – built from the account, display name, date, text, post id and site
- **Photos only, videos only, or both**
- **Save the post text** as a `text.txt` next to the files
- **Remembers what you downloaded** – buttons show “Download again” on posts you already saved
- **Four ways to start a download** – the buttons on the page, right-click → **Download with Grabbit**, the toolbar icon, or a keyboard shortcut (`Alt+Shift+D`, `⌥⇧D` on Mac)
- **Turn sites on or off** one by one
- **No accounts, no tracking, no servers of its own** – see [Privacy](#privacy)

### What each site supports

| Site | Photos | Videos | Notes |
|---|---|---|---|
| Instagram | ✓ up to the original size | ✓ | Posts, reels, carousels. Stories at the size the page shows. You need to be logged in. |
| X | ✓ original (`name=orig`) | ✓ and GIFs | Quoted posts and reposts take the media from the post it belongs to. |
| Threads | ✓ | ✓ | Posts, carousels, quoted posts. |
| Reddit | ✓ original from `i.redd.it` | ✓ with sound, GIFs | Galleries, crossposts, old.reddit.com. |
| YouTube | thumbnails | – | Largest thumbnail (1280×720, Shorts 1080×1920). The popup copies a `yt-dlp` command for the video itself. |

**Why no YouTube videos?** YouTube's player only receives the video as a stream, piece by piece, and the page holds no file that could be saved. Getting one would mean pretending to be a different YouTube app, which this extension doesn't do. [yt-dlp](https://github.com/yt-dlp/yt-dlp) is the usual tool for that; on a video page, click the Grabbit icon and **Copy yt-dlp command**, then paste it into a terminal.

## Install

The extension is not on the Chrome Web Store, so you load it yourself. It takes a minute.

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and select the `grabbit` folder.
3. If the old Instagram Post Downloader or X Media Downloader is still installed, remove it, so you don't get two sets of buttons.
4. Refresh any open Instagram, X, Threads, Reddit or YouTube tabs.

It is built for Chrome. Other Chromium browsers (Edge, Brave…) should work as well, but they have not been tested.

### Firefox (140 or newer)

1. Run `./build-firefox.sh`. It writes the Firefox version to `dist/firefox` and a zip next to it.
2. Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…** and pick `dist/firefox/manifest.json`.

Temporary add-ons are removed when Firefox closes. To keep it installed, upload the zip from `dist/` at [addons.mozilla.org](https://addons.mozilla.org/developers/) to have it signed; choose **On your own** if you don't want a public listing.

After installing, updating or reloading the extension, refresh any open tabs of the supported sites. Tabs that were already open keep talking to the old version.

## How to use

- **One photo or video:** point at it and click the pill in its top-right corner.
- **Whole post:** click **All 5** next to that pill, the **⬇** button under a post on X, or **Download all** at the top of an open post.
- **Right-click** a photo or video and choose **Download with Grabbit** to save just that one. Right-click anywhere else on a post to save all of its media.
- **Keyboard:** press `Alt+Shift+D` to download the post under the mouse pointer, or the open post.
- **Toolbar icon:** on an open post, click the Grabbit icon and press **Download**.

A message at the bottom of the page tells you what was saved. Files go to your normal Downloads folder. Existing files are never overwritten, a number is added instead.

## Settings

Click the toolbar icon for the quick options, or **All settings** for everything. Changes are saved as you make them, and the settings page shows where your files will end up as you change them.

| Setting | Default | What it does |
|---|---|---|
| **Sites** | All on | Turn Grabbit off on sites where you don't want it |
| **Files** → Folders | Smart | A folder only for posts with several files (Smart), a folder for every post, all files side by side, or straight into Downloads |
| Main folder | `Grabbit` | Folder inside Downloads. Can be nested, e.g. `Media/Grabbit` |
| A folder for each site | On | `Grabbit/Instagram`, `Grabbit/X`, `Grabbit/Reddit`… |
| File name | `{user} - {date} - {text}` | Names the post's folder (or each file). Tags: `{user}` `{name}` `{date}` `{text}` `{id}` `{site}`. Add `/` to make subfolders |
| Text in file names | `40` characters | How much of the first line goes into `{text}`. Links are left out |
| **Downloads** → Save from a post | Photos and videos | Photos only, videos only (GIFs count as videos), or both |
| Save the post text | Off | Also saves `text.txt` with the text, author, date and a link to the post |
| Remember downloaded posts | On | Buttons show “Download again” on posts you already saved |
| **On the page** → Button on photos and videos | On | The pill that shows up when you point at a photo or video |
| Button for whole posts | On | The button under posts on X and the floating button on open posts |
| Position of the floating button | Top | Top or bottom of the page |

`{user}` is the account (the channel on YouTube), `{name}` the display name (the subreddit on Reddit), `{text}` the start of the caption, post text, Reddit title or YouTube title.

The keyboard shortcut can be changed at `chrome://extensions/shortcuts`, or in Firefox under `about:addons` → ⚙ → **Manage Extension Shortcuts**.

### Where the files end up

With the default name, for an Instagram post by `natgeo` with the caption "Sunrise over the Dolomites":

| Save files | Post with 3 photos | Post with 1 video |
|---|---|---|
| Smart folders | `Grabbit/Instagram/natgeo - 2026-11-27 - Sunrise over the Dolomites/01.jpg` | `Grabbit/Instagram/natgeo - 2026-11-27 - Sunrise over the Dolomites.mp4` |
| Each post in its own folder | `Grabbit/Instagram/natgeo - 2026-11-27 - Sunrise over the Dolomites/01.jpg` | `Grabbit/Instagram/natgeo - 2026-11-27 - Sunrise over the Dolomites/01.mp4` |
| All posts in one folder | `Grabbit/Instagram/natgeo - 2026-11-27 - Sunrise over the Dolomites - 01.jpg` | `Grabbit/Instagram/natgeo - 2026-11-27 - Sunrise over the Dolomites.mp4` |
| No folder | `natgeo - 2026-11-27 - Sunrise over the Dolomites - 01.jpg` | `natgeo - 2026-11-27 - Sunrise over the Dolomites.mp4` |

Files are numbered by their place in the post. If you download photos only from a post that mixes photos and videos, the numbers keep their place (`01`, `03`…).

## Privacy

- The extension only runs on `instagram.com`, `x.com`/`twitter.com`, `threads.com`, `reddit.com` and `youtube.com`.
- **Instagram:** it reads the post through the same requests instagram.com makes, with your logged-in session.
- **X:** it reads the posts X loads into the page. When a post's data isn't there, it asks X's public embed service (`cdn.syndication.twimg.com`) for that one post, with no cookies.
- **Threads:** it reads the posts Threads loads into the page.
- **Reddit:** it reads the post's public JSON from reddit.com. For videos it fetches the video and its sound from `v.redd.it` and joins them on your computer.
- **YouTube:** it checks which thumbnail sizes exist on `i.ytimg.com`.
- Files are downloaded straight from the sites' own media servers.
- It sends nothing anywhere else. There is no analytics, no tracking and no server of its own.
- Settings are kept with the browser's extension storage, so Chrome sync or Firefox Sync may carry them to your other devices. The list of downloaded posts stays on this computer only, and you can clear it in the settings.

Permissions it asks for: `downloads` (to save files), `contextMenus` (the right-click item), `storage` (your settings), `offscreen` (to join a Reddit video with its sound in Chrome), and access to `cdn.syndication.twimg.com`, `v.redd.it` and `i.ytimg.com` (see above).

## Limitations

- None of these sites has a public download API, so this relies on how the websites work today. Any of them can change that at any time and break a part of the extension.
- You can only download what your account can see.
- Live streams and videos a site only offers as a stream can't be saved. That includes every YouTube video.
- Direct messages are not supported.

Please respect the people who made the content. Downloading is meant for your own use and for posts you have permission to save.

## Development

There is no build step, no dependencies and no framework. It is plain JavaScript (Manifest V3), so you can edit a file, click the reload icon on `chrome://extensions` and refresh the site.

| File | Purpose |
|---|---|
| `manifest.json` | Extension definition, permissions, keyboard shortcut |
| `core/shared.js` | Default settings and the code that builds folder and file names |
| `core/page.js`, `core/page.css` | Everything on the page that all sites share: the pill on photos and videos, the floating button, messages, saving posts, the right-click menu, shortcut and popup requests |
| `core/mux.js` | Joins a video-only and an audio-only MP4 into one file without re-encoding |
| `core/merge.js` | Fetches a Reddit video and its sound and joins them |
| `sites/<site>/content.js` | One per site: finds posts and media on the page and reads their data |
| `sites/x/hook.js`, `sites/threads/hook.js` | Run inside the page from the start and pick the media out of the data the site loads |
| `background.js` | Downloads, the X embed lookup, YouTube thumbnail sizes, the right-click menu, the shortcut and the toolbar badge |
| `offscreen.*` | Chrome only: the hidden page that joins Reddit videos, since the background can't hand big files to downloads |
| `ui/theme.css` | The look the popup and the settings page share, in the style of Chrome's own settings |
| `ui/popup.*` | The menu that opens from the toolbar icon |
| `ui/options.*` | The settings page |
| `build-firefox.sh` | Builds the Firefox version into `dist/` (same code, Firefox manifest) |

To add a site, write a `sites/<site>/content.js` that calls `GBPage.register()` (the adapter interface is described at the top of `core/page.js`), add it to `GB.SITES` in `core/shared.js`, to the content scripts in `manifest.json`, and its media servers to `ALLOWED_URL` in `background.js`.

The extension is English only.

## License

[MIT](LICENSE). You can use, copy, change and share it freely, as long as the license notice stays with it.

Instagram and Threads are trademarks of Meta Platforms, X and Twitter of X Corp., Reddit of Reddit Inc., and YouTube of Google LLC. This project is independent and is not affiliated with, endorsed by or sponsored by any of them.
