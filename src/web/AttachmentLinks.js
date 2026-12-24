const ALLOWED_HOSTS = ['cdn.discordapp.com', 'media.discordapp.net'];
const REFRESH_EARLY_MS = 60 * 60 * 1000;
const BATCH_SIZE = 50;
const HEX = /^[0-9a-f]+$/i;

function readUrl(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

export class AttachmentLinks {
  #client;
  #database;

  constructor(client, database) {
    this.#client = client;
    this.#database = database;
  }

  static isSafe(url) {
    const parsed = readUrl(url);
    if (parsed === null) {
      return false;
    }
    return parsed.protocol === 'https:' && ALLOWED_HOSTS.includes(parsed.hostname);
  }

  static isSafeEmbed(url) {
    const parsed = readUrl(url);
    if (parsed === null) {
      return false;
    }
    const fromDiscord = parsed.hostname === 'cdn.discordapp.com' || parsed.hostname.endsWith('.discordapp.net');
    return parsed.protocol === 'https:' && fromDiscord;
  }

  static expiresAt(url) {
    const parsed = readUrl(url);
    if (parsed === null) {
      return Infinity;
    }
    const hex = parsed.searchParams.get('ex');
    if (hex === null || !HEX.test(hex)) {
      return Infinity;
    }
    return Number.parseInt(hex, 16) * 1000;
  }

  async prepare(messages) {
    const links = [];

    for (const message of messages) {
      const safeFiles = [];
      for (const file of message.attachments) {
        if (AttachmentLinks.isSafe(file.url)) {
          safeFiles.push(file);
          links.push({ item: file, isSafe: AttachmentLinks.isSafe, kind: 'attachment' });
        }
      }
      message.attachments = safeFiles;

      const safeEmbeds = [];
      if (Array.isArray(message.embeds)) {
        for (const embed of message.embeds) {
          if (AttachmentLinks.isSafeEmbed(embed.url)) {
            safeEmbeds.push(embed);
            links.push({ item: embed, isSafe: AttachmentLinks.isSafeEmbed, kind: 'embed' });
          }
        }
      }
      message.embeds = safeEmbeds;
    }

    const refreshBefore = Date.now() + REFRESH_EARLY_MS;
    const stale = [];
    for (const link of links) {
      if (AttachmentLinks.expiresAt(link.item.url) < refreshBefore) {
        stale.push(link);
      }
    }

    for (let start = 0; start < stale.length; start = start + BATCH_SIZE) {
      await this.#refreshBatch(stale.slice(start, start + BATCH_SIZE));
    }
  }

  #save(link, freshUrl) {
    if (link.kind === 'attachment') {
      this.#database.updateAttachmentUrl(link.item.id, freshUrl);
    } else {
      this.#database.updateEmbedUrl(link.item.messageId, link.item.position, freshUrl);
    }
  }

  async #refreshBatch(links) {
    if (this.#client === null) {
      return;
    }

    const oldUrls = [];
    for (const link of links) {
      oldUrls.push(link.item.url);
    }

    try {
      const response = await this.#client.rest.post('/attachments/refresh-urls', {
        body: { attachment_urls: oldUrls },
      });

      const freshByOld = new Map();
      for (const entry of response.refreshed_urls) {
        freshByOld.set(entry.original, entry.refreshed);
      }

      for (const link of links) {
        const fresh = freshByOld.get(link.item.url);
        if (fresh === undefined || !link.isSafe(fresh)) {
          continue;
        }
        link.item.url = fresh;
        this.#save(link, fresh);
      }
    } catch (error) {
      console.error('[web] refreshing attachment links failed:', error.message);
    }
  }
}
