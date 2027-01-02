import Anthropic from '@anthropic-ai/sdk';
import { stringify as stringifyYaml } from 'yaml';
import { parseNakup } from './nakup.js';
import { applyPantry } from './pantry.js';
import { categoryFromPath, ingredientsHash, parseRecipe, splitFrontmatter } from './parse.js';
import { BILKOVINA, CATEGORY_DIR, CATEGORY_FIELDS, OMACKA, PRIPRAVA, RECIPE_STAV } from '../types.js';
import type { RecipeTyp } from '../types.js';

export interface EnrichLlm {
  /** Returns the tool input. */
  complete(prompt: string, toolSchema: object): Promise<Record<string, unknown>>;
}

export interface EnrichResult {
  raw: string;
  changed: boolean;
  changes: string[];
  warnings: string[];
}

const KEY_ORDER = [
  'stav', 'porce', 'cas_min', 'bilkovina', 'omacka', 'priprava', 'kuchyne', 'zdroj', 'stitky', 'nakup', 'nakup_hash',
] as const;

const TOOL_NAME = 'save_recipe_fields';
const TOOL_DESCRIPTION = 'Save the meal-planner frontmatter fields and the shopping list (nakup) for the recipe.';

const TOOL_PROPERTIES: Record<string, object> = {
  stav: { type: 'string', enum: [...RECIPE_STAV] },
  porce: { type: 'integer', minimum: 1 },
  cas_min: { type: 'integer', minimum: 1 },
  bilkovina: { type: 'string', enum: [...BILKOVINA] },
  omacka: { type: 'string', enum: [...OMACKA] },
  priprava: { type: 'string', enum: [...PRIPRAVA] },
  kuchyne: { type: 'string' },
  zdroj: { type: 'string' },
  nakup: { type: 'array', items: { type: 'string' } },
};

/** Fields the model may fill (besides stav and nakup, which have their own rules). */
const MODEL_FIELDS = ['porce', 'cas_min', 'bilkovina', 'omacka', 'priprava', 'kuchyne', 'zdroj'] as const;

function allowedKeys(typ: RecipeTyp): Set<string> {
  const { required, optional } = CATEGORY_FIELDS[typ];
  return new Set([...required, ...optional]);
}

/** Tool input schema with only the keys allowed for the category; the category's required keys are required. */
export function enrichToolSchema(typ: RecipeTyp): { type: 'object'; properties: Record<string, object>; required: string[] } {
  const allowed = allowedKeys(typ);
  const properties: Record<string, object> = {};
  for (const [key, schema] of Object.entries(TOOL_PROPERTIES)) {
    if (allowed.has(key)) properties[key] = schema;
  }
  const required = CATEGORY_FIELDS[typ].required.filter((key) => key in properties);
  return { type: 'object', properties, required };
}

function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || (Array.isArray(value) && value.length === 0);
}

/** Serializes frontmatter in the canonical key order (allowed keys of the category) followed by the untouched body. */
export function serializeRecipe(data: Record<string, unknown>, body: string, typ: RecipeTyp): string {
  const allowed = allowedKeys(typ);
  const order = KEY_ORDER.filter((key) => allowed.has(key));
  const ordered: Record<string, unknown> = {};
  for (const key of order) {
    const value = data[key];
    if (value === null || value === undefined) continue;
    if (key === 'stitky' && Array.isArray(value) && value.length === 0) continue;
    ordered[key] = value;
  }
  // Other keys are kept (after the allowed ones) so lint can still report them instead of losing data.
  for (const [key, value] of Object.entries(data)) {
    if (key === 'typ' || (order as readonly string[]).includes(key) || value === null || value === undefined) continue;
    ordered[key] = value;
  }
  return `---\n${stringifyYaml(ordered, { lineWidth: 0 })}---\n${body}`;
}

