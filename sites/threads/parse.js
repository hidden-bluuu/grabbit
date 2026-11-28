// Turns Threads' data into small post records:
//   { id, user, name, createdAt, text, media: [{ type, url, ext, width, height, keys }] }
// Threads uses Instagram's media format: each post object has a short `code`
// (the one in its link), image_versions2 / video_versions with every size, and
// carousel_media for posts with several files.
const GBThreadsParse = (() => {
  function basename(url) {
    try {
      return new URL(url).pathname.split('/').pop();
    } catch {
      return '';
    }
  }

  function largest(list) {
    let best = null;
    for (const v of Array.isArray(list) ? list : []) {
      if (typeof v?.url !== 'string') continue;
      if (!best || (v.width ?? 0) * (v.height ?? 0) > (best.width ?? 0) * (best.height ?? 0)) best = v;
    }
    return best;
  }

  function extOf(url, fallback) {
    return basename(url).match(/\.(\w{3,4})$/)?.[1] ?? fallback;
  }

  // Every size of a photo shares one file name, which is how what is on
  // screen is matched to the data; a video also answers to its cover's name.
  function item(node) {
    const image = largest(node.image_versions2?.candidates);
    const clip = largest(node.video_versions);
    const keys = [image?.url, ...(node.video_versions ?? []).map((v) => v?.url)].filter(Boolean).map(basename);
    if (clip) {
      return {
        type: 'video',
        url: clip.url,
        ext: extOf(clip.url, 'mp4'),
        width: clip.width || node.original_width || 0,
        height: clip.height || node.original_height || 0,
        keys,
      };
    }
    if (image) {
      return { type: 'photo', url: image.url, ext: extOf(image.url, 'jpg'), width: image.width ?? 0, height: image.height ?? 0, keys };
    }
    return null;
  }

  function isPost(node) {
    return (
      typeof node.code === 'string' &&
      node.pk != null &&
      ('image_versions2' in node || 'video_versions' in node || 'carousel_media' in node)
    );
  }

  // Walks the whole response rather than one exact layout, which keeps
  // changing. Slides inside carousel_media have codes of their own but belong
  // to the post around them.
  function fromJson(json) {
    const out = new Map();
    function visit(node, depth, inCarousel) {
      if (!node || typeof node !== 'object' || depth > 200) return;
      if (Array.isArray(node)) {
        for (const child of node) visit(child, depth + 1, inCarousel);
        return;
      }
      if (!inCarousel && isPost(node) && !out.has(node.code)) {
        const slides = node.carousel_media?.length ? node.carousel_media : [node];
        out.set(node.code, {
          id: node.code,
          user: node.user?.username ?? null,
          name: node.user?.full_name ?? null,
          createdAt: node.taken_at ? node.taken_at * 1000 : null,
          text: node.caption?.text ?? '',
          media: slides.map(item).filter(Boolean),
        });
      }
      for (const key of Object.keys(node)) {
        const child = node[key];
        if (child && typeof child === 'object') visit(child, depth + 1, key === 'carousel_media');
      }
    }
    visit(json, 0, false);
    return [...out.values()];
  }

  return { fromJson, basename };
})();
