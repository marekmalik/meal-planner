import { loadOAuthConfig, type OAuthDeps } from './server.js';
import { createOAuthStore } from './store.js';

let cached: OAuthDeps | null = null;

/** OAuth dependencies built from the environment, once per function instance. */
export function oauthDeps(): OAuthDeps {
  if (!cached) {
    const url = process.env.SUPABASE_URL;
    const secretKey = process.env.SUPABASE_SECRET_KEY;
    if (!url || !secretKey) throw new Error('Missing env SUPABASE_URL or SUPABASE_SECRET_KEY');
    cached = { store: createOAuthStore({ url, secretKey }), config: loadOAuthConfig(), fetch, now: () => Date.now() };
  }
  return cached;
}
