import { z } from 'zod';
import { BILKOVINA, CATEGORY_FIELDS, DEFAULT_CATEGORY, OMACKA, PRIPRAVA, RECIPE_STAV, categoryAccepts } from '../types.js';
import type { Recipe, RecipeTyp } from '../types.js';

const FIELD_VALIDATORS: Record<string, (required: boolean) => z.ZodType> = {
  stav: () => z.enum(RECIPE_STAV),
  porce: () => z.int().min(1),
  cas_min: () => z.int().min(1),
  bilkovina: () => z.enum(BILKOVINA),
  omacka: () => z.enum(OMACKA),
  priprava: () => z.enum(PRIPRAVA),
  kuchyne: () => z.string(),
  zdroj: () => z.url(),
  stitky: () => z.array(z.string()),
  nakup: (required) => (required ? z.array(z.string()).min(1) : z.array(z.string())),
  nakup_hash: () => z.string().regex(/^[0-9a-f]{40}$/),
};

function validatorFor(key: string, required: boolean): z.ZodType {
  const make = FIELD_VALIDATORS[key];
  if (!make) throw new Error(`No validator for frontmatter key ${key}`);
  return make(required);
}

/**
 * Strict frontmatter schema for one category: only the keys in CATEGORY_FIELDS are allowed.
 */
export function frontmatterSchemaFor(typ: RecipeTyp): z.ZodType {
  const { required, optional } = CATEGORY_FIELDS[typ];
  const shape: Record<string, z.ZodType> = {};
  for (const key of required) shape[key] = validatorFor(key, true);
  for (const key of optional) shape[key] = validatorFor(key, false).optional();
  return z.strictObject(shape);
}

/** Validates frontmatter for a category: one message per problem, with the top-level field it concerns. */
export function frontmatterIssues(typ: RecipeTyp, data: Record<string, unknown>): { field: string | null; message: string }[] {
  const result = frontmatterSchemaFor(typ).safeParse(data);
  if (result.success) return [];
  return result.error.issues.flatMap((issue) => {
    if (issue.code === 'unrecognized_keys') {
      return issue.keys.map((key) => ({ field: key, message: `field ${key} is not used for ${typ}` }));
    }
    const field = typeof issue.path[0] === 'string' ? issue.path[0] : null;
    const where = issue.path.length > 0 ? issue.path.map(String).join('.') : 'frontmatter';
    return [{ field, message: `${where}: ${issue.message}` }];
  });
}

export const REQUIRED_SECTIONS = ['### Ingredience', '### Příprava před vařením', '### Postup'] as const;

/** Complete enough to be planned as a meal of the category; only main dishes need more than a status. */
export function rotationReady(r: Recipe, category: RecipeTyp = DEFAULT_CATEGORY): boolean {
  if (!categoryAccepts(category, r.typ) || (r.stav !== 'overeno' && r.stav !== 'novinka')) return false;
  if (category !== DEFAULT_CATEGORY) return true;
  return (
    r.bilkovina !== null &&
    r.omacka !== null &&
    r.casMin !== null &&
    r.nakup.length > 0
  );
}
