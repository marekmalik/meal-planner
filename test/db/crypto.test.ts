import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret } from '../../src/db/crypto.js';

const key = randomBytes(32).toString('base64');

describe('secret encryption', () => {
  it('roundtrips', () => {
    const blob = encryptSecret('refresh-token-ěščř', key);
    expect(blob.startsWith('v1.')).toBe(true);
    expect(blob.split('.')).toHaveLength(4);
    expect(decryptSecret(blob, key)).toBe('refresh-token-ěščř');
  });

  it('uses a random IV', () => {
    expect(encryptSecret('x', key)).not.toBe(encryptSecret('x', key));
  });

  it('throws on an altered tag', () => {
    const [v, iv, tag, ct] = encryptSecret('hello', key).split('.') as [string, string, string, string];
    const tagBuf = Buffer.from(tag, 'base64url');
    tagBuf[0] = tagBuf[0]! ^ 0xff;
    const altered = [v, iv, tagBuf.toString('base64url'), ct].join('.');
    expect(() => decryptSecret(altered, key)).toThrow('cannot decrypt secret');
  });

  it('throws on a truncated blob', () => {
    const blob = encryptSecret('hello', key);
    expect(() => decryptSecret(blob.slice(0, blob.lastIndexOf('.')), key)).toThrow('cannot decrypt secret');
    expect(() => decryptSecret(blob.slice(0, -3), key)).toThrow('cannot decrypt secret');
  });

  it('throws on a different key', () => {
    const blob = encryptSecret('hello', key);
    expect(() => decryptSecret(blob, randomBytes(32).toString('base64'))).toThrow('cannot decrypt secret');
  });

  it('throws on a wrong key length', () => {
    const shortKey = randomBytes(16).toString('base64');
    expect(() => encryptSecret('hello', shortKey)).toThrow('TOKEN_ENC_KEY must be 32 bytes (base64)');
    expect(() => decryptSecret('v1.a.b.c', shortKey)).toThrow('TOKEN_ENC_KEY must be 32 bytes (base64)');
  });
});
