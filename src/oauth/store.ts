import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface OAuthClient {
  clientId: string;
  clientName: string;
  redirectUris: string[];
}

export interface PendingAuth {
  id: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  codeChallenge: string;
  clientState: string | null;
  scope: string;
  login: string | null;
  consentHash: string | null;
  expiresAt: string;
}

export interface AuthCode {
  codeHash: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  login: string;
  scope: string;
  familyId: string;
  expiresAt: string;
  usedAt: string | null;
}

export interface StoredToken {
  tokenHash: string;
  kind: 'access' | 'refresh';
  clientId: string;
  login: string;
  scope: string;
  familyId: string;
  expiresAt: string;
  revokedAt: string | null;
}

export interface OAuthStore {
  countClients(): Promise<number>;
  insertClient(c: OAuthClient): Promise<void>;
  getClient(clientId: string): Promise<OAuthClient | null>;

  insertPending(p: PendingAuth): Promise<void>;
  getPending(id: string): Promise<PendingAuth | null>;
  updatePending(id: string, patch: Partial<Pick<PendingAuth, 'login' | 'consentHash'>>): Promise<void>;
  /** Deletes and returns the row only if it still exists (one-shot). */
  takePending(id: string): Promise<PendingAuth | null>;

  insertCode(c: Omit<AuthCode, 'usedAt'>): Promise<void>;
  /** Atomically marks the code used. Returns it, or null when missing or already used. */
  useCode(codeHash: string): Promise<AuthCode | null>;
  /** Returns a code regardless of its used state (to detect replay). */
  getCode(codeHash: string): Promise<AuthCode | null>;

  insertTokens(tokens: Omit<StoredToken, 'revokedAt'>[]): Promise<void>;
  getToken(tokenHash: string): Promise<StoredToken | null>;
  /** Atomically revokes a live token. Returns true when this call revoked it. */
  revokeToken(tokenHash: string): Promise<boolean>;
  revokeFamily(familyId: string): Promise<void>;
  revokeAll(): Promise<number>;
}

const nowIso = () => new Date().toISOString();

function fail(op: string, error: { message: string } | null): void {
  if (error) throw new Error(`${op}: ${error.message}`);
}

export function createOAuthStore(opts: { url: string; secretKey: string }): OAuthStore {
  const db: SupabaseClient = createClient(opts.url, opts.secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const toPending = (r: any): PendingAuth => ({
    id: r.id,
    clientId: r.client_id,
    clientName: r.client_name,
    redirectUri: r.redirect_uri,
    codeChallenge: r.code_challenge,
    clientState: r.client_state,
    scope: r.scope,
    login: r.login,
    consentHash: r.consent_hash,
    expiresAt: r.expires_at,
  });
  const toCode = (r: any): AuthCode => ({
    codeHash: r.code_hash,
    clientId: r.client_id,
    redirectUri: r.redirect_uri,
    codeChallenge: r.code_challenge,
    login: r.login,
    scope: r.scope,
    familyId: r.family_id,
    expiresAt: r.expires_at,
    usedAt: r.used_at,
  });
  const toToken = (r: any): StoredToken => ({
    tokenHash: r.token_hash,
    kind: r.kind,
    clientId: r.client_id,
    login: r.login,
    scope: r.scope,
    familyId: r.family_id,
    expiresAt: r.expires_at,
    revokedAt: r.revoked_at,
  });

  return {
    async countClients() {
      const { count, error } = await db.from('oauth_clients').select('*', { count: 'exact', head: true });
      fail('countClients', error);
      return count ?? 0;
    },
    async insertClient(c) {
      const { error } = await db
        .from('oauth_clients')
        .insert({ client_id: c.clientId, client_name: c.clientName, redirect_uris: c.redirectUris });
      fail('insertClient', error);
    },
    async getClient(clientId) {
      const { data, error } = await db.from('oauth_clients').select('*').eq('client_id', clientId).maybeSingle();
      fail('getClient', error);
      return data ? { clientId: data.client_id, clientName: data.client_name, redirectUris: data.redirect_uris } : null;
    },

    async insertPending(p) {
      const { error } = await db.from('oauth_pending').insert({
        id: p.id,
        client_id: p.clientId,
        client_name: p.clientName,
        redirect_uri: p.redirectUri,
        code_challenge: p.codeChallenge,
        client_state: p.clientState,
        scope: p.scope,
        login: p.login,
        consent_hash: p.consentHash,
        expires_at: p.expiresAt,
      });
      fail('insertPending', error);
    },
    async getPending(id) {
      const { data, error } = await db.from('oauth_pending').select('*').eq('id', id).maybeSingle();
      fail('getPending', error);
      return data ? toPending(data) : null;
    },
    async updatePending(id, patch) {
      const row: Record<string, unknown> = {};
      if (patch.login !== undefined) row.login = patch.login;
      if (patch.consentHash !== undefined) row.consent_hash = patch.consentHash;
      const { error } = await db.from('oauth_pending').update(row).eq('id', id);
      fail('updatePending', error);
    },
    async takePending(id) {
      const { data, error } = await db.from('oauth_pending').delete().eq('id', id).select();
      fail('takePending', error);
      return data && data.length > 0 ? toPending(data[0]) : null;
    },

    async insertCode(c) {
      const { error } = await db.from('oauth_codes').insert({
        code_hash: c.codeHash,
        client_id: c.clientId,
        redirect_uri: c.redirectUri,
        code_challenge: c.codeChallenge,
        login: c.login,
        scope: c.scope,
        family_id: c.familyId,
        expires_at: c.expiresAt,
      });
      fail('insertCode', error);
    },
    async useCode(codeHash) {
      const { data, error } = await db
        .from('oauth_codes')
        .update({ used_at: nowIso() })
        .eq('code_hash', codeHash)
        .is('used_at', null)
        .select();
      fail('useCode', error);
      return data && data.length > 0 ? toCode(data[0]) : null;
    },
    async getCode(codeHash) {
      const { data, error } = await db.from('oauth_codes').select('*').eq('code_hash', codeHash).maybeSingle();
      fail('getCode', error);
      return data ? toCode(data) : null;
    },

    async insertTokens(tokens) {
      const { error } = await db.from('oauth_tokens').insert(
        tokens.map((t) => ({
          token_hash: t.tokenHash,
          kind: t.kind,
          client_id: t.clientId,
          login: t.login,
          scope: t.scope,
          family_id: t.familyId,
          expires_at: t.expiresAt,
        })),
      );
      fail('insertTokens', error);
    },
    async getToken(tokenHash) {
      const { data, error } = await db.from('oauth_tokens').select('*').eq('token_hash', tokenHash).maybeSingle();
      fail('getToken', error);
      return data ? toToken(data) : null;
    },
    async revokeToken(tokenHash) {
      const { data, error } = await db
        .from('oauth_tokens')
        .update({ revoked_at: nowIso() })
        .eq('token_hash', tokenHash)
        .is('revoked_at', null)
        .select('token_hash');
      fail('revokeToken', error);
      return !!data && data.length > 0;
    },
    async revokeFamily(familyId) {
      const { error } = await db
        .from('oauth_tokens')
        .update({ revoked_at: nowIso() })
        .eq('family_id', familyId)
        .is('revoked_at', null);
      fail('revokeFamily', error);
    },
    async revokeAll() {
      const { data, error } = await db
        .from('oauth_tokens')
        .update({ revoked_at: nowIso() })
        .is('revoked_at', null)
        .select('token_hash');
      fail('revokeAll', error);
      return data?.length ?? 0;
    },
  };
}
