import { recipesRepoWriter } from '../recipes/githubWrite.js';
import { planRevision, type CategoryPatch, type FrontmatterPatch, type MarkdownPatch, type RevisionPlan } from '../recipes/revise.js';
import { audited } from './audit.js';
import { todayPrague } from './common.js';
import { OpError, type Actor, type Deps, type FixRecipesResult, type RecipeReviewView } from './types.js';

const MAX_PATCHES = 50;
const MAX_MARKDOWN = 100_000;

async function plan(
  deps: Deps,
  patches: { slugs?: string[]; frontmatter?: FrontmatterPatch[]; markdown?: MarkdownPatch[]; category?: CategoryPatch[] },
): Promise<RevisionPlan> {
  const { recipesDir, recipesRepo, githubToken } = deps.config;
  const files = await recipesRepoWriter({ recipesRepo, githubToken }).listTree();
  const recipes = (await deps.recipes.list()).map((r) => ({ path: r.path, raw: r.raw }));
  return planRevision({ recipesDir, recipes, files, ...patches });
}

function view(p: RevisionPlan): RecipeReviewView {
  const listed = p.recipes.filter((r) => r.changed || r.remainingIssues.length > 0);
  return {
    recipes: listed.map(({ newRaw: _newRaw, ...rest }) => rest),
    cleanCount: p.recipes.length - listed.length,
    moves: p.moves.map(({ from, to }) => ({ from, to })),
    deletes: p.deletes,
    orphanImages: p.orphanImages,
  };
}

/** Dry run: what the revision would change automatically and what still needs Claude's input. */
export async function reviewRecipes(deps: Deps): Promise<RecipeReviewView> {
  return view(await plan(deps, {}));
}

/** Applies the automatic fixes plus Claude's patches as one pull request in the recipes repo. */
export async function fixRecipes(
  deps: Deps,
  args: { slugs?: string[]; frontmatter?: FrontmatterPatch[]; markdown?: MarkdownPatch[]; category?: CategoryPatch[]; actor: Actor },
): Promise<FixRecipesResult> {
  const { slugs, frontmatter, markdown, category, actor } = args;
  const params = { slugs, frontmatter: frontmatter?.map((p) => p.slug), markdown: markdown?.map((p) => p.slug), category };
  return audited(deps, actor, 'fix_recipes', params, async () => {
    if ((frontmatter?.length ?? 0) > MAX_PATCHES || (markdown?.length ?? 0) > MAX_PATCHES) {
      throw new OpError('invalid', `At most ${MAX_PATCHES} patches of each kind`);
    }
    if (markdown?.some((p) => typeof p.markdown !== 'string' || p.markdown.length > MAX_MARKDOWN)) {
      throw new OpError('invalid', `Markdown patches must be at most ${MAX_MARKDOWN} characters`);
    }
    const p = await plan(deps, { slugs, frontmatter, markdown, category });
    const result = view(p);
    if (p.writes.length === 0 && p.moves.length === 0 && p.deletes.length === 0) {
      return { ...result, prUrl: null, branch: null };
    }

    const { recipesRepo, githubToken } = deps.config;
    const github = recipesRepoWriter({ recipesRepo, githubToken });
    const changed = p.recipes.filter((r) => r.changed);
    const branch = await github.commitToBranch({
      branchName: `revize/${todayPrague(deps)}`,
      message: `Revise ${changed.length} recipes`,
      writes: p.writes,
      moves: p.moves.map(({ to, sha }) => ({ to, sha })),
      deletes: p.deletes,
    });
    const lines = changed.map((r) => {
      const left = r.remainingIssues.length > 0 ? ` (zbývá: ${r.remainingIssues.map((i) => i.message).join('; ')})` : '';
      return `- **${r.slug}**: ${r.changes.join(', ')}${left}`;
    });
    const prUrl = await github.openPullRequest({
      title: `Revize receptů (${changed.length})`,
      head: branch,
      body: `Revizi spustil uživatel ${actor.id} přes Clauda.\n\n${lines.join('\n')}`,
    });
    return { ...result, prUrl, branch };
  });
}
