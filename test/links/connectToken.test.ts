import { describe, expect, it } from 'vitest';
import { connectUrl, signConnectToken, verifyConnectToken } from '../../src/links/connectToken.js';
import { newNonce, signToken } from '../../src/links/token.js';

const KEY = 'k'.repeat(40);
const NOW = Date.parse('2026-11-28T12:00:00Z');

describe('connect token', () => {
  it('verifies until it expires after 7 days', () => {
    const t = signConnectToken(KEY, NOW);
    expect(verifyConnectToken(t, KEY, NOW)).toBe(true);
    expect(verifyConnectToken(t, KEY, NOW + 6 * 86400_000)).toBe(true);
    expect(verifyConnectToken(t, KEY, NOW + 7 * 86400_000 + 1000)).toBe(false);
  });

  it('rejects a wrong key, tampering and garbage', () => {
    const t = signConnectToken(KEY, NOW);
    expect(verifyConnectToken(t, 'x'.repeat(40), NOW)).toBe(false);
    const [body, sig] = t.split('.') as [string, string];
    const forged = Buffer.from(JSON.stringify({ p: 'rohlik-connect', exp: 9e9 })).toString('base64url');
    expect(verifyConnectToken(`${forged}.${sig}`, KEY, NOW)).toBe(false);
    expect(verifyConnectToken(`${body}.`, KEY, NOW)).toBe(false);
    expect(verifyConnectToken('nope', KEY, NOW)).toBe(false);
  });

  it('does not accept an email action token', () => {
    const action = signToken({ kind: 'cart', planId: 'p', target: 'all', nonce: newNonce(), exp: NOW / 1000 + 3600 }, KEY);
    expect(verifyConnectToken(action, KEY, NOW)).toBe(false);
  });

  it('builds the link', () => {
    const url = connectUrl('https://mp.example.com', KEY, NOW);
    expect(url.startsWith('https://mp.example.com/rohlik/connect?t=')).toBe(true);
    expect(verifyConnectToken(new URL(url).searchParams.get('t')!, KEY, NOW)).toBe(true);
  });
});
