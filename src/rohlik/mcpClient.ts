import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { RohlikCart, RohlikCartItem, RohlikClient, RohlikProduct } from '../types.js';

export const ROHLIK_MCP_URL = 'https://mcp.rohlik.cz/mcp';
export const ALLOWED_TOOLS = ['batch_search_products', 'add_items_to_cart', 'fetch_orders', 'get_cart'] as const;

type AllowedTool = (typeof ALLOWED_TOOLS)[number];
type CallTool = (name: AllowedTool, args: Record<string, unknown>) => Promise<unknown>;

const CONTEXT = 'Meal planner: buying ingredients for a planned recipe.';
const SEARCH_CHUNK = 4;

type AnyObj = Record<string, any>;

/** Extracts the payload of an MCP tool result; throws on `isError`. */
export function unwrap(tool: string, result: unknown): any {
  const r = (result ?? {}) as AnyObj;
  const content = Array.isArray(r.content) ? r.content : [];
  if (r.isError) {
    const text = content.find((c: AnyObj) => c?.type === 'text' && typeof c.text === 'string')?.text ?? '';
    throw new Error(`Rohlík MCP ${tool} failed: ${String(text).slice(0, 300)}`);
  }
  let payload: any = r.structuredContent;
  if (payload === undefined || payload === null) {
    const text = content[0]?.text;
    payload = typeof text === 'string' ? JSON.parse(text) : undefined;
  }
  if (payload && typeof payload === 'object' && 'result' in payload) return payload.result;
  return payload;
}

/** Enforces the allowlist at runtime, adds `context` and unwraps the result. */
export async function callAllowedTool(callTool: CallTool, name: string, args: Record<string, unknown>): Promise<any> {
  if (!(ALLOWED_TOOLS as readonly string[]).includes(name)) {
    throw new Error(`Rohlík MCP tool not allowed: ${name}`);
  }
  const result = await callTool(name as AllowedTool, { ...args, context: CONTEXT });
  return unwrap(name, result);
}

function isPromoted(badges: unknown): boolean {
  if (!badges || typeof badges !== 'object') return false;
  const list: unknown[] = Array.isArray(badges) ? badges : [badges, ...Object.values(badges)];
  return list.some((b) => !!b && typeof b === 'object' && (b as AnyObj).slug === 'promoted');
}

function mapProduct(p: AnyObj): RohlikProduct {
  return {
    productId: p.productId,
    productName: p.productName,
    brand: typeof p.brand === 'string' ? p.brand : (p.brand?.name ?? null),
    textualAmount: p.textualAmount ?? null,
    price: typeof p.price === 'number' ? { amount: p.price, currency: p.currency ?? 'CZK' } : null,
    inStock: p.inStock !== false,
  };
}

export function createRohlikMcpClient(opts: { getAccessToken: () => Promise<string>; callTool?: CallTool }): RohlikClient {
  let client: Client | null = null;
  let connecting: Promise<Client> | null = null;

  const connect = (): Promise<Client> => {
    connecting ??= (async () => {
      const token = await opts.getAccessToken();
      const transport = new StreamableHTTPClientTransport(new URL(ROHLIK_MCP_URL), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      });
      const c = new Client({ name: 'meal-planner', version: '0.1.0' });
      await c.connect(transport);
      client = c;
      return c;
    })();
    connecting.catch(() => {
      connecting = null;
    });
    return connecting;
  };

  const callTool: CallTool =
    opts.callTool ??
    (async (name, args) => {
      const c = await connect();
      return c.callTool({ name, arguments: args });
    });

  const call = (name: AllowedTool, args: Record<string, unknown>) => callAllowedTool(callTool, name, args);

  return {
    async search(queries) {
      const out = new Map<string, RohlikProduct[]>();
      for (let i = 0; i < queries.length; i += SEARCH_CHUNK) {
        const chunk = queries.slice(i, i + SEARCH_CHUNK);
        try {
          const payload = await call('batch_search_products', { queries: chunk.map((keyword) => ({ keyword })) });
          const results: AnyObj[] = Array.isArray(payload?.results) ? payload.results : [];
          for (const r of results) {
            if (!r || r.success === false) continue;
            const keyword = r.query?.keyword;
            if (typeof keyword !== 'string') continue;
            const products: AnyObj[] = Array.isArray(r.products) ? r.products : [];
            out.set(
              keyword,
              products.filter((p) => p && !isPromoted(p.badges)).map(mapProduct),
            );
          }
        } catch {
          // A failed chunk leaves its queries absent from the map, which callers read as "search failed".
        }
      }
      return out;
    },

    async addToCart(items) {
      if (items.length === 0) return;
      await call('add_items_to_cart', {
        items: items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
      });
    },

    async purchasedProductIds() {
      const ids = new Set<number>();
      try {
        const payload = await call('fetch_orders', { limit: 15, order_type: 'delivered' });
        const orders: AnyObj[] = Array.isArray(payload?.orders) ? payload.orders : [];
        for (const o of orders) {
          for (const it of Array.isArray(o?.items) ? o.items : []) {
            if (typeof it?.id === 'number') ids.add(it.id);
          }
          const enabled = o?.warrantyInfo?.enabledData;
          for (const w of Array.isArray(enabled) ? enabled : []) {
            if (typeof w?.productId === 'number') ids.add(w.productId);
          }
        }
      } catch {
        return new Set<number>();
      }
      return ids;
    },

    async cart(): Promise<RohlikCart> {
      const payload = await call('get_cart', {});
      const data: AnyObj = payload?.data && typeof payload.data === 'object' ? payload.data : {};
      const raw: unknown = data.items;
      const entries: unknown[] = raw && typeof raw === 'object' ? Object.values(raw) : [];
      const items: RohlikCartItem[] = [];
      for (const e of entries) {
        if (!e || typeof e !== 'object') continue;
        const i = e as AnyObj;
        const productId = Number(i.productId);
        if (i.productId === null || i.productId === undefined || i.productId === '' || !Number.isFinite(productId)) continue;
        items.push({
          productId,
          productName: String(i.productName ?? ''),
          quantity: Number(i.quantity) || 0,
          textualAmount: typeof i.textualAmount === 'string' ? i.textualAmount : null,
          priceCzk: typeof i.price === 'number' ? i.price : null,
        });
      }
      return { items, totalPriceCzk: typeof data.totalPrice === 'number' ? data.totalPrice : null };
    },

    async close() {
      const c = client as Client | null;
      client = null;
      connecting = null;
      if (c) await c.close();
    },
  };
}
