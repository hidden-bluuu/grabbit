// Turns X's data into small post records:
//   { id, user, name, createdAt, text, quotedId, media: [{ type, key, url, ext, width, height }] }
// Loaded twice: in the page itself next to hook.js (to read X's own data) and
// in the content script (to read the embed API's answer), so both read posts
// the same way.
const GBXParse = (() => {
  const TYPES = { photo: 'photo', video: 'video', animated_gif: 'gif' };
  const TWITTER_EPOCH = 1288834974657n;

  // Post ids carry the time they were made (ms since 1970), so every post has a
  // date even when the data leaves it out.
  function postTime(id) {
    try {
      return Number((BigInt(id) >> 22n) + TWITTER_EPOCH);
    } catch {
      return null;
    }
  }

  // Every size of an image shares one path, so it links what is on screen
  // (".../media/ABC?format=webp&name=small", or a video's poster) to the data.
  function mediaKey(url) {
    try {
      return new URL(url, 'https://pbs.twimg.com').pathname.replace(/\.\w+$/, '');
    } catch {
      return null;
    }
  }

  function variantSize(url) {
    const match = /\/(\d+)x(\d+)\//.exec(url);
    return match ? [Number(match[1]), Number(match[2])] : null;
  }

  // Photo -> the original upload. Video or GIF -> the largest MP4 (by
  // resolution, then bitrate); `url` stays null when there is only a stream.
  function media(entity) {
    const type = TYPES[entity.type] ?? (entity.video_info ? 'video' : null);
    const source = entity.media_url_https;
    if (!type || typeof source !== 'string') return null;
    const item = {
      type,
      key: mediaKey(source),
      url: null,
      ext: 'mp4',
      width: entity.original_info?.width ?? 0,
      height: entity.original_info?.height ?? 0,
    };

    if (type === 'photo') {
      const match = /^https:\/\/pbs\.twimg\.com\/(media\/[\w-]+)\.(\w+)/.exec(source);
      item.url = match ? `https://pbs.twimg.com/${match[1]}?format=${match[2]}&name=orig` : source;
      item.ext = match?.[2] ?? 'jpg';
      return item;
    }

    let best = null;
    for (const variant of entity.video_info?.variants ?? []) {
      if (variant?.content_type !== 'video/mp4' || typeof variant.url !== 'string') continue;
      const size = variantSize(variant.url);
      const pixels = size ? size[0] * size[1] : 0;
      const bitrate = variant.bitrate ?? 0;
      if (!best || pixels > best.pixels || (pixels === best.pixels && bitrate > best.bitrate)) {
        best = { url: variant.url, size, pixels, bitrate };
      }
    }
    if (best) {
      item.url = best.url;
      if (best.size) [item.width, item.height] = best.size;
    }
    return item;
  }

  function newPost(id, fields) {
    return { id, quotedId: null, media: [], mediaLinks: [], ...fields };
  }

  // The same media can be listed twice (entities and extended_entities); the
  // second copy may know more, e.g. the size.
  function addMedia(post, entity) {
    const item = post.repost ? null : media(entity);
    if (!item) return;
    if (typeof entity.url === 'string') post.mediaLinks.push(entity.url);
    const known = post.media.find((m) => m.key === item.key);
    if (!known) {
      post.media.push(item);
      return;
    }
    if (!known.url && item.url) Object.assign(known, item);
    else if (!known.width && item.width) Object.assign(known, { width: item.width, height: item.height });
  }

  // Expands the t.co links X knows the target of and drops the rest, which
  // point at the attached media or the quoted post. Undoes X's HTML escaping.
  function finish(post) {
    let text = String(post.rawText ?? '');
    for (const link of post.mediaLinks) text = text.split(link).join('');
    for (const url of Array.isArray(post.urls) ? post.urls : []) {
      if (url?.url && url.expanded_url) text = text.split(url.url).join(url.expanded_url);
    }
    text = text
      .replace(/https:\/\/t\.co\/\w+/g, '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/[ \t]+$/gm, '')
      .trim();
    return {
      id: post.id,
      user: post.user ?? null,
      name: post.name ?? null,
      createdAt: post.createdAt || postTime(post.id),
      text,
      quotedId: post.quotedId,
      media: post.media,
    };
  }

  function isPost(node) {
    return (
      typeof node.rest_id === 'string' &&
      /^\d+$/.test(node.rest_id) &&
      (node.__typename === 'Tweet' || typeof node.legacy?.full_text === 'string')
    );
  }

  function author(node) {
    const user = node.core?.user_results?.result ?? node.core?.user_result?.result ?? node.author_results?.result;
    return {
      user: user?.core?.screen_name ?? user?.legacy?.screen_name ?? null,
      name: user?.core?.name ?? user?.legacy?.name ?? null,
    };
  }

  function postFromNode(node) {
    const note = node.note_tweet?.note_tweet_results?.result;
    return newPost(node.rest_id, {
      ...author(node),
      // A repost carries a copy of the original's media; only the original
      // (found inside it) should own it.
      repost: Boolean(
        node.legacy?.retweeted_status_result || node.retweeted_status_results || node.legacy?.retweeted_status_results,
      ),
      createdAt: node.details?.created_at_ms ?? Date.parse(node.legacy?.created_at ?? ''),
      rawText: note?.text ?? node.details?.full_text ?? node.legacy?.full_text ?? '',
      urls: note?.entity_set?.urls ?? node.url_entities ?? node.legacy?.entities?.urls ?? [],
    });
  }

  // X's GraphQL responses (old and new web app alike). Rather than follow one
  // exact layout, which X keeps changing, this walks the whole response: each
  // post object owns the media entities found inside it, up to the next post
  // object. A post found under a "quoted…" key is the quoted post.
  function fromApi(json) {
    const posts = new Map();

    function visit(node, ctx, depth) {
      if (!node || typeof node !== 'object' || depth > 150) return;
      if (Array.isArray(node)) {
        for (const child of node) visit(child, ctx, depth + 1);
        return;
      }
      if (isPost(node)) {
        let post = posts.get(node.rest_id);
        if (!post) posts.set(node.rest_id, (post = postFromNode(node)));
        if (ctx.post && ctx.quoted && ctx.post !== post) ctx.post.quotedId ??= post.id;
        ctx = { post, quoted: false };
      } else if (node.__typename === 'User') {
        ctx = { post: null, quoted: false }; // avatars and banners are not post media
      } else if (typeof node.media_url_https === 'string') {
        if (ctx.post) addMedia(ctx.post, node);
        return;
      } else if (node.key === 'unified_card' && typeof node.value?.string_value === 'string') {
        // Media cards keep their media in a JSON string.
        try {
          visit(JSON.parse(node.value.string_value), ctx, depth + 1);
        } catch {}
        return;
      }
      for (const key of Object.keys(node)) {
        const child = node[key];
        if (!child || typeof child !== 'object') continue;
        visit(child, ctx.post && key.startsWith('quoted') ? { ...ctx, quoted: true } : ctx, depth + 1);
      }
    }

    visit(json, { post: null, quoted: false }, 0);
    return [...posts.values()].map(finish);
  }

  // The public embed API (cdn.syndication.twimg.com/tweet-result).
  function fromEmbed(json) {
    const out = [];
    const add = (tweet) => {
      if (!tweet?.id_str || tweet.__typename === 'TweetTombstone') return;
      const post = newPost(tweet.id_str, {
        user: tweet.user?.screen_name ?? null,
        name: tweet.user?.name ?? null,
        createdAt: Date.parse(tweet.created_at ?? ''),
        rawText: tweet.note_tweet?.text ?? tweet.text ?? '',
        urls: tweet.entities?.urls ?? [],
        quotedId: tweet.quoted_tweet?.id_str ?? null,
      });
      for (const entity of tweet.mediaDetails ?? []) addMedia(post, entity);
      out.push(finish(post));
      if (tweet.quoted_tweet) add(tweet.quoted_tweet);
    };
    add(json);
    return out;
  }

  return { fromApi, fromEmbed, mediaKey, postTime };
})();
