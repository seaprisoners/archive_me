import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Encryptor } from '../src/security/Encryptor.js';

const newKey = () => randomBytes(32).toString('base64');

test('encrypt then decrypt gives back the original text', () => {
  const encryptor = new Encryptor(newKey());
  const text = 'hello 👋 <script>alert(1)</script>';
  assert.equal(encryptor.decrypt(encryptor.encrypt(text)), text);
});

test('the stored value does not contain the original text', () => {
  const encryptor = new Encryptor(newKey());
  assert.ok(!encryptor.encrypt('my secret plans').includes('secret'));
});

test('the same text encrypts differently each time (random IV)', () => {
  const encryptor = new Encryptor(newKey());
  assert.notEqual(encryptor.encrypt('lol'), encryptor.encrypt('lol'));
});

test('a tampered value is rejected instead of returning garbage', () => {
  const encryptor = new Encryptor(newKey());
  const [version, iv, tag, data] = encryptor.encrypt('pay alice 5 dollars').split(':');
  const flipped = Buffer.from(data, 'base64');
  flipped[0] ^= 1;
  assert.throws(() => encryptor.decrypt([version, iv, tag, flipped.toString('base64')].join(':')));
});

test('a different key cannot decrypt', () => {
  const stored = new Encryptor(newKey()).encrypt('hi');
  assert.throws(() => new Encryptor(newKey()).decrypt(stored));
});

test('weak or missing keys are refused', () => {
  assert.throws(() => new Encryptor(''));
  assert.throws(() => new Encryptor(randomBytes(16).toString('base64')));
});
