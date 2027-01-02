import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GitHubRecipeSource } from '../../src/recipes/github.js';
import { LocalRecipeSource } from '../../src/recipes/local.js';
import { applyPantry, parsePantry } from '../../src/recipes/pantry.js';
import { isRecipeFile } from '../../src/recipes/parse.js';

describe('parsePantry', () => {
  it('reads list items under any headings and nothing else', () => {
    const raw = '---\ntags:\n  - domov\n---\n# Spíž\n\nCo máme doma.\n\n## Koření\n\n- černý pepř\n* **sůl** (i hrubozrnná)\n- [ ] [[med]]\n-\n\n## Ostatní\r\n\t- rýže\r\n';
    expect(parsePantry(raw)).toEqual(['černý pepř', 'sůl', 'med', 'rýže']);
    expect(parsePantry('# Spíž\n')).toEqual([]);
    expect(parsePantry('')).toEqual([]);
  });
});

describe('applyPantry', () => {
  it('sets and clears only the spiz flag', () => {
    const nakup = ['máslo | 1.5 kg', 'pepř černý | nebio', 'česnek | spiz | 1 ks', 'sůl | spiz', 'rýže jasmínová | 300 g', 'x | mnoho', 7];
    expect(applyPantry(nakup, ['Máslo', 'černý pepř', 'sůl', 'rýže'])).toEqual([
      'máslo | 1.5 kg | spiz', 'pepř černý | nebio | spiz', 'česnek | 1 ks', 'sůl | spiz', 'rýže jasmínová | 300 g', 'x | mnoho', 7,
    ]);
  });

  it('changes nothing without a list', () => {
    expect(applyPantry(['sůl | spiz', 'máslo'], [])).toEqual(['sůl | spiz', 'máslo']);
  });
});

describe('the list in the recipe folder', () => {
  it('is not a recipe', () => {
    expect(isRecipeFile('_spiz.md')).toBe(false);
  });

  it('is read from disk, or null when missing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pantry-'));
    try {
      const source = new LocalRecipeSource(dir);
      expect(await source.pantry()).toBeNull();
      await writeFile(join(dir, '_spiz.md'), '- sůl\n');
      expect(await source.pantry()).toBe('- sůl\n');
      expect(await source.files()).toEqual([]);
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it('is read from GitHub, null when missing, and other errors are reported', async () => {
    const source = (status: number, urls: string[] = []) =>
      new GitHubRecipeSource({
        token: 't', repo: 'owner/recipes', dir: 'recepty',
        fetch: (async (url: string) => { urls.push(url); return new Response(status === 200 ? '- sůl' : '', { status }); }) as unknown as typeof fetch,
      });
    const urls: string[] = [];
    expect(await source(200, urls).pantry()).toBe('- sůl');
    expect(urls).toEqual(['https://api.github.com/repos/owner/recipes/contents/recepty/_spiz.md?ref=main']);
    expect(await source(404).pantry()).toBeNull();
    await expect(source(502).pantry()).rejects.toThrow('GitHub 502');
  });
});
