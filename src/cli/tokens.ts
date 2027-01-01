import type { Command } from 'commander';
import { createOAuthStore } from '../oauth/store.js';

/** Emergency switch: revokes every MCP access and refresh token. */
export function registerTokens(program: Command): void {
  program
    .command('tokens')
    .description('Manage MCP connector sign-ins')
    .command('revoke')
    .description('Revoke all MCP tokens; every connector must sign in again')
    .requiredOption('--all', 'revoke every token')
    .action(async () => {
      const url = process.env.SUPABASE_URL;
      const secretKey = process.env.SUPABASE_SECRET_KEY;
      if (!url || !secretKey) throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY must be set');
      const n = await createOAuthStore({ url, secretKey }).revokeAll();
      console.log(`Revoked ${n} token(s).`);
    });
}
