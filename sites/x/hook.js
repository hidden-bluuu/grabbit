// Runs inside the page itself (not the content script's isolated world), from
// before X's own code starts, so it sees the data X loads: the posts built into
// the HTML on first load and every API response after that. It keeps only the
// media of each post and hands those small records to content.js.
(() => {
  const MAX_POSTS = 3000;
  const API_RE = /\/graphql\/|\/i\/api\/|\/\/api\.(?:x|twitter)\.com\//;
  const posts = new Map();

  function publish(records) {
    if (!records.length) return;
    document.dispatchEvent(new CustomEvent('gb-x:posts', { detail: JSON.stringify(records) }));
  }

  // content.js says hello when it starts, in case it missed earlier posts.
  document.addEventListener('gb-x:hello', () => publish([...posts.values()]));

  function ingest(json) {
    let records;
    try {
      records = GBXParse.fromApi(json).filter((post) => post.media.length || post.quotedId);
    } catch {
      return;
    }
    for (const post of records) {
      posts.delete(post.id);
      posts.set(post.id, post);
    }
    while (posts.size > MAX_POSTS) posts.delete(posts.keys().next().value);
    publish(records);
  }

  // Plain JSON, or a multipart response with one JSON document per part.
  function ingestText(text) {
    if (typeof text !== 'string' || text.length < 2) return;
    try {
      ingest(JSON.parse(text));
      return;
    } catch {}
    for (const part of text.split(/\r?\n--[^\r\n]*/)) {
      const start = part.indexOf('{');
      const end = part.lastIndexOf('}');
      if (start < 0 || end <= start) continue;
      try {
        ingest(JSON.parse(part.slice(start, end + 1)));
      } catch {}
    }
  }

  // --- Posts built into the HTML -------------------------------------------
  // The server renders the first posts and ships their data as JSON strings
  // inside inline scripts, which delete themselves once they have run. They are
  // read as they leave the page; whatever stays is read when parsing ends.
  const LITERAL_RE = /"(\{\\"(?:[^"\\]|\\.)*)"/g;
  const readScripts = new WeakSet();

  // A JS string literal is JSON apart from a few escapes (\x3C, \').
  function decodeLiteral(body) {
    const json = body.replace(/\\(x[0-9a-fA-F]{2}|[\s\S])/g, (all, esc) => {
      if (esc.length === 3) return `\\u00${esc.slice(1)}`;
      if (esc === "'") return "'";
      if (esc === '\n') return '';
      if (esc === 'v') return '\\u000b';
      if (esc === '0') return '\\u0000';
      return all;
    });
    return JSON.parse(`"${json}"`);
  }

  function readScript(script) {
    if (readScripts.has(script) || script.src) return;
    readScripts.add(script);
    const text = script.textContent;
    if (!text || !text.includes('rest_id')) return;
    for (const match of text.matchAll(LITERAL_RE)) {
      if (!match[1].includes('rest_id')) continue;
      try {
        ingest(JSON.parse(decodeLiteral(match[1])));
      } catch {}
    }
  }

  const scriptWatcher = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.removedNodes) if (node.nodeName === 'SCRIPT') readScript(node);
    }
  });
  scriptWatcher.observe(document, { childList: true, subtree: true });
  document.addEventListener('DOMContentLoaded', () => {
    for (const script of document.scripts) readScript(script);
  });
  // Later pages arrive through the API, so the watcher can stop after load.
  window.addEventListener('load', () => setTimeout(() => scriptWatcher.disconnect(), 5000));

  // --- API responses --------------------------------------------------------
  const xhrUrls = new WeakMap();
  const { open, send } = XMLHttpRequest.prototype;

  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      xhrUrls.set(this, String(url));
    } catch {}
    return open.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function () {
    if (API_RE.test(xhrUrls.get(this) ?? '')) this.addEventListener('load', onXhrLoad);
    return send.apply(this, arguments);
  };

  function onXhrLoad() {
    try {
      if (this.responseType === '' || this.responseType === 'text') ingestText(this.responseText);
      else if (this.responseType === 'json' && this.response) ingest(this.response);
    } catch {}
  }

  const nativeFetch = window.fetch;
  window.fetch = function (input) {
    const promise = nativeFetch.apply(this, arguments);
    try {
      const url = input instanceof Request ? input.url : String(input);
      if (API_RE.test(url)) {
        promise.then(
          (response) => {
            if (response.ok) response.clone().text().then(ingestText, () => {});
          },
          () => {},
        );
      }
    } catch {}
    return promise;
  };
})();