export function needsEnrich(raw: string, path: string): boolean {
  const typ = categoryFromPath(path);
  // A file outside a category folder cannot be enriched; lint reports it instead.
  if (typ === null) return false;
  const fm = splitFrontmatter(raw);
  if (fm.data === null) return true;
  const { recipe } = parseRecipe(path, raw);
  const parsed: Record<string, unknown> = {
    stav: recipe.stav,
    porce: recipe.porce,
    cas_min: recipe.casMin,
    bilkovina: recipe.bilkovina,
    omacka: recipe.omacka,
    priprava: recipe.priprava,
    kuchyne: recipe.kuchyne,
    zdroj: recipe.zdroj,
    stitky: recipe.stitky,
    nakup: recipe.nakup,
    nakup_hash: recipe.nakupHash,
  };
  if (CATEGORY_FIELDS[typ].required.some((key) => isEmpty(parsed[key]))) return true;
  if (allowedKeys(typ).has('nakup') && recipe.nakup.length > 0) {
    if (recipe.nakupHash === null || recipe.nakupHash !== ingredientsHash(recipe.body)) return true;
  }
  return false;
}

const FIELD_HELP: Record<string, string> = {
  bilkovina: '- bilkovina: the main source of protein, also in meatless dishes ("syr" = cheese, "lusteniny" = legumes); use "bez-masa" only when a meatless dish has no notable source of protein.',
  omacka: '- omacka: the sauce base ("smetanova" = cream; "bez-omacky" = dry dishes like salads or roasted vegetables).',
  cas_min: '- cas_min: the total time in minutes including passive time, taken from the recipe metadata when present.',
  porce: '- porce: number of portions.',
  priprava: '- priprava: the main cooking method.',
  kuchyne: '- kuchyne: the cuisine.',
  zdroj: '- zdroj: the source URL when the recipe links one.',
};

const NAKUP_RULES = [
  'nakup rules: one string per ingredient to buy, in the format "<Rohlík search query> | <amount> | <flags>".',
  '- The query is 1–3 Czech words a shopper would type on rohlik.cz, without amounts (e.g. "kuřecí prsa", "smetana ke šlehání", "pepř mletý", "sůl jemná").',
  '- The amount is the total the recipe uses in g, ml or ks; omit it when the amount is only symbolic (pinch, spoon, handful, slice, to taste).',
  '- A whole piece named without a number, e.g. "citron" or "cibule", is one piece: "citron | 1 ks".',
  '- Flag "spiz" for pantry staples: salt, pepper, cooking oil, sugar, flour, common dried spices, vinegar.',
  '- Flag "nebio" where BIO makes no sense (seafood, pasta, rice, spices, canned goods).',
  '- Leave out water entirely.',
  '- Merge duplicate ingredients and sum their amounts.',
  '- Side dishes from the "Příloha" line: include the main side (e.g. "rýže", "brambory") with a sensible amount for the portions.',
  '- Examples: "kuřecí prsa | 500 g", "sůl jemná | spiz", "rýže jasmínová | 300 g | nebio".',
];

export function buildEnrichPrompt(recipeMarkdown: string, existing: Record<string, unknown> | null, typ: RecipeTyp): string {
  const allowed = allowedKeys(typ);
  const existingText =
    existing && Object.keys(existing).length > 0
      ? `Existing frontmatter values (keep these unless clearly wrong):\n${stringifyYaml(existing, { lineWidth: 0 })}`
      : 'The recipe has no frontmatter yet. Use "novinka" as the stav.';
  const help = Object.entries(FIELD_HELP)
    .filter(([key]) => allowed.has(key))
    .map(([, line]) => line);
  return [
    'This is a Czech household recipe. Fill the meal-planner fields by calling the save_recipe_fields tool.',
    `Category: ${typ} (folder ${CATEGORY_DIR[typ]})`,
    '',
    'Field meanings:',
    ...help,
    '',
    ...(allowed.has('nakup') ? [...NAKUP_RULES, ''] : []),
    existingText,
    '',
    'Recipe:',
    '<recipe>',
    recipeMarkdown,
    '</recipe>',
  ].join('\n');
}

function show(value: unknown): string {
  if (value === null || value === undefined) return '(none)';
  if (Array.isArray(value)) return `[${value.length} items]`;
  return String(value);
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function validEnum(value: unknown, allowed: readonly string[]): string | undefined {
  return typeof value === 'string' && allowed.includes(value) ? value : undefined;
}

function validInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined;
}

function validString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

