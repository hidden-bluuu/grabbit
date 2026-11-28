const downloadButton = document.getElementById('download');
const downloadLabel = document.getElementById('download-label');
const copyButton = document.getElementById('copy-command');
const copyLabel = document.getElementById('copy-label');
const siteChip = document.getElementById('site');
const siteName = document.getElementById('site-name');
const hint = document.getElementById('hint');
const preview = document.getElementById('preview');
const COPY_LABEL = 'Copy yt-dlp';

// Made-up post, so the example under the folder choices follows the user's settings.
const SAMPLE = { site: 'instagram', id: 'ABC123', user: 'user', name: 'User', createdAt: Date.now(), text: 'Sunset at the lake' };

function showPreview(settings) {
  const lines =
    settings.folderMode === 'auto'
      ? [
          ['One file', GB.postPath(settings, SAMPLE, '', 'jpg', 1)],
          ['Several files', GB.postPath(settings, SAMPLE, '01', 'jpg', 2)],
        ]
      : [['', GB.postPath(settings, SAMPLE, '01', 'jpg', 2)]];
  preview.replaceChildren(
    ...lines.map(([label, path]) => {
      const item = document.createElement('li');
      if (label) {
        const name = document.createElement('b');
        name.textContent = label;
        item.append(name);
      }
      item.append(path);
      return item;
    }),
  );
}

bindSettings({ onChange: showPreview });

function showHint(text) {
  hint.textContent = text;
  hint.hidden = false;
}

async function activeTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id;
}

// The content scripts only run on the supported sites (and only in tabs loaded
// after the extension), so no answer means there is nothing to download here.
activeTabId()
  .then((id) => chrome.tabs.sendMessage(id, { type: 'status' }))
  .catch(() => null)
  .then((status) => {
    if (!status) {
      showHint('Open Instagram, X, Threads, Reddit or YouTube to download. Refresh the page if it is already open.');
      return;
    }
    siteName.textContent = GB.SITES[status.site] ?? status.site;
    siteChip.hidden = false;
    if (status.disabled) {
      siteChip.classList.add('is-off');
      siteChip.title = 'Turned off for this site';
      showHint(`Grabbit is turned off for ${GB.SITES[status.site]}. Turn it on under All settings → Sites.`);
      return;
    }
    if (status.command) {
      copyButton.hidden = false;
      copyButton.dataset.command = status.command;
      copyLabel.textContent = COPY_LABEL;
    }
    if (!status.postId) {
      showHint(status.hint ?? 'Open a post first.');
      return;
    }
    downloadButton.disabled = false;
    // Beside the copy button there is only room for a short label.
    if (status.command) {
      downloadLabel.textContent = 'Thumbnail';
      downloadButton.title = status.label ?? 'Download the thumbnail';
      copyButton.title = 'Copy a yt-dlp command that downloads this video';
    } else if (status.label) downloadLabel.textContent = status.label;
    else if (status.summary) downloadLabel.textContent = `Download ${status.summary}`;
    if (status.downloadedAt) {
      downloadLabel.textContent = 'Download again';
      const what = status.summary && !status.label ? `its ${status.summary}` : 'this post';
      showHint(`You downloaded ${what} on ${GB.formatDate(status.downloadedAt)}.`);
    } else if (status.command) {
      showHint('For the video itself, run the command with yt-dlp.');
    }
  });

// Progress shows on the page and on the toolbar badge, so the popup can get out of the way.
downloadButton.addEventListener('click', async () => {
  await chrome.tabs.sendMessage(await activeTabId(), { type: 'download-open-post' }).catch(() => {});
  window.close();
});

copyButton.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(copyButton.dataset.command);
    copyLabel.textContent = 'Copied';
  } catch {
    copyLabel.textContent = "Couldn't copy";
  }
  setTimeout(() => (copyLabel.textContent = COPY_LABEL), 1600);
});

document.getElementById('settings').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
  window.close();
});

document.getElementById('open-folder').addEventListener('click', () => {
  chrome.downloads.showDefaultFolder();
  window.close();
});
