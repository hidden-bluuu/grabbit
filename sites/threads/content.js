// Threads. hook.js reads the posts Threads loads into the page (the same
// media format as Instagram) and sends their files here.
(() => {
  const POST_LINK_RE = /\/@[\w.]+\/post\/([\w-]+)/;
  const CDN_RE = /^https:\/\/[^/]+\.(?:cdninstagram\.com|fbcdn\.net)\//;
  const MAX_POSTS = 5000;
  const { basename } = GBThreadsParse;

  const posts = new Map(); // code -> record
  const keyOwner = new Map(); // file name -> code, so quoted posts find their own media

  document.addEventListener('gb-threads:posts', (event) => {
    let records;
    try {
      records = JSON.parse(event.detail);
    } catch {
      return;
    }
    if (!Array.isArray(records)) return;
    for (const post of records) remember(post);
    GBPage.refresh();
  });
  document.dispatchEvent(new CustomEvent('gb-threads:hello'));

  function remember(post) {
    if (!post || typeof post.id !== 'string' || !Array.isArray(post.media)) return;
    posts.delete(post.id);
    posts.set(post.id, {
      ...post,
      site: 'threads',
      url: `https://www.threads.com/@${post.user ?? 'threads'}/post/${post.id}`,
    });
    for (const item of post.media) for (const key of item.keys ?? []) keyOwner.set(key, post.id);
    if (posts.size > MAX_POSTS) posts.delete(posts.keys().next().value);
  }

  // ------------------------------------------------------------ page helpers

  function codeFromHref(href) {
    try {
      return new URL(href, location.origin).pathname.match(POST_LINK_RE)?.[1] ?? null;
    } catch {
      return null;
    }
  }

  function openPost() {
    return location.pathname.match(/^\/@[\w.]+\/post\/([\w-]+)/)?.[1] ?? null;
  }

  // Each post sits in its own pressable box; the link around its time is the
  // post's own link.
  function postBox(el) {
    return el.closest?.('[data-pressable-container]') ?? null;
  }

  function codeOfBox(box) {
    if (!box) return null;
    const timeLink = box.querySelector('a[href*="/post/"] time')?.closest('a');
    return codeFromHref(timeLink?.getAttribute('href')) ?? codeFromHref(box.querySelector('a[href*="/post/"]')?.getAttribute('href'));
  }

  function srcOf(el) {
    return el.tagName === 'VIDEO' ? el.currentSrc || el.src || el.poster : el.currentSrc || el.src;
  }

  // Profile pictures live under .../t51.xxxx-19/, post media under -15/.
  function isPostImage(img) {
    const src = img.currentSrc || img.src;
    if (!CDN_RE.test(src) || /\/t51\.[\d]+-19\//.test(src)) return false;
    const rect = img.getBoundingClientRect();
    return rect.width >= 80 && rect.height >= 80;
  }

  function mediaAt(event) {
    for (const el of GBPage.elementsAt(event.clientX, event.clientY)) {
      const video = el.tagName === 'VIDEO';
      if (!video && !(el.tagName === 'IMG' && isPostImage(el))) continue;
      const key = basename(srcOf(el));
      const code = keyOwner.get(key) ?? codeOfBox(postBox(el)) ?? openPost();
      return { box: el, el, video, key: key || `video:${code}`, code, postId: code };
    }
    return null;
  }

  function indexFor(post, target) {
    const exact = post.media.findIndex((m) => m.keys?.includes(target.key));
    if (exact >= 0) return exact;
    if (!target.video) return -1;
    const videos = post.media.map((m, i) => (m.type === 'video' ? i : -1)).filter((i) => i >= 0);
    return videos.length === 1 ? videos[0] : -1;
  }

  function largestFromSrcset(img) {
    let best = { url: img.currentSrc || img.src, width: 0 };
    for (const entry of (img.srcset || '').split(',')) {
      const [url, width] = entry.trim().split(/\s+/);
      if (url && (parseInt(width, 10) || 0) > best.width) best = { url, width: parseInt(width, 10) };
    }
    return best.url;
  }

  function postFor(code) {
    const post = code && posts.get(code);
    if (!post) throw new Error("Couldn't find this post's media. Scroll it into view, or refresh the page, and try again");
    return post;
  }

  // ------------------------------------------------------------------ adapter

  GBPage.register({
    site: 'threads',
    pointMode: true,
    mediaAt,

    describeMedia(target) {
      const post = posts.get(target.code);
      const index = post ? indexFor(post, target) : -1;
      return {
        text: GBPage.quality(index >= 0 ? post.media[index] : null, target.video),
        title: `Download this ${target.video ? 'video' : 'photo'} in the highest resolution`,
        count: post?.media.length ?? 0,
      };
    },

    async downloadMedia(target) {
      const post = posts.get(target.code);
      const index = post ? indexFor(post, target) : -1;
      if (index >= 0) return GBPage.saveMedia(post, index);
      // Not in the data: take the file the page shows.
      const url = target.video ? target.el.currentSrc || target.el.src : largestFromSrcset(target.el);
      if (!CDN_RE.test(url ?? '')) {
        throw new Error(target.video ? "This video is only offered as a stream and can't be saved" : "This image can't be downloaded");
      }
      const loose = {
        site: 'threads',
        id: target.code ?? basename(url).replace(/\.\w+$/, '').slice(0, 24),
        user: location.pathname.match(/^\/@([\w.]+)/)?.[1] ?? null,
        media: [{ type: target.video ? 'video' : 'photo', url, ext: target.video ? 'mp4' : 'jpg' }],
      };
      return GBPage.saveMedia(loose, 0);
    },

    async downloadPostOf(target) {
      return GBPage.savePost(postFor(target.code));
    },

    postAt(element) {
      const code = codeOfBox(postBox(element));
      return code && posts.get(code)?.media.length ? code : null;
    },

    openPost,

    pagePost() {
      const code = openPost();
      return code && posts.get(code)?.media.length ? code : null;
    },

    async downloadPost(code) {
      return GBPage.savePost(postFor(code));
    },

    summary(code) {
      const post = posts.get(code);
      return post?.media.length ? GBPage.describe(post.media) : null;
    },

    status() {
      return { hint: 'Point at a photo or video, or open a post.' };
    },
  });
})();
