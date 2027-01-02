// MCP tools: thin adapters from tool calls to the operations layer.
import { RECIPE_STYLE, RECIPE_TEMPLATE } from './recipeDocs.generated.js';
import type { CallToolResult, McpServer, ServerContext, ToolAnnotations } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { parseDay, sendDayOf, sendsWeekAhead } from '../core/week.js';
import { mealName, parseSlotKey, weekMeals } from '../ops/describe.js';
import { formatTime } from '../ops/schedule.js';
import {
  addProducts, cartCandidates, fixRecipes, getHistory, getPantry, getRecipe, getRohlikCart, getSchedule, getWeekPlan, listRecipes, pause,
  previewPlan, proposeRecipe, recordCookedMeal, rerollDay, resume, reviewRecipes, runTick, setNextMeals, setRecipeStatus, setSchedule,
  finishRohlikLogin, startRohlikLogin, updatePantry,
} from '../ops/index.js';
import {
  OpError, type Actor, type CartCandidateItem, type CookedCorrection, type Deps, type ScheduleView, type SchedulePatch, type WeekPlanView,
} from '../ops/types.js';
import {
  BILKOVINA, CATEGORY_DIR, DAYS, DEFAULT_CATEGORY, DEFAULT_WEEKDAY_MAX_MINUTES, LEGACY_BREAKFAST, NEW_RECIPE_TYP,
  NOVINKY_MODES, OMACKA,
  RECIPE_STAV, RECIPE_TYP, WEEKEND,
  type ActionTarget, type Day, type PickCandidate, type RecipeTyp, type RohlikCartItem, type SlotKey,
} from '../types.js';

const READ: ToolAnnotations = { readOnlyHint: true };
const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };

const categoryHelp = (types: readonly RecipeTyp[]) => types.map((t) => `${t} (folder ${CATEGORY_DIR[t]})`).join(', ');
const NEW_CATEGORY_HELP = categoryHelp(NEW_RECIPE_TYP);
const CATEGORY_HELP = `${NEW_CATEGORY_HELP}; the older ${LEGACY_BREAKFAST} means snidane and svacina together`;

const DAY_HELP = 'Day of the week: English (thu, thursday) or Czech names (čtvrtek, čt, sobota) are accepted.';
const MEAL_HELP = 'When a day has more meals, add the number of the meal, e.g. sat-2 for the second meal on Saturday.';
const weekStartArg = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional()
  .describe('Monday of the cooking week (YYYY-MM-DD); defaults to the current/upcoming week. When the email goes out a week ahead, pass the Monday of the week you mean.');
const dateArg = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('Cooking date YYYY-MM-DD (today or earlier).');
const mealArgs = {
  category: z.enum(RECIPE_TYP).optional().describe('Which meal of the day, when it has more of them: its category.'),
  meal: z.number().int().min(1).max(4).optional().describe('Which meal of the day, when it has more of them: its order from 1.'),
};

interface ToolOk {
  text: string;
  data: unknown;
}

function toDay(value: string): Day {
  const day = parseDay(value);
  if (!day) throw new OpError('invalid', `unknown day "${value}"`);
  return day;
}

function toKey(value: string): SlotKey {
  const key = parseSlotKey(value);
  if (!key) throw new OpError('invalid', `unknown day "${value}"`);
  return key;
}

function pickedMeal(args: { category?: RecipeTyp; meal?: number }): { category?: RecipeTyp; slot?: number } {
  return {
    ...(args.category !== undefined ? { category: args.category } : {}),
    ...(args.meal !== undefined ? { slot: args.meal } : {}),
  };
}

function actorOf(ctx: ServerContext): Actor | null {
  const login = ctx.http?.authInfo?.extra?.login;
  return typeof login === 'string' && login !== '' ? { kind: 'mcp', id: login } : null;
}

async function run(ctx: ServerContext, fn: (actor: Actor) => Promise<ToolOk>): Promise<CallToolResult> {
  const actor = actorOf(ctx);
  if (!actor) return { isError: true, content: [{ type: 'text', text: 'Not authenticated' }] };
  try {
    const { text, data } = await fn(actor);
    return { content: [{ type: 'text', text }], structuredContent: data as CallToolResult['structuredContent'] };
  } catch (err) {
    if (err instanceof OpError) {
      return { isError: true, content: [{ type: 'text', text: `${err.code}: ${err.message}` }] };
    }
    console.error('MCP tool failed', err);
    return { isError: true, content: [{ type: 'text', text: 'Internal error' }] };
  }
}

function summarizeWeek(view: WeekPlanView): string {
  if (!view.plan) return `Week ${view.weekStart}: no plan yet.`;
  const empty = view.empty ?? [];
  const all = [...view.current.map(({ item }) => item), ...empty];
  const days = [
    ...view.current.map(({ item, recipe }) => ({ meal: item, title: recipe?.title ?? item.recipeTitle })),
    ...empty.map((e) => ({ meal: e, title: 'nothing cooked' })),
  ]
    .sort((a, b) => DAYS.indexOf(a.meal.day) - DAYS.indexOf(b.meal.day) || (a.meal.slot ?? 1) - (b.meal.slot ?? 1))
    .map((d) => `${mealName(d.meal, all)} — ${d.title}`);
  return `Week ${view.weekStart} (${view.plan.status}): ${days.length ? days.join('; ') : 'no dishes'}.`;
}

function describeCorrection(c: CookedCorrection): string {
  const was = c.previous?.title ?? 'nothing cooked';
  const now = c.now?.title ?? 'nothing cooked';
  const meal = c.category && c.category !== DEFAULT_CATEGORY ? `${c.day} ${c.category}` : c.day;
  return c.changed ? `${c.date} (${meal}): ${was} → ${now}.` : `${c.date} (${meal}): already recorded as ${now}.`;
}

