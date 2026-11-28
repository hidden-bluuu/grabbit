// Fetches a Reddit video and its sound and joins them with GBMux. Runs in the
// offscreen document on Chrome (service workers can't make blob: URLs for
// downloads) and in the background page on Firefox.
const GBMerge = (() => {
  const ALLOWED = /^https:\/\/v\.redd\.it\/[\w-]+\//;

  async function fetchBytes(url) {
    const res = await fetch(url, { credentials: 'omit' });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${new URL(url).pathname}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  // The DASH playlist lists every size of the video and the sound track(s),
  // with addresses relative to the playlist.
  async function readPlaylist(url) {
    const res = await fetch(url, { credentials: 'omit' });
    if (!res.ok) throw new Error(`HTTP ${res.status} for the playlist`);
    const xml = new DOMParser().parseFromString(await res.text(), 'application/xml');
    let video = null;
    let audio = null;
    for (const set of xml.getElementsByTagName('AdaptationSet')) {
      const setKind = `${set.getAttribute('contentType') ?? ''} ${set.getAttribute('mimeType') ?? ''}`;
      for (const rep of set.getElementsByTagName('Representation')) {
        const kind = `${setKind} ${rep.getAttribute('mimeType') ?? ''}`;
        const base = rep.getElementsByTagName('BaseURL')[0]?.textContent?.trim();
        if (!base) continue;
        const entry = {
          url: new URL(base, url).href,
          bandwidth: Number(rep.getAttribute('bandwidth')) || 0,
          height: Number(rep.getAttribute('height')) || 0,
        };
        if (/audio/.test(kind)) {
          if (!audio || entry.bandwidth > audio.bandwidth) audio = entry;
        } else if (/video/.test(kind)) {
          if (!video || entry.height > video.height || (entry.height === video.height && entry.bandwidth > video.bandwidth)) {
            video = entry;
          }
        }
      }
    }
    return { video, audio };
  }

  // Older videos have no playlist link in the data; their sound sits next to
  // the video under one of a few known names.
  async function guessAudio(videoUrl) {
    const folder = videoUrl.replace(/[^/]+$/, '');
    for (const name of ['DASH_AUDIO_128.mp4', 'DASH_AUDIO_64.mp4', 'DASH_audio.mp4', 'audio']) {
      const res = await fetch(folder + name, { method: 'HEAD', credentials: 'omit' }).catch(() => null);
      if (res?.ok) return folder + name;
    }
    return null;
  }

  // -> { url } of the video alone when it has no sound, else { blob }.
  async function run(job) {
    if (!ALLOWED.test(job?.video ?? '')) throw new Error('Refused to join files from an unknown address');
    const folder = job.video.replace(/[^/]+$/, '');
    let videoUrl = job.video;
    let audioUrl = null;
    const playlist = job.dash ?? `${folder}DASHPlaylist.mpd`;
    if (ALLOWED.test(playlist)) {
      const found = await readPlaylist(playlist).catch(() => null);
      if (found?.video?.url && ALLOWED.test(found.video.url)) videoUrl = found.video.url;
      if (found?.audio?.url && ALLOWED.test(found.audio.url)) audioUrl = found.audio.url;
    }
    audioUrl ??= await guessAudio(videoUrl);
    if (!audioUrl) return { url: videoUrl, silent: true };
    const [video, audio] = await Promise.all([fetchBytes(videoUrl), fetchBytes(audioUrl)]);
    return { blob: new Blob(GBMux.merge(video, audio), { type: 'video/mp4' }) };
  }

  return { run };
})();
