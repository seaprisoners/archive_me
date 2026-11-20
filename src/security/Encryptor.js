import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const KEY_LENGTH = 32;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const VERSION = 'v1';

export class Encryptor {
  #key;

  constructor(base64Key) {
    const key = Buffer.from(base64Key, 'base64');
    if (key.length !== KEY_LENGTH) {
      throw new Error('ENCRYPTION_KEY must be 32 random bytes in base64. Run: npm run generate-key');
    }
    this.#key = key;
  }

  encrypt(plainText) {
    if (plainText === null || plainText === undefined) return null;

    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv(ALGORITHM, this.#key, iv, { authTagLength: TAG_LENGTH });
    const ciphertext = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return [VERSION, iv.toString('base64'), authTag.toString('base64'), ciphertext.toString('base64')].join(':');
  }

  decrypt(stored) {
    if (stored === null || stored === undefined) return null;

    const parts = String(stored).split(':');
    if (parts.length !== 4 || parts[0] !== VERSION) {
      throw new Error('Encrypted value has an unknown format.');
    }
    const [, ivB64, tagB64, dataB64] = parts;

    const decipher = createDecipheriv(ALGORITHM, this.#key, Buffer.from(ivB64, 'base64'), {
      authTagLength: TAG_LENGTH,
    });
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));

    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
  }
}
