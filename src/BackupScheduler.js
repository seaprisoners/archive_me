import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const BACKUP_FILE = /^archive-\d{4}-\d{2}-\d{2}\.db$/;

export class BackupScheduler {
  #database;
  #folder;
  #keep;

  constructor(database, { folder, keep = 7 }) {
    this.#database = database;
    this.#folder = folder;
    this.#keep = keep;
  }

  async runIfDue(now = new Date()) {
    mkdirSync(this.#folder, { recursive: true });
    const path = join(this.#folder, `archive-${now.toISOString().slice(0, 10)}.db`);
    if (existsSync(path)) return false;

    await this.#database.backupTo(path);
    this.#removeOldBackups();
    return true;
  }

  #removeOldBackups() {
    const backups = readdirSync(this.#folder).filter((name) => BACKUP_FILE.test(name)).sort();
    for (const old of backups.slice(0, -this.#keep)) rmSync(join(this.#folder, old));
  }
}
