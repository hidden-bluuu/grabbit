// The on-page pieces every site shares: the toast, the toolbar badge, the pill
// on photos and videos, the floating button on open posts, saving posts, and
// the messages from the popup, the right-click menu and the keyboard shortcut.
//
// Each site script calls GBPage.register() with an adapter that knows its own
// pages. Everything is optional except `site`:
//   site                 'instagram' | 'x' | 'threads' | 'reddit' | 'youtube'
//   pointMode            find media from the pointer position instead of the
//                        hovered element (for sites that cover media with overlays)
//   mediaAt(event)       -> { box, el, key, ... } for the photo/video under the pointer
//   describeMedia(t)     -> { text, title, count } for the pill
//   downloadMedia(t)     -> Promise<message>, saves that one file
//   downloadPostOf(t)    -> Promise<message>, saves the whole post t belongs to
//   postAt(element)      -> id of the post containing element
//   openPost()           -> id of the post the page is showing
//   pagePost()           -> id for the floating "Download all" button
//   nearestPost()        -> id of the post nearest the middle of the screen
//   downloadPost(id, el) -> Promise<message>, saves the whole post
//   status()             -> extra fields for the popup
//   repaint(), start()
const GBPage = (() => {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const FLASH_MS = 2500;
  const OWN_IDS = new Set(['gb-pill', 'gb-toast', 'gb-page']);

  // 24×24 line icons, drawn with the text colour.
  const ICONS = {
    idle: [['path', { d: 'M12 3.75v11.5M7 10.5l5 5 5-5M4.75 20.25h14.5' }]],
    saved: [['path', { d: 'M7.25 10.25l3.25 3.25 6.25-6.75M4.75 20.25h14.5' }]],
    done: [['path', { d: 'M5.5 12.5l4.25 4.25L18.5 7.5' }]],
    busy: [
      ['circle', { cx: '12', cy: '12', r: '8.25', opacity: '.25' }],
      ['path', { d: 'M12 3.75a8.25 8.25 0 0 1 8.25 8.25' }],
    ],
    error: [
      ['circle', { cx: '12', cy: '12', r: '8.25' }],
      ['path', { d: 'M12 7.75v5M12 16.25v.01' }],
    ],
  };

  let adapter = null;
  let settings = { ...GB.DEFAULTS };
  let history = {};
  const states = new Map(); // 'post:<id>' | 'media:<key>' -> 'busy' | 'done' | 'error'

  // ---------------------------------------------------------------- settings

  // Storage calls fail once the extension has been reloaded under an open tab.
  GB.load().then(applySettings).catch(() => {});
  GB.getHistory().then(applyHistory).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync') GB.load().then(applySettings).catch(() => {});
    if (area === 'local' && changes.history) applyHistory(changes.history.newValue ?? {});
  });

  function applySettings(next) {
    settings = next;
    if (!enabled() || !settings.showMediaButtons) hidePill();
    refresh();
  }

  function applyHistory(next) {
    history = next;
    refresh();
  }

  function enabled() {
    return Boolean(adapter) && settings[GB.siteSetting(adapter.site)] !== false;
  }

  async function loadSettings() {
    try {
      settings = await GB.load();
    } catch {
      throw new Error('Refresh the page and try again');
    }
    return settings;
  }

  function downloadedAt(id) {
    if (!adapter || !id || !settings.rememberHistory) return null;
    return history[GB.historyKey(adapter.site, id)] || null;
  }

  // ------------------------------------------------------------------- icons

  function drawIcon(svg, state) {
    if (!svg || !ICONS[state]) return;
    svg.replaceChildren(
      ...ICONS[state].map(([tag, attrs]) => {
        const el = document.createElementNS(SVG_NS, tag);
        const all = {
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '2',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
          ...attrs,
        };
        for (const [name, value] of Object.entries(all)) el.setAttribute(name, value);
        return el;
      }),
    );
  }

  function newIcon(className) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    if (className) svg.setAttribute('class', className);
    return svg;
  }

  // ------------------------------------------------------------------- toast

  let toastEl = null;
  let toastTimer = null;

  // kind: 'busy' (stays up) | 'done' | 'error'
  function toast(text, kind) {
    if (!document.body) return;
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'gb-toast';
      toastEl.setAttribute('role', 'status');
      toastEl.append(newIcon(), document.createElement('span'));
      document.body.append(toastEl);
    }
    if (toastEl.dataset.kind !== kind) {
      toastEl.dataset.kind = kind;
      drawIcon(toastEl.firstChild, kind);
    }
    toastEl.lastChild.textContent = text;
    requestAnimationFrame(() => toastEl.classList.add('gb-visible'));
    clearTimeout(toastTimer);
    if (kind !== 'busy') {
      toastTimer = setTimeout(() => toastEl.classList.remove('gb-visible'), kind === 'error' ? 5000 : 3000);
    }
  }

  // With the on-page buttons hidden, the toolbar icon's badge still shows progress.
  function badge(text) {
    try {
      chrome.runtime.sendMessage({ type: 'badge', text })?.catch(() => {});
    } catch {
      // Extension reloaded under this tab; there is nobody to tell.
    }
  }

  // --------------------------------------------------------------- messaging

  async function send(message) {
    try {
      return await chrome.runtime.sendMessage(message);
    } catch {
      // Happens when the extension was reloaded while this tab stayed open.
      throw new Error('Refresh the page and try again');
    }
  }

  // Content scripts can't call chrome.downloads, so the background does it.
  async function download(url, filename) {
    const response = await send({ type: 'download', url, filename });
    if (!response?.ok) throw new Error(response?.error ?? 'Download failed');
  }

  // A video whose sound comes as a separate file (Reddit): the background
  // joins both into one file before saving it.
  async function downloadMerged(job, filename) {
    const response = await send({ type: 'download-merged', job, filename });
    if (!response?.ok) throw new Error(response?.error ?? 'Download failed');
    return response;
  }

  // ------------------------------------------------------------------- words

  function describe(items) {
    const words = { photo: ['photo', 'photos'], video: ['video', 'videos'], gif: ['GIF', 'GIFs'] };
    const counts = { photo: 0, video: 0, gif: 0 };
    for (const item of items) counts[item.type] = (counts[item.type] ?? 0) + 1;
    const parts = Object.entries(counts)
      .filter(([type, n]) => n && words[type])
      .map(([type, n]) => `${n} ${words[type][n === 1 ? 0 : 1]}`);
    if (parts.length < 2) return parts[0] ?? 'media';
    return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  }

  // What the pill shows: '4096×2731' for photos, '1080p' for videos.
  function quality(item, video = false) {
    if (!item) return video ? 'Video' : 'Photo';
    if (item.type === 'gif') return 'GIF';
    if (!item.width || !item.height) return item.type === 'photo' ? 'Original' : 'Video';
    return item.type === 'photo' ? `${item.width}×${item.height}` : `${Math.min(item.width, item.height)}p`;
  }

  // ------------------------------------------------------------------ saving

  // The text goes into a small file next to the media, with where it came from.
  function textUrl(post) {
    const lines = [String(post.text ?? '').trim(), '', '---'];
    if (post.byline) lines.push(post.byline);
    else if (post.user) {
      lines.push(`Author: ${post.name && post.name !== post.user ? `${post.name} ` : ''}(@${post.user})`);
    }
    if (post.createdAt) {
      const time = new Date(post.createdAt).toTimeString().slice(0, 5);
      lines.push(`Posted: ${GB.formatDate(post.createdAt)} ${time}`);
    }
    if (post.url) lines.push(post.url);
    return `data:text/plain;charset=utf-8,${encodeURIComponent(lines.join('\n'))}`;
  }

  function fileLabel(post, index) {
    return post.media.length > 1 ? String(index + 1).padStart(2, '0') : '';
  }

  // Returns a note for the message when something was saved in a lesser way.
  async function saveItem(s, post, index, fileCount) {
    const item = post.media[index];
    if (!item?.url) throw new Error("This video is only offered as a stream and can't be saved");
    const ext = item.ext || (item.type === 'photo' ? 'jpg' : 'mp4');
    const path = GB.postPath(s, post, fileLabel(post, index), ext, fileCount);
    if (!item.merge) {
      await download(item.url, path);
      return null;
    }
    try {
      const result = await downloadMerged(item.merge, path);
      return result.silent ? 'no sound' : null;
    } catch (err) {
      console.warn('[Grabbit] Could not add the sound, saving the video alone.', err);
      await download(item.url, path);
      return 'without sound';
    }
  }

  // Saves every file of a post (or the photos/videos only, as set), numbered
  // by their place in the post, plus the text file when asked. Returns the
  // message for the toast.
  async function savePost(post) {
    const s = await loadSettings();
    if (!post?.media?.length) throw new Error('This post has no photos or videos');
    const picked = post.media
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => s.mediaTypes === 'all' || (s.mediaTypes === 'photos') === (item.type === 'photo'));
    if (!picked.length) throw new Error(`This post has no ${s.mediaTypes}`);
    const withText = s.saveText && Boolean(String(post.text ?? '').trim());
    const fileCount = picked.length + (withText ? 1 : 0);
    const notes = new Set();

    for (const [n, { index }] of picked.entries()) {
      toast(picked.length > 1 ? `Downloading ${n + 1} of ${picked.length}…` : 'Downloading…', 'busy');
      const note = await saveItem(s, post, index, fileCount);
      if (note) notes.add(note);
    }
    if (withText) await download(textUrl(post), GB.postPath(s, post, 'text', 'txt', fileCount));
    if (s.rememberHistory) await GB.markDownloaded(post.site, post.id).catch(() => {});
    const what = describe(picked.map((p) => p.item));
    return `Downloaded ${what}${notes.size ? ` (${[...notes].join(', ')})` : ''}`;
  }

  // Saves one file of a post, named like the rest of the post.
  async function saveMedia(post, index) {
    const s = await loadSettings();
    toast('Downloading…', 'busy');
    const note = await saveItem(s, post, index, 1);
    const item = post.media[index];
    const size = quality(item);
    const what = describe([item]).replace(/^1 /, '');
    return `Downloaded ${what}${/\d/.test(size) ? ` · ${size}` : ''}${note ? ` (${note})` : ''}`;
  }

  // Reads posts on demand, once each, and keeps them. Hovering doesn't retry a
  // post that just failed to load; clicking does.
  function loader(fetchPost, retryMs = 30000) {
    const requests = new Map();
    const loaded = new Map();
    const failed = new Map();

    function ensure(id) {
      if (!requests.has(id)) {
        const request = fetchPost(id).then(
          (post) => {
            loaded.set(id, post);
            failed.delete(id);
            refresh();
            return post;
          },
          (err) => {
            requests.delete(id);
            failed.set(id, Date.now());
            throw err;
          },
        );
        requests.set(id, request);
      }
      return requests.get(id);
    }

    function prefetch(id) {
      if (!id || requests.has(id) || Date.now() - (failed.get(id) ?? 0) < retryMs) return;
      ensure(id).catch(() => {});
    }

    // The loaded post, or null while it is still on its way (and starts it).
    function peek(id) {
      if (!id) return null;
      const post = loaded.get(id);
      if (!post) prefetch(id);
      return post ?? null;
    }

    return { ensure, prefetch, peek };
  }

  // ------------------------------------------------------- tasks and states

  function stateOf(key) {
    return states.get(key) ?? null;
  }

  function setState(key, state) {
    states.set(key, state);
    if (state !== 'busy') {
      setTimeout(() => {
        if (states.get(key) !== state) return;
        states.delete(key);
        refresh();
      }, FLASH_MS);
    }
    refresh();
  }

  // Runs one download with the spinner, toast and badge around it.
  async function run(key, task) {
    if (states.get(key) === 'busy') return;
    setState(key, 'busy');
    toast('Finding media…', 'busy');
    badge('…');
    try {
      const message = await task();
      setState(key, 'done');
      toast(message || 'Downloaded', 'done');
      badge('✓');
    } catch (err) {
      console.warn('[Grabbit]', err);
      setState(key, 'error');
      toast(err?.message || 'Download failed', 'error');
      badge('!');
    }
    setTimeout(() => badge(''), 4000);
  }

  function postTask(id, element = null) {
    if (!id) {
      toast('Open a post, or point at a photo or video first', 'error');
      return;
    }
    run(`post:${id}`, () => adapter.downloadPost(id, element));
  }

  function mediaTask(target) {
    run(`media:${target.key}`, () => adapter.downloadMedia(target));
  }

  function refresh() {
    if (!adapter) return;
    try {
      adapter.repaint?.();
    } catch (err) {
      console.warn('[Grabbit]', err);
    }
    paintPill();
    renderPageButton();
  }

  // ------------------------------------------------------- pill on media

  let pill = null;
  let hovered = null; // what adapter.mediaAt() found under the pointer
  let hideTimer = null;
  let pointerTarget = null;

  // Elements under a point, without our own buttons.
  function elementsAt(x, y) {
    return document.elementsFromPoint(x, y).filter((el) => !el.closest('#gb-pill, #gb-toast, #gb-page'));
  }

  function shieldClicks(el) {
    // Sites listen for clicks on the whole post to open it; keep ours to ourselves.
    for (const type of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'dblclick', 'click']) {
      el.addEventListener(type, (event) => event.stopPropagation());
    }
  }

  function ensurePill() {
    if (pill || !document.body) return pill;
    pill = document.createElement('div');
    pill.id = 'gb-pill';
    const one = document.createElement('button');
    one.type = 'button';
    one.className = 'gb-one';
    one.append(newIcon(), document.createElement('span'));
    const all = document.createElement('button');
    all.type = 'button';
    all.className = 'gb-all';
    all.append(document.createElement('span'));
    pill.append(one, all);
    shieldClicks(pill);
    one.addEventListener('click', (event) => {
      event.preventDefault();
      if (hovered) mediaTask(hovered);
    });
    all.addEventListener('click', (event) => {
      event.preventDefault();
      const target = hovered;
      if (!target || !adapter.downloadPostOf) return;
      run(`post:${target.postId ?? target.key}`, () => adapter.downloadPostOf(target));
    });
    pill.addEventListener('mouseleave', (event) => {
      if (!hovered?.box.contains(event.relatedTarget)) scheduleHide();
    });
    document.body.append(pill);
    return pill;
  }

  function showPill(found) {
    clearTimeout(hideTimer);
    if (!ensurePill()) return;
    const changed = !hovered || hovered.box !== found.box || hovered.key !== found.key;
    hovered = found;
    if (!placePill()) return;
    if (changed) pill.dataset.state = '';
    paintPill();
    pill.classList.add('gb-visible');
  }

  function placePill() {
    const rect = hovered.box.getBoundingClientRect();
    const viewWidth = document.documentElement.clientWidth;
    if (rect.width < 90 || rect.height < 70 || rect.bottom < 50 || rect.top > innerHeight - 50) {
      hidePill();
      return false;
    }
    pill.style.top = `${Math.max(rect.top, 0) + 10}px`;
    pill.style.right = `${Math.max(viewWidth - rect.right, 0) + 10}px`;
    return true;
  }

  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hidePill, 180);
  }

  function hidePill() {
    clearTimeout(hideTimer);
    hovered = null;
    pill?.classList.remove('gb-visible');
  }

  const WORDS = { busy: 'Saving…', done: 'Saved', error: 'Failed' };

  function paintPill() {
    if (!pill || !hovered || !adapter) return;
    let info = {};
    try {
      info = adapter.describeMedia?.(hovered) ?? {};
    } catch (err) {
      console.warn('[Grabbit]', err);
    }
    const [one, all] = pill.children;

    const state = states.get(`media:${hovered.key}`) ?? 'idle';
    if (pill.dataset.state !== state) {
      pill.dataset.state = state;
      drawIcon(one.firstChild, state);
    }
    one.lastChild.textContent = WORDS[state] ?? info.text ?? 'Download';
    const title = state === 'idle' ? info.title ?? 'Download in the highest resolution' : one.lastChild.textContent;
    one.title = title;
    one.setAttribute('aria-label', title);

    const count = adapter.downloadPostOf ? info.count : 0;
    all.hidden = !(count > 1);
    if (!all.hidden) {
      const postState = states.get(`post:${hovered.postId ?? hovered.key}`);
      all.dataset.state = postState ?? '';
      all.lastChild.textContent = WORDS[postState] ?? `All ${count}`;
      const allTitle = `Download all ${count} files of this post`;
      all.title = allTitle;
      all.setAttribute('aria-label', allTitle);
    }
  }

  function track(event) {
    if (!enabled() || !settings.showMediaButtons || !adapter.mediaAt) return;
    if (pill?.contains(event.target)) {
      clearTimeout(hideTimer);
      return;
    }
    let found = null;
    try {
      found = adapter.mediaAt(event);
    } catch (err) {
      console.warn('[Grabbit]', err);
    }
    if (found) showPill(found);
    else if (hovered) scheduleHide();
  }

  // Point mode looks at the pointer position as it moves (at most every
  // 40 ms), because overlays on top of the media keep the hovered element the same.
  let queued = null;
  let trackTimer = 0;
  let lastTrack = 0;
  function queueTrack(event) {
    queued = { target: event.target, clientX: event.clientX, clientY: event.clientY };
    if (trackTimer) return;
    trackTimer = setTimeout(
      () => {
        trackTimer = 0;
        lastTrack = performance.now();
        const next = queued;
        queued = null;
        track(next);
      },
      Math.max(0, 40 - (performance.now() - lastTrack)),
    );
  }

  document.addEventListener(
    'mouseover',
    (event) => {
      pointerTarget = event.target;
      if (!adapter) return;
      if (adapter.pointMode) queueTrack(event);
      else track(event);
    },
    { capture: true, passive: true },
  );

  document.addEventListener(
    'pointermove',
    (event) => {
      if (adapter?.pointMode && event.pointerType !== 'touch') queueTrack(event);
    },
    { capture: true, passive: true },
  );

  document.addEventListener(
    'mouseout',
    (event) => {
      if (!event.relatedTarget) {
        pointerTarget = null;
        if (hovered) scheduleHide();
      }
    },
    { capture: true, passive: true },
  );

  window.addEventListener(
    'scroll',
    () => {
      if (!hovered) return;
      if (states.get(`media:${hovered.key}`) === 'busy') placePill();
      else hidePill();
    },
    { capture: true, passive: true },
  );

  // ------------------------------------------- floating button on open posts

  let pageButton = null;

  function ensurePageButton() {
    if (pageButton || !document.body) return pageButton;
    pageButton = document.createElement('button');
    pageButton.id = 'gb-page';
    pageButton.type = 'button';
    pageButton.hidden = true;
    pageButton.append(newIcon(), document.createElement('span'));
    shieldClicks(pageButton);
    pageButton.addEventListener('click', (event) => {
      event.preventDefault();
      postTask(pageButton.dataset.postId);
    });
    document.body.append(pageButton);
    return pageButton;
  }

  function renderPageButton() {
    let id = null;
    if (enabled() && settings.showButton && adapter.pagePost) {
      try {
        id = adapter.pagePost();
      } catch {}
    }
    if (!id) {
      if (pageButton) pageButton.hidden = true;
      return;
    }
    if (!ensurePageButton()) return;
    const saved = downloadedAt(id);
    const state = states.get(`post:${id}`) ?? (saved ? 'saved' : 'idle');
    pageButton.dataset.postId = id;
    pageButton.dataset.position = settings.buttonPosition;
    if (pageButton.dataset.state !== state) {
      pageButton.dataset.state = state;
      drawIcon(pageButton.firstChild, state);
    }
    pageButton.lastChild.textContent = {
      idle: 'Download all',
      saved: 'Download again',
      busy: 'Downloading…',
      done: 'Downloaded',
      error: 'Download failed',
    }[state];
    pageButton.title = saved ? `Downloaded on ${GB.formatDate(saved)}` : 'Download every photo and video in this post';
    pageButton.hidden = false;
  }

  // Single-page apps change the URL without reloading; polling is simpler and
  // sturdier than hooking history.
  setInterval(() => {
    if (adapter?.pagePost) renderPageButton();
  }, 500);

  // ------------------------------------------- right-click, shortcut, popup

  let context = null;

  document.addEventListener(
    'contextmenu',
    (event) => {
      let media = null;
      if (pill?.contains(event.target)) media = hovered;
      else if (enabled() && adapter?.mediaAt) {
        try {
          media = adapter.mediaAt(event);
        } catch {}
      }
      context = { target: event.target, media };
    },
    true,
  );

  function postAt(element) {
    if (!element || !adapter.postAt) return null;
    try {
      return adapter.postAt(element) ?? null;
    } catch {
      return null;
    }
  }

  function contextDownload() {
    const target = context;
    if (target?.media) return mediaTask(target.media);
    const id = postAt(target?.target) ?? adapter.openPost?.();
    if (id) return postTask(id, target?.target ?? null);
    toast('Right-click a post, photo or video to download it', 'error');
  }

  // The post under the pointer, else the keyboard-focused one, else the open
  // post, else the post nearest the middle of the screen.
  function shortcut() {
    for (const element of [pointerTarget, document.activeElement]) {
      if (!element?.isConnected) continue;
      const id = postAt(element);
      if (id) return postTask(id, element);
    }
    const open = adapter.openPost?.();
    if (open) return postTask(open);
    const nearest = adapter.nearestPost?.();
    if (nearest) return postTask(nearest.id ?? nearest, nearest.element ?? null);
    toast('Open a post, or point at one first', 'error');
  }

  function status() {
    const id = adapter.openPost?.() ?? null;
    let summary = null;
    try {
      summary = id ? adapter.summary?.(id) ?? null : null;
    } catch {}
    return {
      postId: id,
      downloadedAt: downloadedAt(id),
      summary,
      ...(adapter.status?.() ?? {}),
    };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!adapter) return;
    if (msg?.type === 'status') {
      sendResponse(enabled() ? { site: adapter.site, ...status() } : { site: adapter.site, disabled: true });
      return;
    }
    if (!enabled()) return;
    if (msg?.type === 'shortcut') shortcut();
    if (msg?.type === 'download-open-post') postTask(adapter.openPost?.());
    if (msg?.type === 'context-download') contextDownload();
  });

  // ------------------------------------------------------------------- start

  function register(next) {
    adapter = next;
    const start = () => {
      try {
        adapter.start?.();
      } catch (err) {
        console.warn('[Grabbit]', err);
      }
      refresh();
    };
    if (document.body) start();
    else document.addEventListener('DOMContentLoaded', start, { once: true });
  }

  return {
    register,
    refresh,
    enabled,
    get settings() {
      return settings;
    },
    loadSettings,
    downloadedAt,
    stateOf,
    run,
    postTask,
    mediaTask,
    toast,
    badge,
    send,
    download,
    describe,
    quality,
    savePost,
    saveMedia,
    loader,
    elementsAt,
    newIcon,
    drawIcon,
    isOwn: (el) => OWN_IDS.has(el?.id),
  };
})();
