// Apply the saved or OS colour scheme before the first paint. The toggle and
// accessible labels live in app.js so they follow the selected language.
(() => {
  const key = 'surf.theme';
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  const storedPreference = () => {
    try {
      const saved = localStorage.getItem(key);
      if (saved === 'dark' || saved === 'light') return saved;
    } catch { /* tab-only */ }
    return 'system';
  };
  let preference = storedPreference();
  const apply = () => {
    const theme = preference === 'system' ? (system.matches ? 'dark' : 'light') : preference;
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  };
  apply();
  // Shortcut hints read ⌘ on Apple keyboards and Ctrl elsewhere.
  if (/Mac|iP/.test(navigator.platform)) document.documentElement.classList.add('mac');
  system.addEventListener('change', () => {
    // The toggle in core.js persists explicit choices. Re-read them here so a
    // stale 'system' snapshot cannot override the chosen theme on OS changes.
    preference = storedPreference();
    apply();
  });
})();
