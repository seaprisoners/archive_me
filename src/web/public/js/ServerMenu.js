export class ServerMenu {
  #button;
  #menu;
  #nameText;
  #settingsButton;

  constructor({ button, nameText, menu, analyticsButton, settingsButton, onAnalytics, onSettings }) {
    this.#button = button;
    this.#menu = menu;
    this.#nameText = nameText;
    this.#settingsButton = settingsButton;

    button.addEventListener('click', (event) => {
      event.stopPropagation();
      this.#setOpen(menu.hidden);
    });
    analyticsButton.addEventListener('click', () => {
      this.#setOpen(false);
      onAnalytics();
    });
    settingsButton.addEventListener('click', () => {
      this.#setOpen(false);
      onSettings();
    });
    document.addEventListener('click', (event) => {
      if (!menu.contains(event.target)) {
        this.#setOpen(false);
      }
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        this.#setOpen(false);
      }
    });
  }

  show(guild, canOpenSettings) {
    this.#nameText.textContent = guild.name;
    this.#button.hidden = false;
    this.#settingsButton.hidden = !canOpenSettings;
    this.#setOpen(false);
  }

  #setOpen(open) {
    this.#menu.hidden = !open;
    this.#button.setAttribute('aria-expanded', String(open));
  }
}
