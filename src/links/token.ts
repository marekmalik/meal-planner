import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { DAYS, MAX_MEALS_PER_DAY, type ActionKind, type ActionTarget } from '../types.js';

export interface ActionTokenPayload {
  kind: ActionKind;
  planId: string;
  target: ActionTarget;
  nonce: string;
  exp: number /* unix seconds */;
}

type VerifyResult =
  | { ok: true; payload: ActionTokenPayload }
  | { ok: false; error: 'malformed' | 'bad_signature' | 'expired' };

const MIN_KEY_LENGTH = 32;
const B64URL = /^[A-Za-z0-9_-]+$/;

function checkKey(key: string): void {
  if (typeof key !== 'string' || key.length < MIN_KEY_LENGTH) throw new Error('LINK_SIGNING_KEY too short');
}

function hmac(key: string, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

export function newNonce(): string {
  return randomBytes(16).toString('base64url');
}

export function signToken(p: ActionTokenPayload, key: string): string {
  checkKey(key);
  const body = Buffer.from(JSON.stringify(p), 'utf8').toString('base64url');
  return `${body}.${hmac(key, body).toString('base64url')}`;
}

const TARGET_RE = new RegExp(`^(?:all|(?:${DAYS.join('|')})(?:-[1-${MAX_MEALS_PER_DAY}])?)$`);

function isPayload(v: unknown): v is ActionTokenPayload {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    (o.kind === 'cart' || o.kind === 'reroll' || o.kind === 'pantry') &&
    typeof o.planId === 'string' &&
    typeof o.target === 'string' &&
    TARGET_RE.test(o.target) &&
    typeof o.nonce === 'string' &&
    typeof o.exp === 'number' &&
    Number.isFinite(o.exp)
  );
}

export function verifyToken(token: string, key: string, nowMs: number = Date.now()): VerifyResult {
  checkKey(key);
  if (typeof token !== 'string') return { ok: false, error: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 2) return { ok: false, error: 'malformed' };
  const [body, sig] = parts as [string, string];
  if (!B64URL.test(body) || !B64URL.test(sig)) return { ok: false, error: 'malformed' };

  const expected = hmac(key, body);
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, error: 'bad_signature' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, error: 'malformed' };
  }
  if (!isPayload(parsed)) return { ok: false, error: 'malformed' };

  if (parsed.exp * 1000 <= nowMs) return { ok: false, error: 'expired' };
  const payload: ActionTokenPayload = {
    kind: parsed.kind,
    planId: parsed.planId,
    target: parsed.target,
    nonce: parsed.nonce,
    exp: parsed.exp,
  };
  return { ok: true, payload };
}
