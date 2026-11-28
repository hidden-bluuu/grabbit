// Does what content scripts can't: downloads, the X embed lookup, finding the
// largest YouTube thumbnail, joining Reddit videos with their sound, the
// right-click menu, the keyboard shortcut and the toolbar badge.
const MENU_ID = 'gb-download';
const PAGES = [
  'https://www.instagram.com/*',
  'https://x.com/*',
  'https://twitter.com/*',
  'https://mobile.x.com/*',
  'https://mobile.twitter.com/*',
  'https://www.threads.com/*',
  'https://www.threads.net/*',
  'https://*.reddit.com/*',
  'https://www.youtube.com/*',
  'https://m.youtube.com/*',
];
// Files are only ever downloaded from the sites' own media servers.
const ALLOWED_URL = [
  /^https:\/\/(?:pbs|video)\.twimg\.com\//,
  /^https:\/\/[\w.-]+\.(?:cdninstagram\.com|fbcdn\.net)\//,
  /^https:\/\/(?:i|preview|external-preview|v)\.redd\.it\//,
  /^https:\/\/i\.imgur\.com\//,
  /^https:\/\/i\d?\.ytimg\.com\//,
];
const BADGE_COLORS = { '✓': '#00a870', '!': '#e02430' };

// Menus survive service-worker restarts but not reinstalls/updates.
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: 'Download with Grabbit',
      // 'all' because the sites cover photos and videos with overlays, so the
      // browser rarely reports the image or video itself as the target.
      contexts: ['all'],
      documentUrlPatterns: PAGES,
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID || tab?.id == null) return;
  chrome.tabs.sendMessage(tab.id, { type: 'context-download' }).catch(() => {});
});

// Keyboard shortcut (rebindable at chrome://extensions/shortcuts).
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'download-post') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id == null) return;
  chrome.tabs.sendMessage(tab.id, { type: 'shortcut' }).catch(() => {});
});

function allowed(url) {
  return ALLOWED_URL.some((re) => re.test(url));
}

// --------------------------------------------------------------- downloads

// Firefox refuses to download data: URLs (the text file) but takes blob: URLs.
// Chrome's service worker has no URL.createObjectURL and downloads the data:
// URL as it is.
async function downloadableUrl(url) {
  if (!url.startsWith('data:') || typeof URL.createObjectURL !== 'function') return url;
  return URL.createObjectURL(await (await fetch(url)).blob());
}

function save(url, filename) {
  return chrome.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: false });
}

// ------------------------------------------------- joining video and sound

// Firefox runs this file as a page that also loaded mux.js and merge.js, so it
// joins the files itself. Chrome hands the job to an offscreen document.
const canMergeHere = typeof GBMerge !== 'undefined' && typeof URL.createObjectURL === 'function';
let creatingOffscreen = null;

async function ensureOffscreen() {
  const existing = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (existing.length) return;
  creatingOffscreen ??= chrome.offscreen
    .createDocument({
      url: 'offscreen.html',
      reasons: ['BLOBS'],
      justification: 'Joins a video with its separate sound track into one file before saving it.',
    })
    .finally(() => {
      creatingOffscreen = null;
    });
  await creatingOffscreen;
}

async function mergeToUrl(job) {
  if (canMergeHere) {
    const result = await GBMerge.run(job);
    return result.blob ? { url: URL.createObjectURL(result.blob) } : { url: result.url, silent: true };
  }
  await ensureOffscreen();
  const result = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'merge', job });
  if (!result?.ok) throw new Error(result?.error ?? 'Could not join the video and its sound');
  return result;
}

// blob: URLs still waiting for their download to finish, by download id. Kept
// in session storage because the service worker may stop in between.
async function trackBlob(downloadId, url) {
  const { blobs = {} } = await chrome.storage.session.get('blobs');
  blobs[downloadId] = url;
  await chrome.storage.session.set({ blobs });
}