export async function enrichRecipe(
  raw: string,
  path: string,
  llm: EnrichLlm,
  opts: { force?: boolean; pantry?: string[] } = {},
): Promise<EnrichResult> {
  const typ = categoryFromPath(path);
  if (typ === null) throw new Error(`Cannot enrich a recipe outside a category folder: ${path}`);
  const allowed = allowedKeys(typ);
  const force = opts.force ?? false;
  const fm = splitFrontmatter(raw);
  const body = fm.body;
  const data = fm.data ?? {};
  const hadFrontmatter = fm.data !== null;
  const { recipe } = parseRecipe(path, raw);
  const warnings: string[] = [];

  const model = await llm.complete(buildEnrichPrompt(raw, hadFrontmatter ? data : null, typ), enrichToolSchema(typ));

  // Existing values that parse as valid, keyed like the frontmatter.
  const existingAll: Record<string, unknown> = {
    porce: recipe.porce,
    cas_min: recipe.casMin,
    bilkovina: recipe.bilkovina,
    omacka: recipe.omacka,
    priprava: recipe.priprava,
    kuchyne: recipe.kuchyne,
    zdroj: recipe.zdroj,
  };
  const modelAll: Record<string, unknown> = {
    porce: validInt(model.porce),
    cas_min: validInt(model.cas_min),
    bilkovina: validEnum(model.bilkovina, BILKOVINA),
    omacka: validEnum(model.omacka, OMACKA),
    priprava: validEnum(model.priprava, PRIPRAVA),
    kuchyne: validString(model.kuchyne),
    zdroj: validString(model.zdroj),
  };

  const next: Record<string, unknown> = { ...data };
  delete next.typ;
  for (const key of MODEL_FIELDS) {
    if (!allowed.has(key)) continue;
    const current = existingAll[key];
    const proposed = modelAll[key];
    if (force) {
      if (proposed !== undefined) next[key] = proposed;
      else if (current !== null) next[key] = current;
    } else if (current !== null && current !== undefined) {
      next[key] = current;
    } else if (proposed !== undefined) {
      next[key] = proposed;
    }
  }

  if (recipe.stav !== null) {
    next.stav = recipe.stav;
  } else {
    const proposedStav = hadFrontmatter ? validEnum(model.stav, RECIPE_STAV) : undefined;
    next.stav = proposedStav ?? 'novinka';
    if (next.stav === 'novinka') warnings.push('stav defaulted to novinka – please confirm');
  }

  if (allowed.has('nakup')) {
    const bodyHash = ingredientsHash(body);
    const existingNakup = Array.isArray(data.nakup) ? (data.nakup as unknown[]) : [];
    const hashMismatch = existingNakup.length > 0 && data.nakup_hash !== bodyHash;
    if (existingNakup.length === 0 || force || hashMismatch) {
      const entries = Array.isArray(model.nakup) ? (model.nakup as unknown[]) : [];
      const kept: string[] = [];
      for (const entry of entries) {
        if (typeof entry !== 'string') {
          warnings.push(`dropped nakup entry "${String(entry)}": not a string`);
          continue;
        }
        const parsed = parseNakup(entry);
        if ('error' in parsed) warnings.push(`dropped nakup entry "${entry}": ${parsed.error}`);
        else kept.push(entry);
      }
      next.nakup = kept;
    }
    if (Array.isArray(next.nakup)) next.nakup = applyPantry(next.nakup, opts.pantry ?? []);
    const nakup = next.nakup;
    if (Array.isArray(nakup) && nakup.length > 0) next.nakup_hash = bodyHash;
    else delete next.nakup_hash;
  }

  const changes: string[] = [];
  for (const key of ['typ', ...KEY_ORDER]) {
    const before = data[key];
    const after = next[key];
    if (isEmpty(before) && isEmpty(after)) continue;
    if (!sameValue(before, after)) changes.push(`${key}: ${show(before)} → ${show(after)}`);
  }

  const out = serializeRecipe(next, body, typ);
  return { raw: out, changed: out !== raw, changes, warnings };
}

export function createAnthropicLlm(apiKey: string, model = 'claude-sonnet-5-5'): EnrichLlm {
  const client = new Anthropic({ apiKey });
  return {
    async complete(prompt, toolSchema) {
      const res = await client.messages.create({
        model,
        max_tokens: 4000,
        tools: [{ name: TOOL_NAME, description: TOOL_DESCRIPTION, input_schema: toolSchema as Anthropic.Tool.InputSchema }],
        tool_choice: { type: 'tool', name: TOOL_NAME },
        messages: [{ role: 'user', content: prompt }],
      });
      for (const block of res.content) {
        if (block.type === 'tool_use') return block.input as Record<string, unknown>;
      }
      throw new Error('Model returned no tool call');
    },
  };
}
