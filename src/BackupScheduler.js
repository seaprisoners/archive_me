import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const BACKUP_FILE = /^archive-(\d{4}-\d{2}-\d{2})\.db(\.unfinished)?$/;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export class BackupScheduler {
  #database;
  #folder;
  #days;

  constructor(database, { folder, days }) {
    this.#database = database;
    this.#folder = folder;
    this.#days = 7;
    if (Number.isInteger(days) && days > 0) {
      this.#days = days;
    }
  }

  async runIfDue(now) {
    let today = new Date();
    if (now !== undefined) {
      today = now;
    }

    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    const day = today.toISOString().slice(0, 10);
    const path = join(this.#folder, `archive-${day}.db`);
    if (existsSync(path)) {
      this.#removeOldBackups(today);
      return false;
    }

    const unfinished = `${path}.unfinished`;
    rmSync(unfinished, { force: true });
    await this.#database.backupTo(unfinished);
    renameSync(unfinished, path);
    this.#removeOldBackups(today);
    return true;
  }

  #removeOldBackups(today) {
    const lastExpiredDay = new Date(today.getTime() - this.#days * ONE_DAY_MS).toISOString().slice(0, 10);
    for (const name of readdirSync(this.#folder)) {
      const match = BACKUP_FILE.exec(name);
      if (match !== null && match[1] <= lastExpiredDay) {
        rmSync(join(this.#folder, name), { force: true });
      }
    }
  }
}
