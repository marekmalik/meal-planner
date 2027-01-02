import { OpError } from '../ops/types.js';
import { pantryPath } from './pantry.js';

const MAX_BRANCH_ATTEMPTS = 5;

export function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

/**
 * The only write access to the recipes repo: branches and pull requests, never a push to main. The one exception is
 * `appendToPantry`, because a tap on "add to the pantry" in the email has to count right away.
 * Errors carry the HTTP status and step, never the token.
 */
export function recipesRepoWriter(cfg: { recipesRepo: string; githubToken: string }) {
  const base = `https://api.github.com/repos/${cfg.recipesRepo}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${cfg.githubToken}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'meal-planner',
    'Content-Type': 'application/json',
  };
  const call = (method: string, url: string, body?: unknown) =>
    fetch(`${base}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const upstream = (status: number, step: string) => new OpError('upstream', `GitHub ${status} on ${step}`);

  const mainSha = async (): Promise<string> => {
    const res = await call('GET', '/git/ref/heads/main');
    if (!res.ok) throw upstream(res.status, 'read main ref');
    return ((await res.json()) as { object: { sha: string } }).object.sha;
  };

  /** Creates `<name>` (or `<name>-2` … `-5` when taken) pointing at `sha`. */
  const createRef = async (name: string, sha: string): Promise<string> => {
    for (let attempt = 1; attempt <= MAX_BRANCH_ATTEMPTS; attempt++) {
      const candidate = attempt === 1 ? name : `${name}-${attempt}`;
      const res = await call('POST', '/git/refs', { ref: `refs/heads/${candidate}`, sha });
      if (res.status === 422) continue;
      if (!res.ok) throw upstream(res.status, 'create branch');
      return candidate;
    }
    throw new OpError('conflict', 'Branch name taken');
  };

  return {
    /** The file's blob sha on main, or null when it does not exist. */
    async fileSha(path: string): Promise<string | null> {
      const res = await call('GET', `/contents/${encodePath(path)}?ref=main`);
      if (res.status === 404) return null;
      if (!res.ok) throw upstream(res.status, 'read file');
      return ((await res.json()) as { sha: string }).sha;
    },

    /** Creates `<name>` (or `<name>-2` … `-5` when taken) from main and returns the branch name. */
    async createBranch(name: string): Promise<string> {
      return createRef(name, await mainSha());
    },

    /** All blobs on main (recursive tree); throws upstream when the tree is truncated. */
    async listTree(): Promise<{ path: string; sha: string }[]> {
      const res = await call('GET', '/git/trees/main?recursive=1');
      if (!res.ok) throw upstream(res.status, 'read tree');
      const data = (await res.json()) as { truncated?: boolean; tree: { path: string; sha: string; type: string }[] };
      if (data.truncated) throw new OpError('upstream', 'GitHub tree listing truncated');
      return data.tree.filter((e) => e.type === 'blob').map((e) => ({ path: e.path, sha: e.sha }));
    },

    /** One commit on a new branch from main: text writes, blob moves (reusing the sha) and deletions. Returns the branch name. */
    async commitToBranch(opts: {
      branchName: string;
      message: string;
      writes: { path: string; content: string }[];
      moves: { to: string; sha: string }[];
      deletes: string[];
    }): Promise<string> {
      const parent = await mainSha();
      const commitRes = await call('GET', `/git/commits/${parent}`);
      if (!commitRes.ok) throw upstream(commitRes.status, 'read main commit');
      const baseTree = ((await commitRes.json()) as { tree: { sha: string } }).tree.sha;

      const tree = [
        ...opts.writes.map((w) => ({ path: w.path, mode: '100644', type: 'blob', content: w.content })),
        ...opts.moves.map((m) => ({ path: m.to, mode: '100644', type: 'blob', sha: m.sha })),
        ...opts.deletes.map((path) => ({ path, mode: '100644', type: 'blob', sha: null })),
      ];
      const treeRes = await call('POST', '/git/trees', { base_tree: baseTree, tree });
      if (!treeRes.ok) throw upstream(treeRes.status, 'create tree');
      const newTree = ((await treeRes.json()) as { sha: string }).sha;

      const newCommitRes = await call('POST', '/git/commits', { message: opts.message, tree: newTree, parents: [parent] });
      if (!newCommitRes.ok) throw upstream(newCommitRes.status, 'create commit');
      const newCommit = ((await newCommitRes.json()) as { sha: string }).sha;

      return createRef(opts.branchName, newCommit);
    },

    /** The pantry list on main with the sha it has to be replaced by, or null when the household has none. */
    async readPantry(recipesDir: string): Promise<{ raw: string; sha: string } | null> {
      const res = await call('GET', `/contents/${encodePath(pantryPath(recipesDir))}?ref=main`);
      if (res.status === 404) return null;
      if (!res.ok) throw upstream(res.status, 'read the pantry list');
      const data = (await res.json()) as { sha: string; content: string };
      return { raw: Buffer.from(data.content, 'base64').toString('utf8'), sha: data.sha };
    },

    /** Commits the list to main. It can only grow. Returns false when someone changed it since it was read. */
    async appendToPantry(recipesDir: string, current: { raw: string; sha: string }, content: string): Promise<boolean> {
      if (!content.startsWith(current.raw.trimEnd())) throw new Error('The pantry list can only grow');
      const res = await call('PUT', `/contents/${encodePath(pantryPath(recipesDir))}`, {
        message: 'Update the pantry list',
        content: Buffer.from(content, 'utf8').toString('base64'),
        branch: 'main',
        sha: current.sha,
      });
      if (res.status === 409) return false;
      if (!res.ok) throw upstream(res.status, 'update the pantry list');
      return true;
    },

    /** Creates the file, or updates it when `fileSha` is given. */
    async putFile(opts: { path: string; content: string; message: string; branch: string; fileSha?: string }): Promise<void> {
      const res = await call('PUT', `/contents/${encodePath(opts.path)}`, {
        message: opts.message,
        content: Buffer.from(opts.content, 'utf8').toString('base64'),
        branch: opts.branch,
        ...(opts.fileSha ? { sha: opts.fileSha } : {}),
      });
      if (!res.ok) throw upstream(res.status, opts.fileSha ? 'update file' : 'create file');
    },

    async openPullRequest(opts: { title: string; head: string; body: string }): Promise<string> {
      const res = await call('POST', '/pulls', { title: opts.title, head: opts.head, base: 'main', body: opts.body });
      if (!res.ok) throw upstream(res.status, 'create pull request');
      return ((await res.json()) as { html_url: string }).html_url;
    },
  };
}
