const ALLOWED_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
const REFRESH_EARLY_MS = 60 * 60 * 1000;
const BATCH_SIZE = 50;

export class AttachmentLinks {
  #client;
  #database;

  constructor(client, database) {
    this.#client = client;
    this.#database = database;
  }

  static isSafe(url) {
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'https:' && ALLOWED_HOSTS.has(parsed.hostname);
    } catch {
      return false;
    }
  }

  static isSafeEmbed(url) {
    try {
      const parsed = new URL(url);
      const discordProxy = parsed.hostname === 'cdn.discordapp.com' || parsed.hostname.endsWith('.discordapp.net');
      return parsed.protocol === 'https:' && discordProxy;
    } catch {
      return false;
    }
  }

  static expiresAt(url) {
    const hex = new URL(url).searchParams.get('ex');
    return hex && /^[0-9a-f]+$/i.test(hex) ? Number.parseInt(hex, 16) * 1000 : Infinity;
  }

  async prepare(messages) {
    for (const message of messages) {
      message.attachments = message.attachments.filter((file) => AttachmentLinks.isSafe(file.url));
      message.embeds = (message.embeds ?? []).filter((embed) => AttachmentLinks.isSafeEmbed(embed.url));
    }

    const stale = messages
      .flatMap((message) => message.attachments)
      .filter((file) => AttachmentLinks.expiresAt(file.url) < Date.now() + REFRESH_EARLY_MS);

    for (let start = 0; start < stale.length; start += BATCH_SIZE) {
      await this.#refreshBatch(stale.slice(start, start + BATCH_SIZE));
    }
  }

  async #refreshBatch(files) {
    try {
      const response = await this.#client.rest.post('/attachments/refresh-urls', {
        body: { attachment_urls: files.map((file) => file.url) },
      });
      const freshByOriginal = new Map(response.refreshed_urls.map((entry) => [entry.original, entry.refreshed]));

      for (const file of files) {
        const fresh = freshByOriginal.get(file.url);
        if (!fresh || !AttachmentLinks.isSafe(fresh)) continue;
        file.url = fresh;
        this.#database.updateAttachmentUrl(file.id, fresh);
      }
    } catch (error) {
      console.error('[web] refreshing attachment links failed:', error.message);
    }
  }
}
