// X (Twitter). hook.js reads the posts X loads into the page and sends their
// media here. Adds a download button to each post's action bar, next to Share;
// the pill on photos and videos and everything else comes from core/page.js.
(() => {
  // /user/status/123, /i/web/status/123, optionally followed by /photo/1 etc.
  const STATUS_RE = /^\/(?:\w+|i(?:\/web)?)\/status(?:es)?\/(\d+)/;
  const MEDIA_SEL = [
    'video',
    ...['media', 'ext_tw_video_thumb', 'amplify_video_thumb', 'tweet_video_thumb'].map(
      (path) => `img[src*="pbs.twimg.com/${path}/"]`,
    ),
  ].join(',');
  const MAX_POSTS = 5000;

  const posts = new Map(); // post id -> record from parse.js
  const mediaOwner = new Map(); // media key -> post id, so quoted media finds its own post

  // ---------------------------------------------------------------- data in

  document.addEventListener('gb-x:posts', (event) => {
    let records;
    try {
      records = JSON.parse(event.detail);
    } catch {
      return;
    }
    if (!Array.isArray(records)) return;
    for (const post of records) remember(post);
    scheduleScan();
  });
  document.dispatchEvent(new CustomEvent('gb-x:hello'));

  function remember(post) {
    if (!post || typeof post.id !== 'string' || !/^\d+$/.test(post.id) || !Array.isArray(post.media)) return;
    const old = posts.get(post.id);
    if (old) {
      posts.delete(post.id);
      if (old.media.length > post.media.length) post = { ...post, media: old.media };
      post.quotedId ??= old.quotedId;
      post.user ??= old.user;
      post.name ??= old.name;
      post.text ||= old.text;
    }
    posts.set(post.id, post);
    for (const item of post.media) if (item?.key) mediaOwner.set(item.key, post.id);
    if (posts.size > MAX_POSTS) posts.delete(posts.keys().next().value);
  }

  // The shape every site shares (core/shared.js).
  function record(post) {
    return { ...post, site: 'x', url: `https://x.com/${post.user ?? 'i/web'}/status/${post.id}` };
  }

  // ------------------------------------------------------------ page helpers

  function statusId(href) {
    if (!href) return null;
    try {
      return new URL(href, location.origin).pathname.match(STATUS_RE)?.[1] ?? null;
    } catch {
      return null;
    }
  }

  // Works on X's old and new web app: the new one has the id in the reply
  // link, the old one in the timestamp link.
  function postIdOf(article) {
    const reply = article.querySelector('a[href*="in_reply_to="]');
    if (reply) {
      const id = new URL(reply.href).searchParams.get('in_reply_to');
      if (/^\d+$/.test(id ?? '')) return id;
    }
    let first = null;
    for (const link of article.querySelectorAll('a[href*="/status/"]')) {
      const id = statusId(link.getAttribute('href'));
      if (!id) continue;
      if (link.querySelector('time')) return id;
      first ??= id;
    }
    return first ?? statusId(location.pathname);
  }

  function articleFor(id) {
    return [...document.querySelectorAll('article')].find((article) => postIdOf(article) === id) ?? null;
  }

  function keyOf(el) {
    const src = el.tagName === 'VIDEO' ? el.getAttribute('poster') : el.currentSrc || el.src;
    return src?.includes('pbs.twimg.com') ? GBXParse.mediaKey(src) : null;
  }

  function hasMedia(article, id) {
    const post = posts.get(id);
    return Boolean(
      article.querySelector(MEDIA_SEL) || post?.media.length || posts.get(post?.quotedId)?.media.length,
    );
  }

  function mediaOf(id) {
    const post = posts.get(id);
    return post?.media.length ? post.media : posts.get(post?.quotedId)?.media ?? [];
  }

  // From the hovered element up to the smallest box that shows exactly one
  // photo or video. A video and its poster image count as one.
  function mediaAt(event) {
    let node = event.target instanceof Element ? event.target : event.target?.parentElement;
    for (let depth = 0; node && depth < 10; depth++, node = node.parentElement) {
      if (node === document.body || GBPage.isOwn(node)) return null;
      const found = node.matches(MEDIA_SEL) ? [node] : [...node.querySelectorAll(MEDIA_SEL)];
      if (found.length) {
        const keys = new Set(found.map(keyOf).filter(Boolean));
        if (keys.size > 1) return null; // several media: the pointer is in between
        const video = found.find((el) => el.tagName === 'VIDEO');
        const [key = null] = keys;
        if (!key && !video) return null;
        const target = { box: node, el: video ?? found[0], mediaKey: key, video: Boolean(video) || /video_thumb/.test(key) };
        target.postId = postIdForMedia(target);
        target.key = key ?? `video:${target.postId}`;
        return target;
      }
      if (node.tagName === 'ARTICLE') return null;
    }
    return null;
  }

  function postIdForMedia(target) {
    if (target.mediaKey && mediaOwner.has(target.mediaKey)) return mediaOwner.get(target.mediaKey);
    const link = target.el.closest('a[href*="/status/"]');
    const fromLink = link && statusId(link.getAttribute('href'));
    if (fromLink) return fromLink;
    const article = target.el.closest('article');
    return (article && postIdOf(article)) ?? statusId(location.pathname);
  }

  function matches(item, target) {
    return target.mediaKey ? item.key === target.mediaKey : item.type !== 'photo';
  }

  function itemFor(target) {
    return posts.get(target.postId)?.media.find((m) => matches(m, target)) ?? null;
  }

  // ------------------------------------------------ button in the action bar

  let scanQueued = false;

  function scheduleScan() {
    if (scanQueued) return;
    scanQueued = true;
    requestAnimationFrame(() => {
      scanQueued = false;
      for (const article of document.querySelectorAll('article')) decorate(article);
    });
  }

  function actionBar(article) {
    const reply = article.querySelector('[data-testid="reply"], a[href*="in_reply_to="]');
    const group = reply?.closest('[role="group"]');
    return group && article.contains(group) ? group : null;
  }

  function decorate(article) {
    const group = actionBar(article);
    if (!group) return;
    let button = group.querySelector('.gb-x-action');
    const id = postIdOf(article);
    if (!GBPage.enabled() || !GBPage.settings.showButton || !id || !hasMedia(article, id)) {
      (button?.closest('.gb-x-action-box') ?? button)?.remove();
      return;
    }
    button ??= addActionButton(group);
    if (!button) return;
    if (button.dataset.postId !== id) {
      button.dataset.postId = id;
      button.dataset.state = '';
    }
    paintAction(button);
  }

  // The button is a copy of X's own share button, so it takes on X's size,
  // spacing and colours in light and dark mode, in the old and the new web app.
  function addActionButton(group) {
    const share = [...group.querySelectorAll('button')].at(-1);
    if (!share) return null;
    let box = share;
    while (
      box.parentElement &&
      box.parentElement !== group &&
      box.parentElement.querySelectorAll('button, a').length === 1
    ) {
      box = box.parentElement;
    }

    const copy = box.cloneNode(true);
    for (const el of [copy, ...copy.querySelectorAll('*')]) {
      for (const { name } of [...el.attributes]) {
        if (/^(aria-|data-|id$|role$|tabindex$|title$)/.test(name)) el.removeAttribute(name);
      }
    }
    const button = copy.matches('button') ? copy : copy.querySelector('button');
    const oldIcon = copy.querySelector('svg');
    if (!button || !oldIcon) return null;
    const icon = GBPage.newIcon(oldIcon.getAttribute('class'));
    icon.setAttribute('width', '18.75');
    icon.setAttribute('height', '18.75');
    oldIcon.replaceWith(icon);
    // Counters and other text from the original are not wanted.
    const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
    const texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode);
    for (const text of texts) text.remove();

    button.type = 'button';
    button.classList.add('gb-x-action');
    if (copy !== button) copy.classList.add('gb-x-action-box');
    // X listens for clicks on the whole post to open it; keep ours to ourselves.
    for (const type of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'dblclick']) {
      button.addEventListener(type, (event) => event.stopPropagation());
    }
    button.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
    });
    button.addEventListener('click', (event) => {
      event.preventDefault();
      GBPage.postTask(button.dataset.postId, button);
    });
    box.parentElement.insertBefore(copy, box);
    return button;
  }

  function paintAction(button) {
    const id = button.dataset.postId;
    const saved = GBPage.downloadedAt(id);
    const state = GBPage.stateOf(`post:${id}`) ?? (saved ? 'saved' : 'idle');
    if (button.dataset.state !== state) {
      button.dataset.state = state;
      GBPage.drawIcon(button.querySelector('svg'), state);
    }
    const media = mediaOf(id);
    const what = media.length ? GBPage.describe(media) : 'media';
    const label = {
      idle: `Download ${what}`,
      saved: `Downloaded on ${GB.formatDate(saved)}. Download ${what} again`,
      busy: 'Downloading…',
      done: 'Downloaded',
      error: 'Download failed',
    }[state];
    if (button.title !== label) {
      button.title = label;
      button.setAttribute('aria-label', label);
    }
  }

  // ---------------------------------------------------------- finding posts

  // Asks the public embed API when the page's own data does not have the post
  // (or only has a video as a stream). Photos can always be taken from the page.
  async function resolve(id, article) {
    const known = posts.get(id);
    if (known && known.media.every((m) => m.url) && (known.media.length || known.quotedId)) return known;
    const answer = await GBPage.send({ type: 'x-lookup', id });
    if (answer?.ok) {
      const found = GBXParse.fromEmbed(answer.data);
      for (const post of found) if (post.media.length || post.quotedId) remember(post);
      const post = posts.get(id) ?? found.find((p) => p.id === id);
      if (post) return post;
    }
    if (known) return known;
    const fromPage = article && postFromPage(id, article);
    if (fromPage?.media.length && fromPage.media.every((m) => m.url)) return fromPage;
    throw new Error(
      answer?.status === 404
        ? "This post isn't public, so its videos can't be read. Scroll down and back, then try again"
        : "Couldn't read this post. Refresh the page and try again",
    );
  }

  function photoFromPage(el) {
    const url = new URL(el.currentSrc || el.src);
    const key = url.pathname.replace(/\.\w+$/, '');
    let format = url.searchParams.get('format') ?? /\.(\w+)$/.exec(url.pathname)?.[1] ?? 'jpg';
    if (format === 'webp') format = 'jpg';
    return { type: 'photo', key, url: `https://pbs.twimg.com${key}?format=${format}&name=orig`, ext: format, width: 0, height: 0 };
  }

  function authorFromPage(article, id) {
    for (const link of article?.querySelectorAll(`a[href*="/status/${id}"]`) ?? []) {
      const user = new URL(link.href).pathname.split('/')[1];
      if (user && user !== 'i') return user;
    }
    const match = location.pathname.match(/^\/(\w+)\/status\/(\d+)/);
    return match?.[2] === id ? match[1] : null;
  }

  // What the page shows: photos at full size, videos without a file.
  function postFromPage(id, article) {
    const media = [];
    const seen = new Set();
    for (const el of article.querySelectorAll(MEDIA_SEL)) {
      const key = keyOf(el);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const video = el.tagName === 'VIDEO' || /video_thumb/.test(key);
      media.push(video ? { type: 'video', key, url: null, ext: 'mp4', width: 0, height: 0 } : photoFromPage(el));
    }
    return { id, user: authorFromPage(article, id), name: null, createdAt: GBXParse.postTime(id), text: '', quotedId: null, media };
  }

  async function downloadPost(id, element) {
    const article = element?.closest?.('article') ?? articleFor(id);
    let post = await resolve(id, article);
    // A post without media of its own that quotes one with media.
    if (!post.media.length && post.quotedId) post = await resolve(post.quotedId, null);
    return GBPage.savePost(record(post));
  }

  async function findItem(target) {
    const id = target.postId;
    if (!id) throw new Error("Couldn't tell which post this belongs to");
    const article = target.el.closest('article');
    let failure = null;
    const post = await resolve(id, article).catch((err) => {
      failure = err;
      return null;
    });
    const quoted = post?.quotedId ? await resolve(post.quotedId, null).catch(() => null) : null;
    for (const candidate of [post, quoted]) {
      const index = candidate?.media.findIndex((m) => matches(m, target)) ?? -1;
      if (index >= 0) return { post: candidate, index };
    }
    // Not in any data, but a photo can be taken straight from the page.
    if (!target.video && target.mediaKey?.startsWith('/media/')) {
      const base = post ?? postFromPage(id, article ?? document.body);
      return { post: { ...base, media: [photoFromPage(target.el)] }, index: 0 };
    }
    throw failure ?? new Error("Couldn't find this video in the post");
  }

  // ------------------------------------------------------------------ adapter

  GBPage.register({
    site: 'x',
    mediaAt,

    describeMedia(target) {
      const item = itemFor(target);
      const kind = item?.type === 'gif' ? 'GIF' : target.video ? 'video' : 'photo';
      return {
        text: GBPage.quality(item, target.video),
        title: `Download this ${kind} in the highest resolution`,
        count: mediaOf(target.postId).length,
      };
    },

    async downloadMedia(target) {
      const { post, index } = await findItem(target);
      return GBPage.saveMedia(record(post), index);
    },

    downloadPostOf(target) {
      return downloadPost(target.postId, target.el);
    },

    postAt(element) {
      const article = element.closest?.('article');
      if (!article) return null;
      const id = postIdOf(article);
      return id && hasMedia(article, id) ? id : null;
    },

    openPost: () => statusId(location.pathname),

    nearestPost() {
      let best = null;
      for (const article of document.querySelectorAll('article')) {
        if (!article.querySelector(MEDIA_SEL)) continue;
        const rect = article.getBoundingClientRect();
        if (rect.bottom < 0 || rect.top > innerHeight) continue;
        const distance = Math.abs((rect.top + rect.bottom) / 2 - innerHeight / 2);
        if (!best || distance < best.distance) best = { distance, article };
      }
      return best ? { id: postIdOf(best.article), element: best.article } : null;
    },

    downloadPost,

    summary(id) {
      const media = mediaOf(id);
      return media.length ? GBPage.describe(media) : null;
    },

    status() {
      return { hint: 'Use the download button under any post, or open a post first.' };
    },

    repaint() {
      for (const button of document.querySelectorAll('.gb-x-action')) paintAction(button);
      scheduleScan();
    },

    start() {
      new MutationObserver(scheduleScan).observe(document.body, { childList: true, subtree: true });
      scheduleScan();
    },
  });
})();
