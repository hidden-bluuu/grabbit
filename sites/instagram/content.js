// Instagram. Reads posts through Instagram's own web API with the signed-in
// session, the same requests instagram.com makes. Photos come in the largest
// rendition (up to the original upload), videos as the largest MP4.
(() => {
  const APP_ID = '936619743392459'; // Instagram's public web app id
  const GRAPHQL_DOC_ID = '8845758582119845';
  const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  // /p/CODE/, /reel/CODE/, /reels/CODE/, /tv/CODE/, optionally prefixed by /username/
  const POST_RE = /^\/(?:[\w.]+\/)?(?:p|reels?|tv)\/(?!audio\/)([\w-]{5,})/;
  const CDN_RE = /^https:\/\/[^/]+\.(?:cdninstagram\.com|fbcdn\.net)\//;

  // ------------------------------------------------------------ page helpers

  function currentShortcode() {
    return location.pathname.match(POST_RE)?.[1] ?? null;
  }

  function codeFromHref(href) {
    try {
      return new URL(href, location.origin).pathname.match(POST_RE)?.[1] ?? null;
    } catch {
      return null;
    }
  }

  function codeIn(root) {
    for (const a of root?.querySelectorAll('a[href]') ?? []) {
      const code = codeFromHref(a.getAttribute('href'));
      if (code) return code;
    }
    return null;
  }

  // Grid thumbnail -> its own link; open post -> the URL; feed -> the post's permalink.
  function shortcodeFor(el) {
    const own = el.closest('a[href]');
    const fromLink = own && codeFromHref(own.getAttribute('href'));
    if (fromLink) return fromLink;
    return currentShortcode() ?? codeIn(el.closest('article'));
  }

  function basename(url) {
    try {
      return new URL(url, location.href).pathname.split('/').pop();
    } catch {
      return '';
    }
  }

  // Profile pictures live under .../t51.xxxx-19/, post media under -15/.
  function isPostImage(img) {
    const src = img.currentSrc || img.src;
    if (!CDN_RE.test(src) || /\/t51\.[\d]+-19\//.test(src)) return false;
    const rect = img.getBoundingClientRect();
    return rect.width >= 100 && rect.height >= 100;
  }

  const videoIds = new WeakMap();
  let nextVideoId = 1;
  function videoKey(video, code) {
    if (!videoIds.has(video)) videoIds.set(video, nextVideoId++);
    return `video:${code ?? ''}:${videoIds.get(video)}`;
  }

  // Instagram covers photos with an overlay, so the hovered element is never
  // the <img> itself; look under the pointer instead.
  function mediaAt(event) {
    for (const el of GBPage.elementsAt(event.clientX, event.clientY)) {
      if (el.tagName === 'VIDEO') {
        const code = shortcodeFor(el);
        return { box: el, el, video: true, code, postId: code, key: videoKey(el, code) };
      }
      if (el.tagName === 'IMG' && isPostImage(el)) {
        const code = shortcodeFor(el);
        return { box: el, el, video: false, code, postId: code, key: basename(el.currentSrc || el.src) };
      }
    }
    return null;
  }

  // ---------------------------------------------------------- reading posts

  function largest(versions) {
    return (versions ?? []).reduce(
      (best, v) => (!best || v.width * v.height > best.width * best.height ? v : best),
      null,
    );
  }

  function extOf(url, fallback) {
    return basename(url).match(/\.(\w{3,4})$/)?.[1] ?? fallback;
  }

  function photo(image) {
    return { type: 'photo', url: image.url, ext: extOf(image.url, 'jpg'), width: image.width, height: image.height, keys: [basename(image.url)] };
  }

  // The cover's file name lets a video be matched to its cover on screen.
  function video(clip, cover) {
    return {
      type: 'video',
      url: clip.url,
      ext: extOf(clip.url, 'mp4'),
      width: clip.width,
      height: clip.height,
      keys: [basename(clip.url), cover && basename(cover.url)].filter(Boolean),
    };
  }

  function makePost(code, fields) {
    return {
      site: 'instagram',
      id: code,
      url: `https://www.instagram.com/p/${code}/`,
      ...fields,
      createdAt: fields.createdAt ? fields.createdAt * 1000 : null,
    };
  }

  // The v1 API returns the largest renditions (up to the original upload size),
  // GraphQL tops out at 1080px, so it is only the fallback.
  async function fetchPost(code) {
    const errors = [];
    for (const source of [fetchViaApi, fetchViaGraphql]) {
      try {
        const post = await source(code);
        if (post.media.length) return post;
        errors.push(`${source.name}: no media`);
      } catch (err) {
        errors.push(`${source.name}: ${err.message}`);
      }
    }
    console.warn('[Grabbit] Instagram', errors);
    throw new Error("Couldn't read the post (are you logged in?)");
  }

  async function fetchViaApi(code) {
    const res = await fetch(`${location.origin}/api/v1/media/${shortcodeToId(code)}/info/`, {
      headers: requestHeaders(),
      credentials: 'include',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const item = (await res.json()).items?.[0];
    if (!item) throw new Error('empty response');
    const slides = item.carousel_media ?? [item];
    return makePost(code, {
      user: item.user?.username ?? null,
      name: item.user?.full_name ?? null,
      createdAt: item.taken_at,
      text: item.caption?.text ?? '',
      media: slides
        .map((slide) => {
          const cover = largest(slide.image_versions2?.candidates);
          const clip = largest(slide.video_versions);
          if (clip?.url) return video(clip, cover);
          return cover?.url ? photo(cover) : null;
        })
        .filter(Boolean),
    });
  }

  async function fetchViaGraphql(code) {
    const res = await fetch(`${location.origin}/graphql/query`, {
      method: 'POST',
      headers: { ...requestHeaders(), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ doc_id: GRAPHQL_DOC_ID, variables: JSON.stringify({ shortcode: code }) }),
      credentials: 'include',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const post = (await res.json()).data?.xdt_shortcode_media;
    if (!post) throw new Error('empty response');
    const nodes = post.edge_sidecar_to_children?.edges.map((e) => e.node) ?? [post];
    return makePost(code, {
      user: post.owner?.username ?? null,
      name: post.owner?.full_name ?? null,
      createdAt: post.taken_at_timestamp,
      text: post.edge_media_to_caption?.edges[0]?.node.text ?? '',
      media: nodes
        .map((node) => {
          const size = { width: node.dimensions?.width ?? 0, height: node.dimensions?.height ?? 0 };
          const cover = { url: node.display_url, ...size };
          if (node.is_video && node.video_url) return video({ url: node.video_url, ...size }, cover);
          const resources = (node.display_resources ?? []).map((r) => ({ url: r.src, width: r.config_width, height: r.config_height }));
          const best = largest(resources) ?? (node.display_url ? cover : null);
          return best?.url ? photo(best) : null;
        })
        .filter(Boolean),
    });
  }

  function requestHeaders() {
    const csrf = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/)?.[1];
    return {
      'X-IG-App-ID': APP_ID,
      'X-Requested-With': 'XMLHttpRequest',
      ...(csrf ? { 'X-CSRFToken': csrf } : {}),
    };
  }

  function shortcodeToId(code) {
    // Old private-post links carry a 28-char suffix that is not part of the id.
    const plain = code.length > 28 ? code.slice(0, -28) : code;
    let id = 0n;
    for (const ch of plain) id = id * 64n + BigInt(ALPHABET.indexOf(ch));
    return id.toString();
  }

  // Read in the background while the pointer rests on a post, so the pill
  // can show the resolution and the number of files.
  const store = GBPage.loader(fetchPost);

  // Every rendition of a photo shares one file name, which is how the
  // on-screen <img> (or a video's cover) is matched to its slide.
  function indexFor(post, target) {
    if (!target.video) return post.media.findIndex((m) => m.keys.includes(target.key));
    const videos = post.media.map((m, i) => (m.type === 'video' ? i : -1)).filter((i) => i >= 0);
    if (videos.length === 1) return videos[0];
    let node = target.el.parentElement;
    for (let depth = 0; node && depth < 4; depth++, node = node.parentElement) {
      for (const img of node.querySelectorAll('img')) {
        const index = post.media.findIndex((m) => m.type === 'video' && m.keys.includes(basename(img.currentSrc || img.src)));
        if (index >= 0) return index;
      }
    }
    return -1;
  }

  function largestFromSrcset(img) {
    const candidates = (img.srcset || '')
      .split(',')
      .map((entry) => entry.trim().split(/\s+/))
      .filter(([url]) => url)
      .map(([url, width]) => ({ url, width: parseInt(width, 10) || 0, height: 1 }));
    return largest(candidates)?.url ?? (img.currentSrc || img.src);
  }

  // ------------------------------------------------------------------ adapter

  GBPage.register({
    site: 'instagram',
    pointMode: true,
    mediaAt,

    describeMedia(target) {
      const post = store.peek(target.code);
      const index = post ? indexFor(post, target) : -1;
      const item = index >= 0 ? post.media[index] : null;
      return {
        text: GBPage.quality(item, target.video),
        title: `Download this ${target.video ? 'video' : 'photo'} in the highest resolution`,
        count: post?.media.length ?? 0,
      };
    },

    async downloadMedia(target) {
      const post = target.code ? await store.ensure(target.code).catch(() => null) : null;
      const index = post ? indexFor(post, target) : -1;
      if (index >= 0) return GBPage.saveMedia(post, index);
      if (target.video) {
        throw new Error(
          post ? "Couldn't tell which video this is. Use All to save the whole post" : "Couldn't read the post (are you logged in?)",
        );
      }
      // Not part of a readable post (story, logged out…): take the largest
      // rendition the page itself offers.
      const url = largestFromSrcset(target.el);
      if (!CDN_RE.test(url)) throw new Error("This image can't be downloaded");
      const user = location.pathname.match(/^\/stories\/([\w.]+)/)?.[1] ?? null;
      const loose = {
        site: 'instagram',
        id: basename(url).replace(/\.\w+$/, '').slice(0, 24),
        user,
        media: [{ type: 'photo', url, ext: extOf(url, 'jpg') }],
      };
      await GBPage.saveMedia(loose, 0);
      return 'Downloaded photo (page resolution)';
    },

    async downloadPostOf(target) {
      if (!target.code) throw new Error("Couldn't tell which post this belongs to");
      return GBPage.savePost(await store.ensure(target.code));
    },

    postAt(element) {
      const article = element.closest?.('article');
      return article ? codeIn(article) : null;
    },

    openPost: currentShortcode,
    pagePost: currentShortcode,

    async downloadPost(code) {
      return GBPage.savePost(await store.ensure(code));
    },

    summary(code) {
      const post = store.peek(code);
      return post ? GBPage.describe(post.media) : null;
    },

    status() {
      return { hint: 'Point at a photo or video, or open a post.' };
    },
  });
})();
