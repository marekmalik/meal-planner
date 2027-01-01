import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport, McpServer, type AuthInfo } from '@modelcontextprotocol/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpError, type Deps } from '../../src/ops/types.js';

vi.mock('../../src/ops/index.js', () => ({
  previewPlan: vi.fn(),
  getWeekPlan: vi.fn(),
  runTick: vi.fn(),
  rerollDay: vi.fn(),
  addToCart: vi.fn(),
  cartCandidates: vi.fn(),
  addProducts: vi.fn(),
  getRohlikCart: vi.fn(),
  getSchedule: vi.fn(),
  setSchedule: vi.fn(),
  setNextMeals: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  getHistory: vi.fn(),
  listRecipes: vi.fn(),
  getRecipe: vi.fn(),
  checkRecipes: vi.fn(),
  proposeRecipe: vi.fn(),
  setRecipeStatus: vi.fn(),
  reviewRecipes: vi.fn(),
  fixRecipes: vi.fn(),
  recordCookedMeal: vi.fn(),
  startRohlikLogin: vi.fn(),
  finishRohlikLogin: vi.fn(),
}));
vi.mock('../../src/deps.js', () => ({ createDeps: vi.fn(() => ({})) }));

const ops = await import('../../src/ops/index.js');
const { registerTools } = await import('../../src/mcp/tools.js');

const deps = { marker: 'deps' } as unknown as Deps;

const authInfo: AuthInfo = { token: 't', clientId: 'c', scopes: [], extra: { login: 'marek' } };

async function connect(auth: AuthInfo | undefined): Promise<Client> {
  const server = new McpServer({ name: 'test', version: '1.0.0' });
  registerTools(server, () => deps);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const send = clientTransport.send.bind(clientTransport);
  clientTransport.send = (message, options) => send(message, { ...options, ...(auth ? { authInfo: auth } : {}) });
  await server.connect(serverTransport);
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await client.connect(clientTransport);
  return client;
}

function textOf(result: unknown): string {
  const content = (result as { content: { type: string; text?: string }[] }).content;
  return content.map((c) => c.text ?? '').join('\n');
}

const weekView = {
  weekStart: '2026-10-26',
  plan: { id: 'p1', weekStart: '2026-10-26', status: 'sent', items: [] },
  current: [
    { item: { day: 'thu', recipeTitle: 'Krémové kuře' }, recipe: { title: 'Krémové kuře' } },
    { item: { day: 'sat', recipeTitle: 'Guláš' }, recipe: null },
  ],
};

let client: Client;

beforeEach(async () => {
  vi.clearAllMocks();
  client = await connect(authInfo);
});

afterEach(async () => {
  await client.close();
});

