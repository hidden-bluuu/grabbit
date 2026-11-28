// Loaded by every site script, the popup and the settings page, so they all
// read settings and build file paths the same way.
//
// Every site turns what it finds into the same small post record:
//   { site, id, user, name, createdAt (ms), text, url, byline?,
//     media: [{ type: 'photo' | 'video' | 'gif', url, ext, width, height, merge? }] }
const GB = (() => {
  const SITES = {
    instagram: 'Instagram',
    x: 'X',
    threads: 'Threads',
    reddit: 'Reddit',
    youtube: 'YouTube',
  };

  const DEFAULTS = {
    folderMode: 'auto', // 'auto' | 'post' | 'shared' | 'none'
    rootFolder: 'Grabbit',
    siteFolders: true,
    nameTemplate: '{user} - {date} - {text}',
    textLength: 40,
    mediaTypes: 'all', // 'all' | 'photos' | 'videos'
    saveText: false,
    rememberHistory: true,
    showButton: true,
    showMediaButtons: true,
    buttonPosition: 'top', // 'top' | 'bottom'
    ...Object.fromEntries(Object.keys(SITES).map((site) => [siteSetting(site), true])),
  };
  const MAX_HISTORY = 8000;

  function siteSetting(site) {
    return `site_${site}`;
  }

  function normalize(raw) {
    const s = { ...DEFAULTS, ...raw };
    const oneOf = (key, allowed) => {
      if (!allowed.includes(s[key])) s[key] = DEFAULTS[key];
    };
    oneOf('folderMode', ['auto', 'post', 'shared', 'none']);
    oneOf('mediaTypes', ['all', 'photos', 'videos']);
    oneOf('buttonPosition', ['top', 'bottom']);
    const length = Math.round(Number(s.textLength));
    s.textLength = Number.isFinite(length) ? Math.min(100, Math.max(0, length)) : DEFAULTS.textLength;
    if (!String(s.nameTemplate).trim()) s.nameTemplate = DEFAULTS.nameTemplate;
    for (const key of ['siteFolders', 'saveText', 'rememberHistory', 'showButton', 'showMediaButtons']) {
      s[key] = Boolean(s[key]);
    }
    return s;
  }

  async function load() {
    return normalize(await chrome.storage.sync.get(DEFAULTS));
  }

  // Posts already downloaded, as { "site:id": time }. Kept out of sync storage
  // because it grows and does not need to follow the user between machines.
  function historyKey(site, id) {
    return `${site}:${id}`;
  }

  async function getHistory() {
    return (await chrome.storage.local.get({ history: {} })).history;
  }

  async function markDownloaded(site, id) {
    const history = await getHistory();
    history[historyKey(site, id)] = Date.now();
    const keys = Object.keys(history);
    const surplus = keys.length - MAX_HISTORY;
    if (surplus > 0) {
      keys.sort((a, b) => history[a] - history[b]);
      for (const key of keys.slice(0, surplus)) delete history[key];
    }
    await chrome.storage.local.set({ history });
  }

  function clearHistory() {
    return chrome.storage.local.remove('history');
  }

  // Keeps letters, digits and a few characters every system allows in file
  // names; path segments must not start or end with a dot or space.
  function clean(text) {
    return String(text ?? '')
      .replace(/[‘’]/g, "'")
      .replace(/[^\p{L}\p{N} ._\-',!()&]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[ .]+|[ .]+$/g, '');
  }

  // "a/b" -> two cleaned segments, so a typed path can never escape Downloads.
  function cleanPath(text) {
    return String(text ?? '')
      .split('/')
      .map(clean)
      .filter(Boolean)
      .join('/');
  }

  // Cuts at a word boundary when that keeps most of the text.
  function shorten(text, max) {
    if (text.length <= max) return text;
    const cut = text.slice(0, max);
    const space = cut.lastIndexOf(' ');
    return (space >= max * 0.6 ? cut.slice(0, space) : cut).replace(/[ .]+$/, '');
  }

  function formatDate(ms) {
    if (!ms) return null;
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return null;
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  // Fills {site}, {user}, {name}, {date}, {text} and {id} in the template.
  // Posts have no title, so the first line of the text stands in for one;
  // links are left out. Tokens that come out empty take their separator with
  // them ("user - date -" -> "user - date").
  function postName(settings, post) {
    const firstLine = String(post.text ?? '').split('\n').find((line) => line.trim()) ?? '';
    const site = SITES[post.site] ?? '';
    const user = clean(post.user) || clean(post.site);
    const tokens = {
      site: clean(site),
      user,
      name: clean(post.name) || user,
      date: formatDate(post.createdAt) ?? '',
      text: shorten(clean(firstLine.replace(/https?:\/\/\S+/g, ' ')), settings.textLength),
      id: clean(post.id),
    };
    const name = settings.nameTemplate
      .split('/')
      .map((segment) =>
        clean(segment.replace(/\{(\w+)\}/g, (_, key) => tokens[key] ?? ''))
          .replace(/(\s-){2,}/g, ' -')
          .replace(/^(?:-\s*)+|(?:\s*-)+$/g, ''),
      )
      .filter(Boolean)
      .join('/');
    return name || clean(post.id) || 'download';
  }

  // Grabbit/Instagram/<file>, or Grabbit/<file> without site folders.
  function rootPath(settings, site, file) {
    if (settings.folderMode === 'none') return file;
    const root = cleanPath(settings.rootFolder) || DEFAULTS.rootFolder;
    return settings.siteFolders && SITES[site] ? `${root}/${SITES[site]}/${file}` : `${root}/${file}`;
  }

  // A folder per post (always, or in 'auto' only when saving several files):
  //   Grabbit/X/<name>/01.jpg
  // Otherwise the files sit side by side, named after the post:
  //   Grabbit/X/<name> - 01.jpg, or Grabbit/X/<name>.jpg for a single file.
  // `label` is the file's number ('01'), 'text', or '' for a lone file.
  function postPath(settings, post, label, ext, fileCount) {
    const name = postName(settings, post);
    const folder = settings.folderMode === 'post' || (settings.folderMode === 'auto' && fileCount > 1);
    if (folder) return rootPath(settings, post.site, `${name}/${label || '01'}.${ext}`);
    return rootPath(settings, post.site, `${name}${label ? ` - ${label}` : ''}.${ext}`);
  }

  return {
    SITES,
    DEFAULTS,
    siteSetting,
    normalize,
    load,
    historyKey,
    getHistory,
    markDownloaded,
    clearHistory,
    clean,
    formatDate,
    postName,
    rootPath,
    postPath,
  };
})();
