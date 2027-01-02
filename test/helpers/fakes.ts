import { randomUUID } from 'node:crypto';
import { mergePlans } from '../../src/core/batch.js';
import type { Deps, AppConfig } from '../../src/ops/types.js';
import { SECRET_NAME } from '../../src/rohlik/auth.js';
import type {
  ActionRow,
  AuditEntry,
  Bilkovina,
  BoughtItem,
  HistoryEntry,
  MailMessage,
  Mailer,
  NakupItem,
  Omacka,
  Plan,
  PlanItem,
  Recipe,
  RecipeSource,
  RecipeStav,
  Repo,
  RohlikCartItem,
  RohlikClient,
  RohlikProduct,
  Settings,
} from '../../src/types.js';

export interface Clock {
  now: Date;
}

export function defaultSettings(): Settings {
  return {
    sendDay: 'tue',
    sendDaysBefore: null,
    mealsPerEmail: null,
    sendHour: 18,
    sendMinute: 0,
    cookDays: ['thu', 'sat'],
    meals: null,
    novinkyDays: ['sat', 'sun'],
    weekdayMaxMinutes: 45,
    householdNote: '',
    cooldownDays: 14,
    recipients: ['a@example.com', 'b@example.com'],
    pausedUntil: null,
    lastAlertAt: null,
    excludedBilkovina: [],
    novinky: 'sometimes',
    nextMeals: [],
  };
}

const CLAIM_TIMEOUT_MS = 15 * 60 * 1000;

export class FakeRepo implements Repo {
  settings: Settings = defaultSettings();
  plans = new Map<string, Plan>();
  actions = new Map<string, ActionRow>();
  prefs = new Map<string, { productId: number; productName: string }>();
  bought = new Map<string, BoughtItem>();
  secrets = new Map<string, { value: string; version: number }>();
  audits: AuditEntry[] = [];
  heartbeats: string[] = [];

  constructor(private readonly clock: Clock) {
    // A freshly obtained Rohlík token so ensureFresh() does not raise alerts in tests.
    const now = new Date().toISOString();
    this.secrets.set(SECRET_NAME, {
      value: JSON.stringify({
        clientId: 'c',
        accessToken: 'at',
        refreshToken: 'rt',
        expiresAt: new Date(Date.now() + 8 * 3600_000).toISOString(),
        obtainedAt: now,
      }),
      version: 1,
    });
  }

  private ts(): string {
    return this.clock.now.toISOString();
  }

  private clone(p: Plan): Plan {
    return structuredClone(p);
  }

  private findPlanByItem(itemId: string): Plan | undefined {
    return [...this.plans.values()].find((p) => p.items.some((i) => i.id === itemId));
  }

