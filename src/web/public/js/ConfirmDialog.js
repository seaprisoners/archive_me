export class ConfirmDialog {
  #modal;
  #title;
  #text;
  #ok;
  #cancel;

  constructor({ modal, title, text, ok, cancel }) {
    this.#modal = modal;
    this.#title = title;
    this.#text = text;
    this.#ok = ok;
    this.#cancel = cancel;
  }

  ask({ title, text, confirmLabel }) {
    this.#title.textContent = title;
    this.#text.textContent = text;
    this.#ok.textContent = confirmLabel;
    this.#modal.hidden = false;
    this.#cancel.focus();

    return new Promise((resolve) => {
      const finish = (answer) => {
        this.#modal.hidden = true;
        this.#ok.removeEventListener('click', onYes);
        this.#cancel.removeEventListener('click', onNo);
        document.removeEventListener('keydown', onKey);
        resolve(answer);
      };
      const onYes = () => {
        finish(true);
      };
      const onNo = () => {
        finish(false);
      };
      const onKey = (event) => {
        if (event.key === 'Escape') {
          finish(false);
        }
      };

      this.#ok.addEventListener('click', onYes);
      this.#cancel.addEventListener('click', onNo);
      document.addEventListener('keydown', onKey);
    });
  }
}