function summarizeSchedule(s: ScheduleView): string {
  const paused = s.pausedUntil ? ` Paused until ${s.pausedUntil}.` : '';
  const next = s.nextSendAt ? ` Next email: ${s.nextSendAt}.` : '';
  const queued = s.nextMeals.length ? ` Requested next: ${s.nextMeals.join(', ')}.` : '';
  const before = s.sendDaysBefore === null ? '' : ` (${s.sendDaysBefore} days before the first meal)`;
  const ahead = before + (sendsWeekAhead(s) ? ' for the next week' : '');
  const meals = s.meals ? `meals ${weekMeals(s)}` : `cooking ${s.cookDays.join(', ')}`;
  const weekendOnly = s.novinkyDays.length === WEEKEND.length && WEEKEND.every((d) => s.novinkyDays.includes(d));
  const novinkyDays = weekendOnly ? '' : ` New recipe days: ${s.novinkyDays.join(', ')}.`;
  let limit = '';
  if (s.weekdayMaxMinutes === null) limit = ' No weekday time limit.';
  else if (s.weekdayMaxMinutes !== DEFAULT_WEEKDAY_MAX_MINUTES) limit = ` Weekday limit: ${s.weekdayMaxMinutes} min.`;
  const note = s.householdNote ? ` Household note: ${s.householdNote.replace(/\.$/, '')}.` : '';
  const warnings = (s.shortages ?? [])
    .map((x) => ` Warning: only ${x.recipes} usable ${x.category} recipes for ${x.meals} meals a week, so dishes repeat within a week.`)
    .join('') + (s.thisWeekUnplanned ? ' Warning: this week has no plan and will not get one; the next email plans the next week.' : '');
  const time = formatTime(s.sendHour, s.sendMinute);
  const email =
    s.mealsPerEmail === null
      ? `Email ${sendDayOf(s)} ${time}${ahead}`
      : `Email for every ${s.mealsPerEmail} meals, ${s.sendDaysBefore} days before the first of them at ${time}`;
  return `${email}, ${meals}, cooldown ${s.cooldownDays} days, recipients ${s.recipients.join(', ') || 'none'}. Excluded proteins: ${s.excludedBilkovina.join(', ') || 'none'}. New recipes: ${s.novinky}.${novinkyDays}${limit}${note}${queued}${paused}${next}${warnings}`;
}

function toTarget(value: string): ActionTarget {
  return value.trim().toLowerCase() === 'all' ? 'all' : toKey(value);
}

const MAX_LISTED_CANDIDATES = 8;

function describeCandidate(c: PickCandidate): string {
  const flags = [c.boughtBefore && 'bought', c.chosenLastTime && 'last', c.isBio && 'BIO', !c.inStock && 'out-of-stock'].filter(Boolean);
  const details = [c.textualAmount, c.priceCzk !== null ? `${c.priceCzk} Kč` : null, ...flags].filter(Boolean);
  return `[${c.productId}] ${c.productName}${details.length ? ` (${details.join(', ')})` : ''}`;
}

function describeCandidateItem(item: CartCandidateItem): string {
  const amount = item.amount !== null ? `${item.amount}${item.unit ?? ''}` : null;
  const meta = [amount, item.pantry ? 'pantry' : null].filter(Boolean);
  const head = `${item.key} ${item.query}${meta.length ? ` (${meta.join(', ')})` : ''}`;
  let body: string;
  if (item.searchFailed) body = 'search failed';
  else if (item.candidates.length === 0) body = 'no candidates';
  else body = item.candidates.slice(0, MAX_LISTED_CANDIDATES).map(describeCandidate).join('; ');
  const suggestion = item.suggestion ? ` | suggestion: [${item.suggestion.productId}] ×${item.suggestion.quantity}` : ' | suggestion: none';
  return `${head} → ${body}${suggestion}`;
}

function describeCartItem(i: RohlikCartItem): string {
  const details = [i.textualAmount, i.priceCzk !== null ? `${i.priceCzk} Kč` : null].filter(Boolean);
  return `${i.quantity}× [${i.productId}] ${i.productName}${details.length ? ` (${details.join(', ')})` : ''}`;
}

const CANDIDATES_HELP = [
  'Step 1 of filling the Rohlík cart: you (Claude) choose the products, no automatic matching runs.',
  'Returns, per shopping-list item of the planned day (or all days), the Rohlík search results with signals (bought before, chosen last time, BIO, in stock, pack size, price).',
  'Choose per item by these rules, in priority order:',
  '1. The same ingredient a cook would buy (never lime for lemon, onion for garlic, sweet potato for potatoes, cream cheese for whipping cream; close equivalents like Grana Padano for parmezán are fine).',
  '2. Fresh/plain form unless asked. For cheese prefer a whole piece over pre-grated (strouhaný): the household grates it themselves; pre-grated is fine only when no whole piece fits.',
  '3. In stock.',
  '4. boughtBefore beats everything else, then chosenLastTime, then BIO when preferBio, then pack size, then price.',
  '5. The quantity covers the amount; being up to 20 % short is fine.',
  '6. Skip an item when nothing fits and tell the user.',
  '`suggestion` is the rule-based guess.',
  'Call get_rohlik_cart first. Someone else in the household may have added the same products earlier for another purpose, so do not silently skip them: before adding, tell the user which chosen products are already in the cart (and how many) and ask whether to add them again for this meal; add them if the user agrees.',
  'Then call add_products_to_cart with your choices.',
  'Sources (pass exactly one): `target` for the planned days; `recipes` for one-off shopping for any recipe (e.g. pancakes for Sunday): find it with list_recipes (all categories) and pass its slug; `items` when the recipe has no shopping list: read it with get_recipe and pass its ingredients as shopping queries (e.g. "hladká mouka", amounts in g/ml/ks; skip water, salt and similar pantry staples unless the user asks).',
  'One-off shopping (recipes or items) does not change the meal plan, the history or the queue; call add_products_to_cart with remember=false for it.',
  `Target: "all" or a day. ${DAY_HELP} ${MEAL_HELP}`,
].join(' ');

