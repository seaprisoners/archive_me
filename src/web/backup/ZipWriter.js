import { crc32, deflateRaw } from 'node:zlib';
import { promisify } from 'node:util';

const compress = promisify(deflateRaw);
const ZIP_VERSION = 20;
const UTF8_NAMES = 0x0800;
const STORED = 0;
const DEFLATED = 8;
const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_HEADER = 0x06054b50;
const MAX_ZIP_BYTES = 0xffffffff;
const MAX_ENTRIES = 0xffff;

function zipDate(date) {
  return ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
}

function zipTime(date) {
  return (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
}

// how a zip works: all the files one after another, then a list of them, then where that list starts
export class ZipWriter {
  #out;
  #offset = 0;
  #entries = [];
  #now = new Date();

  constructor(out) {
    this.#out = out;
  }

  async addText(name, text) {
    const data = Buffer.from(text);
    await this.#add(name, data, await compress(data), DEFLATED);
  }

  async addFile(name, data) {
    await this.#add(name, data, data, STORED);
  }

  async #add(name, original, packed, method) {
    const nameBytes = Buffer.from(name);
    if (this.#entries.length >= MAX_ENTRIES || this.#offset + packed.length > MAX_ZIP_BYTES) {
      throw new Error('The backup is too big for one ZIP file.');
    }

    const details = Buffer.alloc(26);
    details.writeUInt16LE(ZIP_VERSION, 0);
    details.writeUInt16LE(UTF8_NAMES, 2);
    details.writeUInt16LE(method, 4);
    details.writeUInt16LE(zipTime(this.#now), 6);
    details.writeUInt16LE(zipDate(this.#now), 8);
    details.writeUInt32LE(crc32(original), 10);
    details.writeUInt32LE(packed.length, 14);
    details.writeUInt32LE(original.length, 18);
    details.writeUInt16LE(nameBytes.length, 22);

    const signature = Buffer.alloc(4);
    signature.writeUInt32LE(LOCAL_HEADER, 0);
    this.#entries.push({ nameBytes: nameBytes, details: details, offset: this.#offset });
    await this.#write(Buffer.concat([signature, details, nameBytes]));
    await this.#write(packed);
  }

  async finish() {
    const start = this.#offset;
    for (const entry of this.#entries) {
      const before = Buffer.alloc(6);
      before.writeUInt32LE(CENTRAL_HEADER, 0);
      before.writeUInt16LE(ZIP_VERSION, 4);
      const after = Buffer.alloc(14);
      after.writeUInt32LE(entry.offset, 10);
      await this.#write(Buffer.concat([before, entry.details, after, entry.nameBytes]));
    }

    const size = this.#offset - start;
    if (this.#offset > MAX_ZIP_BYTES) {
      throw new Error('The backup is too big for one ZIP file.');
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(END_HEADER, 0);
    end.writeUInt16LE(this.#entries.length, 8);
    end.writeUInt16LE(this.#entries.length, 10);
    end.writeUInt32LE(size, 12);
    end.writeUInt32LE(start, 16);
    await this.#write(end);
  }

  async #write(data) {
    if (this.#out.destroyed) {
      throw new Error('The download was cancelled.');
    }
    this.#offset = this.#offset + data.length;
    const hasRoom = this.#out.write(data);
    if (!hasRoom) {
      await this.#waitForRoom();
    }
  }

  #waitForRoom() {
    return new Promise((resolve) => {
      const done = () => {
        this.#out.off('drain', done);
        this.#out.off('close', done);
        resolve();
      };
      this.#out.on('drain', done);
      this.#out.on('close', done);
    });
  }
}
