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

  ask({ title, text, confirmLabel, askReason = false }) {
    this.#title.textContent = title;
    this.#text.textContent = text;
    this.#ok.textContent = confirmLabel;
    this.#reasonBox.hidden = !askReason;
    this.#reasonInput.value = '';
    this.#modal.hidden = false;
    (askReason ? this.#reasonInput : this.#cancel).focus();

    return new Promise((resolve) => {
      const finish = (answer) => {
        this.#modal.hidden = true;
        this.#ok.removeEventListener('click', yes);
        this.#cancel.removeEventListener('click', no);
        document.removeEventListener('keydown', onKey);
        resolve(answer);
      };
      const yes = () => finish({ reason: this.#reasonInput.value.trim() || null });
      const no = () => finish(null);
      const onKey = (event) => event.key === 'Escape' && finish(null);

      this.#ok.addEventListener('click', yes);
      this.#cancel.addEventListener('click', no);
      document.addEventListener('keydown', onKey);
    });
  }
}
