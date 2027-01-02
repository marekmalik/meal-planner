import { afterEach, describe, expect, it, vi } from 'vitest';
import { recipesRepoWriter } from '../../src/recipes/githubWrite.js';

interface Call {
  method: string;
  url: string;
  body: unknown;
  auth: string | undefined;
}

type Responder = (call: Call) => { status: number; json?: unknown };

function stubFetch(responder: Responder): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const call: Call = {
      method: init.method ?? 'GET',
      url: url.replace('https://api.github.com/repos/owner/recipes', ''),
      body: init.body === undefined ? undefined : JSON.parse(init.body as string),
      auth: (init.headers as Record<string, string>).Authorization,
    };
    calls.push(call);
    const { status, json } = responder(call);
    return new Response(json === undefined ? null : JSON.stringify(json), { status });
  });
  return calls;
}

const writer = () => recipesRepoWriter({ recipesRepo: 'owner/recipes', githubToken: 'gh-secret-token' });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('listTree', () => {
  it('returns only blob entries of the recursive main tree', async () => {
    const calls = stubFetch(() => ({
      status: 200,
      json: {
        truncated: false,
        tree: [
          { path: 'recepty', type: 'tree', sha: 't1' },
          { path: 'recepty/a.md', type: 'blob', sha: 'b1', mode: '100644' },
          { path: 'recepty/_img/a.png', type: 'blob', sha: 'b2', mode: '100644' },
        ],
      },
    }));
    const files = await writer().listTree();
    expect(files).toEqual([
      { path: 'recepty/a.md', sha: 'b1' },
      { path: 'recepty/_img/a.png', sha: 'b2' },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'GET', url: '/git/trees/main?recursive=1' });
  });

  it('throws upstream when the tree is truncated', async () => {
    stubFetch(() => ({ status: 200, json: { truncated: true, tree: [] } }));
    await expect(writer().listTree()).rejects.toMatchObject({ code: 'upstream' });
  });

  it('throws upstream on a non-OK response without exposing the token', async () => {
    stubFetch(() => ({ status: 500 }));
    const err = (await writer().listTree().catch((e: unknown) => e)) as Error;
    expect(err).toMatchObject({ code: 'upstream' });
    expect(err.message).toContain('500');
    expect(err.message).not.toContain('gh-secret-token');
  });
});

