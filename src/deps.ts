import { randomInt } from 'node:crypto';
import { loadConfig, type RuntimeSecrets } from './config.js';
import { createRepo } from './db/repo.js';
import { createConsoleMailer, createSmtpMailer } from './email/send.js';
import type { Deps } from './ops/types.js';
import { GitHubRecipeSource } from './recipes/github.js';
import { getAccessToken } from './rohlik/auth.js';
import { createGeminiMealChooser } from './ai/mealChooser.js';
import { createGeminiPantryJudge } from './ai/pantryJudge.js';
import { createGeminiPicker } from './rohlik/aiPicker.js';
import { createRohlikMcpClient } from './rohlik/mcpClient.js';

function geminiDeps(env: NodeJS.ProcessEnv): Pick<Deps, 'picker' | 'mealChooser' | 'pantryJudge'> {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) return {};
  return {
    picker: createGeminiPicker({ apiKey, model: env.GEMINI_MODEL?.trim() || undefined }),
    mealChooser: createGeminiMealChooser({ apiKey, model: env.GEMINI_MEAL_MODEL?.trim() || undefined }),
    pantryJudge: createGeminiPantryJudge({ apiKey, model: env.GEMINI_MEAL_MODEL?.trim() || undefined }),
  };
}

export function createDeps(env: NodeJS.ProcessEnv = process.env): Deps & { secrets: RuntimeSecrets } {
  const { app, secrets, mailer } = loadConfig(env);
  const repo = createRepo({ url: secrets.supabaseUrl, secretKey: secrets.supabaseSecretKey, encKey: secrets.tokenEncKey });
  return {
    repo,
    recipes: new GitHubRecipeSource({ token: app.githubToken, repo: app.recipesRepo, dir: app.recipesDir }),
    mailer:
      mailer === 'console'
        ? createConsoleMailer()
        : createSmtpMailer({ user: secrets.smtpUser, appPassword: secrets.smtpAppPassword }),
    rohlik: async () => createRohlikMcpClient({ getAccessToken: () => getAccessToken(repo) }),
    ...geminiDeps(env),
    config: app,
    now: () => new Date(),
    seed: () => randomInt(2 ** 31),
    secrets,
  };
}
