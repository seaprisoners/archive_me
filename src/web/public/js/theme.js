const STORAGE_KEY = 'archive-theme';
const THEMES = new Set(['dark', 'light']);

export class Theme {
  static get current() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return THEMES.has(saved) ? saved : 'dark';
    } catch {
      return 'dark';
    }
  }

  static set(theme) {
    if (!THEMES.has(theme)) return;
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      return;
    }
  }
}

document.documentElement.dataset.theme = Theme.current;
