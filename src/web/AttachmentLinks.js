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

    const links = messages.flatMap((message) => [
      ...message.attachments.map((file) => ({
        item: file,
        isSafe: AttachmentLinks.isSafe,
        save: (fresh) => this.#database.updateAttachmentUrl(file.id, fresh),
      })),
      ...message.embeds.map((embed) => ({
        item: embed,
        isSafe: AttachmentLinks.isSafeEmbed,
        save: (fresh) => this.#database.updateEmbedUrl(embed.messageId, embed.position, fresh),
      })),
    ]);
    const stale = links.filter((link) => AttachmentLinks.expiresAt(link.item.url) < Date.now() + REFRESH_EARLY_MS);

    for (let start = 0; start < stale.length; start += BATCH_SIZE) {
      await this.#refreshBatch(stale.slice(start, start + BATCH_SIZE));
    }
  }

  async #refreshBatch(links) {
    try {
      const response = await this.#client.rest.post('/attachments/refresh-urls', {
        body: { attachment_urls: links.map((link) => link.item.url) },
      });
      const freshByOriginal = new Map(response.refreshed_urls.map((entry) => [entry.original, entry.refreshed]));

      for (const link of links) {
        const fresh = freshByOriginal.get(link.item.url);
        if (!fresh || !link.isSafe(fresh)) continue;
        link.item.url = fresh;
        link.save(fresh);
      }
    } catch (error) {
      console.error('[web] refreshing attachment links failed:', error.message);
    }
  }
}
