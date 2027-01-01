import type { Command } from 'commander';
import type { Repo } from '../types.js';
import { SECRET_NAME, getAccessToken, interactiveLogin, type RohlikAuth } from '../rohlik/auth.js';
import { createRohlikMcpClient } from '../rohlik/mcpClient.js';

type SecretRepo = Pick<Repo, 'getSecret' | 'putSecret'>;

export function registerRohlik(program: Command, getRepo: () => Promise<SecretRepo>): void {
  const rohlik = program.command('rohlik').description('Rohlík connection (OAuth to the official Rohlík MCP)');

  rohlik
    .command('login')
    .description('Log in to Rohlík in the browser and store the token')
    .action(async () => {
      const repo = await getRepo();
      const auth = await interactiveLogin();
      const current = await repo.getSecret(SECRET_NAME);
      const ok = await repo.putSecret(SECRET_NAME, JSON.stringify(auth), current?.version ?? null);
      if (!ok) throw new Error('Storing the Rohlík token failed (concurrent write); retry.');
      console.log(`Rohlík connected. Access token valid until ${auth.expiresAt}.`);
    });

  rohlik
    .command('status')
    .description('Show whether Rohlík is connected')
    .action(async () => {
      const repo = await getRepo();
      const s = await repo.getSecret(SECRET_NAME);
      if (!s) {
        console.log('not connected');
        return;
      }
      const auth = JSON.parse(s.value) as RohlikAuth;
      console.log('connected');
      console.log(`obtainedAt: ${auth.obtainedAt}`);
      console.log(`expiresAt: ${auth.expiresAt}`);
      console.log(`account: ${auth.identity ? (auth.identity.email ?? auth.identity.sub) : 'unknown (log in again to record it)'}`);
    });

  rohlik
    .command('test')
    .description('Run a test search against the Rohlík MCP')
    .action(async () => {
      const repo = await getRepo();
      await getAccessToken(repo);
      const client = createRohlikMcpClient({ getAccessToken: () => getAccessToken(repo) });
      try {
        const results = await client.search(['mléko']);
        const n = results.get('mléko')?.length ?? 0;
        console.log(`Search OK: ${n} products`);
      } finally {
        await client.close();
      }
    });
}
