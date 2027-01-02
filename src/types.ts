// Shared contracts between modules. Only the orchestrator changes them; packets code against them.

/** Day of the week. A plan only uses the days in `Settings.cookDays`. */
export type Day = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export const DAYS: readonly Day[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const WEEKEND: readonly Day[] = ['sat', 'sun'];

/**
 * One meal of a week: the day alone for the first meal of the day, `sat-2` for the second and so on.
 * In an action target the day alone means every meal of that day.
 */
export type SlotKey = Day | `${Day}-${number}`;
export const MAX_MEALS_PER_DAY = 4;
export const MAX_MEALS_PER_WEEK = DAYS.length * MAX_MEALS_PER_DAY;

/** Recipe category. Defined by the folder a recipe lives in, never by frontmatter. */
export const RECIPE_TYP = [
  'hlavni-jidlo', 'polevka', 'snidane-a-svacina', 'salat', 'napoj',
  'snidane', 'svacina', 'priloha', 'dezert', 'peceni', 'svatky', 'zavarenina',
] as const;
export const RECIPE_STAV = ['overeno', 'novinka', 'archiv'] as const;
export const BILKOVINA = ['kure', 'hovezi', 'veprove', 'ryba', 'morske-plody', 'kruta', 'kachna', 'husa', 'kralik', 'lusteniny', 'vejce', 'syr', 'tofu', 'bez-masa'] as const;
export const OMACKA = ['smetanova', 'rajcatova', 'kokosova', 'vyvarova', 'asijska', 'olejova', 'bez-omacky', 'jina'] as const;
export const PRIPRAVA = ['panev', 'hrnec', 'trouba', 'pomaly-hrnec', 'wok', 'bez-vareni'] as const;

export type RecipeTyp = (typeof RECIPE_TYP)[number];

/** Breakfasts and snacks in one category, from before they were split. Saved settings, past plans and older recipe repositories still use it. */
export const LEGACY_BREAKFAST = 'snidane-a-svacina' satisfies RecipeTyp;
/** Categories a recipe can be added or moved to. */
export const NEW_RECIPE_TYP = RECIPE_TYP.filter((t): t is Exclude<RecipeTyp, typeof LEGACY_BREAKFAST> => t !== LEGACY_BREAKFAST);

/** Whether a meal planned in `category` can be a recipe of `typ`. */
export function categoryAccepts(category: RecipeTyp | null, typ: RecipeTyp | null): boolean {
  return category === typ || (category === LEGACY_BREAKFAST && (typ === 'snidane' || typ === 'svacina'));
}
export type RecipeStav = (typeof RECIPE_STAV)[number];
export type Bilkovina = (typeof BILKOVINA)[number];

/** Czech names of the proteins for texts people read. */
export const BILKOVINA_CS: Record<Bilkovina, string> = {
  kure: 'kuře', hovezi: 'hovězí', veprove: 'vepřové', ryba: 'ryba', 'morske-plody': 'mořské plody', kruta: 'krůta', kachna: 'kachna',
  husa: 'husa', kralik: 'králík', lusteniny: 'luštěniny', vejce: 'vejce', syr: 'sýr', tofu: 'tofu', 'bez-masa': 'bez výrazné bílkoviny',
};

/** How often the rotation may pick a recipe with stav novinka. */
export const NOVINKY_MODES = ['none', 'sometimes', 'often'] as const;
export type NovinkyMode = (typeof NOVINKY_MODES)[number];
export type Omacka = (typeof OMACKA)[number];
export type Priprava = (typeof PRIPRAVA)[number];

export const CATEGORY_CS: Record<RecipeTyp, string> = {
  'hlavni-jidlo': 'hlavní jídlo',
  polevka: 'polévka',
  'snidane-a-svacina': 'snídaně a svačina',
  salat: 'salát',
  napoj: 'nápoj',
  snidane: 'snídaně',
  svacina: 'svačina',
  priloha: 'příloha',
  dezert: 'sladké jídlo',
  peceni: 'pečení',
  svatky: 'sváteční jídlo',
  zavarenina: 'zásoba do spíže',
};

export const DEFAULT_CATEGORY: RecipeTyp = 'hlavni-jidlo';
export const DEFAULT_WEEKDAY_MAX_MINUTES = 45;

/** One wanted meal; repeat the entry for more meals of the same category on a day. */
export interface PlannedMeal {
  day: Day;
  category: RecipeTyp;
}

/** Folder under the recipes dir for each category, e.g. `recepty/hlavni-jidla/<slug>.md`. */
export const CATEGORY_DIR: Record<RecipeTyp, string> = {
  'hlavni-jidlo': 'hlavni-jidla',
  polevka: 'polevky',
  'snidane-a-svacina': 'snidane-a-svaciny',
  salat: 'salaty',
  napoj: 'napoje',
  snidane: 'snidane',
  svacina: 'svaciny-a-chutovky',
  priloha: 'prilohy',
  dezert: 'sladka-jidla-a-dezerty',
  peceni: 'peceni',
  svatky: 'vanoce-a-svatky',
  zavarenina: 'zavarovani-a-dochucovadla',
};

/** Shared image folder under the recipes dir; recipes link images as `../_img/<file>`. */
export const IMAGE_DIR = '_img';

/** Frontmatter keys allowed per category (snake_case, as written in the file). */
export const CATEGORY_FIELDS: Record<RecipeTyp, { required: readonly string[]; optional: readonly string[] }> = {
  'hlavni-jidlo': {
    required: ['stav', 'porce', 'cas_min', 'bilkovina', 'omacka', 'nakup'],
    optional: ['priprava', 'kuchyne', 'zdroj', 'stitky', 'nakup_hash'],
  },
  polevka: { required: ['stav', 'porce'], optional: ['cas_min', 'bilkovina', 'kuchyne', 'zdroj', 'stitky', 'nakup', 'nakup_hash'] },
  'snidane-a-svacina': { required: ['stav', 'porce'], optional: ['cas_min', 'zdroj', 'stitky', 'nakup', 'nakup_hash'] },
  salat: { required: ['stav', 'porce'], optional: ['cas_min', 'bilkovina', 'kuchyne', 'zdroj', 'stitky', 'nakup', 'nakup_hash'] },
  napoj: { required: ['stav', 'porce'], optional: ['zdroj', 'stitky'] },
  snidane: { required: ['stav', 'porce'], optional: ['cas_min', 'zdroj', 'stitky', 'nakup', 'nakup_hash'] },
  svacina: { required: ['stav', 'porce'], optional: ['cas_min', 'zdroj', 'stitky', 'nakup', 'nakup_hash'] },
  priloha: { required: ['stav', 'porce'], optional: ['cas_min', 'zdroj', 'stitky', 'nakup', 'nakup_hash'] },
  dezert: { required: ['stav', 'porce'], optional: ['cas_min', 'zdroj', 'stitky', 'nakup', 'nakup_hash'] },
  peceni: { required: ['stav', 'porce'], optional: ['cas_min', 'zdroj', 'stitky', 'nakup', 'nakup_hash'] },
  svatky: { required: ['stav', 'porce'], optional: ['cas_min', 'bilkovina', 'kuchyne', 'zdroj', 'stitky', 'nakup', 'nakup_hash'] },
  zavarenina: { required: ['stav', 'porce'], optional: ['cas_min', 'zdroj', 'stitky', 'nakup', 'nakup_hash'] },
};

/** One shopping item, parsed from the string "query | amount | flags". */
export interface NakupItem {
  raw: string;
  dotaz: string;
  mnozstvi: number | null;
  jednotka: 'g' | 'ml' | 'ks' | null;
  /** false when the string carries the `nebio` flag. */
  bio: boolean;
  /** true when the string carries the `spiz` flag (pantry staple, never added to the cart). */
  spiz: boolean;
}

export interface Recipe {
  slug: string;
  /** Path in the repo, e.g. `recepty/hlavni-jidla/kure-na-paprice.md`. */
  path: string;
  /** Text of the first `# ` heading, otherwise the slug. */
  title: string;
  /** From the folder; null when the file is outside a known category folder. */
  typ: RecipeTyp | null;
  stav: RecipeStav | null;
  porce: number | null;
  casMin: number | null;
  bilkovina: Bilkovina | null;
  omacka: Omacka | null;
  priprava: Priprava | null;
  kuchyne: string | null;
  zdroj: string | null;
  stitky: string[];
  nakup: NakupItem[];
  nakupHash: string | null;
  /** Bullets from the `### Ingredience` section without `- ` and `**`, in order. */
  ingredients: string[];
  /** Text after the frontmatter. */
  body: string;
  /** The whole file. */
  raw: string;
}

export interface RecipeIssue {
  slug: string;
  level: 'error' | 'warning';
  message: string;
}

export interface Settings {
  /** Day the weekly email is sent. */
  sendDay: Day;
  /** Days from the email to the first meal it plans; null = the email goes out on sendDay. Read the day through sendDayOf(). */
  sendDaysBefore: number | null;
  /** Meals in one email, sent sendDaysBefore days before the first of them; null = one email for the whole week. */
  mealsPerEmail: number | null;
  /** Send hour 0–23, Europe/Prague. */
  sendHour: number;
  /** Send minute 0–59. */
  sendMinute: number;
  /** Days with at least one meal, sorted by DAYS. */
  cookDays: Day[];
  /** Every meal of the week, sorted by day; null = one main dish on each of cookDays. Read it through mealSlots(). */
  meals: PlannedMeal[] | null;
  cooldownDays: number;
  recipients: string[];
  /** Nothing is sent up to and including this date (YYYY-MM-DD); null = running. */
  pausedUntil: string | null;
  lastAlertAt: string | null;
  /** Main proteins the rotation never plans; empty = any protein. */
  excludedBilkovina: Bilkovina[];
  novinky: NovinkyMode;
  /** Days on which a novinka may be planned. */
  novinkyDays: Day[];
  /** Longer dishes are avoided from Monday to Friday; null = no limit. */
  weekdayMaxMinutes: number | null;
  /** Free text for the AI meal chooser; '' = none. */
  householdNote: string;
  /** Recipe slugs the user asked for, used in order for the next planned cooking days. */
  nextMeals: string[];
}

export type PlanStatus = 'sending' | 'sent' | 'failed' | 'skipped';

export interface PlanItem {
  id: string;
  planId: string;
  day: Day;
  /** Cooking date YYYY-MM-DD. */
  date: string;
  /** Category the slot was planned for; a requested recipe may come from another one. */
  category: RecipeTyp;
  /** Order of the meal within its day, from 1. */
  slot: number;
  /** null = nothing was cooked that day (the slot was cleared). */
  recipeSlug: string | null;
  recipeTitle: string | null;
  bilkovina: Bilkovina | null;
  omacka: Omacka | null;
  stav: RecipeStav | null;
  /** id of the item that replaced this one; null = current. */
  replacedBy: string | null;
  createdAt: string;
}

export interface Plan {
  id: string;
  /** Monday of the cooking week, YYYY-MM-DD. */
  weekStart: string;
  /** Part of the week, by the number of its first day (1 = Monday); absent or 0 = the whole week. */
  part?: number;
  createdAt: string;
  updatedAt: string;
  status: PlanStatus;
  emailMessageId: string | null;
  /** All items including replaced ones. */
  items: PlanItem[];
}

/** Rotation input: a current (not replaced) item of a sent plan. */
export interface HistoryEntry {
  date: string;
  day: Day;
  /** Category of the slot; absent = main dish. */
  category?: RecipeTyp;
  recipeSlug: string;
  bilkovina: Bilkovina | null;
  omacka: Omacka | null;
  stav: RecipeStav | null;
}

/** `pantry` opens the page that adds bought ingredients to the pantry list; its offered names are in the action's result. */
export type ActionKind = 'cart' | 'reroll' | 'pantry';
export type ActionTarget = SlotKey | 'all';

export interface ActionRow {
  nonce: string;
  kind: ActionKind;
  planId: string;
  target: ActionTarget;
  createdAt: string;
  usedAt: string | null;
  result: unknown;
}

export interface NewPlanItem {
  day: Day;
  date: string;
  /** Absent = main dish. */
  category?: RecipeTyp;
  /** Absent = 1. */
  slot?: number;
  /** null = nothing was cooked that day. */
  recipeSlug: string | null;
  recipeTitle: string | null;
  bilkovina: Bilkovina | null;
  omacka: Omacka | null;
  stav: RecipeStav | null;
}

export interface AuditEntry {
  actor: string;
  tool: string;
  params: unknown;
  ok: boolean;
  result: unknown;
}

/** An ingredient the app put in the cart, the source of the pantry offers in the email. */
export interface BoughtItem {
  /** The ingredient as the recipe or Claude named it. */
  query: string;
  productId: number;
  productName: string;
  boughtAt: string;
  /** The AI's verdict: most of the pack stays at home and keeps for months. null = not judged yet. */
  keeps: boolean | null;
  /** Emails that offered it since it was last bought. */
  offers: number;
  /** When the household added it to the pantry list from an email; null = not since it was last bought. */
  inPantryAt: string | null;
}

/** Database access (implemented by src/db/repo.ts on Supabase). */
export interface Repo {
  getSettings(): Promise<Settings>;
  updateSettings(patch: Partial<Settings>): Promise<Settings>;

  heartbeat(source: 'pg_cron' | 'vercel' | 'manual'): Promise<void>;

  /** The week's plan; parts that were sent separately are joined into one. */
  getPlanByWeek(weekStart: string): Promise<Plan | null>;
  /** Every plan of the week, oldest first. */
  getPlansByWeek(weekStart: string): Promise<Plan[]>;
  getPlan(planId: string): Promise<Plan | null>;
  /**
   * Claims the plan of a week, or of one part of it, for sending. Inserts a row with status 'sending'; if one exists,
   * takes it over only when it is 'failed' or 'sending' older than 15 minutes (its items are deleted).
   * Returns claimed=false when someone else holds the plan or it is already 'sent'/'skipped'.
   */
  claimPlan(weekStart: string, part?: number): Promise<{ plan: Plan; claimed: boolean }>;
  addPlanItems(planId: string, items: NewPlanItem[]): Promise<PlanItem[]>;
  /** Inserts the new item and marks the old one replaced_by. Fails when the old one is already replaced. */
  replacePlanItem(oldItemId: string, item: NewPlanItem): Promise<PlanItem>;
  setPlanStatus(planId: string, status: PlanStatus, emailMessageId?: string | null): Promise<void>;
  /** Current items with a recipe (empty slots excluded) of plans with status 'sent' and a cooking date >= sinceDate. */
  history(sinceDate: string): Promise<HistoryEntry[]>;
  /** Plans with weekStart >= sinceWeekStart, newest first, including replaced items. */
  listPlans(sinceWeekStart: string): Promise<Plan[]>;

  createAction(a: { nonce: string; kind: ActionKind; planId: string; target: ActionTarget }): Promise<void>;
  getAction(nonce: string): Promise<ActionRow | null>;
  /** Atomically sets used_at when it is null. Returns the row, or null when already used or missing. */
  claimAction(nonce: string): Promise<ActionRow | null>;
  /** Frees the nonce for "add again": used_at = null. */
  releaseAction(nonce: string): Promise<void>;
  finishAction(nonce: string, result: unknown): Promise<void>;

  getProductPrefs(queries: string[]): Promise<Map<string, number>>;
  setProductPref(query: string, productId: number, productName: string): Promise<void>;

  /** Remembers what went to the cart. Buying an ingredient again starts its offers anew and keeps the AI's verdict. */
  recordBought(items: { query: string; productId: number; productName: string }[]): Promise<void>;
  /** Everything the app has put in the cart, newest first. */
  listBought(): Promise<BoughtItem[]>;
  updateBought(query: string, patch: Partial<Pick<BoughtItem, 'keeps' | 'offers' | 'inPantryAt'>>): Promise<void>;

  /** Decrypted secret and its version. */
  getSecret(name: string): Promise<{ value: string; version: number } | null>;
  /** Compare-and-swap: writes only when the current version == expectedVersion (null = row must not exist). */
  putSecret(name: string, value: string, expectedVersion: number | null): Promise<boolean>;

  audit(entry: AuditEntry): Promise<void>;
}

export interface RohlikProduct {
  productId: number;
  productName: string;
  brand: string | null;
  /** E.g. "250 g", "6 x 1.5 l". */
  textualAmount: string | null;
  price: { amount: number; currency: string } | null;
  inStock: boolean;
}

export interface RohlikClient {
  /** Searches several queries at once; map key = query. A missing key means that search failed. */
  search(queries: string[]): Promise<Map<string, RohlikProduct[]>>;
  addToCart(items: { productId: number; quantity: number }[]): Promise<void>;
  /** Products from recent delivered orders; an empty set when the client cannot tell. */
  purchasedProductIds(): Promise<Set<number>>;
  /** Current cart contents (read-only). */
  cart(): Promise<RohlikCart>;
  close(): Promise<void>;
}

export interface RohlikCartItem {
  productId: number;
  productName: string;
  quantity: number;
  textualAmount: string | null;
  priceCzk: number | null;
}

export interface RohlikCart {
  items: RohlikCartItem[];
  totalPriceCzk: number | null;
}

/** One dish as the meal chooser sees it. */
export interface MealDish {
  /** For history entries: the day it was cooked. */
  day: Day;
  /** YYYY-MM-DD. */
  date: string;
  title: string;
  bilkovina: Bilkovina | null;
  omacka: Omacka | null;
  priprava: Priprava | null;
  kuchyne: string | null;
  casMin: number | null;
  stitky: string[];
  /** Non-pantry nakup queries, e.g. ["kuřecí prsa", "brambory"]: main ingredients and side. */
  ingredients: string[];
  novinka: boolean;
}

export interface MealChoiceRequest {
  weekStart: string;
  /** Category all the options belong to; absent = main dish. */
  category?: RecipeTyp;
  /** What the household wants the chooser to know; absent or '' = nothing. */
  householdNote?: string;
  /** Longest preparation wanted from Monday to Friday; absent or null = no limit. */
  weekdayMaxMinutes?: number | null;
  /** Options in rules order (index 0 = best rules score). Every option satisfies the hard rules. */
  options: { index: number; dishes: MealDish[] }[];
  /** Days of this week that stay as they are (reroll); empty for a new week. */
  fixed: MealDish[];
  /** Dishes cooked in the 28 days before weekStart, oldest first. */
  recent: MealDish[];
  /** The last dish cooked before this week's first cooking day (normally last Saturday); null when none. */
  previous: MealDish | null;
}

export interface MealChoice {
  index: number;
  reason: string;
}

/** Picks the most varied option; must return an index from request.options. */
export interface MealChooser {
  choose(request: MealChoiceRequest): Promise<MealChoice>;
}

/** One bought ingredient the pantry judge decides about. */
export interface PantryCandidate {
  /** Echoed back; unique within one judge() call. */
  key: string;
  ingredient: string;
  product: string;
}

/** Decides which bought ingredients keep for months and are used up slowly. A key missing from the result was not judged. */
export interface PantryJudge {
  judge(items: PantryCandidate[]): Promise<Map<string, boolean>>;
}

/** One search result offered to the AI picker, with the signals the rules would use. */
export interface PickCandidate {
  productId: number;
  productName: string;
  textualAmount: string | null;
  priceCzk: number | null;
  inStock: boolean;
  boughtBefore: boolean;
  chosenLastTime: boolean;
  isBio: boolean;
}

export interface PickRequest {
  /** Echoed back in the decision; unique within one pick() call. */
  key: string;
  recipeSlug: string;
  query: string;
  amount: number | null;
  unit: 'g' | 'ml' | 'ks' | null;
  preferBio: boolean;
  candidates: PickCandidate[];
}

export interface PickDecision {
  /** null when no candidate is the requested ingredient. */
  productId: number | null;
  quantity: number;
  reason: string;
}

/** Chooses one product per shopping-list item; must only return product ids from that item's candidates. */
export interface ProductPicker {
  pick(requests: PickRequest[]): Promise<Map<string, PickDecision>>;
}

export type CartLineStatus = 'added' | 'skipped_pantry' | 'not_found' | 'search_failed' | 'add_failed';

export interface CartLine {
  item: NakupItem;
  recipeSlug: string;
  status: CartLineStatus;
  product: RohlikProduct | null;
  quantity: number;
  fromHistory: boolean;
  isBio: boolean;
  note: string;
}

export interface CartResult {
  lines: CartLine[];
  added: number;
  notFound: number;
  pantry: number;
  failed: number;
}

export interface MailMessage {
  to: string[];
  subject: string;
  html: string;
  text: string;
  inReplyTo?: string | null;
}

export interface Mailer {
  send(msg: MailMessage): Promise<{ messageId: string }>;
}

/** Recipe source (implemented by src/recipes/github.ts or a local folder). */
export interface RecipeSource {
  list(): Promise<Recipe[]>;
  get(slug: string): Promise<Recipe | null>;
  /** The pantry list `_spiz.md` as it is now, or null when the household has none. */
  pantry?(): Promise<string | null>;
}
