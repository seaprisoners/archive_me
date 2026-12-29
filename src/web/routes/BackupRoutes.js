import { Router } from 'express';
import { isSnowflake, RateLimiter } from '../security.js';

const BACKUPS_PER_HOUR = 10;
const BACKUPS_AT_ONCE = 3;
const ONE_HOUR_MS = 60 * 60 * 1000;
const GIVE_UP_AFTER_MS = 5 * 60 * 1000;

function readTimeZone(value) {
  if (value === undefined) {
    return 'UTC';
  }
  if (typeof value !== 'string' || value.length > 60) {
    return null;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return value;
  } catch {
    return null;
  }
}

function fileName(guild, timeZone) {
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: timeZone }).format(new Date());
  const name = guild.name.replace(/[^A-Za-z0-9]+/g, '-').slice(0, 40);
  return `archive-me-${name}-${day}.zip`;
}

export class BackupRoutes {
  #database;
  #access;
  #backup;
  #limiter = new RateLimiter({ limit: BACKUPS_PER_HOUR, windowMs: ONE_HOUR_MS });
  #running = 0;

  constructor({ database, access, backup }) {
    this.#database = database;
    this.#access = access;
    this.#backup = backup;
  }

  get router() {
    const router = Router();
    router.get('/guilds/:guildId/backup', (req, res) => this.#download(req, res));
    return router;
  }

  async #download(req, res) {
    const guildId = req.params.guildId;
    const timeZone = readTimeZone(req.query.tz);
    if (!isSnowflake(guildId) || timeZone === null) {
      res.status(400).json({ error: 'Invalid backup request.' });
      return;
    }
    const role = await this.#access.getRole(guildId, req.user.userId);
    const guild = this.#database.getGuild(guildId);
    if (!role.isOwner || guild === null) {
      res.status(404).json({ error: 'Not found.' });
      return;
    }
    if (this.#running >= BACKUPS_AT_ONCE || !this.#limiter.isAllowed(req.user.userId)) {
      res.status(429).json({ error: 'Too many backups right now. Try again later.' });
      return;
    }

    this.#running = this.#running + 1;
    try {
      res.set('Content-Type', 'application/zip');
      res.set('Content-Disposition', `attachment; filename="${fileName(guild, timeZone)}"`);
      res.setTimeout(GIVE_UP_AFTER_MS, () => {
        res.destroy();
      });
      await this.#backup.write(guild, timeZone, res);
      res.end();
    } catch (error) {
      if (!res.destroyed) {
        console.error('[web] a backup download failed:', error.message);
        res.destroy();
      }
    } finally {
      this.#running = this.#running - 1;
    }
  }
}