function recipeStyleDocs(): string {
  return `${RECIPE_STYLE}\n\n---\n\n${RECIPE_TEMPLATE}`;
}

export function registerTools(server: McpServer, getDeps: () => Deps): void {
  server.registerTool(
    'get_week_plan',
    {
      title: 'Get week plan',
      description:
        'What are we cooking this week? Returns the meal plan for a week (default: the current/upcoming one) with each planned meal, its recipe, and whether the plan email was sent.',
      inputSchema: z.object({ week_start: weekStartArg }),
      annotations: READ,
    },
    (args, ctx) =>
      run(ctx, async () => {
        const view = await getWeekPlan(getDeps(), { weekStart: args.week_start });
        return { text: summarizeWeek(view), data: view };
      }),
  );

  server.registerTool(
    'preview_plan',
    {
      title: 'Preview upcoming plans',
      description:
        'Dry run of the next weekly picks without saving anything or sending email. Useful to check how the rotation would choose recipes for the coming weeks.',
      inputSchema: z.object({ weeks: z.number().int().min(1).max(12).optional().describe('How many weeks to preview (1–12).') }),
      annotations: READ,
    },
    (args, ctx) =>
      run(ctx, async () => {
        const previews = await previewPlan(getDeps(), { weeks: args.weeks });
        const text = previews
          .map((p) => `Week ${p.weekStart}: ${p.items.map((i) => `${mealName(i, p.items)} — ${i.recipe.title}`).join('; ') || 'no dishes'}.`)
          .join(' ');
        return { text: text || 'Nothing to preview.', data: previews };
      }),
  );

  server.registerTool(
    'list_recipes',
    {
      title: 'List recipes',
      description:
        'Browse the whole household recipe collection, every category (main dishes, soups, breakfasts, snacks, side dishes, salads, desserts, baking, holiday dishes, drinks, preserves and sauces), not only dishes in the meal plan. Optional filters: category (folder), status, main protein, sauce type, maximum total time, and free text matched against title and ingredients.',
      inputSchema: z.object({
        typ: z.enum(RECIPE_TYP).optional().describe(`Category, defined by the recipe's folder: ${CATEGORY_HELP}.`),
        stav: z.enum(RECIPE_STAV).optional().describe('Status: overeno (proven), novinka (new), archiv (archived).'),
        bilkovina: z.enum(BILKOVINA).optional().describe('Main protein.'),
        omacka: z.enum(OMACKA).optional().describe('Sauce type.'),
        max_cas_min: z.number().int().positive().optional().describe('Maximum total time in minutes.'),
        text: z.string().optional().describe('Free-text search.'),
      }),
      annotations: READ,
    },
    (args, ctx) =>
      run(ctx, async () => {
        const recipes = await listRecipes(getDeps(), {
          filter: {
            typ: args.typ,
            stav: args.stav,
            bilkovina: args.bilkovina,
            omacka: args.omacka,
            maxCasMin: args.max_cas_min,
            text: args.text,
          },
        });
        const names = recipes.map((r) => `${r.title} (${r.slug})`).join('; ');
        return { text: `${recipes.length} recipes${names ? `: ${names}` : ''}.`, data: recipes };
      }),
  );

  server.registerTool(
    'get_recipe',
    {
      title: 'Get recipe',
      description: 'Full recipe by slug from any category: frontmatter fields, ingredients, shopping list, and the complete markdown text.',
      inputSchema: z.object({ slug: z.string().min(1).describe('Recipe slug, e.g. kremove-kure.') }),
      annotations: READ,
    },
    (args, ctx) =>
      run(ctx, async () => {
        const recipe = await getRecipe(getDeps(), { slug: args.slug });
        if (!recipe) throw new OpError('not_found', `recipe "${args.slug}" does not exist`);
        return { text: `${recipe.title} (${recipe.slug}), ${recipe.ingredients.length} ingredients.\n\n${recipe.raw}`, data: recipe };
      }),
  );

  server.registerTool(
    'get_history',
    {
      title: 'Get cooking history',
      description: 'What we cooked in recent weeks, including which dishes were swapped for another recipe.',
      inputSchema: z.object({
        weeks: z.number().int().min(1).max(52).default(8).describe('How many weeks back (1–52, default 8).'),
      }),
      annotations: READ,
    },
    (args, ctx) =>
      run(ctx, async () => {
        const history = await getHistory(getDeps(), { weeks: args.weeks });
        const text = history
          .map((w) => {
            const items = w.items
              .map((i) => {
                const all = w.items.filter((x) => x === i || (!x.replaced && !(i.replaced && x.day === i.day && x.slot === i.slot)));
                return `${mealName(i, all)} — ${i.recipeTitle ?? 'nothing cooked'}${i.replaced ? ' (swapped)' : ''}`;
              })
              .join('; ');
            return `Week ${w.weekStart} (${w.status}): ${items || 'no dishes'}.`;
          })
          .join(' ');
        return { text: text || 'No history yet.', data: history };
      }),
  );

  server.registerTool(
    'get_schedule',
    {
      title: 'Get schedule',
      description:
        'When the weekly plan email goes out, which meals are planned on which days, whether emails are paused, the recipe cooldown, recipients, the excluded proteins, how often and on which days new recipes are planned, the weekday time limit, the household\'s note for the AI, and the requested next meals.',
      inputSchema: z.object({}),
      annotations: READ,
    },
    (_args, ctx) =>
      run(ctx, async () => {
        const schedule = await getSchedule(getDeps());
        return { text: summarizeSchedule(schedule), data: schedule };
      }),
  );

  server.registerTool(
    'review_recipes',
    {
      title: 'Review recipes',
      description:
        'Review every recipe against the prescribed format (dry run, nothing changes). Per recipe: the automatic fixes fix_recipes would make (removing a typ key or fields the category does not use, canonical frontmatter order, recomputing nakup_hash, moving images into recepty/_img and rewriting their links, including Obsidian ![[...]] embeds) and the remaining issues that need your input (missing required fields such as bilkovina, omacka, cas_min or nakup, body sections out of style, images not found). Also lists image files outside _img that no recipe uses.',
      inputSchema: z.object({}),
      annotations: READ,
    },
    (_args, ctx) =>
      run(ctx, async () => {
        const v = await reviewRecipes(getDeps());
        const lines = v.recipes.map((r) => {
          const issues = r.remainingIssues.map((i) => `${i.level}: ${i.message}`);
          return `${r.slug}: auto [${r.changes.join('; ') || '-'}] needs input [${issues.join('; ') || '-'}]`;
        });
        lines.push(`${v.cleanCount} recipes need nothing.`);
        if (v.orphanImages.length > 0) lines.push(`Unused images outside _img: ${v.orphanImages.join(', ')}`);
        return { text: lines.join('\n'), data: v };
      }),
  );

  server.registerTool(
    'fix_recipes',
    {
      title: 'Fix recipes',
      description:
        'Apply the automatic fixes from review_recipes plus your patches, all as one pull request in the recipes repo (the user merges it). Fill missing frontmatter fields from the recipe content (read it with get_recipe) following get_recipe_style; ask the user about values you cannot infer (e.g. whether a dish is overeno or novinka). Use `markdown` with the complete corrected file only when the body itself must be rewritten to the recipe style (Czech, metric units). Returns what changed, what still remains, and the pull request URL (null when nothing needed changing).',
      inputSchema: z.object({
        slugs: z.array(z.string().min(1)).max(100).optional().describe('Limit the revision to these recipes; default all.'),
        frontmatter: z
          .array(
            z.object({
              slug: z.string().min(1),
              set: z.record(z.string(), z.unknown()).optional().describe('Frontmatter fields to set, e.g. {"bilkovina": "kure", "cas_min": 30}.'),
              unset: z.array(z.string()).optional().describe('Frontmatter fields to remove.'),
            }),
          )
          .max(50)
          .optional(),
        markdown: z
          .array(z.object({ slug: z.string().min(1), markdown: z.string().min(1).max(100_000).describe('Complete corrected recipe file.') }))
          .max(50)
          .optional(),
        category: z
          .array(z.object({ slug: z.string().min(1), category: z.enum(NEW_RECIPE_TYP) }))
          .max(50)
          .optional()
          .describe(`Move recipes into the folder of a category you decide from the dish (needed for files outside a category folder, e.g. added in Obsidian to the recipes root); combine with frontmatter to fill that category's fields: ${NEW_CATEGORY_HELP}.`),
      }),
      annotations: WRITE,
    },
    (args, ctx) =>
      run(ctx, async (actor) => {
        const r = await fixRecipes(getDeps(), {
          slugs: args.slugs,
          frontmatter: args.frontmatter,
          markdown: args.markdown,
          category: args.category,
          actor,
        });
        const remaining = r.recipes.filter((x) => x.remainingIssues.length > 0).map((x) => x.slug);
        const text = r.prUrl
          ? `Pull request opened: ${r.prUrl}. Changed ${r.recipes.filter((x) => x.changed).length} recipes; still with issues: ${remaining.join(', ') || 'none'}.`
          : `Nothing to change. Still with issues: ${remaining.join(', ') || 'none'}.`;
        return { text, data: r };
      }),
  );

  server.registerTool(
    'get_recipe_style',
    {
      title: 'Get recipe style guide',
      description:
        'Returns the recipe style guide and the recipe file template. Call this before propose_recipe and follow it exactly.',
      inputSchema: z.object({}),
      annotations: READ,
    },
    (_args, ctx) =>
      run(ctx, async () => {
        const text = recipeStyleDocs();
        return { text, data: { text } };
      }),
  );

  server.registerTool(
    'reroll_day',
    {
      title: 'Swap a planned recipe',
      description: `Replace the recipe of one planned meal with another one that fits the rotation rules, then email the household the updated plan. ${DAY_HELP} ${MEAL_HELP}`,
      inputSchema: z.object({
        day: z.string().min(1).describe(`${DAY_HELP} ${MEAL_HELP}`),
        category: z.enum(RECIPE_TYP).optional().describe('Which meal of the day, when it has more of them.'),
        week_start: weekStartArg,
      }),
      annotations: WRITE,
    },
    (args, ctx) =>
      run(ctx, async (actor) => {
        const view = await rerollDay(getDeps(), {
          day: toKey(args.day),
          ...(args.category !== undefined ? { category: args.category } : {}),
          weekStart: args.week_start,
          actor,
        });
        return { text: summarizeWeek(view), data: view };
      }),
  );

  server.registerTool(
    'get_cart_candidates',
    {
      title: 'Get Rohlík cart candidates',
      description: CANDIDATES_HELP,
      inputSchema: z.object({
        target: z.string().min(1).optional().describe(`Planned days: "all" or a day. ${DAY_HELP} ${MEAL_HELP}`),
        week_start: weekStartArg,
        recipes: z
          .array(z.string().min(1))
          .min(1)
          .max(5)
          .optional()
          .describe('One-off shopping: recipe slugs from any category (max 5); their shopping lists are used.'),
        items: z
          .array(
            z.object({
              query: z.string().min(1).max(200).describe('Shopping query, e.g. "hladká mouka".'),
              amount: z.number().positive().optional().describe('Amount needed.'),
              unit: z.enum(['g', 'ml', 'ks']).optional().describe('Unit of the amount.'),
            }),
          )
          .min(1)
          .max(40)
          .optional()
          .describe('One-off shopping: free shopping-list lines, e.g. ingredients of a recipe without a shopping list.'),
        include_pantry: z
          .boolean()
          .optional()
          .describe('Also search the pantry staples. Off by default: their names come back in pantryNotSearched; list them to the user, ask whether any ran out, and search them only if so.'),
      }),
      annotations: READ,
    },
    (args, ctx) =>
      run(ctx, async () => {
        const view = await cartCandidates(getDeps(), {
          target: args.target !== undefined ? toTarget(args.target) : undefined,
          weekStart: args.week_start,
          includePantry: args.include_pantry,
          recipes: args.recipes,
          items: args.items,
        });
        const lines = view.items.map(describeCandidateItem);
        if (view.pantryNotSearched.length > 0) {
          lines.push(`Pantry staples (not searched): ${view.pantryNotSearched.join(', ')}. List them to the user and ask whether any ran out before adding; search them with include_pantry=true if so.`);
        }
        return { text: lines.join('\n') || 'No items to buy.', data: view };
      }),
  );

  server.registerTool(
    'add_products_to_cart',
    {
      title: 'Add chosen products to Rohlík cart',
      description:
        'Adds exactly these products to the Rohlík cart (only adds, never removes anything) and remembers each choice for next time. Use the product ids from get_cart_candidates. If some of them are already in the cart (see get_rohlik_cart), tell the user before calling this and include them only when the user agrees.',
      inputSchema: z.object({
        items: z
          .array(
            z.object({
              query: z.string().min(1).max(200).describe('The shopping-list query the product is for (from get_cart_candidates).'),
              product_id: z.number().int().positive().describe('Rohlík product id.'),
              product_name: z.string().min(1).max(200).describe('Rohlík product name.'),
              quantity: z.number().int().min(1).max(10).describe('Number of packs (1–10).'),
            }),
          )
          .min(1)
          .max(40)
          .describe('Products to add (max 40).'),
        remember: z
          .boolean()
          .optional()
          .describe('Remember the choices for next time (default true); set false for one-off shopping outside the meal plan.'),
      }),
      annotations: WRITE,
    },
    (args, ctx) =>
      run(ctx, async (actor) => {
        const result = await addProducts(getDeps(), {
          items: args.items.map((i) => ({ query: i.query, productId: i.product_id, productName: i.product_name, quantity: i.quantity })),
          actor,
          remember: args.remember,
        });
        const list = result.added.map((i) => `${i.quantity}× ${i.productName}`).join(', ');
        return { text: `Added ${result.added.length} products: ${list}.`, data: result };
      }),
  );

  server.registerTool(
    'get_rohlik_cart',
    {
      title: 'Get Rohlík cart',
      description: 'Current Rohlík cart contents and total.',
      inputSchema: z.object({}),
      annotations: READ,
    },
    (_args, ctx) =>
      run(ctx, async () => {
        const cart = await getRohlikCart(getDeps());
        const lines = cart.items.map(describeCartItem);
        const total = cart.totalPriceCzk !== null ? `Total: ${cart.totalPriceCzk} Kč.` : '';
        const text = [lines.length ? lines.join('\n') : 'The cart is empty.', total].filter(Boolean).join('\n');
        return { text, data: cart };
      }),
  );

  server.registerTool(
    'send_plan_now',
    {
      title: 'Send plan email now',
      description: "Send (or resend) this week's plan email to the household right now.",
      inputSchema: z.object({}),
      annotations: WRITE,
    },
    (_args, ctx) =>
      run(ctx, async () => {
        const outcome = await runTick(getDeps(), { source: 'manual', force: true });
        let text: string;
        switch (outcome.kind) {
          case 'sent': text = `Sent the plan for week ${outcome.weekStart}.`; break;
          case 'already_sent': text = `The plan for week ${outcome.weekStart} was already sent.`; break;
          case 'busy': text = `The plan for week ${outcome.weekStart} is being sent right now.`; break;
          case 'skipped': text = `Skipped week ${outcome.weekStart}: ${outcome.reason}.`; break;
          case 'not_due': text = `Not sent: ${outcome.reason}.`; break;
          case 'failed': text = `Sending failed: ${outcome.error}.`; break;
        }
        return { text, data: outcome };
      }),
  );

  server.registerTool(
    'set_schedule',
    {
      title: 'Change schedule',
      description: `Change what is planned each week and when the plan email goes out: any number of meals (up to 4 a day) from any category on any days, how many meals one email plans, the recipe cooldown, the recipients, the excluded proteins, how often new recipes are planned, the weekday time limit, or the household's note. Only the given fields change. When the user gives only numbers (e.g. "five main dishes and two soups a week"), propose the days, and call this after the user agrees. An email day that is not before the first meal of the week plans the next week. When this week has no plan yet, its new email time has passed and its first meal is still ahead, the email goes out within minutes; say so before changing the time. Tell the user about every warning in the result. ${DAY_HELP}`,
      inputSchema: z.object({
        send_day: z.string().min(1).optional().describe(`Fixed day the email is sent; replaces send_days_before. ${DAY_HELP}`),
        send_days_before: z
          .number()
          .int()
          .min(1)
          .max(7)
          .optional()
          .describe('Send the email this many days before the first meal it plans, whatever day that is; 3 before a Monday meal is Friday. Replaces send_day, so pass only one of them.'),
        meals_per_email: z
          .number()
          .int()
          .min(1)
          .max(28)
          .nullable()
          .optional()
          .describe(
            'Plan only this many meals per email, e.g. 2 = always the next two meals; null = one email for the whole week. Each email goes out send_days_before days (3 unless set) before its first meal. Meals of one day stay together and every week starts anew, so the last email of a week can have fewer. A fixed send_day ends it. When the next meals are closer than that, their email goes out within minutes; say so before the change.',
          ),
        send_hour: z.number().int().min(0).max(23).optional().describe('Hour the email is sent (0–23, Prague time).'),
        send_minute: z
          .number()
          .int()
          .min(0)
          .max(59)
          .optional()
          .describe('Minute the email is sent (0–59), e.g. 30 for 18:30. The email goes out within 5 minutes of the time.'),
        meals: z
          .array(z.object({ day: z.string().min(1).describe(DAY_HELP), category: z.enum(RECIPE_TYP) }))
          .min(1)
          .max(28)
          .optional()
          .describe(
            `The whole week at once, one entry per meal (replaces all planned meals); repeat an entry for two meals of the same category on a day. Categories: ${CATEGORY_HELP}. Do not combine with cook_days.`,
          ),
        cook_days: z
          .array(z.string().min(1))
          .optional()
          .describe(`Shortcut for main dishes: one on each of these days; planned meals of other categories stay. ${DAY_HELP}`),
        cooldown_days: z.number().int().min(0).max(60).optional().describe('Minimum days before a recipe repeats (0–60).'),
        recipients: z.array(z.string().email()).optional().describe('Email recipients.'),
        excluded_proteins: z
          .array(z.enum(BILKOVINA))
          .optional()
          .describe(
            'Main proteins the weekly plan never picks. Every protein is allowed unless it is listed here; an empty list allows all. Replaces the whole list, so to add or remove one, read the current list with get_schedule first and send it complete. syr is cheese and bez-masa is a meatless dish with no notable protein, so to plan only meat and fish exclude lusteniny, vejce, syr, tofu and bez-masa. Applies to main dishes only.',
          ),
        novinky: z
          .enum(NOVINKY_MODES)
          .optional()
          .describe(
            'How often new (novinka) recipes are planned: none = never; sometimes = occasionally on the days set by novinky_days, at most one every 14 days (default); often = more often on the days set by novinky_days, at most one every 7 days.',
          ),
        novinky_days: z
          .array(z.string().min(1))
          .min(1)
          .max(7)
          .optional()
          .describe('Days on which new (novinka) recipes may be planned; default Saturday and Sunday.'),
        weekday_max_minutes: z
          .number()
          .int()
          .min(5)
          .max(600)
          .nullable()
          .optional()
          .describe('Dishes that take longer are avoided from Monday to Friday (default 45); null = no limit.'),
        household_note: z
          .string()
          .max(500)
          .optional()
          .describe('A note for the AI that picks the most varied week, e.g. who the meals are for or what to avoid; an empty string removes it.'),
      }),
      annotations: WRITE,
    },
    (args, ctx) =>
      run(ctx, async (actor) => {
        const patch: SchedulePatch = {};
        if (args.send_day !== undefined) patch.sendDay = toDay(args.send_day);
        if (args.send_days_before !== undefined) patch.sendDaysBefore = args.send_days_before;
        if (args.meals_per_email !== undefined) patch.mealsPerEmail = args.meals_per_email;
        if (args.send_hour !== undefined) patch.sendHour = args.send_hour;
        if (args.send_minute !== undefined) patch.sendMinute = args.send_minute;
        if (args.meals !== undefined) patch.meals = args.meals.map((m) => ({ day: toDay(m.day), category: m.category }));
        if (args.cook_days !== undefined) patch.cookDays = args.cook_days.map(toDay);
        if (args.cooldown_days !== undefined) patch.cooldownDays = args.cooldown_days;
        if (args.recipients !== undefined) patch.recipients = args.recipients;
        if (args.excluded_proteins !== undefined) patch.excludedBilkovina = args.excluded_proteins;
        if (args.novinky !== undefined) patch.novinky = args.novinky;
        if (args.novinky_days !== undefined) patch.novinkyDays = args.novinky_days.map(toDay);
        if (args.weekday_max_minutes !== undefined) patch.weekdayMaxMinutes = args.weekday_max_minutes;
        if (args.household_note !== undefined) patch.householdNote = args.household_note;
        const schedule = await setSchedule(getDeps(), { patch, actor });
        return { text: summarizeSchedule(schedule), data: schedule };
      }),
  );

  server.registerTool(
    'set_next_meals',
    {
      title: 'Request the next meals',
      description:
        'Choose what we cook next, in cooking order. This overrides the rotation rules (cooldown, protein, status) because the user has the final say. The recipes fill the next cooking slots in order, including the not-yet-cooked days of the current week\'s sent plan (an updated plan email is sent), and the rest is queued for the following weeks. A recipe goes to the next meal of its own category; when that category is not planned at all, it takes a main dish. Replaces the previous queue; an empty list clears it. Use list_recipes to find the slugs first.',
      inputSchema: z.object({
        recipes: z
          .array(z.string().min(1))
          .max(28)
          .describe('Recipe slugs in cooking order (max 6, or the number of meals planned a week when that is more); an empty list clears the queue.'),
      }),
      annotations: WRITE,
    },
    (args, ctx) =>
      run(ctx, async (actor) => {
        const result = await setNextMeals(getDeps(), { slugs: args.recipes, actor });
        const applied =
          result.applied
            .map((a) => `${a.day}${(a.category ?? 'hlavni-jidlo') === 'hlavni-jidlo' ? '' : ` ${a.category}`} — ${a.title}`)
            .join('; ') || 'none';
        const queued = result.queued.map((q) => q.title).join('; ') || 'none';
        return { text: `Applied: ${applied}. Queued: ${queued}.`, data: result };
      }),
  );

  server.registerTool(
    'record_cooked_meal',
    {
      title: 'Record what we actually cooked',
      description:
        'Correct the record for a past day (today or earlier): we cooked this recipe instead of whatever the plan says. You do not need to know the planned dish — the tool looks up the slot for that date and overwrites it, so the cooldown and the next weekly plans use what was really cooked: the cooked recipe enters the cooldown, and the planned recipe is freed — it no longer counts as cooked, so the next plans may pick it again, even for the very next slot. The date must be a planned cooking day of a sent plan; use get_history to see the dates. No email is sent. For upcoming days use reroll_day or set_next_meals instead. If the dish is not in the recipe collection (e.g. eating out), use record_no_meal.',
      inputSchema: z.object({
        date: dateArg,
        recipe: z.string().min(1).describe('Slug of the recipe we actually cooked (any category); find it with list_recipes.'),
        ...mealArgs,
      }),
      annotations: WRITE,
    },
    (args, ctx) =>
      run(ctx, async (actor) => {
        const r = await recordCookedMeal(getDeps(), { date: args.date, slug: args.recipe, ...pickedMeal(args), actor });
        return { text: describeCorrection(r), data: r };
      }),
  );

  server.registerTool(
    'record_no_meal',
    {
      title: 'Record that we cooked nothing',
      description:
        'Correct the record for a past day (today or earlier): nothing from the plan was cooked. The slot for that date is cleared and the planned recipe is freed again — it no longer counts as cooked or toward the cooldown, so the next plans may pick it again, even for the very next slot. The date must be a planned cooking day of a sent plan; use get_history to see the dates. No email is sent. To undo, call record_cooked_meal for the same date.',
      inputSchema: z.object({ date: dateArg, ...mealArgs }),
      annotations: WRITE,
    },
    (args, ctx) =>
      run(ctx, async (actor) => {
        const r = await recordCookedMeal(getDeps(), { date: args.date, slug: null, ...pickedMeal(args), actor });
        return { text: describeCorrection(r), data: r };
      }),
  );

  server.registerTool(
    'pause_emails',
    {
      title: 'Pause weekly emails',
      description: 'Skip the weekly plan email for the next N weeks (e.g. vacation).',
      inputSchema: z.object({ weeks: z.number().int().min(1).max(8).describe('Number of weeks to pause (1–8).') }),
      annotations: WRITE,
    },
    (args, ctx) =>
      run(ctx, async (actor) => {
        const schedule = await pause(getDeps(), { weeks: args.weeks, actor });
        return { text: summarizeSchedule(schedule), data: schedule };
      }),
  );

  server.registerTool(
    'resume_emails',
    {
      title: 'Resume weekly emails',
      description: 'Undo a pause so the weekly plan email goes out again.',
      inputSchema: z.object({}),
      annotations: WRITE,
    },
    (_args, ctx) =>
      run(ctx, async (actor) => {
        const schedule = await resume(getDeps(), { actor });
        return { text: summarizeSchedule(schedule), data: schedule };
      }),
  );

  server.registerTool(
    'reconnect_rohlik',
    {
      title: 'Reconnect Rohlík (step 1 of 2)',
      description:
        'Start a new Rohlík login when the Rohlík connection expired (refresh fails with invalid_grant, roughly every 30 days). Works from any device, including a phone. Returns a sign-in URL valid for 15 minutes; give it to the user as a link to open. After signing in, the browser lands on an unreachable http://localhost:53682/callback?code=…&state=… page — that is expected. Ask the user to copy that whole address from the address bar and paste it back, then call finish_rohlik_login with it. A new call replaces any unfinished login.',
      inputSchema: z.object({}),
      annotations: WRITE,
    },
    (_args, ctx) =>
      run(ctx, async (actor) => {
        const r = await startRohlikLogin(getDeps(), { actor });
        return {
          text:
            `Open this link and sign in to Rohlík (valid until ${r.expiresAt}):\n${r.authorizeUrl}\n\n` +
            'Afterwards the browser shows that localhost cannot be reached. Copy the whole address from the address bar and paste it here.',
          data: r,
        };
      }),
  );

  server.registerTool(
    'finish_rohlik_login',
    {
      title: 'Reconnect Rohlík (step 2 of 2)',
      description:
        'Finish the Rohlík login started by reconnect_rohlik. Pass the full address the user pasted (it starts with http://localhost:53682/callback and contains code and state). Stores the new Rohlík token. Fails when the login expired (15 minutes), the address belongs to an older attempt, or the user signed in to a different Rohlík account than the connected one; then call reconnect_rohlik again.',
      inputSchema: z.object({
        callback_url: z
          .string()
          .min(1)
          .max(4096)
          .describe('The full address from the browser after signing in, e.g. http://localhost:53682/callback?code=…&state=….'),
      }),
      annotations: WRITE,
    },
    (args, ctx) =>
      run(ctx, async (actor) => {
        const r = await finishRohlikLogin(getDeps(), { pastedUrl: args.callback_url, actor });
        return {
          text: `Rohlík is connected${r.email ? ` as ${r.email}` : ''}. Access token valid until ${r.expiresAt}; it refreshes automatically.`,
          data: r,
        };
      }),
  );

  server.registerTool(
    'propose_recipe',
    {
      title: 'Propose a new recipe',
      description:
        `Add a new recipe as a pull request for review. Call get_recipe_style first. The category decides the folder the file goes into: ${NEW_CATEGORY_HELP}. The markdown must be a complete file: YAML frontmatter per the template for that category (stav comes from the stav argument; only that category's frontmatter fields are allowed, no typ key — see get_recipe_style) plus a body that follows the recipe style exactly (always in Czech, even when the source is English or Slovak, with metric units; sections Ingredience / Příprava před vařením / Postup, every ingredient inlined in bold in Postup). The app sets the spiz (pantry) flags in nakup from the household's pantry list, when there is one. Returns lint issues when the recipe is invalid; on success the pull request URL and what counts as pantry and what will be bought: tell the user both, so they can say what else is at home.`,
      inputSchema: z.object({
        slug: z
          .string()
          .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
          .describe('File name without .md, kebab-case ASCII, e.g. kremove-kure.'),
        markdown: z.string().min(1).describe('The complete recipe file (frontmatter + body).'),
        category: z
          .enum(NEW_RECIPE_TYP)
          .describe(`Recipe category; decide it yourself from what the dish is, by the questions in get_recipe_style (a soup or a stock is polevka, pancakes are dezert, waffles are snidane, hummus is svacina, naan is priloha, muffins are peceni, a smoothie is napoj), do not ask unless it is genuinely ambiguous: ${NEW_CATEGORY_HELP}.`),
        stav: z
          .enum(['novinka', 'overeno'])
          .describe('Ask the user before calling: have they already cooked this dish and like it (overeno), or is it new to try (novinka)? Never assume.'),
      }),
      annotations: WRITE,
    },
    (args, ctx) =>
      run(ctx, async (actor) => {
        const result = await proposeRecipe(getDeps(), {
          slug: args.slug,
          markdown: args.markdown,
          category: args.category,
          stav: args.stav,
          actor,
        });
        const text = result.ok
          ? [
              `Pull request opened: ${result.prUrl}`,
              ...(result.pantry ? [`From the pantry, not bought: ${result.pantry.join(', ') || 'nothing'}.`] : []),
              ...(result.toBuy ? [`To buy: ${result.toBuy.join(', ') || 'nothing'}.`] : []),
            ].join('\n')
          : `Recipe rejected: ${result.issues.map((i) => `${i.level}: ${i.message}`).join('; ')}`;
        return { text, data: result };
      }),
  );

  server.registerTool(
    'get_pantry',
    {
      title: 'Show the pantry list',
      description:
        "The household's pantry list: ingredients that are always at home, so they are never added to the cart. New recipes are marked by it.",
      inputSchema: z.object({}),
      annotations: READ,
    },
    (_args, ctx) =>
      run(ctx, async () => {
        const r = await getPantry(getDeps());
        const text = r.exists
          ? `Pantry (${r.items.length}): ${r.items.join(', ') || 'empty'}`
          : 'There is no pantry list; each recipe marks its own staples. update_pantry creates one.';
        return { text, data: r };
      }),
  );

  server.registerTool(
    'update_pantry',
    {
      title: 'Change the pantry list',
      description:
        'Add ingredients the household always has at home, or remove those it wants to buy from now on. Opens a pull request in the recipes repo that changes only the list; it applies once the user merges it. New recipes are then marked by the list. Recipes that already exist change only when the recipes repo has an automation for it. Names match in any word order or form, but a different name is a different ingredient (rýže does not cover jasmínová rýže). Use the names from get_pantry and the recipes.',
      inputSchema: z.object({
        add: z.array(z.string().min(1).max(60)).max(50).optional().describe('Czech ingredient names to add, e.g. ["med", "rýže"].'),
        remove: z.array(z.string().min(1).max(60)).max(50).optional().describe('Ingredient names to remove from the list.'),
      }),
      annotations: WRITE,
    },
    (args, ctx) =>
      run(ctx, async (actor) => {
        const r = await updatePantry(getDeps(), { add: args.add, remove: args.remove, actor });
        const text = [
          ...(r.prUrl ? [`Pull request opened: ${r.prUrl}. The list applies after merging.`] : ['Nothing to change.']),
          ...(r.added.length > 0 ? [`Added: ${r.added.join(', ')}.`] : []),
          ...(r.removed.length > 0 ? [`Removed: ${r.removed.join(', ')}.`] : []),
          ...(r.unchanged.length > 0 ? [`Already so: ${r.unchanged.join(', ')}.`] : []),
        ].join('\n');
        return { text, data: r };
      }),
  );

  server.registerTool(
    'set_recipe_status',
    {
      title: 'Change recipe status',
      description:
        'Change a recipe\'s status on request: overeno (tried and liked; the rotation may pick it on any cooking day), novinka (new to try; only on the days and as often as the novinky settings allow) or archiv (no longer planned). Opens a pull request in the recipes repo that changes only the stav line; the new status applies once the user merges it. Use list_recipes to find the slug.',
      inputSchema: z.object({
        slug: z.string().min(1).describe('Recipe slug.'),
        stav: z.enum(RECIPE_STAV).describe('New status.'),
      }),
      annotations: WRITE,
    },
    (args, ctx) =>
      run(ctx, async (actor) => {
        const r = await setRecipeStatus(getDeps(), { slug: args.slug, stav: args.stav, actor });
        const text = r.changed
          ? `Pull request opened (${r.from ?? 'none'} -> ${r.to}): ${r.prUrl}. The status applies after merging.`
          : `${r.title} already has status ${r.to}.`;
        return { text, data: r };
      }),
  );
}
