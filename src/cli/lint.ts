import { resolve } from 'node:path';
import type { Command } from 'commander';
import { lintAll } from '../recipes/lint.js';
import { LocalRecipeSource } from '../recipes/local.js';
import type { RecipeIssue } from '../types.js';

function slugOf(path: string): string {
  const base = path.split('/').pop() ?? path;
  return base.endsWith('.md') ? base.slice(0, -3) : base;
}

export function registerLint(program: Command): void {
  program
    .command('lint')
    .description('Validate recipe frontmatter and body structure')
    .option('--path <dir>', 'recipe folder (default: RECIPES_LOCAL_DIR or ../recipes/recepty)')
    .action(async (opts: { path?: string }) => {
      const dir = opts.path ?? process.env.RECIPES_LOCAL_DIR ?? resolve(process.cwd(), '../recipes/recepty');
      const files = await new LocalRecipeSource(dir).files();
      const issues = lintAll(files);

      const bySlug = new Map<string, RecipeIssue[]>();
      for (const issue of issues) {
        const list = bySlug.get(issue.slug) ?? [];
        list.push(issue);
        bySlug.set(issue.slug, list);
      }

      const slugs = files.map((f) => slugOf(f.path)).sort();
      for (const slug of slugs) {
        const list = bySlug.get(slug);
        if (!list || list.length === 0) continue;
        const hasError = list.some((i) => i.level === 'error');
        console.log(`${hasError ? '✗' : '⚠'} ${slug}`);
        for (const issue of list) console.log(`   - ${issue.message}`);
      }

      const errors = issues.filter((i) => i.level === 'error').length;
      const warnings = issues.length - errors;
      console.log(`Recipes: ${files.length}, errors: ${errors}, warnings: ${warnings}`);
      if (errors > 0) process.exitCode = 1;
    });
}
