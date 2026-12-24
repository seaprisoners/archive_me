import { showAvatar } from './dom.js';

export class UserPanel {
  #avatar;
  #displayName;
  #username;

  constructor({ avatar, displayName, username, settingsButton, onSettings }) {
    this.#avatar = avatar;
    this.#displayName = displayName;
    this.#username = username;
    settingsButton.addEventListener('click', onSettings);
  }

  show(user) {
    showAvatar(this.#avatar, user.avatarUrl);
    this.#displayName.textContent = user.displayName;
    this.#username.textContent = user.username;
  }
}