describe('MCP tools', () => {
  it('lists exactly the 24 tools with the right readOnlyHint', async () => {
    const { tools } = await client.listTools();
    const hints = Object.fromEntries(tools.map((t) => [t.name, t.annotations?.readOnlyHint === true]));
    expect(hints).toEqual({
      get_week_plan: true,
      preview_plan: true,
      list_recipes: true,
      get_recipe: true,
      get_history: true,
      get_schedule: true,
      review_recipes: true,
      fix_recipes: false,
      get_recipe_style: true,
      get_cart_candidates: true,
      get_rohlik_cart: true,
      reroll_day: false,
      add_products_to_cart: false,
      send_plan_now: false,
      set_schedule: false,
      set_next_meals: false,
      record_cooked_meal: false,
      record_no_meal: false,
      pause_emails: false,
      resume_emails: false,
      propose_recipe: false,
      set_recipe_status: false,
      reconnect_rohlik: false,
      finish_rohlik_login: false,
    });
    for (const t of tools.filter((t) => !t.annotations?.readOnlyHint)) {
      expect(t.annotations).toMatchObject({ destructiveHint: false, idempotentHint: false, openWorldHint: true });
    }
  });

  it('reroll_day parses a Czech day and passes the mcp actor', async () => {
    vi.mocked(ops.rerollDay).mockResolvedValue(weekView as never);
    const result = await client.callTool({ name: 'reroll_day', arguments: { day: 'sobota' } });
    expect(result.isError).toBeFalsy();
    expect(ops.rerollDay).toHaveBeenCalledWith(deps, {
      day: 'sat',
      weekStart: undefined,
      actor: { kind: 'mcp', id: 'marek' },
    });
    expect(textOf(result)).toBe('Week 2026-10-26 (sent): thu — Krémové kuře; sat — Guláš.');
  });

  it('reconnect_rohlik returns the sign-in link and finish_rohlik_login passes the pasted address', async () => {
    vi.mocked(ops.startRohlikLogin).mockResolvedValue({ authorizeUrl: 'https://identity.rohlik.cz/oauth2/authorize?x=1', expiresAt: 'E' });
    const start = await client.callTool({ name: 'reconnect_rohlik', arguments: {} });
    expect(start.isError).toBeFalsy();
    expect(textOf(start)).toContain('https://identity.rohlik.cz/oauth2/authorize?x=1');
    expect(ops.startRohlikLogin).toHaveBeenCalledWith(deps, { actor: { kind: 'mcp', id: 'marek' } });

    vi.mocked(ops.finishRohlikLogin).mockResolvedValue({ expiresAt: 'E2', email: 'm@example.com' });
    const url = 'http://localhost:53682/callback?code=c&state=s';
    const done = await client.callTool({ name: 'finish_rohlik_login', arguments: { callback_url: url } });
    expect(textOf(done)).toBe('Rohlík is connected as m@example.com. Access token valid until E2; it refreshes automatically.');
    expect(ops.finishRohlikLogin).toHaveBeenCalledWith(deps, { pastedUrl: url, actor: { kind: 'mcp', id: 'marek' } });
  });

  it('rejects an unknown day', async () => {
    const result = await client.callTool({ name: 'reroll_day', arguments: { day: 'someday' } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe('invalid: unknown day "someday"');
    expect(ops.rerollDay).not.toHaveBeenCalled();
  });

  it('maps an OpError to an error result', async () => {
    vi.mocked(ops.getWeekPlan).mockRejectedValue(new OpError('no_plan', 'no plan for this week'));
    const result = await client.callTool({ name: 'get_week_plan', arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe('no_plan: no plan for this week');
  });

  it('maps other errors to Internal error', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(ops.getSchedule).mockRejectedValue(new Error('db down'));
    const result = await client.callTool({ name: 'get_schedule', arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe('Internal error');
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it('add_products_to_cart maps the items and summarizes', async () => {
    vi.mocked(ops.addProducts).mockResolvedValue({
      added: [{ query: 'citron', productId: 7, productName: 'Citrony', quantity: 2 }],
    });
    const result = await client.callTool({
      name: 'add_products_to_cart',
      arguments: { items: [{ query: 'citron', product_id: 7, product_name: 'Citrony', quantity: 2 }] },
    });
    expect(result.isError).toBeFalsy();
    expect(ops.addProducts).toHaveBeenCalledWith(deps, {
      items: [{ query: 'citron', productId: 7, productName: 'Citrony', quantity: 2 }],
      actor: { kind: 'mcp', id: 'marek' },
      remember: undefined,
    });
    expect(textOf(result)).toBe('Added 1 products: 2× Citrony.');
  });

  it('add_products_to_cart passes remember=false for one-off shopping', async () => {
    vi.mocked(ops.addProducts).mockResolvedValue({ added: [] });
    await client.callTool({
      name: 'add_products_to_cart',
      arguments: { items: [{ query: 'mouka', product_id: 9, product_name: 'Mouka', quantity: 1 }], remember: false },
    });
    expect(vi.mocked(ops.addProducts).mock.calls.at(-1)![1]).toMatchObject({ remember: false });
  });

  it('get_cart_candidates passes recipes and items for one-off shopping', async () => {
    vi.mocked(ops.cartCandidates).mockResolvedValue({ source: 'recipes', weekStart: null, target: null, items: [], pantryNotSearched: [] });
    await client.callTool({ name: 'get_cart_candidates', arguments: { recipes: ['palacinky'] } });
    expect(vi.mocked(ops.cartCandidates).mock.calls.at(-1)![1]).toMatchObject({ target: undefined, recipes: ['palacinky'] });
    await client.callTool({
      name: 'get_cart_candidates',
      arguments: { items: [{ query: 'hladká mouka', amount: 250, unit: 'g' }] },
    });
    expect(vi.mocked(ops.cartCandidates).mock.calls.at(-1)![1]).toMatchObject({
      items: [{ query: 'hladká mouka', amount: 250, unit: 'g' }],
    });
  });

  it('get_cart_candidates parses the target and passes include_pantry', async () => {
    vi.mocked(ops.cartCandidates).mockResolvedValue({ source: 'plan', weekStart: '2026-10-26', target: 'thu', items: [], pantryNotSearched: ['sůl', 'mouka'] });
    const result = await client.callTool({ name: 'get_cart_candidates', arguments: { target: 'čtvrtek', include_pantry: true } });
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain('Pantry staples (not searched): sůl, mouka. List them to the user and ask');
    expect(ops.cartCandidates).toHaveBeenCalledWith(deps, { target: 'thu', weekStart: undefined, includePantry: true, recipes: undefined, items: undefined });
  });

  it('send_plan_now forces a manual tick', async () => {
    vi.mocked(ops.runTick).mockResolvedValue({ kind: 'sent', weekStart: '2026-10-26', planId: 'p1' });
    await client.callTool({ name: 'send_plan_now', arguments: {} });
    expect(ops.runTick).toHaveBeenCalledWith(deps, { source: 'manual', force: true });
  });

  it('set_next_meals passes the slugs and summarizes the result', async () => {
    vi.mocked(ops.setNextMeals).mockResolvedValue({
      applied: [{ day: 'sat', date: '2026-10-31', category: 'hlavni-jidlo', slug: 'chana-masala', title: 'Chana masala' }],
      queued: [{ slug: 'licka', title: 'Hovězí líčka' }],
    });
    const result = await client.callTool({ name: 'set_next_meals', arguments: { recipes: ['chana-masala', 'licka'] } });
    expect(result.isError).toBeFalsy();
    expect(ops.setNextMeals).toHaveBeenCalledWith(deps, { slugs: ['chana-masala', 'licka'], actor: { kind: 'mcp', id: 'marek' } });
    expect(textOf(result)).toBe('Applied: sat — Chana masala. Queued: Hovězí líčka.');
  });

  it('record_cooked_meal passes the date, slug and actor and describes the change', async () => {
    vi.mocked(ops.recordCookedMeal).mockResolvedValue({
      date: '2026-10-29',
      day: 'thu',
      category: 'hlavni-jidlo',
      weekStart: '2026-10-26',
      previous: { slug: 'z', title: 'Z' },
      now: { slug: 'x', title: 'Y' },
      changed: true,
    });
    const result = await client.callTool({ name: 'record_cooked_meal', arguments: { date: '2026-10-29', recipe: 'x' } });
    expect(result.isError).toBeFalsy();
    expect(ops.recordCookedMeal).toHaveBeenCalledWith(deps, { date: '2026-10-29', slug: 'x', actor: { kind: 'mcp', id: 'marek' } });
    expect(textOf(result)).toBe('2026-10-29 (thu): Z → Y.');
  });

  it('record_no_meal passes slug null', async () => {
    vi.mocked(ops.recordCookedMeal).mockResolvedValue({
      date: '2026-10-29',
      day: 'thu',
      category: 'hlavni-jidlo',
      weekStart: '2026-10-26',
      previous: { slug: 'z', title: 'Z' },
      now: null,
      changed: true,
    });
    const result = await client.callTool({ name: 'record_no_meal', arguments: { date: '2026-10-29' } });
    expect(result.isError).toBeFalsy();
    expect(ops.recordCookedMeal).toHaveBeenCalledWith(deps, { date: '2026-10-29', slug: null, actor: { kind: 'mcp', id: 'marek' } });
    expect(textOf(result).endsWith('→ nothing cooked.')).toBe(true);
  });

  it('record_cooked_meal reports an unchanged slot', async () => {
    vi.mocked(ops.recordCookedMeal).mockResolvedValue({
      date: '2026-10-29',
      day: 'thu',
      category: 'hlavni-jidlo',
      weekStart: '2026-10-26',
      previous: { slug: 'x', title: 'Y' },
      now: { slug: 'x', title: 'Y' },
      changed: false,
    });
    const result = await client.callTool({ name: 'record_cooked_meal', arguments: { date: '2026-10-29', recipe: 'x' } });
    expect(textOf(result)).toContain('already recorded');
  });

  it('record_cooked_meal surfaces an OpError', async () => {
    vi.mocked(ops.recordCookedMeal).mockRejectedValue(new OpError('invalid', '2026-12-01 is in the future'));
    const result = await client.callTool({ name: 'record_cooked_meal', arguments: { date: '2026-12-01', recipe: 'x' } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe('invalid: 2026-12-01 is in the future');
  });

  it('get_week_plan shows empty slots as nothing cooked', async () => {
    vi.mocked(ops.getWeekPlan).mockResolvedValue({
      ...weekView,
      current: [weekView.current[1]],
      empty: [{ day: 'thu', date: '2026-10-29' }],
    } as never);
    const result = await client.callTool({ name: 'get_week_plan', arguments: {} });
    expect(textOf(result)).toBe('Week 2026-10-26 (sent): thu — nothing cooked; sat — Guláš.');
  });

  it('set_schedule maps allowed proteins and the novinky mode', async () => {
    vi.mocked(ops.setSchedule).mockResolvedValue({
      sendDay: 'tue',
      sendHour: 18,
      sendMinute: 0,
      cookDays: ['thu', 'sat'],
      meals: null,
      novinkyDays: ['sat', 'sun'],
      weekdayMaxMinutes: 45,
      householdNote: '',
      cooldownDays: 14,
      recipients: [],
      pausedUntil: null,
      lastAlertAt: null,
      allowedBilkovina: ['kure', 'bez-masa'],
      novinky: 'none',
      nextMeals: ['chana-masala'],
      summary: '',
      nextSendAt: null,
    });
    const result = await client.callTool({
      name: 'set_schedule',
      arguments: { allowed_proteins: ['kure', 'bez-masa'], novinky: 'none' },
    });
    expect(ops.setSchedule).toHaveBeenCalledWith(deps, {
      patch: { allowedBilkovina: ['kure', 'bez-masa'], novinky: 'none' },
      actor: { kind: 'mcp', id: 'marek' },
    });
    expect(textOf(result)).toContain('Allowed proteins: kure, bez-masa. New recipes: none. Requested next: chana-masala.');
  });

  it('get_recipe_style returns the style guide and template', async () => {
    const result = await client.callTool({ name: 'get_recipe_style', arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain('### Příprava před vařením');
  });

  it('propose_recipe requires a category and passes it through', async () => {
    vi.mocked(ops.proposeRecipe).mockResolvedValue({ ok: true, issues: [], prUrl: 'https://pr', branch: 'b', path: 'p' });
    const missing = await client.callTool({ name: 'propose_recipe', arguments: { slug: 'kure', markdown: '# K' } });
    expect(missing.isError).toBe(true);
    expect(ops.proposeRecipe).not.toHaveBeenCalled();
    const noStav = await client.callTool({ name: 'propose_recipe', arguments: { slug: 'caj', markdown: '# C', category: 'napoj' } });
    expect(noStav.isError).toBe(true);
    await client.callTool({ name: 'propose_recipe', arguments: { slug: 'caj', markdown: '# C', category: 'napoj', stav: 'overeno' } });
    expect(ops.proposeRecipe).toHaveBeenCalledWith(deps, {
      slug: 'caj',
      markdown: '# C',
      category: 'napoj',
      stav: 'overeno',
      actor: { kind: 'mcp', id: 'marek' },
    });
  });

  it('fix_recipes passes patches and reports the pull request', async () => {
    vi.mocked(ops.fixRecipes).mockResolvedValue({
      recipes: [{ slug: 'gulas', path: 'p', fromPath: 'p', changes: ['rewrote image reference g.png'], remainingIssues: [], changed: true }],
      cleanCount: 20, moves: [], deletes: [], orphanImages: [], prUrl: 'https://pr/3', branch: 'revize/2026-10-26',
    });
    const result = await client.callTool({
      name: 'fix_recipes',
      arguments: { frontmatter: [{ slug: 'gulas', set: { cas_min: 300 } }] },
    });
    expect(ops.fixRecipes).toHaveBeenCalledWith(deps, {
      slugs: undefined,
      frontmatter: [{ slug: 'gulas', set: { cas_min: 300 } }],
      markdown: undefined,
      category: undefined,
      actor: { kind: 'mcp', id: 'marek' },
    });
    expect(textOf(result)).toBe('Pull request opened: https://pr/3. Changed 1 recipes; still with issues: none.');
  });

  it('set_recipe_status passes the slug and status and reports the pull request', async () => {
    vi.mocked(ops.setRecipeStatus).mockResolvedValue({
      slug: 'chana-masala', title: 'Chana masala', from: 'novinka', to: 'overeno', changed: true, prUrl: 'https://pr/1',
    });
    const result = await client.callTool({ name: 'set_recipe_status', arguments: { slug: 'chana-masala', stav: 'overeno' } });
    expect(ops.setRecipeStatus).toHaveBeenCalledWith(deps, { slug: 'chana-masala', stav: 'overeno', actor: { kind: 'mcp', id: 'marek' } });
    expect(textOf(result)).toBe('Pull request opened (novinka -> overeno): https://pr/1. The status applies after merging.');
  });

  it('returns Not authenticated without authInfo', async () => {
    const anon = await connect(undefined);
    const result = await anon.callTool({ name: 'get_schedule', arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe('Not authenticated');
    expect(ops.getSchedule).not.toHaveBeenCalled();
    await anon.close();
  });
});

describe('createMcpEndpoint', () => {
  it('answers 401 with WWW-Authenticate without an Authorization header', async () => {
    const { createMcpEndpoint } = await import('../../src/mcp/server.js');
    const endpoint = createMcpEndpoint(() => deps);
    const res = await endpoint(
      new Request('https://example.test/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      }),
    );
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toBeTruthy();
  });
});
