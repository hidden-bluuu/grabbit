// YouTube. The page only plays video as a stream, so there is no video file
// to save; what it does have are thumbnails, which are saved in the largest
// size YouTube keeps. For the video itself the popup copies a yt-dlp command.
(() => {
  const THUMB_RE = /^https:\/\/i\d?\.ytimg\.com\/(?:vi|vi_webp)\/([\w-]{11})\//;
  const RENDERERS = [
    'ytd-rich-item-renderer',
    'ytd-video-renderer',
    'ytd-compact-video-renderer',
    'ytd-grid-video-renderer',
    'ytd-playlist-video-renderer',
    'ytd-playlist-panel-video-renderer',
    'ytd-reel-item-renderer',
    'ytd-rich-grid-media',
    'yt-lockup-view-model',
    'ytm-shorts-lockup-view-model',
    'ytm-shorts-lockup-view-model-v2',
  ].join(',');

  function idFromHref(href) {
    try {
      const url = new URL(href, location.origin);
      if (url.pathname === '/watch') return url.searchParams.get('v');
      return url.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]{11})/)?.[1] ?? null;
    } catch {
      return null;
    }
  }

  function openVideo() {
    return idFromHref(location.href);
  }

  function text(el) {
    return (el?.getAttribute('title') || el?.textContent || '').replace(/\s+/g, ' ').trim();
  }

  // Title and channel for the file name, from a thumbnail's own card…
  function cardInfo(element, id) {
    const card = element?.closest?.(RENDERERS);
    if (!card) return id === openVideo() ? pageInfo() : {};
    // Shorts cards show views where other cards show the channel.
    const shorts = /^ytm-shorts/i.test(card.tagName);
    return {
      title: text(
        card.querySelector(
          '#video-title, a#video-title-link, [class*="LockupMetadataViewModelTitle"], .yt-lockup-metadata-view-model__title, h3 a, h3',
        ),
      ),
      channel: shorts
        ? ''
        : text(
            card.querySelector(
              'ytd-channel-name a, #channel-name a, [class*="ContentMetadataViewModelMetadataRow"] a, [class*="ContentMetadataViewModelMetadataRow"] span, a[href^="/@"]',
            ),
          ),
    };
  }

  // …or from the open video's page.
  function pageInfo() {
    const title =
      text(document.querySelector('ytd-watch-metadata h1, h1.ytd-watch-metadata')) ||
      document.title.replace(/^\(\d+\)\s*/, '').replace(/\s*-\s*YouTube$/, '');
    const channel = text(document.querySelector('ytd-watch-metadata ytd-channel-name a, #owner ytd-channel-name a'));
    return { title, channel };
  }

  function mediaAt(event) {
    for (const el of GBPage.elementsAt(event.clientX, event.clientY)) {
      if (el.tagName !== 'IMG') continue;
      const src = el.currentSrc || el.src || '';
      const id = src.match(THUMB_RE)?.[1];
      if (!id) continue;
      return { box: el, el, video: false, key: `thumb:${id}`, videoId: id, file: thumbFile(src) };
    }
    return null;
  }

  // Shorts have portrait thumbnails named oar1.jpg, oar2.jpg…; the same name
  // without the resizing parameters is the full 1080×1920 picture.
  function thumbFile(src) {
    return /\/(oar\d+)\.jpg/.exec(src)?.[1] ?? null;
  }

  async function saveThumbnail(id, element, file = null) {
    const shorts = !file && id === openVideo() && location.pathname.startsWith('/shorts/');
    const best = await GBPage.send({ type: 'yt-thumbnail', id, file, shorts });
    if (!best?.ok) throw new Error(best?.error ?? "Couldn't find this video's thumbnail");
    const { title, channel } = cardInfo(element, id);
    const post = {
      site: 'youtube',
      id,
      user: channel || null,
      name: channel || null,
      createdAt: null,
      text: title || '',
      url: `https://www.youtube.com/watch?v=${id}`,
      media: [{ type: 'photo', url: best.url, ext: 'jpg', width: best.width, height: best.height }],
    };
    const message = await GBPage.saveMedia(post, 0);
    return message.replace('Downloaded photo', 'Downloaded thumbnail');
  }

  GBPage.register({
    site: 'youtube',
    pointMode: true,
    mediaAt,

    describeMedia() {
      return { text: 'Thumbnail', title: 'Download this thumbnail in the largest size' };
    },

    downloadMedia(target) {
      return saveThumbnail(target.videoId, target.el, target.file);
    },

    postAt(element) {
      const card = element.closest?.(RENDERERS);
      const link = card?.querySelector('a[href*="/watch?v="], a[href^="/shorts/"]');
      return link ? idFromHref(link.getAttribute('href')) : null;
    },

    openPost: openVideo,

    downloadPost(id, element) {
      const img = element?.closest?.(RENDERERS)?.querySelector('img[src*="ytimg.com/vi"]');
      return saveThumbnail(id, element, img ? thumbFile(img.currentSrc || img.src) : null);
    },

    summary: () => 'thumbnail',

    status() {
      const id = openVideo();
      return {
        hint: 'Point at a thumbnail, or open a video.',
        label: 'Download thumbnail',
        command: id ? `yt-dlp "https://www.youtube.com/watch?v=${id}"` : null,
      };
    },
  });
})();
