import { createHash } from 'node:crypto';
import { parse as parseYaml } from 'yaml';
import { parseNakup } from './nakup.js';
import { BILKOVINA, CATEGORY_DIR, NEW_RECIPE_TYP, OMACKA, PRIPRAVA, RECIPE_STAV, RECIPE_TYP } from '../types.js';
import type { NakupItem, Recipe, RecipeIssue, RecipeTyp } from '../types.js';

export const TITLE_RE = /^#\s+(.+?)\s*$/;

/** Description of a category kept in its folder; it is not a recipe. */
const CATEGORY_NOTE = '_index.md';

/** The household's pantry list in the recipe folder; not a recipe either. */
export const PANTRY_NOTE = '_spiz.md';

/** Whether a file name belongs to a recipe. */
export function isRecipeFile(name: string): boolean {
  return name.endsWith('.md') && name !== CATEGORY_NOTE && name !== PANTRY_NOTE;
}

/** Category from the folder directly above the file, or null when it is not a known category folder. */
export function categoryFromPath(path: string): RecipeTyp | null {
  const parts = path.split('/');
  if (parts.length < 2) return null;
  const dir = parts[parts.length - 2];
  return RECIPE_TYP.find((typ) => CATEGORY_DIR[typ] === dir) ?? null;
}

export function splitFrontmatter(raw: string): { data: Record<string, unknown> | null; body: string; error: string | null } {
  const text = raw.replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) return { data: null, body: raw, error: null };
  const lines = text.split('\n');
  let close = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i] === '---') {
      close = i;
      break;
    }
  }
  if (close === -1) return { data: null, body: raw, error: null };
  const yamlText = lines.slice(1, close).join('\n');
  const body = lines.slice(close + 1).join('\n');
  let parsed: unknown;
  try {
    parsed = parseYaml(yamlText);
  } catch (e) {
    return { data: null, body, error: `invalid YAML: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (parsed === null || parsed === undefined) return { data: {}, body, error: null };
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { data: null, body, error: 'invalid YAML: frontmatter is not a mapping' };
  }
  return { data: parsed as Record<string, unknown>, body, error: null };
}

/** Lines of a `### ` section: from the heading up to the next `### ` line, a `---` line, or the end. */
export function sectionLines(body: string, heading: string): string[] | null {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((l) => l.startsWith(heading));
  if (start === -1) return null;
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith('### ') || line === '---') break;
    out.push(line);
  }
  return out;
}

export function ingredientsSection(body: string): string | null {
  const lines = sectionLines(body, '### Ingredience');
  if (lines === null) return null;
  return lines.map((l) => l.trimEnd()).join('\n').trim();
}

export function ingredientsHash(body: string): string | null {
  const section = ingredientsSection(body);
  if (section === null) return null;
  return createHash('sha1').update(section).digest('hex');
}

function show(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function present(value: unknown): boolean {
  return value !== undefined && value !== null;
}

export function parseRecipe(path: string, raw: string): { recipe: Recipe; issues: RecipeIssue[] } {
  const base = path.split('/').pop() ?? path;
  const slug = base.endsWith('.md') ? base.slice(0, -3) : base;
  const issues: RecipeIssue[] = [];
  const error = (message: string) => issues.push({ slug, level: 'error', message });
  const warning = (message: string) => issues.push({ slug, level: 'warning', message });

  const fm = splitFrontmatter(raw);
  const body = fm.body;
  if (fm.error) error(fm.error);
  else if (fm.data === null) error('missing frontmatter');
  const data = fm.data ?? {};

  let title = slug;
  for (const line of body.replace(/\r\n/g, '\n').split('\n')) {
    const m = TITLE_RE.exec(line);
    if (m) {
      title = m[1]!;
      break;
    }
  }

  const ingredients: string[] = [];
  const section = ingredientsSection(body);
  if (section !== null) {
    for (const line of section.split('\n')) {
      const m = /^\s*-\s+/.exec(line);
      if (!m) continue;
      const text = line.slice(m[0].length).replace(/\*\*/g, '').trim();
      if (text === '' || /^\*?Příloha:/i.test(text)) continue;
      ingredients.push(text);
    }
  }

  function enumField<T extends string>(field: string, allowed: readonly T[]): T | null {
    const value = data[field];
    if (!present(value)) return null;
    if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T;
    error(`invalid value for ${field}: ${show(value)}`);
    return null;
  }

  function positiveInt(field: string): number | null {
    const value = data[field];
    if (!present(value)) return null;
    if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value;
    warning(`invalid ${field}: ${show(value)}`);
    return null;
  }

  function stringField(field: string): string | null {
    const value = data[field];
    return typeof value === 'string' ? value : null;
  }

  const typ = categoryFromPath(path);
  if (typ === null) {
    error(`recipe must be inside a category folder (${NEW_RECIPE_TYP.map((t) => CATEGORY_DIR[t]).join(', ')})`);
  }
  if (Object.hasOwn(data, 'typ')) error('typ is defined by the folder; remove it from the frontmatter');
  const stav = enumField('stav', RECIPE_STAV);
  const porce = positiveInt('porce');
  const casMin = positiveInt('cas_min');
  const bilkovina = enumField('bilkovina', BILKOVINA);
  const omacka = enumField('omacka', OMACKA);
  const priprava = enumField('priprava', PRIPRAVA);

  const rawStitky = data.stitky;
  const stitky = Array.isArray(rawStitky) && rawStitky.every((s) => typeof s === 'string') ? (rawStitky as string[]) : [];

  const nakup: NakupItem[] = [];
  const rawNakup = data.nakup;
  if (Array.isArray(rawNakup)) {
    rawNakup.forEach((entry: unknown, i) => {
      if (typeof entry !== 'string') {
        error(`nakup[${i}]: not a string`);
        return;
      }
      const parsed = parseNakup(entry);
      if ('error' in parsed) error(`nakup[${i}]: ${parsed.error}`);
      else nakup.push(parsed);
    });
  }

  const recipe: Recipe = {
    slug,
    path,
    title,
    typ,
    stav,
    porce,
    casMin,
    bilkovina,
    omacka,
    priprava,
    kuchyne: stringField('kuchyne'),
    zdroj: stringField('zdroj'),
    stitky,
    nakup,
    nakupHash: stringField('nakup_hash'),
    ingredients,
    body,
    raw,
  };
  return { recipe, issues };
}
