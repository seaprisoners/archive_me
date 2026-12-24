import { Theme } from './theme.js';
import { Api } from './Api.js';

export class SettingsModal {
  #modal;

  constructor({ modal, closeButton, forgetButton, confirmDialog }) {
    this.#modal = modal;

    for (const radio of modal.querySelectorAll('input[name="theme"]')) {
      radio.addEventListener('change', () => {
        Theme.set(radio.value);
      });
    }
    closeButton.addEventListener('click', () => {
      this.close();
    });
    modal.addEventListener('click', (event) => {
      if (event.target === modal) {
        this.close();
      }
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !modal.hidden) {
        this.close();
      }
    });

    forgetButton.addEventListener('click', async () => {
      const answer = await confirmDialog.ask({
        title: 'Delete all your data?',
        text: 'Every archived message you wrote, in every server, will be deleted, and you will not be archived again. This cannot be undone.',
        confirmLabel: 'Delete everything',
      });
      if (answer === null) {
        return;
      }
      try {
        await Api.post('/api/me/forget');
        window.location.href = '/';
      } catch (error) {
        await confirmDialog.ask({ title: 'Could not delete your data', text: error.message, confirmLabel: 'OK' });
      }
    });
  }

  open() {
    for (const radio of this.#modal.querySelectorAll('input[name="theme"]')) {
      radio.checked = radio.value === Theme.current;
    }
    this.#modal.hidden = false;
  }

  close() {
    this.#modal.hidden = true;
  }
}
