import type { AppConfig } from './ops/types.js';

export interface RuntimeSecrets {
  supabaseUrl: string;
  supabaseSecretKey: string;
  tokenEncKey: string;
  smtpUser: string;
  smtpAppPassword: string;
  tickSecret: string;
  cronSecret: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): {
  app: AppConfig;
  secrets: RuntimeSecrets;
  mailer: 'smtp' | 'console';
} {
  const required = (name: string): string => {
    const v = env[name];
    if (v === undefined || v.trim() === '') throw new Error(`Missing env ${name}`);
    return v;
  };
  const optional = (name: string, fallback: string): string => {
    const v = env[name];
    return v === undefined || v.trim() === '' ? fallback : v;
  };

  const mailer: 'smtp' | 'console' = env.MAILER === 'console' ? 'console' : 'smtp';
  const appUrl = required('APP_URL').replace(/\/+$/, '');
  const githubToken = required('GITHUB_TOKEN');
  const supabaseUrl = required('SUPABASE_URL');
  const supabaseSecretKey = required('SUPABASE_SECRET_KEY');
  const tokenEncKey = required('TOKEN_ENC_KEY');
  const linkSigningKey = required('LINK_SIGNING_KEY');
  const tickSecret = required('TICK_SECRET');
  const cronSecret = required('CRON_SECRET');
  const smtpUser = mailer === 'smtp' ? required('SMTP_USER') : (env.SMTP_USER ?? '');
  const smtpAppPassword = mailer === 'smtp' ? required('SMTP_APP_PASSWORD') : (env.SMTP_APP_PASSWORD ?? '');

  const override = (env.RECIPIENTS_OVERRIDE ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');

  return {
    app: {
      appUrl,
      recipesRepo: required('RECIPES_REPO'),
      recipesDir: optional('RECIPES_DIR', 'recepty'),
      githubToken,
      linkSigningKey,
      alertEmail: required('ALERT_EMAIL'),
      recipientsOverride: override.length > 0 ? override : null,
    },
    secrets: { supabaseUrl, supabaseSecretKey, tokenEncKey, smtpUser, smtpAppPassword, tickSecret, cronSecret },
    mailer,
  };
}
