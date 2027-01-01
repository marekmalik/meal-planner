import { describe, expect, it } from 'vitest';
import { newNonce, signToken, verifyToken, type ActionTokenPayload } from '../../src/links/token.js';

const KEY = 'k'.repeat(40); // test-only signing key
const NOW = 1_800_000_000_000;

function payload(overrides: Partial<ActionTokenPayload> = {}): ActionTokenPayload {
  return { kind: 'cart', planId: 'plan-1', target: 'thu', nonce: newNonce(), exp: NOW / 1000 + 3600, ...overrides };
}

describe('action tokens', () => {
  it('roundtrips a payload', () => {
    const p = payload();
    const res = verifyToken(signToken(p, KEY), KEY, NOW);
    expect(res).toEqual({ ok: true, payload: p });
  });

  it('generates 16-byte base64url nonces', () => {
    const n = newNonce();
    expect(n).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(newNonce()).not.toBe(n);
  });

  it('rejects a modified payload with bad_signature', () => {
    const token = signToken(payload(), KEY);
    const sig = token.split('.')[1]!;
    const forged = Buffer.from(JSON.stringify(payload({ target: 'all' }))).toString('base64url');
    expect(verifyToken(`${forged}.${sig}`, KEY, NOW)).toEqual({ ok: false, error: 'bad_signature' });
    expect(verifyToken(token, 'another-key-0123456789abcdef0123456789', NOW)).toEqual({
      ok: false,
      error: 'bad_signature',
    });
  });

  it('rejects a past exp with expired', () => {
    const token = signToken(payload({ exp: NOW / 1000 }), KEY);
    expect(verifyToken(token, KEY, NOW)).toEqual({ ok: false, error: 'expired' });
  });

  it('rejects garbage with malformed', () => {
    expect(verifyToken('garbage', KEY, NOW)).toEqual({ ok: false, error: 'malformed' });
    expect(verifyToken('a.b.c', KEY, NOW)).toEqual({ ok: false, error: 'malformed' });
    expect(verifyToken('', KEY, NOW)).toEqual({ ok: false, error: 'malformed' });
  });

  it('rejects a validly signed payload with wrong fields as malformed', () => {
    const bad = signToken({ ...payload(), exp: 'soon' } as unknown as ActionTokenPayload, KEY);
    expect(verifyToken(bad, KEY, NOW)).toEqual({ ok: false, error: 'malformed' });
    const { nonce: _n, ...missing } = payload();
    const bad2 = signToken(missing as unknown as ActionTokenPayload, KEY);
    expect(verifyToken(bad2, KEY, NOW)).toEqual({ ok: false, error: 'malformed' });
  });

  it('throws on a short key', () => {
    expect(() => signToken(payload(), 'short')).toThrow('LINK_SIGNING_KEY too short');
    expect(() => verifyToken('a.b', 'short')).toThrow('LINK_SIGNING_KEY too short');
  });
});