  async getSettings() {
    return structuredClone(this.settings);
  }
  async updateSettings(patch: Partial<Settings>) {
    this.settings = { ...this.settings, ...patch };
    return structuredClone(this.settings);
  }
  async heartbeat(source: 'pg_cron' | 'vercel' | 'manual') {
    this.heartbeats.push(source);
  }
  async getPlanByWeek(weekStart: string) {
    return mergePlans(await this.getPlansByWeek(weekStart));
  }
  async getPlansByWeek(weekStart: string) {
    return [...this.plans.values()].filter((x) => x.weekStart === weekStart).map((p) => this.clone(p));
  }
  async getPlan(planId: string) {
    const p = this.plans.get(planId);
    return p ? this.clone(p) : null;
  }
  async claimPlan(weekStart: string, part = 0) {
    const existing = [...this.plans.values()].find((x) => x.weekStart === weekStart && (x.part ?? 0) === part);
    if (!existing) {
      const plan: Plan = {
        id: randomUUID(),
        weekStart,
        ...(part > 0 ? { part } : {}),
        createdAt: this.ts(),
        updatedAt: this.ts(),
        status: 'sending',
        emailMessageId: null,
        items: [],
      };
      this.plans.set(plan.id, plan);
      return { plan: this.clone(plan), claimed: true };
    }
    const stale =
      existing.status === 'sending' &&
      this.clock.now.getTime() - Date.parse(existing.updatedAt) > CLAIM_TIMEOUT_MS;
    if (existing.status === 'failed' || stale) {
      existing.status = 'sending';
      existing.items = [];
      existing.updatedAt = this.ts();
      return { plan: this.clone(existing), claimed: true };
    }
    return { plan: this.clone(existing), claimed: false };
  }
  async addPlanItems(planId: string, items: Parameters<Repo['addPlanItems']>[1]) {
    const plan = this.plans.get(planId);
    if (!plan) throw new Error('addPlanItems: plan not found');
    const created: PlanItem[] = items.map((i) => ({
      category: 'hlavni-jidlo',
      slot: 1,
      ...i,
      id: randomUUID(),
      planId,
      replacedBy: null,
      createdAt: this.ts(),
    }));
    plan.items.push(...created);
    return structuredClone(created);
  }
  async replacePlanItem(oldItemId: string, item: Parameters<Repo['replacePlanItem']>[1]) {
    const plan = this.findPlanByItem(oldItemId);
    if (!plan) throw new Error('replacePlanItem: item not found');
    const old = plan.items.find((i) => i.id === oldItemId)!;
    if (old.replacedBy !== null) throw new Error('already_replaced');
    const created: PlanItem = { category: old.category, slot: old.slot, ...item, id: randomUUID(), planId: plan.id, replacedBy: null, createdAt: this.ts() };
    plan.items.push(created);
    old.replacedBy = created.id;
    return structuredClone(created);
  }
  async setPlanStatus(planId: string, status: Plan['status'], emailMessageId?: string | null) {
    const plan = this.plans.get(planId);
    if (!plan) throw new Error('setPlanStatus: plan not found');
    plan.status = status;
    if (emailMessageId !== undefined) plan.emailMessageId = emailMessageId;
    plan.updatedAt = this.ts();
  }
  async history(sinceDate: string): Promise<HistoryEntry[]> {
    const out: HistoryEntry[] = [];
    for (const p of this.plans.values()) {
      if (p.status !== 'sent') continue;
      for (const i of p.items) {
        if (i.replacedBy !== null || i.recipeSlug === null || i.date < sinceDate) continue;
        out.push({ date: i.date, day: i.day, ...(i.category !== 'hlavni-jidlo' ? { category: i.category } : {}), recipeSlug: i.recipeSlug, bilkovina: i.bilkovina, omacka: i.omacka, stav: i.stav });
      }
    }
    return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }
  async listPlans(sinceWeekStart: string) {
    return [...this.plans.values()]
      .filter((p) => p.weekStart >= sinceWeekStart)
      .sort((a, b) => (a.weekStart < b.weekStart ? 1 : -1))
      .map((p) => this.clone(p));
  }
  async createAction(a: Parameters<Repo['createAction']>[0]) {
    this.actions.set(a.nonce, { ...a, createdAt: this.ts(), usedAt: null, result: null });
  }
  async getAction(nonce: string) {
    const a = this.actions.get(nonce);
    return a ? structuredClone(a) : null;
  }
  async claimAction(nonce: string) {
    const a = this.actions.get(nonce);
    if (!a || a.usedAt !== null) return null;
    a.usedAt = this.ts();
    return structuredClone(a);
  }
  async releaseAction(nonce: string) {
    const a = this.actions.get(nonce);
    if (a) a.usedAt = null;
  }
  async finishAction(nonce: string, result: unknown) {
    const a = this.actions.get(nonce);
    if (a) a.result = result;
  }
  async getProductPrefs(queries: string[]) {
    const out = new Map<string, number>();
    for (const q of queries) {
      const p = this.prefs.get(q);
      if (p) out.set(q, p.productId);
    }
    return out;
  }
  async setProductPref(query: string, productId: number, productName: string) {
    this.prefs.set(query, { productId, productName });
  }
  async recordBought(items: Parameters<Repo['recordBought']>[0]) {
    for (const i of items) {
      this.bought.set(i.query, { ...i, boughtAt: this.ts(), keeps: this.bought.get(i.query)?.keeps ?? null, offers: 0, inPantryAt: null });
    }
  }
  async listBought() {
    return structuredClone([...this.bought.values()]).sort((a, b) => b.boughtAt.localeCompare(a.boughtAt));
  }
  async updateBought(query: string, patch: Parameters<Repo['updateBought']>[1]) {
    const item = this.bought.get(query);
    if (item) Object.assign(item, patch);
  }
  async getSecret(name: string) {
    return this.secrets.get(name) ?? null;
  }
  async putSecret(name: string, value: string, expectedVersion: number | null) {
    const cur = this.secrets.get(name);
    if ((cur?.version ?? null) !== expectedVersion) return false;
    this.secrets.set(name, { value, version: (cur?.version ?? 0) + 1 });
    return true;
  }
  async audit(entry: AuditEntry) {
    this.audits.push(entry);
  }
}

export function nakup(dotaz: string, opts: Partial<NakupItem> = {}): NakupItem {
  return { raw: dotaz, dotaz, mnozstvi: null, jednotka: null, bio: false, spiz: false, ...opts };
}

export function makeRecipe(
  slug: string,
  stav: RecipeStav,
  bilkovina: Bilkovina,
  omacka: Omacka,
  casMin: number,
  over: Partial<Recipe> = {},
): Recipe {
  return {
    slug,
    path: `recepty/hlavni-jidla/${slug}.md`,
    title: `Recept ${slug}`,
    typ: 'hlavni-jidlo',
    stav,
    porce: 4,
    casMin,
    bilkovina,
    omacka,
    priprava: 'panev',
    kuchyne: null,
    zdroj: null,
    stitky: [],
    nakup: [nakup(`suroviny ${slug}`), nakup('sůl', { spiz: true })],
    nakupHash: null,
    ingredients: [],
    body: '',
    raw: '',
    ...over,
  };
}

