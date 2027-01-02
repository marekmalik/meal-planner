// The household's pantry list, `_spiz.md` in the recipe folder: what is at home and never goes to the cart.
import { ingredientKey } from '../rohlik/matching.js';
import { parseNakup } from './nakup.js';
import { PANTRY_NOTE, splitFrontmatter } from './parse.js';

const ITEM_RE = /^\s*[-*+]\s+(?:\[[ xX]\]\s+)?(.+)$/;

/** Ingredient name on one line of the list, or null for headings and other text. */
export function pantryName(line: string): string | null {
  const text = ITEM_RE.exec(line)?.[1];
  if (text === undefined) return null;
  const name = text.replace(/\([^)]*\)/g, ' ').replace(/[*_`[\]]/g, '').replace(/\s+/g, ' ').trim();
  return ingredientKey(name) === '' ? null : name;
}

/** Ingredient names in the list, in its order. */
export function parsePantry(raw: string): string[] {
  return splitFrontmatter(raw).body.split(/\r?\n/).flatMap((line) => pantryName(line) ?? []);
}

function withFlag(entry: string, spiz: boolean): string {
  if (spiz) return `${entry.trimEnd()} | spiz`;
  return entry.split('|').filter((part) => part.trim().toLowerCase() !== 'spiz').join('|').trimEnd();
}

/**
 * Sets the `spiz` flag of every shopping item by the pantry list and leaves the rest of the item as it is.
 * An empty list changes nothing, because it means a household without a list.
 */
export function applyPantry(nakup: unknown[], pantry: string[]): unknown[] {
  if (pantry.length === 0) return nakup;
  const keys = new Set(pantry.map(ingredientKey));
  return nakup.map((entry) => {
    if (typeof entry !== 'string') return entry;
    const item = parseNakup(entry);
    if ('error' in item) return entry;
    const spiz = keys.has(ingredientKey(item.dotaz));
    return spiz === item.spiz ? entry : withFlag(entry, spiz);
  });
}

/** Where the pantry list lives in the recipe repository. */
export function pantryPath(recipesDir: string): string {
  return `${recipesDir}/${PANTRY_NOTE}`;
}
