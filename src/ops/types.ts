// Operations layer contract. Implemented by src/ops/*.ts; called by api/, the MCP tools and the CLI.
import type { CategoryPatch, FrontmatterPatch, MarkdownPatch, RecipeRevision } from '../recipes/revise.js';
import type {
  ActionTarget, Bilkovina, CartResult, Day, Mailer, Plan, PlanItem, PlannedMeal, Recipe, RecipeIssue, RecipeSource,
  MealChooser, NovinkyMode, PantryJudge, PickCandidate, ProductPicker, RohlikCart, RecipeStav, RecipeTyp, Repo, RohlikClient, Settings, SlotKey,
} from '../types.js';

export interface AppConfig {
  appUrl: string;
  recipesRepo: string;
  recipesDir: string;
  githubToken: string;
  linkSigningKey: string;
  alertEmail: string;
  /** When set, emails go only here (testing on production). */
  recipientsOverride: string[] | null;
}

export interface Deps {
  repo: Repo;
  recipes: RecipeSource;
  mailer: Mailer;
  /** Lazily creates the Rohlík client (refreshes the OAuth token through the repo). */
  rohlik: () => Promise<RohlikClient>;
  /** Optional AI product picker; without it (or when it fails) the rule-based matching decides. */
  picker?: ProductPicker;
  /** Optional AI chooser among rule-valid week variants; without it (or when it fails) the rules decide. */
  mealChooser?: MealChooser;
  /** Optional AI judge of what stays at home after cooking; without it the email offers nothing for the pantry. */
  pantryJudge?: PantryJudge;
  config: AppConfig;
  now: () => Date;
  /** Rotation seed; random in production, fixed in tests. */
  seed: () => number;
}

/** Who triggered an operation; written to audit_log for write operations. */
export interface Actor {
  kind: 'tick' | 'link' | 'mcp' | 'cli';
  /** GitHub login for MCP, otherwise a label (e.g. 'pg_cron'). */
  id: string;
}

export interface DraftItem {
  day: Day;
  date: string;
  category: RecipeTyp;
  /** Order within the day, from 1. */
  slot: number;
  recipe: Recipe;
}

export interface PlanPreview {
  weekStart: string;
  items: DraftItem[];
  relaxed: { day: SlotKey; cooldownUsed: number }[];
  log: string[];
}

export interface WeekPlanView {
  weekStart: string;
  plan: Plan | null;
  /** Current (not replaced) items with the loaded recipe (null when the recipe left the repo). */
  current: { item: PlanItem; recipe: Recipe | null }[];
  /** Current slots where nothing was cooked; category and slot are absent for a main dish that is first in its day. */
  empty: { day: Day; date: string; category?: RecipeTyp; slot?: number }[];
}

export type TickOutcome =
  | { kind: 'sent'; weekStart: string; planId: string }
  | { kind: 'not_due'; reason: string }
  | { kind: 'already_sent'; weekStart: string }
  | { kind: 'busy'; weekStart: string }
  | { kind: 'skipped'; weekStart: string; reason: string }
  | { kind: 'failed'; error: string };

export interface ScheduleView extends Settings {
  /** Human-readable Czech summary, e.g. "úterý 18:00, vaří se čtvrtek a sobota". */
  summary: string;
  nextSendAt: string | null;
  /** Categories with fewer usable recipes than meals a week, so dishes repeat within a week; set after a change of meals. */
  shortages?: { category: RecipeTyp; meals: number; recipes: number }[];
  /** Set when a change moved the email to the week before and the current week is left without a plan. */
  thisWeekUnplanned?: true;
}

export interface SchedulePatch {
  /** A fixed day of the weekly email; ends sendDaysBefore. */
  sendDay?: Day;
  /** Days from the email to the first meal it plans, 1–7. Mutually exclusive with sendDay. */
  sendDaysBefore?: number;
  /** Meals in one email, 1–28; null = one email for the whole week. A number cannot be combined with sendDay. */
  mealsPerEmail?: number | null;
  sendHour?: number;
  sendMinute?: number;
  /** Shortcut: one main dish on each of these days; meals of other categories stay. */
  cookDays?: Day[];
  /** The whole week at once; replaces every meal. Mutually exclusive with cookDays. */
  meals?: PlannedMeal[];
  cooldownDays?: number;
  recipients?: string[];
  /** Replaces the whole list; empty = any protein. */
  excludedBilkovina?: Bilkovina[];
  novinky?: NovinkyMode;
  novinkyDays?: Day[];
  weekdayMaxMinutes?: number | null;
  householdNote?: string;
}

