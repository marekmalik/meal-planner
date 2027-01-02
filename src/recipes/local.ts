import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { isRecipeFile, PANTRY_NOTE, parseRecipe } from './parse.js';
import { CATEGORY_DIR, RECIPE_TYP } from '../types.js';
import type { Recipe, RecipeSource } from '../types.js';

async function mdNames(dir: string, optional: boolean): Promise<string[] | null> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (e) {
    if (optional && (e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  return entries
    .filter((e) => e.isFile() && isRecipeFile(e.name))
    .map((e) => e.name)
    .sort();
}

export class LocalRecipeSource implements RecipeSource {
  constructor(private readonly dir: string) {}

  /** Root files first (so lint can flag them), then each category folder in RECIPE_TYP order. */
  private async locate(): Promise<{ path: string; file: string }[]> {
    const root = basename(this.dir);
    const out: { path: string; file: string }[] = [];
    for (const name of (await mdNames(this.dir, false)) ?? []) {
      out.push({ path: `${root}/${name}`, file: join(this.dir, name) });
    }
    for (const typ of RECIPE_TYP) {
      const d = CATEGORY_DIR[typ];
      const names = await mdNames(join(this.dir, d), true);
      if (names === null) continue;
      for (const name of names) out.push({ path: `${root}/${d}/${name}`, file: join(this.dir, d, name) });
    }
    return out;
  }

  async files(): Promise<{ path: string; raw: string }[]> {
    const located = await this.locate();
    return Promise.all(located.map(async ({ path, file }) => ({ path, raw: await readFile(file, 'utf8') })));
  }

  async list(): Promise<Recipe[]> {
    const files = await this.files();
    return files.map((f) => parseRecipe(f.path, f.raw).recipe);
  }

  async get(slug: string): Promise<Recipe | null> {
    const located = await this.locate();
    const match = located.find(({ path }) => path.endsWith(`/${slug}.md`));
    if (!match) return null;
    return parseRecipe(match.path, await readFile(match.file, 'utf8')).recipe;
  }

  async pantry(): Promise<string | null> {
    try {
      return await readFile(join(this.dir, PANTRY_NOTE), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }
}
