import { pantryPath } from './pantry.js';
import { isRecipeFile, parseRecipe } from './parse.js';
import { CATEGORY_DIR } from '../types.js';
import type { Recipe, RecipeSource } from '../types.js';

const CONCURRENCY = 6;
const CATEGORY_DIRS = new Set(Object.values(CATEGORY_DIR));

interface TreeEntry {
  type: string;
  path: string;
}

interface TreeResponse {
  tree: TreeEntry[];
  truncated: boolean;
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

export class GitHubRecipeSource implements RecipeSource {
  private readonly token: string;
  private readonly repo: string;
  private readonly dir: string;
  private readonly ref: string;
  private readonly fetchFn: typeof fetch;
  private filesPromise: Promise<{ path: string; raw: string }[]> | null = null;
  private recipesPromise: Promise<Recipe[]> | null = null;

  constructor(opts: { token: string; repo: string; dir: string; ref?: string; fetch?: typeof fetch }) {
    this.token = opts.token;
    this.repo = opts.repo;
    this.dir = opts.dir;
    this.ref = opts.ref ?? 'main';
    this.fetchFn = opts.fetch ?? fetch;
  }

  private async fetchGitHub(url: string, accept: string, label: string, optional = false): Promise<Response> {
    const res = await this.fetchFn(url, {
      headers: {
        Accept: accept,
        Authorization: `Bearer ${this.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'meal-planner',
      },
    });
    if (!res.ok && !(optional && res.status === 404)) throw new Error(`GitHub ${res.status} for ${label}`);
    return res;
  }

  private request(path: string, accept: string): Promise<Response> {
    const url = `https://api.github.com/repos/${this.repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(this.ref)}`;
    return this.fetchGitHub(url, accept, path);
  }

  /** `<dir>/<name>.md` (root files, so lint can flag them) or `<dir>/<category-dir>/<name>.md`. */
  private isRecipePath(path: string): boolean {
    if (!path.startsWith(`${this.dir}/`)) return false;
    const rest = path.slice(this.dir.length + 1).split('/');
    if (!isRecipeFile(rest.at(-1)!)) return false;
    if (rest.length === 1) return true;
    return rest.length === 2 && CATEGORY_DIRS.has(rest[0]!);
  }

  private async loadFiles(): Promise<{ path: string; raw: string }[]> {
    const url = `https://api.github.com/repos/${this.repo}/git/trees/${encodeURIComponent(this.ref)}?recursive=1`;
    const res = await this.fetchGitHub(url, 'application/vnd.github+json', this.dir);
    const tree = (await res.json()) as TreeResponse;
    if (tree.truncated) throw new Error('GitHub tree truncated');
    const paths = tree.tree
      .filter((e) => e.type === 'blob' && this.isRecipePath(e.path))
      .map((e) => e.path)
      .sort();
    const out: { path: string; raw: string }[] = new Array(paths.length);
    let next = 0;
    const worker = async () => {
      while (next < paths.length) {
        const i = next++;
        const path = paths[i]!;
        const fileRes = await this.request(path, 'application/vnd.github.raw');
        out[i] = { path, raw: await fileRes.text() };
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, paths.length) }, worker));
    return out;
  }

  files(): Promise<{ path: string; raw: string }[]> {
    if (!this.filesPromise) {
      this.filesPromise = this.loadFiles().catch((e: unknown) => {
        this.filesPromise = null;
        throw e;
      });
    }
    return this.filesPromise;
  }

  list(): Promise<Recipe[]> {
    if (!this.recipesPromise) {
      this.recipesPromise = this.files().then(
        (files) => files.map((f) => parseRecipe(f.path, f.raw).recipe),
        (e: unknown) => {
          this.recipesPromise = null;
          throw e;
        },
      );
    }
    return this.recipesPromise;
  }

  async get(slug: string): Promise<Recipe | null> {
    const recipes = await this.list();
    return recipes.find((r) => r.slug === slug) ?? null;
  }

  async pantry(): Promise<string | null> {
    const path = pantryPath(this.dir);
    const url = `https://api.github.com/repos/${this.repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(this.ref)}`;
    const res = await this.fetchGitHub(url, 'application/vnd.github.raw', path, true);
    return res.status === 404 ? null : res.text();
  }
}
