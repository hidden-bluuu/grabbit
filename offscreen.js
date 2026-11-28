// Chrome only. The background asks this hidden page to join a video with its
// sound, because only a page can turn the result into a blob: URL that
// chrome.downloads can save. The URL is freed once the download is done.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return;

  if (msg.type === 'merge') {
    GBMerge.run(msg.job).then(
      (result) =>
        sendResponse(
          result.blob ? { ok: true, url: URL.createObjectURL(result.blob) } : { ok: true, url: result.url, silent: true },
        ),
      (err) => sendResponse({ ok: false, error: String(err?.message ?? err) }),
    );
    return true;
  }

  if (msg.type === 'revoke' && typeof msg.url === 'string' && msg.url.startsWith('blob:')) {
    URL.revokeObjectURL(msg.url);
  }
});
