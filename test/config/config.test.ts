import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';

const ENV = {
  APP_URL: 'https://app.example.com/',
  GITHUB_TOKEN: 'token',
  RECIPES_REPO: 'owner/recipes',
  ALERT_EMAIL: 'alert@example.com',
  SUPABASE_URL: 'https://db.example.com',
  SUPABASE_SECRET_KEY: 'key',
  TOKEN_ENC_KEY: 'key',
  LINK_SIGNING_KEY: 'key',
  TICK_SECRET: 'secret',
  CRON_SECRET: 'secret',
  MAILER: 'console',
};

describe('loadConfig', () => {
  it('reads the recipe repository and the alert address from the environment', () => {
    const { app } = loadConfig(ENV);
    expect(app.recipesRepo).toBe('owner/recipes');
    expect(app.alertEmail).toBe('alert@example.com');
  });

  it.each(['RECIPES_REPO', 'ALERT_EMAIL'])('refuses to start without %s', (name) => {
    expect(() => loadConfig({ ...ENV, [name]: '' })).toThrow(`Missing env ${name}`);
  });
});