/** One shopping-list item with its Rohlík candidates, for Claude to choose from over MCP. */
export interface CartCandidateItem {
  key: string;
  recipeSlug: string;
  query: string;
  amount: number | null;
  unit: 'g' | 'ml' | 'ks' | null;
  preferBio: boolean;
  /** A pantry staple included on request. */
  pantry: boolean;
  searchFailed: boolean;
  candidates: PickCandidate[];
  /** What the rule-based matching would add. */
  suggestion: { productId: number; quantity: number } | null;
}

export interface CartCandidatesView {
  /** plan = planned days; recipes / items = one-off shopping outside the plan. */
  source: 'plan' | 'recipes' | 'items';
  weekStart: string | null;
  target: ActionTarget | null;
  items: CartCandidateItem[];
  /** Pantry staples of the source that were not searched (include_pantry was off), so Claude can ask about them. */
  pantryNotSearched: string[];
}

/** A free shopping-list line for one-off shopping (e.g. ingredients read from a recipe without a nakup list). */
export interface ShoppingLine {
  query: string;
  amount?: number;
  unit?: 'g' | 'ml' | 'ks';
}

export interface CartCandidatesArgs {
  target?: ActionTarget;
  weekStart?: string;
  includePantry?: boolean;
  recipes?: string[];
  items?: ShoppingLine[];
}

export interface AddProductsItem {
  query: string;
  productId: number;
  productName: string;
  quantity: number;
}

export interface AddProductsResult {
  added: AddProductsItem[];
}

export interface NextMealsResult {
  /** Slots of the current week's sent plan that now hold the requested recipes. */
  applied: { day: Day; date: string; category: RecipeTyp; slug: string; title: string }[];
  /** Requests left for the following weeks, in order. */
  queued: { slug: string; title: string }[];
}

export interface HistoryWeek {
  weekStart: string;
  status: Plan['status'];
  /** recipeSlug/recipeTitle null = nothing was cooked that day. */
  items: {
    day: Day;
    date: string;
    category: RecipeTyp;
    slot: number;
    recipeSlug: string | null;
    recipeTitle: string | null;
    replaced: boolean;
  }[];
}

/** Result of correcting what was actually cooked on a past day. */
export interface CookedCorrection {
  date: string;
  day: Day;
  category: RecipeTyp;
  weekStart: string;
  /** What the slot held before; null = nothing cooked. */
  previous: { slug: string; title: string } | null;
  /** What the slot holds now; null = nothing cooked. */
  now: { slug: string; title: string } | null;
  /** False when the slot already held this. */
  changed: boolean;
}

export interface RecipeFilter {
  typ?: Recipe['typ'];
  stav?: Recipe['stav'];
  bilkovina?: Recipe['bilkovina'];
  omacka?: Recipe['omacka'];
  maxCasMin?: number;
  text?: string;
}

export interface RecipeSummary {
  slug: string;
  title: string;
  typ: Recipe['typ'];
  stav: Recipe['stav'];
  bilkovina: Recipe['bilkovina'];
  omacka: Recipe['omacka'];
  casMin: number | null;
  porce: number | null;
}

export type RecipeRevisionSummary = Omit<RecipeRevision, 'newRaw'>;

export interface RecipeReviewView {
  /** Recipes with automatic changes or remaining issues. */
  recipes: RecipeRevisionSummary[];
  /** Recipes needing nothing. */
  cleanCount: number;
  moves: { from: string; to: string }[];
  deletes: string[];
  orphanImages: string[];
}

export interface FixRecipesResult extends RecipeReviewView {
  /** Null when nothing needed changing. */
  prUrl: string | null;
  branch: string | null;
}

export interface SetRecipeStatusResult {
  slug: string;
  title: string;
  from: RecipeStav | null;
  to: RecipeStav;
  /** False when the recipe already had that status (no pull request). */
  changed: boolean;
  prUrl: string | null;
}