describe('commitToBranch', () => {
  const opts = {
    branchName: 'revize/2026-10-26',
    message: 'Revize receptů',
    writes: [{ path: 'recepty/hlavni/a.md', content: '---\nstav: overeno\n---\n' }],
    moves: [{ to: 'recepty/_img/a.png', sha: 'blob-img' }],
    deletes: ['Pasted image 1.png'],
  };

  function happyResponder(refStatuses: number[] = [201]): Responder {
    let refAttempt = 0;
    return (call) => {
      if (call.method === 'GET' && call.url === '/git/ref/heads/main') return { status: 200, json: { object: { sha: 'main-sha' } } };
      if (call.method === 'GET' && call.url === '/git/commits/main-sha') return { status: 200, json: { tree: { sha: 'base-tree' } } };
      if (call.method === 'POST' && call.url === '/git/trees') return { status: 201, json: { sha: 'new-tree' } };
      if (call.method === 'POST' && call.url === '/git/commits') return { status: 201, json: { sha: 'new-commit' } };
      if (call.method === 'POST' && call.url === '/git/refs') {
        const status = refStatuses[refAttempt++] ?? 201;
        return { status, json: {} };
      }
      return { status: 404 };
    };
  }

  it('creates tree, commit and branch in sequence with the expected bodies', async () => {
    const calls = stubFetch(happyResponder());
    const branch = await writer().commitToBranch(opts);
    expect(branch).toBe('revize/2026-10-26');
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET /git/ref/heads/main',
      'GET /git/commits/main-sha',
      'POST /git/trees',
      'POST /git/commits',
      'POST /git/refs',
    ]);
    expect(calls[2]?.body).toEqual({
      base_tree: 'base-tree',
      tree: [
        { path: 'recepty/hlavni/a.md', mode: '100644', type: 'blob', content: '---\nstav: overeno\n---\n' },
        { path: 'recepty/_img/a.png', mode: '100644', type: 'blob', sha: 'blob-img' },
        { path: 'Pasted image 1.png', mode: '100644', type: 'blob', sha: null },
      ],
    });
    expect(calls[3]?.body).toEqual({ message: 'Revize receptů', tree: 'new-tree', parents: ['main-sha'] });
    expect(calls[4]?.body).toEqual({ ref: 'refs/heads/revize/2026-10-26', sha: 'new-commit' });
    expect(calls.every((c) => c.auth === 'Bearer gh-secret-token')).toBe(true);
  });

  it('retries taken branch names with -2 … suffixes', async () => {
    const calls = stubFetch(happyResponder([422, 422, 201]));
    const branch = await writer().commitToBranch(opts);
    expect(branch).toBe('revize/2026-10-26-3');
    const refs = calls.filter((c) => c.url === '/git/refs').map((c) => (c.body as { ref: string }).ref);
    expect(refs).toEqual([
      'refs/heads/revize/2026-10-26',
      'refs/heads/revize/2026-10-26-2',
      'refs/heads/revize/2026-10-26-3',
    ]);
  });

  it('throws conflict after five taken branch names', async () => {
    stubFetch(happyResponder([422, 422, 422, 422, 422]));
    await expect(writer().commitToBranch(opts)).rejects.toMatchObject({ code: 'conflict' });
  });

  it('throws upstream with the step on a failed tree creation, without the token', async () => {
    const base = happyResponder();
    stubFetch((call) => (call.method === 'POST' && call.url === '/git/trees' ? { status: 422 } : base(call)));
    const err = (await writer().commitToBranch(opts).catch((e: unknown) => e)) as Error;
    expect(err).toMatchObject({ code: 'upstream' });
    expect(err.message).toBe('GitHub 422 on create tree');
    expect(err.message).not.toContain('gh-secret-token');
  });
});

describe('createBranch', () => {
  it('keeps branching from the main sha with retries', async () => {
    let refAttempt = 0;
    const calls = stubFetch((call) => {
      if (call.method === 'GET') return { status: 200, json: { object: { sha: 'main-sha' } } };
      return { status: refAttempt++ === 0 ? 422 : 201, json: {} };
    });
    const branch = await writer().createBranch('recept/a');
    expect(branch).toBe('recept/a-2');
    expect(calls.map((c) => c.body)).toEqual([
      undefined,
      { ref: 'refs/heads/recept/a', sha: 'main-sha' },
      { ref: 'refs/heads/recept/a-2', sha: 'main-sha' },
    ]);
  });
});

describe('appendToPantry', () => {
  const current = { raw: '- sůl\n- pepř\n', sha: 'v1' };

  it('refuses a list that lost something', async () => {
    const calls = stubFetch(() => ({ status: 200, json: {} }));
    for (const content of ['- sůl\n', '- pepř\n- sůl\n- med\n', '']) {
      await expect(writer().appendToPantry('recepty', current, content)).rejects.toThrow('can only grow');
    }
    expect(calls).toEqual([]);
  });

  it('writes only the pantry list, and reports a conflict', async () => {
    let status = 200;
    const calls = stubFetch(() => ({ status, json: {} }));
    expect(await writer().appendToPantry('recepty', current, '- sůl\n- pepř\n- med\n')).toBe(true);
    status = 409;
    expect(await writer().appendToPantry('recepty', current, '- sůl\n- pepř\n- med\n')).toBe(false);
    expect(new Set(calls.map((c) => `${c.method} ${c.url}`))).toEqual(new Set(['PUT /contents/recepty/_spiz.md']));
  });
});
