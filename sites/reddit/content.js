// Reddit (the new site and old.reddit.com). Reads each post from Reddit's
// public JSON (the same data reddit.com/….json shows) when it is needed.
// Photos come as the original upload from i.redd.it. Reddit keeps a video's
// sound in a separate file; the background joins the two into one MP4.
(() => {
  const POST_SEL = 'shreddit-post, .thing[data-fullname^="t3_"]';
  const PLAYERS = new Set(['VIDEO', 'SHREDDIT-PLAYER', 'SHREDDIT-PLAYER-2']);
  const IMAGE_RE = /^https:\/\/(?:i|preview|external-preview)\.redd\.it\/|^https:\/\/i\.imgur\.com\//;

  // ------------------------------------------------------------ page helpers

  function idFromFullname(name) {
    return /^(?:thing_)?t3_([a-z0-9]+)$/i.exec(name ?? '')?.[1] ?? null;
  }

  function idFromPath(path) {
    return /\/comments\/([a-z0-9]+)/i.exec(path ?? '')?.[1] ?? null;
  }

  function openPost() {
    return idFromPath(location.pathname);
  }

  // Like closest(), but also climbs out of shadow roots.
  function closestDeep(el, selector) {
    for (let node = el; node; node = node.getRootNode?.().host) {
      const hit = node.closest?.(selector);
      if (hit) return hit;
    }
    return null;
  }

  function idOfBox(box) {
    if (!box) return null;
    return (
      idFromFullname(box.getAttribute('data-fullname')) ??
      idFromFullname(box.id) ??
      idFromPath(box.getAttribute('permalink') ?? box.getAttribute('data-permalink'))
    );
  }

  // i.redd.it/abc123.jpg and preview.redd.it/abc123.jpg?width=… are the same picture.
  function keyOf(url) {
    try {
      return new URL(url).pathname.split('/').pop().replace(/\.\w+$/, '');
    } catch {
      return '';
    }
  }

  function mediaAt(event) {
    for (const el of GBPage.elementsAt(event.clientX, event.clientY)) {
      const player = PLAYERS.has(el.tagName);
      const image = el.tagName === 'IMG' && IMAGE_RE.test(el.currentSrc || el.src);
      if (!player && !image) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 100 || rect.height < 80) continue;
      // Media outside a post (comments, sidebars) is left alone.
      const id = idOfBox(closestDeep(el, POST_SEL));
      if (!id) return null;
      return { box: el, el, video: player, key: player ? `video:${id}` : keyOf(el.currentSrc || el.src), postId: id };
    }
    return null;
  }

  // ---------------------------------------------------------- reading posts

  function photo(url, width, height, key = keyOf(url)) {
    const ext = (/\.(\w{3,4})$/.exec(new URL(url).pathname)?.[1] ?? 'jpg').replace('jpeg', 'jpg');
    return { type: ext === 'gif' ? 'gif' : 'photo', url, ext, width: width ?? 0, height: height ?? 0, key };
  }

  function galleryItem(id, meta) {
    if (!meta || meta.status !== 'valid') return null;
    if (meta.e === 'AnimatedImage') {
      const url = meta.s?.mp4 ?? meta.s?.gif;
      if (!url) return null;
      return { type: 'gif', url, ext: meta.s?.mp4 ? 'mp4' : 'gif', width: meta.s?.x ?? 0, height: meta.s?.y ?? 0, key: id };
    }
    if (meta.e !== 'Image') return null;
    const ext = (meta.m?.split('/')[1] ?? 'jpg').replace('jpeg', 'jpg');
    return { type: 'photo', url: `https://i.redd.it/${id}.${ext}`, ext, width: meta.s?.x ?? 0, height: meta.s?.y ?? 0, key: id };
  }

  // The fallback file is the video without sound; its sound track is listed
  // in the DASH playlist next to it.
  function redditVideo(rv) {
    const url = rv.fallback_url.split('?')[0];
    const gif = Boolean(rv.is_gif);
    return {
      type: gif ? 'gif' : 'video',
      url,
      ext: 'mp4',
      width: rv.width ?? 0,
      height: rv.height ?? 0,
      key: 'video',
      merge: gif || rv.has_audio === false ? null : { video: url, dash: rv.dash_url?.split('?')[0] ?? null },
    };
  }

  function mediaOf(d) {
    if (d.is_gallery && d.gallery_data?.items && d.media_metadata) {
      return d.gallery_data.items.map((entry) => galleryItem(entry.media_id, d.media_metadata[entry.media_id])).filter(Boolean);
    }
    const rv = d.secure_media?.reddit_video ?? d.media?.reddit_video;
    if (rv?.fallback_url) return [redditVideo(rv)];

    const url = d.url_overridden_by_dest ?? d.url ?? '';
    const source = d.preview?.images?.[0]?.source;
    if (/^https:\/\/i\.redd\.it\/[\w-]+\.(?:jpe?g|png|webp|gif)$/i.test(url)) {
      return [photo(url, source?.width, source?.height)];
    }
    if (/^https:\/\/i\.imgur\.com\/\w+\.gifv$/i.test(url)) {
      return [{ type: 'gif', url: url.replace(/\.gifv$/i, '.mp4'), ext: 'mp4', width: 0, height: 0, key: keyOf(url) }];
    }
    if (/^https:\/\/i\.imgur\.com\/\w+\.(?:jpe?g|png|gif)$/i.test(url)) return [photo(url, source?.width, source?.height)];

    // GIFs and clips from other sites that Reddit converted to MP4.
    const clip = d.preview?.reddit_video_preview;
    if (clip?.fallback_url) return [{ ...redditVideo({ ...clip, is_gif: true }), key: keyOf(url) || 'video' }];
    if (d.post_hint === 'image' && source?.url) return [photo(source.url, source.width, source.height)];
    return [];
  }

  function parsePost(d) {
    // A crosspost has no media of its own; it shows the original's.
    const origin = d.crosspost_parent_list?.[0] ?? d;
    return {
      site: 'reddit',
      id: d.id,
      user: d.author ?? null,
      name: d.subreddit ? `r/${d.subreddit}` : null,
      createdAt: d.created_utc ? d.created_utc * 1000 : null,
      text: [d.title, d.selftext].filter(Boolean).join('\n\n'),
      url: `https://www.reddit.com${d.permalink ?? `/comments/${d.id}/`}`,
      byline: `Posted by u/${d.author ?? '[deleted]'}${d.subreddit ? ` in r/${d.subreddit}` : ''}`,
      media: mediaOf(origin),
    };
  }

  async function readJson(path) {
    const res = await fetch(`${location.origin}${path}`, { credentials: 'include', headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function fetchPost(id) {
    let data = null;
    try {
      data = (await readJson(`/api/info.json?id=t3_${id}&raw_json=1`))?.data?.children?.[0]?.data;
    } catch (err) {
      console.warn('[Grabbit] Reddit info', err);
    }
    if (!data) {
      const listing = await readJson(`/comments/${id}/.json?raw_json=1&limit=1`).catch(() => null);
      data = listing?.[0]?.data?.children?.[0]?.data;
    }
    if (!data) throw new Error("Couldn't read this post. Refresh the page and try again");
    return parsePost(data);
  }

  const store = GBPage.loader(fetchPost);

  function indexFor(post, target) {
    if (target.video) return post.media.findIndex((m) => m.type !== 'photo');
    const exact = post.media.findIndex((m) => m.key === target.key);
    if (exact >= 0) return exact;
    return post.media.length === 1 ? 0 : -1;
  }

  // ------------------------------------------------------------------ adapter

  GBPage.register({
    site: 'reddit',
    pointMode: true,
    mediaAt,

    describeMedia(target) {
      const post = store.peek(target.postId);
      const index = post ? indexFor(post, target) : -1;
      const item = index >= 0 ? post.media[index] : null;
      const kind = item?.type === 'gif' ? 'GIF' : target.video ? 'video' : 'photo';
      return {
        text: GBPage.quality(item, target.video),
        title: `Download this ${kind} in the highest resolution${item?.merge ? ', with sound' : ''}`,
        count: post?.media.length ?? 0,
      };
    },

    async downloadMedia(target) {
      const post = await store.ensure(target.postId);
      const index = indexFor(post, target);
      if (index >= 0) return GBPage.saveMedia(post, index);
      // A picture the data doesn't list: its original usually sits on i.redd.it.
      const src = target.el.currentSrc || target.el.src || '';
      const match = /^https:\/\/preview\.redd\.it\/([\w-]+\.\w+)/.exec(src);
      if (!match) throw new Error("Couldn't find this picture in the post");
      return GBPage.saveMedia({ ...post, media: [photo(`https://i.redd.it/${match[1]}`)] }, 0);
    },

    async downloadPostOf(target) {
      return GBPage.savePost(await store.ensure(target.postId));
    },

    postAt(element) {
      return idOfBox(closestDeep(element, POST_SEL));
    },

    openPost,

    pagePost() {
      const id = openPost();
      return id && store.peek(id)?.media.length ? id : null;
    },

    nearestPost() {
      let best = null;
      for (const box of document.querySelectorAll(POST_SEL)) {
        const rect = box.getBoundingClientRect();
        if (rect.bottom < 0 || rect.top > innerHeight) continue;
        const distance = Math.abs((rect.top + rect.bottom) / 2 - innerHeight / 2);
        if (!best || distance < best.distance) best = { distance, box };
      }
      return best ? { id: idOfBox(best.box), element: best.box } : null;
    },

    async downloadPost(id) {
      return GBPage.savePost(await store.ensure(id));
    },

    summary(id) {
      const post = store.peek(id);
      return post?.media.length ? GBPage.describe(post.media) : null;
    },

    status() {
      return { hint: 'Point at a photo or video, or open a post.' };
    },
  });
})();
