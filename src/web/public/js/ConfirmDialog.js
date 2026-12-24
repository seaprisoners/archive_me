export class ConfirmDialog {
  #modal;
  #title;
  #text;
  #reasonBox;
  #reasonInput;
  #ok;
  #cancel;

  constructor({ modal, title, text, reasonBox, reasonInput, ok, cancel }) {
    this.#modal = modal;
    this.#title = title;
    this.#text = text;
    this.#reasonBox = reasonBox;
    this.#reasonInput = reasonInput;
    this.#ok = ok;
    this.#cancel = cancel;
  }

  ask({ title, text, confirmLabel, askReason }) {
    this.#title.textContent = title;
    this.#text.textContent = text;
    this.#ok.textContent = confirmLabel;
    this.#reasonBox.hidden = askReason !== true;
    this.#reasonInput.value = '';
    this.#modal.hidden = false;
    if (askReason === true) {
      this.#reasonInput.focus();
    } else {
      this.#cancel.focus();
    }

    return new Promise((resolve) => {
      const finish = (answer) => {
        this.#modal.hidden = true;
        this.#ok.removeEventListener('click', onYes);
        this.#cancel.removeEventListener('click', onNo);
        document.removeEventListener('keydown', onKey);
        resolve(answer);
      };
      const onYes = () => {
        let reason = this.#reasonInput.value.trim();
        if (reason === '') {
          reason = null;
        }
        finish({ reason: reason });
      };
      const onNo = () => {
        finish(null);
      };
      const onKey = (event) => {
        if (event.key === 'Escape') {
          finish(null);
        }
      };

      this.#ok.addEventListener('click', onYes);
      this.#cancel.addEventListener('click', onNo);
      document.addEventListener('keydown', onKey);
    });
  }
}