export interface ProposeRecipeResult {
  ok: boolean;
  issues: RecipeIssue[];
  prUrl: string | null;
  branch: string | null;
  path: string | null;
  /** What the pantry list marked as at home and what will be bought; absent when the household has no list. */
  pantry?: string[];
  toBuy?: string[];
}

export interface PantryView {
  /** False when the household has no list and every recipe marks its own staples. */
  exists: boolean;
  items: string[];
}

export interface UpdatePantryResult {
  added: string[];
  removed: string[];
  /** Asked for, but already on the list or not there to remove. */
  unchanged: string[];
  /** Null when nothing changed. */
  prUrl: string | null;
}

/** Operation signatures. Each operation is a standalone exported function of the same name in src/ops/. */
export interface Ops {
  previewPlan(deps: Deps, args: { weekStart?: string; weeks?: number }): Promise<PlanPreview[]>;
  getWeekPlan(deps: Deps, args: { weekStart?: string }): Promise<WeekPlanView>;
  runTick(deps: Deps, args: { source: 'pg_cron' | 'vercel' | 'manual'; force?: boolean }): Promise<TickOutcome>;
  /** A bare day works when it has one meal; otherwise pass its key (`sat-2`) or the category. */
  rerollDay(deps: Deps, args: { day: SlotKey; category?: RecipeTyp; weekStart?: string; actor: Actor }): Promise<WeekPlanView>;
  addToCart(deps: Deps, args: { target: ActionTarget; weekStart?: string; actor: Actor }): Promise<CartResult>;
  getSchedule(deps: Deps): Promise<ScheduleView>;
  setSchedule(deps: Deps, args: { patch: SchedulePatch; actor: Actor }): Promise<ScheduleView>;
  pause(deps: Deps, args: { weeks: number; actor: Actor }): Promise<ScheduleView>;
  setNextMeals(deps: Deps, args: { slugs: string[]; actor: Actor }): Promise<NextMealsResult>;
  cartCandidates(deps: Deps, args: CartCandidatesArgs): Promise<CartCandidatesView>;
  addProducts(deps: Deps, args: { items: AddProductsItem[]; actor: Actor; remember?: boolean }): Promise<AddProductsResult>;
  getRohlikCart(deps: Deps): Promise<RohlikCart>;
  resume(deps: Deps, args: { actor: Actor }): Promise<ScheduleView>;
  getHistory(deps: Deps, args: { weeks: number }): Promise<HistoryWeek[]>;
  listRecipes(deps: Deps, args: { filter?: RecipeFilter }): Promise<RecipeSummary[]>;
  getRecipe(deps: Deps, args: { slug: string }): Promise<Recipe | null>;
  checkRecipes(deps: Deps): Promise<RecipeIssue[]>;
  reviewRecipes(deps: Deps): Promise<RecipeReviewView>;
  fixRecipes(
    deps: Deps,
    args: { slugs?: string[]; frontmatter?: FrontmatterPatch[]; markdown?: MarkdownPatch[]; category?: CategoryPatch[]; actor: Actor },
  ): Promise<FixRecipesResult>;
  proposeRecipe(
    deps: Deps,
    args: { markdown: string; slug: string; category: RecipeTyp; stav: 'novinka' | 'overeno'; actor: Actor },
  ): Promise<ProposeRecipeResult>;
  getPantry(deps: Deps): Promise<PantryView>;
  updatePantry(deps: Deps, args: { add?: string[]; remove?: string[]; actor: Actor }): Promise<UpdatePantryResult>;
  setRecipeStatus(deps: Deps, args: { slug: string; stav: RecipeStav; actor: Actor }): Promise<SetRecipeStatusResult>;
  /** slug null = nothing was cooked. slot or category pick the meal on a day that has several. */
  recordCookedMeal(
    deps: Deps,
    args: { date: string; slug: string | null; category?: RecipeTyp; slot?: number; actor: Actor },
  ): Promise<CookedCorrection>;
}

/** Thrown by operations called at the wrong moment (no plan, invalid day, …). */
export class OpError extends Error {
  constructor(public code: 'no_plan' | 'invalid' | 'not_found' | 'conflict' | 'upstream', message: string) {
    super(message);
  }
}
