// Runs inside the page itself (not the content script's isolated world), from
// before Threads' own code starts, so it sees the data Threads loads: the
// posts built into the HTML and every API response after that. It keeps only
// the media of each post and hands those small records to content.js.
(() => {
  const MAX_POSTS = 3000;
  const API_RE = /\/graphql\/|\/api\//;
  const posts = new Map();

  function publish(records) {
    if (!records.length) return;
    document.dispatchEvent(new CustomEvent('gb-threads:posts', { detail: JSON.stringify(records) }));
  }

  // content.js says hello when it starts, in case it missed earlier posts.
  document.addEventListener('gb-threads:hello', () => publish([...posts.values()]));

  function ingest(json) {
    let records;
    try {
      records = GBThreadsParse.fromJson(json).filter((post) => post.media.length);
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

  // Plain JSON, JSON behind Meta's "for (;;);" guard, or one JSON document per line.
  function ingestText(text) {
    if (typeof text !== 'string' || text.length < 2) return;
    if (!text.includes('image_versions2') && !text.includes('video_versions')) return;
    const body = text.replace(/^for \(;;\);/, '');
    try {
      ingest(JSON.parse(body));
      return;
    } catch {}
    for (const line of body.split('\n')) {
      if (!line.trim().startsWith('{')) continue;
      try {
        ingest(JSON.parse(line));
      } catch {}
    }
  }

  // --- Posts built into the HTML -------------------------------------------
  const readScripts = new WeakSet();

  function readScript(script) {
    if (readScripts.has(script) || script.type !== 'application/json') return;
    readScripts.add(script);
    ingestText(script.textContent);
  }

  // While the HTML is still arriving a script can be caught half-written, so
  // those wait for DOMContentLoaded; the observer is for ones added later.
  new MutationObserver((records) => {
    if (document.readyState === 'loading') return;
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeName === 'SCRIPT') queueMicrotask(() => readScript(node));
      }
    }
  }).observe(document, { childList: true, subtree: true });

  document.addEventListener('DOMContentLoaded', () => {
    for (const script of document.querySelectorAll('script[type="application/json"]')) readScript(script);
  });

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
