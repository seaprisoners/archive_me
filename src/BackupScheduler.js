import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const BACKUP_FILE = /^archive-\d{4}-\d{2}-\d{2}\.db$/;

export class BackupScheduler {
  #database;
  #folder;
  #keep;

  constructor(database, { folder, keep }) {
    this.#database = database;
    this.#folder = folder;
    this.#keep = 7;
    if (Number.isInteger(keep) && keep > 0) {
      this.#keep = keep;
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
      return false;
    }

    const unfinished = `${path}.unfinished`;
    rmSync(unfinished, { force: true });
    await this.#database.backupTo(unfinished);
    renameSync(unfinished, path);
    this.#removeOldBackups();
    return true;
  }

  #removeOldBackups() {
    const backups = [];
    for (const name of readdirSync(this.#folder)) {
      if (BACKUP_FILE.test(name)) {
        backups.push(name);
      }
    }
    backups.sort();

    const tooMany = backups.length - this.#keep;
    for (let i = 0; i < tooMany; i++) {
      rmSync(join(this.#folder, backups[i]));
    }
  }
}
