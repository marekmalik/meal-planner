// Signed token for the "reconnect Rohlík" link in alert emails. It only lets the holder start a
// Rohlík login and paste the result back; it never reveals a token. The HMAC is domain-separated
// from action tokens (src/links/token.ts) so neither kind verifies as the other.
import { createHmac, timingSafeEqual } from 'node:crypto';

const DOMAIN = 'rohlik-connect';
export const CONNECT_TTL_S = 7 * 24 * 3600;
const B64URL = /^[A-Za-z0-9_-]+$/;

function mac(key: string, body: string): Buffer {
  if (typeof key !== 'string' || key.length < 32) throw new Error('LINK_SIGNING_KEY too short');
  return createHmac('sha256', key).update(`${DOMAIN}.${body}`).digest();
}

export function signConnectToken(key: string, nowMs: number = Date.now(), ttlS: number = CONNECT_TTL_S): string {
  const exp = Math.floor(nowMs / 1000) + ttlS;
  const body = Buffer.from(JSON.stringify({ p: DOMAIN, exp }), 'utf8').toString('base64url');
  return `${body}.${mac(key, body).toString('base64url')}`;
}

export function verifyConnectToken(token: string, key: string, nowMs: number = Date.now()): boolean {
  if (typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [body, sig] = parts as [string, string];
  if (!B64URL.test(body) || !B64URL.test(sig)) return false;
  const expected = mac(key, body);
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
  try {
    const o = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { p?: unknown; exp?: unknown };
    return o.p === DOMAIN && typeof o.exp === 'number' && Number.isFinite(o.exp) && o.exp * 1000 > nowMs;
  } catch {
    return false;
  }
}

export function connectUrl(appUrl: string, key: string, nowMs: number = Date.now()): string {
  return `${appUrl}/rohlik/connect?t=${signConnectToken(key, nowMs)}`;
}
