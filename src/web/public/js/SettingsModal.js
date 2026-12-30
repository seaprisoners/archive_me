import { Api } from './Api.js';

export class SettingsModal {
  #modal;

  constructor({ modal, closeButton, forgetButton, confirmDialog }) {
    this.#modal = modal;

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
      const confirmed = await confirmDialog.ask({
        title: 'Delete all your data?',
        text: 'Every archived message you wrote, in every server, will be deleted, and you will not be archived again. This cannot be undone.',
        confirmLabel: 'Delete everything',
      });
      if (!confirmed) {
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
    this.#modal.hidden = false;
  }

  close() {
    this.#modal.hidden = true;
  }
}
