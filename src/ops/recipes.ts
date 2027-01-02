import { lintRecipe } from '../recipes/lint.js';
import { categoryAccepts, type Recipe, type RecipeIssue } from '../types.js';
import type { Deps, RecipeFilter, RecipeSummary } from './types.js';

function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function matches(r: Recipe, f: RecipeFilter): boolean {
  if (f.typ !== undefined && !categoryAccepts(f.typ, r.typ)) return false;
  if (f.stav !== undefined && r.stav !== f.stav) return false;
  if (f.bilkovina !== undefined && r.bilkovina !== f.bilkovina) return false;
  if (f.omacka !== undefined && r.omacka !== f.omacka) return false;
  if (f.maxCasMin !== undefined && (r.casMin === null || r.casMin > f.maxCasMin)) return false;
  if (f.text !== undefined && f.text.trim() !== '') {
    const q = fold(f.text.trim());
    if (!fold(r.title).includes(q) && !fold(r.slug).includes(q)) return false;
  }
  return true;
}

export async function listRecipes(deps: Deps, { filter }: { filter?: RecipeFilter }): Promise<RecipeSummary[]> {
  const all = await deps.recipes.list();
  return all
    .filter((r) => matches(r, filter ?? {}))
    .map((r) => ({
      slug: r.slug,
      title: r.title,
      typ: r.typ,
      stav: r.stav,
      bilkovina: r.bilkovina,
      omacka: r.omacka,
      casMin: r.casMin,
      porce: r.porce,
    }))
    .sort((a, b) => a.title.localeCompare(b.title, 'cs'));
}

export async function getRecipe(deps: Deps, { slug }: { slug: string }): Promise<Recipe | null> {
  return deps.recipes.get(slug);
}

export async function checkRecipes(deps: Deps): Promise<RecipeIssue[]> {
  return (await deps.recipes.list()).flatMap((r) => lintRecipe(r.path, r.raw));
}
