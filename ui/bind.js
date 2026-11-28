// Wires every [data-setting] control on a page to extension storage: fills it
// from the saved value, then saves changes as they happen. Text fields,
// numbers and sliders are debounced to stay under the sync write quota.
async function bindSettings({ onChange, onSaved } = {}) {
  const controls = [...document.querySelectorAll('[data-setting]')];
  const settings = await GB.load();
  const pending = {};
  let timer;

  for (const el of controls) {
    const value = settings[el.dataset.setting];
    if (el.type === 'checkbox') el.checked = Boolean(value);
    else if (el.type === 'radio') el.checked = el.value === value;
    else el.value = value;
  }
  onChange?.(settings);
  markReady();

  async function flush() {
    clearTimeout(timer);
    const batch = { ...pending };
    for (const key of Object.keys(batch)) delete pending[key];
    await chrome.storage.sync.set(batch);
    onSaved?.();
  }

  for (const el of controls) {
    const numeric = el.type === 'number' || el.type === 'range';
    const typed = el.type === 'text' || numeric;
    el.addEventListener(typed ? 'input' : 'change', () => {
      if (el.type === 'radio' && !el.checked) return;
      if (el.type === 'number' && el.value === '') return; // mid-edit; keep the old value
      const key = el.dataset.setting;
      if (el.type === 'checkbox') settings[key] = el.checked;
      else if (numeric) settings[key] = Number(el.value);
      else settings[key] = el.value;
      pending[key] = settings[key];
      onChange?.(GB.normalize(settings));
      clearTimeout(timer);
      if (typed) timer = setTimeout(flush, 400);
      else flush();
    });
  }
}

// Lets theme.css animate controls once they show the saved values.
function markReady() {
  setTimeout(() => document.documentElement.classList.add('is-ready'), 50);
}
