const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export class ProfilePictures {
  #client;
  #database;
  #lastRun = 0;
  #running = false;

  constructor(client, database) {
    this.#client = client;
    this.#database = database;
  }

  async refreshIfDue() {
    const now = Date.now();
    if (this.#running || now - this.#lastRun < ONE_DAY_MS) {
      return;
    }
    this.#running = true;
    this.#lastRun = now;
    for (const userId of this.#database.getUserIds()) {
      await this.#refreshOne(userId);
    }
    this.#running = false;
  }

  async #refreshOne(userId) {
    try {
      const user = await this.#client.users.fetch(userId, { force: true, cache: false });
      this.#database.updateAvatar(userId, user.avatar);
    } catch {
      return;
    }
  }
}
