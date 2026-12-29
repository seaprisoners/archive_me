import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AttachmentLinks } from '../AttachmentLinks.js';

const PUBLIC_DIR = join(import.meta.dirname, '..', 'public');
const OWN_PICTURE = /^\/cats\/[a-z-]+\.(jpg|png)$/;
const RISKY_NAME = /\.([a-z]?html?|xht|svgz?|xml|xslt?|mht|mhtml|hta)$/i;
const DOTS_AT_THE_END = /\.+$/;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_ALL_FILES_BYTES = 3 * 1024 * 1024 * 1024;
const MAX_FILES = 50000;
const DOWNLOAD_TIMEOUT_MS = 60 * 1000;
const ENDINGS = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
};

function safeName(name) {
  let safe = String(name).replace(/[^A-Za-z0-9._-]/g, '_').slice(-80).replace(DOTS_AT_THE_END, '');
  if (RISKY_NAME.test(safe)) {
    safe = `${safe}.txt`;
  }
  return safe;
}

export class BackupFiles {
  #zip;
  #saved = new Map();
  #fileCount = 0;
  #byteCount = 0;

  constructor(zip) {
    this.#zip = zip;
  }

  async save(url, filename) {
    if (this.#saved.has(url)) {
      return this.#saved.get(url);
    }

    let result = null;
    const file = await this.#load(url);
    if (file !== null) {
      this.#fileCount = this.#fileCount + 1;
      this.#byteCount = this.#byteCount + file.data.length;
      let name = safeName(filename);
      if (Object.hasOwn(ENDINGS, file.type) && !name.includes('.')) {
        name = `${name}.${ENDINGS[file.type]}`;
      }
      const path = `files/${this.#fileCount}-${name}`;
      await this.#zip.addFile(path, file.data);
      result = { path: path, type: file.type };
    }
    this.#saved.set(url, result);
    return result;
  }

  async #load(url) {
    if (this.#fileCount >= MAX_FILES || this.#byteCount >= MAX_ALL_FILES_BYTES) {
      return null;
    }
    try {
      if (OWN_PICTURE.test(url)) {
        let type = 'image/jpeg';
        if (url.endsWith('.png')) {
          type = 'image/png';
        }
        return { data: await readFile(join(PUBLIC_DIR, url)), type: type };
      }
      return await this.#download(url);
    } catch {
      return null;
    }
  }

  async #download(url) {
    if (!AttachmentLinks.isSafe(url) && !AttachmentLinks.isSafeEmbed(url)) {
      return null;
    }
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!response.ok || Number(response.headers.get('content-length')) > MAX_FILE_BYTES) {
      if (response.body !== null) {
        await response.body.cancel();
      }
      return null;
    }

    const parts = [];
    let size = 0;
    for await (const part of response.body) {
      size = size + part.length;
      if (size > MAX_FILE_BYTES) {
        return null;
      }
      parts.push(part);
    }
    const type = String(response.headers.get('content-type')).split(';')[0].trim().toLowerCase();
    return { data: Buffer.concat(parts), type: type };
  }
}
