const STORAGE_KEY = 'archive-theme';
const THEMES = ['dark', 'light'];

export class Theme {
  static get current() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (THEMES.includes(saved)) {
        return saved;
      }
      return 'dark';
    } catch {
      return 'dark';
    }
  }

  static set(theme) {
    if (!THEMES.includes(theme)) {
      return;
    }
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      return;
    }
  }
}

document.documentElement.dataset.theme = Theme.current;