/** Rotation-ready copies of the rotation test pool. */
export function samplePool(): Recipe[] {
  return [
    makeRecipe('kremove-citronovo-peprove-kure', 'overeno', 'kure', 'smetanova', 20),
    makeRecipe('creamy-garlic-chicken', 'overeno', 'kure', 'smetanova', 30),
    makeRecipe('kureci-prsa-s-kremovou-houbovou-omackou', 'overeno', 'kure', 'smetanova', 30),
    makeRecipe('kureci-nudlicky-s-kokosovym-mlekem', 'overeno', 'kure', 'kokosova', 30),
    makeRecipe('kremove-rajcatove-testoviny', 'overeno', 'bez-masa', 'rajcatova', 25),
    makeRecipe('dusena-krkovice-s-cibuli-a-bylinkami', 'overeno', 'veprove', 'vyvarova', 120),
    makeRecipe('hovezi-dusene-se-zeleninou-z-pomaleho-hrnce', 'overeno', 'hovezi', 'vyvarova', 360),
    makeRecipe('hovezi-zadni-ala-licka-z-pomaleho-hrnce', 'overeno', 'hovezi', 'vyvarova', 360),
    makeRecipe('pecena-zelenina-s-noky-a-pestem', 'overeno', 'bez-masa', 'bez-omacky', 40),
    makeRecipe('korejske-hovezi-misky-s-ryzi', 'novinka', 'hovezi', 'asijska', 30),
    makeRecipe('cesnekove-spagety-s-krevetami-na-olivovem-oleji', 'novinka', 'morske-plody', 'olejova', 20),
    makeRecipe('chana-masala', 'novinka', 'lusteniny', 'kokosova', 35),
  ];
}

export class FakeRecipes implements RecipeSource {
  /** The raw `_spiz.md`; null = the household has no list. */
  pantryList: string | null = null;
  constructor(public recipes: Recipe[] = samplePool()) {}
  async pantry() {
    return this.pantryList;
  }
  async list() {
    return structuredClone(this.recipes);
  }
  async get(slug: string) {
    const r = this.recipes.find((x) => x.slug === slug);
    return r ? structuredClone(r) : null;
  }
}

export class FakeMailer implements Mailer {
  sent: MailMessage[] = [];
  failWith: Error | null = null;
  private n = 0;
  async send(msg: MailMessage) {
    if (this.failWith) throw this.failWith;
    this.sent.push(msg);
    this.n += 1;
    return { messageId: `<msg-${this.n}@test>` };
  }
}

export class FakeRohlik implements RohlikClient {
  added: { productId: number; quantity: number }[][] = [];
  cartItems: RohlikCartItem[] = [];
  history = new Set<number>();
  failAdd: Error | null = null;
  closed = 0;
  private ids = new Map<string, number>();

  productIdFor(query: string): number {
    let id = this.ids.get(query);
    if (id === undefined) {
      id = 1000 + this.ids.size;
      this.ids.set(query, id);
    }
    return id;
  }
  async search(queries: string[]) {
    const out = new Map<string, RohlikProduct[]>();
    for (const q of queries) {
      out.set(q, [
        { productId: this.productIdFor(q), productName: q, brand: null, textualAmount: null, price: null, inStock: true },
      ]);
    }
    return out;
  }
  async addToCart(items: { productId: number; quantity: number }[]) {
    if (this.failAdd) throw this.failAdd;
    this.added.push(items);
    for (const { productId, quantity } of items) {
      const existing = this.cartItems.find((c) => c.productId === productId);
      if (existing) existing.quantity += quantity;
      else this.cartItems.push({ productId, productName: `P${productId}`, quantity, textualAmount: null, priceCzk: null });
    }
  }
  async cart() {
    return { items: structuredClone(this.cartItems), totalPriceCzk: null };
  }
  async purchasedProductIds() {
    return new Set(this.history);
  }
  async close() {
    this.closed += 1;
  }
}

export const TEST_CONFIG: AppConfig = {
  appUrl: 'https://mp.example.com',
  recipesRepo: 'owner/recipes',
  recipesDir: 'recepty',
  githubToken: 'gh-test',
  linkSigningKey: 'test-link-signing-key-0123456789abcdef',
  alertEmail: 'alerts@example.com',
  recipientsOverride: null,
};

export interface FakeEnv {
  deps: Deps;
  repo: FakeRepo;
  recipes: FakeRecipes;
  mailer: FakeMailer;
  rohlik: FakeRohlik;
  clock: Clock;
}

export function makeDeps(
  overrides: { now?: string | Date; config?: Partial<AppConfig>; recipes?: Recipe[]; seed?: number } = {},
): FakeEnv {
  const clock: Clock = { now: new Date(overrides.now ?? '2026-11-03T17:30:00Z') };
  const repo = new FakeRepo(clock);
  const recipes = new FakeRecipes(overrides.recipes ?? samplePool());
  const mailer = new FakeMailer();
  const rohlik = new FakeRohlik();
  let seed = overrides.seed ?? 42;
  const deps: Deps = {
    repo,
    recipes,
    mailer,
    rohlik: async () => rohlik,
    config: { ...TEST_CONFIG, ...overrides.config },
    now: () => clock.now,
    seed: () => seed++,
  };
  return { deps, repo, recipes, mailer, rohlik, clock };
}