chrome.downloads.onChanged.addListener(async (delta) => {
  const state = delta.state?.current;
  if (state !== 'complete' && state !== 'interrupted') return;
  const { blobs = {} } = await chrome.storage.session.get('blobs');
  const url = blobs[delta.id];
  if (!url) return;
  delete blobs[delta.id];
  await chrome.storage.session.set({ blobs });
  if (canMergeHere) {
    URL.revokeObjectURL(url);
    return;
  }
  await chrome.runtime.sendMessage({ target: 'offscreen', type: 'revoke', url }).catch(() => {});
  if (!Object.keys(blobs).length) await chrome.offscreen.closeDocument().catch(() => {});
});

async function downloadMerged(job, filename) {
  for (const url of [job?.video, job?.dash].filter(Boolean)) {
    if (!/^https:\/\/v\.redd\.it\//.test(url)) throw new Error('Refused to download from an unknown address');
  }
  const result = await mergeToUrl(job);
  const id = await save(result.url, filename);
  if (result.url.startsWith('blob:')) await trackBlob(id, result.url);
  return { id, silent: Boolean(result.silent) };
}

// ---------------------------------------------------------------- lookups

// The same public API X's embedded posts use. It needs no login, so it only
// knows public posts. The token is derived from the id, as the embed code does.
async function lookupX(id) {
  if (!/^\d+$/.test(String(id))) throw new Error('Bad post id');
  const token = ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
  const res = await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=en&token=${token}`, {
    credentials: 'omit',
  });
  if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
  return { ok: true, data: await res.json() };
}

// YouTube keeps a thumbnail in a few fixed sizes; the largest one isn't made
// for every video, so the first that exists wins. Shorts also have portrait
// ones (oar1.jpg, oar2.jpg…) at 1080×1920.
const THUMBNAILS = [
  ['maxresdefault', 1280, 720],
  ['sddefault', 640, 480],
  ['hqdefault', 480, 360],
  ['mqdefault', 320, 180],
];
const PORTRAIT = ['oar2', 'oar1', 'oar3'].map((name) => [name, 1080, 1920]);

async function youtubeThumbnail(id, file, shorts) {
  if (!/^[\w-]{11}$/.test(String(id))) throw new Error('Bad video id');
  const portrait = /^oar\d+$/.test(file ?? '') ? [[file, 1080, 1920]] : shorts ? PORTRAIT : [];
  for (const [name, width, height] of [...portrait, ...THUMBNAILS]) {
    const url = `https://i.ytimg.com/vi/${id}/${name}.jpg`;
    const res = await fetch(url, { method: 'HEAD', credentials: 'omit' }).catch(() => null);
    if (res?.ok) return { ok: true, url, width, height };
  }
  return { ok: false, error: "This video has no thumbnail to download" };
}

// --------------------------------------------------------------- messages

function reply(promise, sendResponse) {
  promise.then(sendResponse, (err) => sendResponse({ ok: false, error: String(err?.message ?? err) }));
  return true; // keep the channel open for the async response
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.target === 'offscreen') return; // meant for the offscreen document

  // Content scripts report progress here so it shows even when the on-page buttons are hidden.
  if (msg?.type === 'badge' && sender.tab?.id != null) {
    const tabId = sender.tab.id;
    chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE_COLORS[msg.text] ?? '#e4572e' });
    chrome.action.setBadgeText({ tabId, text: msg.text });
    return;
  }

  if (msg?.type === 'x-lookup') return reply(lookupX(msg.id), sendResponse);
  if (msg?.type === 'yt-thumbnail') return reply(youtubeThumbnail(msg.id, msg.file, msg.shorts), sendResponse);

  if (msg?.type === 'download-merged') {
    return reply(
      downloadMerged(msg.job, msg.filename).then((result) => ({ ok: true, ...result })),
      sendResponse,
    );
  }

  if (msg?.type === 'download') {
    const url = String(msg.url ?? '');
    if (!allowed(url) && !url.startsWith('data:text/plain')) {
      sendResponse({ ok: false, error: 'Refused to download from an unknown address' });
      return;
    }
    return reply(
      downloadableUrl(url)
        .then((href) => save(href, msg.filename))
        .then((id) => ({ ok: true, id })),
      sendResponse,
    );
  }
});
