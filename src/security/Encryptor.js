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
    if (plainText === null || plainText === undefined) {
      return null;
    }

    // has to be new every time, never use the same one twice with the same key
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv(ALGORITHM, this.#key, iv, { authTagLength: TAG_LENGTH });
    const ciphertext = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return [VERSION, iv.toString('base64'), authTag.toString('base64'), ciphertext.toString('base64')].join(':');
  }

  decrypt(stored) {
    if (stored === null || stored === undefined) {
      return null;
    }

    const parts = String(stored).split(':');
    if (parts.length !== 4 || parts[0] !== VERSION) {
      throw new Error('Encrypted value has an unknown format.');
    }
    const iv = Buffer.from(parts[1], 'base64');
    const authTag = Buffer.from(parts[2], 'base64');
    const ciphertext = Buffer.from(parts[3], 'base64');
    if (iv.length !== IV_LENGTH || authTag.length !== TAG_LENGTH) {
      throw new Error('Encrypted value has an unknown format.');
    }

    const decipher = createDecipheriv(ALGORITHM, this.#key, iv, { authTagLength: TAG_LENGTH });
    decipher.setAuthTag(authTag);

    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }
}
