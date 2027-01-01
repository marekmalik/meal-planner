import { describe, expect, it, vi } from 'vitest';
import { callAllowedTool, createRohlikMcpClient, unwrap } from '../../src/rohlik/mcpClient.js';

const getAccessToken = async () => 'unused';
const structured = (result: unknown) => ({ content: [], structuredContent: { result } });

describe('Rohlík MCP client', () => {
  it('chunks 6 queries into 2 calls and adds context', async () => {
    const callTool = vi.fn(async (_name: string, args: Record<string, unknown>) => {
      const queries = args.queries as { keyword: string }[];
      return structured({
        results: queries.map((q) => ({
          query: { keyword: q.keyword },
          success: q.keyword !== 'f',
          products: [
            { productId: 1, productName: `P ${q.keyword}`, brand: { name: 'B' }, price: 10, textualAmount: '1 kg' },
            { productId: 2, productName: 'Promo', badges: [{ slug: 'promoted' }] },
          ],
        })),
      });
    });
    const client = createRohlikMcpClient({ getAccessToken, callTool });
    const res = await client.search(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(callTool).toHaveBeenCalledTimes(2);
    expect(callTool.mock.calls[0]![0]).toBe('batch_search_products');
    expect(callTool.mock.calls[0]![1]).toEqual({
      queries: [{ keyword: 'a' }, { keyword: 'b' }, { keyword: 'c' }, { keyword: 'd' }],
      context: 'Meal planner: buying ingredients for a planned recipe.',
    });
    expect([...res.keys()]).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(res.get('a')).toEqual([
      { productId: 1, productName: 'P a', brand: 'B', textualAmount: '1 kg', price: { amount: 10, currency: 'CZK' }, inStock: true },
    ]);
  });

  it('leaves queries of a failing chunk absent', async () => {
    const callTool = vi.fn(async () => {
      throw new Error('boom');
    });
    const client = createRohlikMcpClient({ getAccessToken, callTool });
    expect((await client.search(['a'])).size).toBe(0);
  });

  it('rejects a tool outside the allowlist before calling', async () => {
    const callTool = vi.fn(async () => ({}));
    await expect(callAllowedTool(callTool, 'remove_cart_items', {})).rejects.toThrow(/not allowed/);
    expect(callTool).not.toHaveBeenCalled();
  });

  it('unwraps structured and text payloads', () => {
    expect(unwrap('t', structured({ a: 1 }))).toEqual({ a: 1 });
    expect(unwrap('t', { content: [{ type: 'text', text: JSON.stringify({ result: { b: 2 } }) }] })).toEqual({ b: 2 });
    expect(unwrap('t', { content: [{ type: 'text', text: JSON.stringify({ c: 3 }) }] })).toEqual({ c: 3 });
  });

  it('throws on isError', () => {
    expect(() => unwrap('fetch_orders', { isError: true, content: [{ type: 'text', text: 'nope' }] })).toThrow(
      'Rohlík MCP fetch_orders failed: nope',
    );
  });

  it('addToCart sends items and skips empty lists', async () => {
    const callTool = vi.fn(async () => structured({ ok: true }));
    const client = createRohlikMcpClient({ getAccessToken, callTool });
    await client.addToCart([]);
    expect(callTool).not.toHaveBeenCalled();
    await client.addToCart([{ productId: 5, quantity: 2 }]);
    expect(callTool).toHaveBeenCalledWith('add_items_to_cart', {
      items: [{ productId: 5, quantity: 2 }],
      context: 'Meal planner: buying ingredients for a planned recipe.',
    });
  });

  it('purchasedProductIds collects both id paths', async () => {
    const callTool = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            result: {
              orders: [
                { items: [{ id: 11 }, { id: 'x' }], warrantyInfo: { enabledData: [{ productId: 12 }] } },
                { items: [{ id: 13 }] },
              ],
            },
          }),
        },
      ],
    }));
    const client = createRohlikMcpClient({ getAccessToken, callTool });
    expect([...(await client.purchasedProductIds())].sort()).toEqual([11, 12, 13]);
    expect(callTool.mock.calls[0]![1]).toMatchObject({ limit: 15, order_type: 'delivered' });
  });

  it('purchasedProductIds returns an empty set on error', async () => {
    const callTool = vi.fn(async () => ({ isError: true, content: [{ type: 'text', text: 'err' }] }));
    const client = createRohlikMcpClient({ getAccessToken, callTool });
    expect((await client.purchasedProductIds()).size).toBe(0);
  });
  it('cart() maps the object-map shape and skips a broken entry', async () => {
    const callTool = vi.fn(async (_name: string, _args: Record<string, unknown>) =>
      structured({
        status: 200,
        data: {
          cartId: 1,
          totalPrice: 639.05,
          items: {
            '901': { productId: 5, productName: 'Máslo', quantity: 2, textualAmount: '250 g', price: 59.9 },
            '902': { productId: 'x', productName: 'Broken', quantity: 1 },
            '903': { productId: '7', quantity: 'many' },
          },
        },
      }),
    );
    const client = createRohlikMcpClient({ getAccessToken, callTool });
    expect(await client.cart()).toEqual({
      items: [
        { productId: 5, productName: 'Máslo', quantity: 2, textualAmount: '250 g', priceCzk: 59.9 },
        { productId: 7, productName: '', quantity: 0, textualAmount: null, priceCzk: null },
      ],
      totalPriceCzk: 639.05,
    });
    expect(callTool).toHaveBeenCalledWith('get_cart', { context: 'Meal planner: buying ingredients for a planned recipe.' });
  });

  it('cart() maps the array shape', async () => {
    const callTool = vi.fn(async () =>
      structured({ data: { items: [{ productId: 3, productName: 'Mléko', quantity: 1, price: 24 }, { productName: 'no id' }] } }),
    );
    const client = createRohlikMcpClient({ getAccessToken, callTool });
    expect(await client.cart()).toEqual({
      items: [{ productId: 3, productName: 'Mléko', quantity: 1, textualAmount: null, priceCzk: 24 }],
      totalPriceCzk: null,
    });
  });

  it('allows get_cart while an unlisted tool is still rejected', async () => {
    const callTool = vi.fn(async () => structured({ data: {} }));
    await expect(callAllowedTool(callTool, 'get_cart', {})).resolves.toEqual({ data: {} });
    await expect(callAllowedTool(callTool, 'clear_cart', {})).rejects.toThrow(/not allowed/);
    expect(callTool).toHaveBeenCalledTimes(1);
  });
});
