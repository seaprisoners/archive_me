export class UserPanel {
  constructor({ avatar, displayName, username, settingsButton, onSettings }) {
    this.avatar = avatar;
    this.displayName = displayName;
    this.username = username;
    settingsButton.addEventListener('click', onSettings);
  }

  show(user) {
    this.avatar.src = user.avatarUrl;
    this.displayName.textContent = user.displayName;
    this.username.textContent = user.username;
  }
}
