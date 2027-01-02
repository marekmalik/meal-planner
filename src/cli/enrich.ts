import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Command } from 'commander';
import { createAnthropicLlm, enrichRecipe, needsEnrich } from '../recipes/enrich.js';
import { parsePantry } from '../recipes/pantry.js';
import { LocalRecipeSource } from '../recipes/local.js';

interface EnrichOptions {
  all?: boolean;
  force?: boolean;
  dryRun?: boolean;
  path?: string;
}

function slugOf(path: string): string {
  const base = path.split('/').pop() ?? path;
  return base.endsWith('.md') ? base.slice(0, -3) : base;
}

export function registerEnrich(program: Command): void {
  program
    .command('enrich [slugs...]')
    .description('Fill missing frontmatter and the nakup list with Claude')
    .option('--all', 'every recipe that needs enrichment (every recipe with --force)')
    .option('--force', 'let the model replace existing values (except stav and stitky)')
    .option('--dry-run', 'print the changes without writing')
    .option('--path <dir>', 'recipe folder (default: RECIPES_LOCAL_DIR or ../recipes/recepty)')
    .action(async (slugs: string[], opts: EnrichOptions) => {
      const dir = opts.path ?? process.env.RECIPES_LOCAL_DIR ?? resolve(process.cwd(), '../recipes/recepty');
      const apiKey = process.env.ANTHROPIC_API_KEY;
      if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not set');

      const source = new LocalRecipeSource(dir);
      const files = await source.files();
      const pantry = parsePantry((await source.pantry()) ?? '');
      let targets: { path: string; raw: string }[];
      if (opts.all) {
        targets = files.filter((f) => opts.force || needsEnrich(f.raw, f.path));
      } else {
        if (slugs.length === 0) throw new Error('Give recipe slugs or --all');
        targets = slugs.map((slug) => {
          const found = files.find((f) => slugOf(f.path) === slug);
          if (!found) throw new Error(`Recipe ${slug} not found in ${dir}`);
          return found;
        });
      }

      const llm = createAnthropicLlm(apiKey);
      for (const target of targets) {
        const slug = slugOf(target.path);
        // Repo paths start with the folder name; the rest is relative to dir.
        const file = join(dir, ...target.path.split('/').slice(1));
        const result = await enrichRecipe(target.raw, target.path, llm, { force: opts.force ?? false, pantry });
        if (result.changed) {
          console.log(`✓ ${slug}`);
          for (const change of result.changes) console.log(`   ${change}`);
          if (!opts.dryRun) await writeFile(file, result.raw, 'utf8');
        } else {
          console.log(`– ${slug} unchanged`);
        }
        for (const warning of result.warnings) console.log(`   ⚠ ${warning}`);
      }
      console.log('Run git diff in the recipes repo to review.');
    });
}
