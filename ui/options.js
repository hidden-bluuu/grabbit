// Made-up posts, so the example follows the settings as they are edited.
const SAMPLE = {
  site: 'instagram',
  id: 'DAbC123xyz',
  user: 'natgeo',
  name: 'National Geographic',
  createdAt: Date.now(),
  text: 'Sunrise over the Dolomites 🌄 #travel\nSecond line',
};
const SINGLE = { site: 'reddit', id: '1h2x3yz', user: 'skywatcher', name: 'r/pics', createdAt: Date.now(), text: 'Northern lights over Bled' };

const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------ example

// Where an Instagram post with a photo and a video, and a Reddit post with
// one photo, would be saved.
function showExample(settings) {
  const files = [
    ['01', 'jpg'],
    ['02', 'mp4'],
  ];
  if (settings.saveText) files.push(['text', 'txt']);
  const paths = files.map(([label, ext]) => GB.postPath(settings, SAMPLE, label, ext, files.length));
  paths.push(GB.postPath(settings, SINGLE, '', 'jpg', 1));
  $('preview').replaceChildren(
    ...paths.map((path) => {
      const item = document.createElement('li');
      item.textContent = `Downloads/${path}`;
      return item;
    }),
  );
}

// ------------------------------------------------- settings that depend on others

function setOff(row, off) {
  row.classList.toggle('is-off', off);
  for (const control of row.querySelectorAll('input, select')) control.disabled = off;
}

function showDependents(settings) {
  // The main folder and the site folders mean nothing when files go straight into Downloads.
  const noFolder = settings.folderMode === 'none';
  setOff($('root-row'), noFolder);
  setOff($('site-folders'), noFolder);
  setOff($('position-row'), !settings.showButton);
  const length = settings.textLength;
  $('text-length-value').textContent = length === 0 ? 'None' : `${length} chars`;
}

bindSettings({
  onChange(settings) {
    showExample(settings);
    showDependents(settings);
  },
});

// ------------------------------------------------------------------- tags

// Tags drop into the file name at the cursor, with " - " between them and
// whatever they would otherwise run into.
const template = $('name-template');
for (const chip of document.querySelectorAll('[data-token]')) {
  chip.addEventListener('click', () => {
    const { selectionStart: start, selectionEnd: end, value } = template;
    const before = value.slice(0, start);
    const after = value.slice(end);
    const lead = before && !/[\s/-]$/.test(before) ? ' - ' : '';
    const tail = after && !/^[\s/-]/.test(after) ? ' - ' : '';
    template.focus();
    template.setRangeText(lead + chip.dataset.token + tail, start, end, 'end');
    if (tail) template.setSelectionRange(template.selectionStart - tail.length, template.selectionStart - tail.length);
    template.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

// ---------------------------------------------------------------- history

async function showHistoryCount() {
  const count = Object.keys(await GB.getHistory()).length;
  $('history-count').textContent =
    count === 0 ? 'No posts remembered' : `${count.toLocaleString('en')} ${count === 1 ? 'post' : 'posts'} remembered`;
  $('clear-history').disabled = count === 0;
}

$('clear-history').addEventListener('click', () => GB.clearHistory());
chrome.storage.onChanged.addListener((_changes, area) => {
  if (area === 'local') showHistoryCount();
});
showHistoryCount();

// --------------------------------------------------------------- shortcut

async function showShortcut() {
  const commands = await chrome.commands.getAll();
  const shortcut = commands.find((c) => c.name === 'download-post')?.shortcut ?? '';
  $('keys').textContent = shortcut || 'Not set';
}
showShortcut();

// Extensions can't link to chrome:// pages, but they can open them. Firefox
// can't open them at all and has its own call instead.
$('change-shortcut').addEventListener('click', () => {
  if (chrome.commands.openShortcutSettings) chrome.commands.openShortcutSettings();
  else chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

// ------------------------------------------------------------------ about

$('version').textContent = `Version ${chrome.runtime.getManifest?.().version ?? ''}`.trim();

$('reset').addEventListener('click', async () => {
  if (!confirm('Reset all settings to their defaults? Your download history is kept.')) return;
  await chrome.storage.sync.clear();
  location.reload();
});

// ------------------------------------------------------------ page chrome

// A line under the top bar once the page has scrolled, from a 1px marker at
// the top instead of code on every scroll event.
const marker = document.createElement('div');
marker.setAttribute('aria-hidden', 'true');
marker.style.cssText = 'position:absolute;top:0;left:0;width:1px;height:1px;pointer-events:none';
document.body.prepend(marker);
new IntersectionObserver(([entry]) => {
  document.querySelector('.toolbar').classList.toggle('is-stuck', !entry.isIntersecting);
}).observe(marker);

// The menu marks the section in view: the last one whose top has passed a
// third of the way down the window, or the last section at the very bottom.
const menuLinks = new Map([...document.querySelectorAll('.menu a')].map((a) => [a.hash.slice(1), a]));
const sections = [...menuLinks.keys()].map($);

function markSection() {
  let current = sections[0];
  for (const section of sections) if (section.getBoundingClientRect().top <= innerHeight / 3) current = section;
  if (innerHeight + scrollY >= document.documentElement.scrollHeight - 2) current = sections.at(-1);
  for (const [id, link] of menuLinks) {
    if (id === current.id) link.setAttribute('aria-current', 'true');
    else link.removeAttribute('aria-current');
  }
}

let markTimer = 0;
window.addEventListener(
  'scroll',
  () => {
    markTimer ||= setTimeout(() => {
      markTimer = 0;
      markSection();
    }, 50);
  },
  { passive: true },
);
window.addEventListener('hashchange', markSection);
window.addEventListener('load', markSection);
markSection();
