import { describe, expect, it } from 'vitest';
import { DARK, LIGHT } from '../../src/design/tokens.js';
import {
  alreadyUsedPage,
  cartResultPage,
  confirmPage,
  errorPage,
  pantryOfferPage,
  rerollResultPage,
  rohlikConnectPage,
  securityHeaders,
} from '../../src/web/pages.js';
import type { CartLine, CartResult, NakupItem } from '../../src/types.js';

function line(status: CartLine['status'], raw: string, extra: Partial<CartLine> = {}): CartLine {
  const item: NakupItem = { raw, dotaz: raw.split(' |')[0]!, mnozstvi: null, jednotka: null, bio: true, spiz: false };
  return { item, recipeSlug: 'r', status, product: null, quantity: 0, fromHistory: false, isBio: false, note: '', ...extra };
}

describe('securityHeaders', () => {
  it('sets every required header', () => {
    const h = securityHeaders();
    expect(h.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(h.get('Cache-Control')).toBe('no-store');
    expect(h.get('Referrer-Policy')).toBe('no-referrer');
    expect(h.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(h.get('X-Content-Type-Options')).toBe('nosniff');
    expect(h.get('Content-Security-Policy')).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    );
  });
});

describe('confirmPage', () => {
  it('renders a POST form without scripts for cart', async () => {
    const res = confirmPage({ kind: 'cart', targetLabel: 'čtvrtek', recipeTitles: ['A', 'B'], actionPath: '/api/a/tok' });
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(html).toContain('method="post"');
    expect(html).toContain('action="/api/a/tok"');
    expect(html).not.toContain('<script');
    expect(html).toContain('Přidat suroviny do košíku?');
    expect(html).toContain('Přidám do košíku Rohlík suroviny na čtvrtek: A a B.');
    expect(html).toContain('Přidat do košíku');
  });

  it('joins three titles on the cart page', async () => {
    const html = await confirmPage({
      kind: 'cart',
      targetLabel: 'sobota',
      recipeTitles: ['A', 'B', 'C'],
      actionPath: '/api/a/tok',
    }).text();
    expect(html).toContain('suroviny na sobota: A, B a C.');
  });

  it('renders the reroll variant and escapes titles', async () => {
    const html = await confirmPage({
      kind: 'reroll',
      targetLabel: 'sobotu',
      recipeTitles: ['<script>x</script>'],
      actionPath: '/api/a/tok',
    }).text();
    expect(html).toContain('method="post"');
    expect(html).not.toContain('<script');
    expect(html).toContain('Vybrat jiný recept?');
    expect(html).toContain('Místo „&lt;script&gt;x&lt;/script&gt;“ vyberu na sobotu jiný recept a pošlu nový e-mail.');
  });
});

describe('cartResultPage', () => {
  const result: CartResult = {
    lines: [
      line('added', 'kuřecí prsa | 500 g', {
        quantity: 2,
        fromHistory: true,
        isBio: true,
        product: { productId: 1, productName: 'Kuřecí řízky', brand: null, textualAmount: '500 g', price: null, inStock: true },
      }),
      line('not_found', 'gochujang | 1 ks'),
      line('skipped_pantry', 'sůl | | spiz'),
      line('add_failed', 'kimchi | 240 g', { note: 'timeout' }),
    ],
    added: 1,
    notFound: 1,
    pantry: 1,
    failed: 1,
  };

  it('lists sections with counts', async () => {
    const html = await cartResultPage(result, { cartUrl: 'https://www.rohlik.cz/', againPath: '/api/a/tok' }).text();
    expect(html).toContain('Hotovo, suroviny jsou v košíku');
    expect(html).toContain('Přidáno (1)');
    expect(html).toContain('Kuřecí řízky');
    expect(html).toContain('2× 500 g, už jsme kupovali, BIO');
    expect(html).toContain('už jsme kupovali');
    expect(html).toContain('BIO');
    expect(html).toContain('Nenalezeno (1)');
    expect(html).toContain('gochujang, 1 ks');
    expect(html).toContain('Ze spíže (1)');
    expect(html).toContain('Chyba (1)');
    expect(html).toContain('Otevřít košík');
    expect(html).toContain('Přidat znovu');
    expect(html).not.toContain('<script');
  });

  it('shows the failure heading when nothing was added', async () => {
    const html = await cartResultPage({ ...result, added: 0, lines: result.lines.slice(1) }, {
      cartUrl: 'https://www.rohlik.cz/',
      againPath: null,
    }).text();
    expect(html).toContain('Něco se nepovedlo');
    expect(html).not.toContain('Přidat znovu');
  });

  it('has both color schemes and no emoji', async () => {
    const html = await cartResultPage(result, { cartUrl: 'https://www.rohlik.cz/', againPath: '/api/a/tok' }).text();
    expect(html).toContain('prefers-color-scheme:dark');
    expect(html).toContain('name="color-scheme"');
    for (const palette of [LIGHT, DARK]) {
      for (const [role, color] of Object.entries(palette)) {
        if (role !== 'novinka') expect(html, role).toContain(color);
      }
    }
    expect(html).not.toMatch(/\p{Extended_Pictographic}|✓/u);
  });

  it('says what failed, with the note when there is one', async () => {
    const lines = [line('add_failed', 'kimchi | 240 g', { note: 'timeout' }), line('search_failed', 'tofu | 1 ks')];
    const html = await cartResultPage({ lines, added: 0, notFound: 0, pantry: 0, failed: 2 }, {
      cartUrl: 'https://www.rohlik.cz/',
      againPath: null,
    }).text();
    expect(html).toContain('kimchi, 240 g');
    expect(html).toContain('Nepodařilo se přidat (timeout).');
    expect(html).toContain('Nepodařilo se vyhledat.');
  });

  it('names the ingredient on each pantry button and marks added items', async () => {
    const lines = [line('skipped_pantry', 'sůl | | spiz'), line('skipped_pantry', 'kmín | | spiz')];
    const html = await cartResultPage({ lines, added: 0, notFound: 0, pantry: 2, failed: 0 }, {
      cartUrl: 'https://www.rohlik.cz/',
      againPath: null,
      pantry: { path: (dotaz) => `/a/tok?pantry=${encodeURIComponent(dotaz)}`, added: ['sůl'] },
    }).text();
    expect(html.split('Přidáno')).toHaveLength(2);
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain('aria-label="Přidat kmín"');
  });
});

describe('other pages', () => {
  it('renders already-used, reroll result and error pages', async () => {
    const cart = await alreadyUsedPage({ kind: 'cart', againPath: '/x', cartUrl: 'https://www.rohlik.cz/' }).text();
    expect(cart).toContain('Tyhle suroviny už jsou v košíku.');
    expect(cart).toContain('Přidat znovu');
    const reroll = await alreadyUsedPage({ kind: 'reroll', againPath: null, cartUrl: 'https://www.rohlik.cz/' }).text();
    expect(reroll).toContain('Tenhle recept už byl vyměněn.');
    expect(reroll).toContain('Nový jídelníček najdete v e-mailu.');
    const done = await rerollResultPage({ dayLabel: 'sobotu', oldTitle: 'A', newTitle: 'B', recipeUrl: 'https://x.invalid/' }).text();
    expect(done).toContain('Na sobotu je nově „B“ (místo „A“). Poslal jsem aktualizovaný e-mail.');
    expect(done).toContain('Zobrazit recept');
    const err = errorPage(410, 'Odkaz vypršel');
    expect(err.status).toBe(410);
    expect(await err.text()).toContain('Odkaz vypršel');
  });

  it('shows the Rohlík connection page again with an announced error', async () => {
    const res = rohlikConnectPage({ startPath: '/rohlik/start?t=x', formPath: '/rohlik/connect', token: 'x', error: 'Chyba' });
    expect(res.status).toBe(400);
    const html = await res.text();
    expect(html).toContain('role="alert"');
    expect(html).toContain('Klepněte na tlačítko');
  });
});

describe('pantryOfferPage', () => {
  const path = (name: string | null) => (name === null ? '/a/tok?all=1' : `/a/tok?add=${encodeURIComponent(name)}`);

  it('offers each waiting item, all of them at once, and marks the one at home', async () => {
    const res = pantryOfferPage({
      items: [
        { name: 'kmín', inPantry: false },
        { name: 'sůl', inPantry: true },
        { name: 'rýže', inPantry: false },
      ],
      path,
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<h1>Co přidat do spíže?</h1>');
    expect(html.match(/<form/g)).toHaveLength(3);
    expect(html.match(/Ve spíži/g)).toHaveLength(1);
    expect(html).toContain('Přidat vše do spíže');
    expect(html).toContain('aria-label="Přidat kmín do spíže"');
    expect([...html.matchAll(/<form method="post" action="([^"]*)"/g)].map((m) => m[1])).toEqual([
      '/a/tok?all=1',
      '/a/tok?add=km%C3%ADn',
      '/a/tok?add=r%C3%BD%C5%BEe',
    ]);
    expect(html).not.toContain('<script');
  });

  it('leaves out the button for all when one item waits', async () => {
    const html = await pantryOfferPage({
      items: [
        { name: 'kmín', inPantry: false },
        { name: 'sůl', inPantry: true },
      ],
      path,
    }).text();
    expect(html.match(/<form/g)).toHaveLength(1);
    expect(html).not.toContain('Přidat vše do spíže');
  });

  it('has no form when nothing waits', async () => {
    const html = await pantryOfferPage({ items: [{ name: 'sůl', inPantry: true }], path }).text();
    expect(html).toContain('Ve spíži');
    expect(html).not.toContain('<form');
  });

  it('escapes the name in the text, the label and the path', async () => {
    const html = await pantryOfferPage({
      items: [{ name: '<script>"x', inPantry: false }],
      path: (name) => `/a/tok?add=${name}`,
    }).text();
    expect(html).toContain('<span>&lt;script&gt;&quot;x</span>');
    expect(html).toContain('aria-label="Přidat &lt;script&gt;&quot;x do spíže"');
    expect(html).toContain('action="/a/tok?add=&lt;script&gt;&quot;x"');
    expect(html).not.toContain('<script');
  });
});
