import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Command } from 'commander';
import { sampleEmailInput } from '../email/sample.js';
import { renderWeeklyEmail, type WeeklyEmailInput } from '../email/template.js';
import { cartResultPage, confirmPage, pantryOfferPage } from '../web/pages.js';
import type { CartLine, CartResult, NakupItem, RohlikProduct } from '../types.js';

function nakup(raw: string, dotaz: string, spiz = false): NakupItem {
  return { raw, dotaz, mnozstvi: null, jednotka: null, bio: true, spiz };
}

function product(productId: number, productName: string, textualAmount: string): RohlikProduct {
  return { productId, productName, brand: null, textualAmount, price: { amount: 59.9, currency: 'CZK' }, inStock: true };
}

function sampleCartResult(): CartResult {
  const slug = 'kremove-citronovo-peprove-kure';
  const lines: CartLine[] = [
    {
      item: nakup('kuřecí prsa | 500 g', 'kuřecí prsa'),
      recipeSlug: slug,
      status: 'added',
      product: product(1001, 'Kuřecí prsní řízky', '500 g'),
      quantity: 1,
      fromHistory: true,
      isBio: false,
      note: '',
    },
    {
      item: nakup('smetana ke šlehání | 300 ml', 'smetana ke šlehání'),
      recipeSlug: slug,
      status: 'added',
      product: product(1002, 'BIO Smetana ke šlehání 33%', '250 ml'),
      quantity: 2,
      fromHistory: false,
      isBio: true,
      note: '',
    },
    {
      item: nakup('citron | 1 ks', 'citron'),
      recipeSlug: slug,
      status: 'added',
      product: product(1003, 'Citrony', '1 ks'),
      quantity: 1,
      fromHistory: false,
      isBio: false,
      note: '',
    },
    {
      item: nakup('dijonská hořčice | 1 ks', 'dijonská hořčice'),
      recipeSlug: slug,
      status: 'not_found',
      product: null,
      quantity: 0,
      fromHistory: false,
      isBio: false,
      note: '',
    },
    {
      item: nakup('sůl | | spiz', 'sůl', true),
      recipeSlug: slug,
      status: 'skipped_pantry',
      product: null,
      quantity: 0,
      fromHistory: false,
      isBio: false,
      note: '',
    },
  ];
  return { lines, added: 3, notFound: 1, pantry: 1, failed: 0 };
}

export function registerPreview(program: Command, liveInput?: () => Promise<WeeklyEmailInput>): void {
  program
    .command('preview')
    .description('Render the weekly email and web pages into .preview/ and open the email')
    .option('--live', 'use the live plan input instead of sample data')
    .action(async (opts: { live?: boolean }) => {
      const offered = ['garam masala', 'worcesterská omáčka', 'sezamová semínka', 'kořenicí směs na pečené brambory'];
      const input =
        opts.live && liveInput
          ? await liveInput()
          : { ...sampleEmailInput(), pantryOffer: { names: offered, url: 'https://example.invalid/a/pantry' } };
      const email = renderWeeklyEmail(input);
      const titles = input.days.map((d) => d.recipe.title);

      const dir = resolve('.preview');
      await mkdir(dir, { recursive: true });

      const files: [string, string][] = [
        ['email.html', email.html],
        ['email.txt', email.text],
        [
          'confirm-cart.html',
          await confirmPage({ kind: 'cart', targetLabel: 'celý týden', recipeTitles: titles, actionPath: '/api/a/preview' }).text(),
        ],
        [
          'confirm-reroll.html',
          await confirmPage({
            kind: 'reroll',
            targetLabel: input.days[0]?.dayLabel.toLowerCase() ?? 'čtvrtek',
            recipeTitles: titles.slice(0, 1),
            actionPath: '/api/a/preview',
          }).text(),
        ],
        [
          'cart-result.html',
          await cartResultPage(sampleCartResult(), { cartUrl: 'https://www.rohlik.cz/', againPath: '/api/a/preview' }).text(),
        ],
        [
          'pantry-offer.html',
          await pantryOfferPage({
            items: offered.map((name, i) => ({ name, inPantry: i === 1 })),
            path: () => '/api/a/preview',
          }).text(),
        ],
      ];

      const written: string[] = [];
      for (const [name, content] of files) {
        const path = join(dir, name);
        await writeFile(path, content, 'utf8');
        written.push(path);
      }

      if (!process.env.CI) {
        execFile('open', [join(dir, 'email.html')], (err) => {
          if (err) console.error(`Could not open preview: ${err.message}`);
        });
      }

      for (const path of written) console.log(path);
    });
}
