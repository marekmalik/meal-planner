import { posix } from 'node:path';
import { serializeRecipe } from './enrich.js';
import { lintRecipe } from './lint.js';
import { categoryFromPath, ingredientsHash, parseRecipe, splitFrontmatter } from './parse.js';
import { CATEGORY_DIR, CATEGORY_FIELDS, IMAGE_DIR } from '../types.js';
import type { RecipeIssue, RecipeTyp } from '../types.js';

export interface RepoFile { path: string; sha: string }
export interface FrontmatterPatch { slug: string; set?: Record<string, unknown>; unset?: string[] }
export interface MarkdownPatch { slug: string; markdown: string }
/** Moves a recipe into the folder of a category (e.g. a file Obsidian left in the recipes root). */
export interface CategoryPatch { slug: string; category: RecipeTyp }
export interface RecipeRevision {
  slug: string;
  /** Path after the revision; differs from `fromPath` when a category patch moved the file. */
  path: string;
  fromPath: string;
  changes: string[];
  remainingIssues: RecipeIssue[];
  changed: boolean;
  newRaw: string;
}
export interface RevisionPlan {
  recipes: RecipeRevision[];
  writes: { path: string; content: string }[];
  moves: { from: string; to: string; sha: string }[];
  deletes: string[];
  orphanImages: string[];
}

const MD_IMAGE_RE = /!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g;
const WIKI_IMAGE_RE = /!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g;
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg)$/i;
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

function isImage(path: string): boolean {
  return IMAGE_EXT_RE.test(path);
}

function sanitizeImageName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9.-]/g, '')
    .replace(/-+/g, '-');
}

function decode(target: string): string {
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
}

type Ref =
  | { kind: 'external' }
  | { kind: 'ignored' }
  | { kind: 'missing'; ref: string }
  | { kind: 'found'; path: string };

interface Resolver {
  markdown(recipePath: string, target: string): Ref;
  wiki(name: string): Ref;
}

function makeResolver(recipesDir: string, files: RepoFile[]): Resolver {
  const byPath = new Set(files.map((f) => f.path));
  const prefix = `${recipesDir}/`;
  return {
    markdown(recipePath, target) {
      if (SCHEME_RE.test(target) || target.startsWith('/')) return { kind: 'external' };
      const resolved = posix.normalize(posix.join(posix.dirname(recipePath), decode(target)));
      if (!isImage(resolved)) return { kind: 'ignored' };
      return byPath.has(resolved) ? { kind: 'found', path: resolved } : { kind: 'missing', ref: target };
    },
    wiki(rawName) {
      const name = rawName.trim();
      if (SCHEME_RE.test(name) || name.startsWith('/')) return { kind: 'external' };
      if (!isImage(name)) return { kind: 'ignored' };
      const candidates = files
        .filter((f) => posix.basename(f.path) === name)
        .sort((a, b) => {
          const ua = a.path.startsWith(prefix) ? 0 : 1;
          const ub = b.path.startsWith(prefix) ? 0 : 1;
          if (ua !== ub) return ua - ub;
          if (a.path.length !== b.path.length) return a.path.length - b.path.length;
          return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
        });
      return candidates.length > 0 ? { kind: 'found', path: candidates[0]!.path } : { kind: 'missing', ref: name };
    },
  };
}

/** Resolved local image paths referenced by a text, in order of appearance, plus the unresolvable references. */
function collectRefs(text: string, recipePath: string, resolver: Resolver): { found: string[]; missing: string[] } {
  const found: string[] = [];
  const missing: string[] = [];
  const add = (ref: Ref) => {
    if (ref.kind === 'found' && !found.includes(ref.path)) found.push(ref.path);
    else if (ref.kind === 'missing' && !missing.includes(ref.ref)) missing.push(ref.ref);
  };
  for (const m of text.matchAll(MD_IMAGE_RE)) add(resolver.markdown(recipePath, m[2]!));
  for (const m of text.matchAll(WIKI_IMAGE_RE)) add(resolver.wiki(m[1]!));
  return { found, missing };
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function frontmatterDiff(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const changes: string[] = [];
  for (const key of Object.keys(before)) {
    if (!Object.hasOwn(after, key)) changes.push(`removed field ${key}`);
    else if (!sameValue(before[key], after[key])) changes.push(`changed field ${key}`);
  }
  for (const key of Object.keys(after)) {
    if (!Object.hasOwn(before, key)) changes.push(`added field ${key}`);
  }
  return changes;
}

export function planRevision(input: {
  recipesDir: string;
  recipes: { path: string; raw: string }[];
  files: RepoFile[];
  slugs?: string[];
  frontmatter?: FrontmatterPatch[];
  markdown?: MarkdownPatch[];
  category?: CategoryPatch[];
}): RevisionPlan {
  const { recipesDir, files } = input;
  const imgPrefix = `${recipesDir}/${IMAGE_DIR}/`;
  const shaByPath = new Map(files.map((f) => [f.path, f.sha]));
  const resolver = makeResolver(recipesDir, files);

  const entries = input.recipes.map((r) => ({ ...r, slug: parseRecipe(r.path, r.raw).recipe.slug }));
  const selectedSlugs = input.slugs ? new Set(input.slugs) : null;
  const isSelected = (slug: string) => selectedSlugs === null || selectedSlugs.has(slug);

  // One target per source image across the whole run, so every reference agrees.
  const targetOf = new Map<string, string>();
  const claimed = new Map<string, string>();
  const moves: RevisionPlan['moves'] = [];

  const occupiedByOther = (target: string, sha: string): boolean => {
    const claimedSha = claimed.get(target);
    if (claimedSha !== undefined) return claimedSha !== sha;
    const existing = shaByPath.get(target);
    return existing !== undefined && existing !== sha;
  };

  const assignTarget = (source: string, slug: string, imageCount: number): string => {
    const known = targetOf.get(source);
    if (known !== undefined) return known;
    if (source.startsWith(imgPrefix)) {
      targetOf.set(source, source);
      return source;
    }
    const sha = shaByPath.get(source)!;
    let target: string | null = null;
    if (imageCount === 1) {
      const candidate = `${imgPrefix}${slug}${posix.extname(source).toLowerCase()}`;
      if (!occupiedByOther(candidate, sha)) target = candidate;
    }
    if (target === null) {
      const name = sanitizeImageName(posix.basename(source));
      const candidate = `${imgPrefix}${name}`;
      target = occupiedByOther(candidate, sha) ? `${imgPrefix}${slug}-${name}` : candidate;
    }
    targetOf.set(source, target);
    claimed.set(target, sha);
    moves.push({ from: source, to: target, sha });
    return target;
  };

  const markdownRef = (target: string) => `../${IMAGE_DIR}/${encodeURI(target.slice(imgPrefix.length))}`;

  const revisions: RecipeRevision[] = [];
  const unselectedRefs = new Set<string>();
  const referenced = new Set<string>();

  for (const entry of entries) {
    if (!isSelected(entry.slug)) {
      for (const p of collectRefs(entry.raw, entry.path, resolver).found) {
        unselectedRefs.add(p);
        referenced.add(p);
      }
      continue;
    }

    const { slug, raw } = entry;
    // Image references resolve against where the file is now; schema, links and lint use where it ends up.
    const path = entry.path;
    const catPatch = input.category?.find((p) => p.slug === slug);
    const newPath = catPatch ? `${recipesDir}/${CATEGORY_DIR[catPatch.category]}/${slug}.md` : path;
    const changes: string[] = [];
    if (newPath !== path) changes.push(`moved recipe ${path} -> ${newPath}`);
    const mdPatch = input.markdown?.find((p) => p.slug === slug);
    const text = mdPatch ? mdPatch.markdown : raw;
    if (mdPatch && mdPatch.markdown !== raw) changes.push('applied markdown patch');

    const parsed = splitFrontmatter(text);
    const fmPatchEarly = input.frontmatter?.find((p) => p.slug === slug);
    // A file without frontmatter gets one when Claude supplies the fields.
    const fm = parsed.data === null && fmPatchEarly ? { ...parsed, data: {} as Record<string, unknown>, body: text } : parsed;
    const typ = categoryFromPath(newPath);
    const serialize = fm.data !== null && typ !== null;
    // Without a serializable frontmatter the whole text is kept and only image references change.
    const imageText = serialize ? fm.body : text;

    const refs = collectRefs(imageText, path, resolver);
    for (const source of refs.found) {
      const target = assignTarget(source, slug, refs.found.length);
      if (target !== source) {
        changes.push(`moved image ${source} -> ${target.slice(recipesDir.length + 1)}`);
      } else {
        referenced.add(source);
      }
    }

    const rewrittenRefs: string[] = [];
    let newImageText = imageText.replace(MD_IMAGE_RE, (full, alt: string, target: string) => {
      const ref = resolver.markdown(path, target);
      if (ref.kind !== 'found') return full;
      const dest = targetOf.get(ref.path)!;
      // A correct relative reference into the image folder stays as written.
      if (dest === ref.path && target.startsWith(`../${IMAGE_DIR}/`)) return full;
      const replacement = `![${alt}](${markdownRef(dest)})`;
      if (replacement !== full && dest === ref.path) rewrittenRefs.push(target);
      return replacement;
    });
    newImageText = newImageText.replace(WIKI_IMAGE_RE, (full, name: string) => {
      const ref = resolver.wiki(name);
      if (ref.kind !== 'found') return full;
      const dest = targetOf.get(ref.path)!;
      if (dest === ref.path) rewrittenRefs.push(name.trim());
      return `![](${markdownRef(dest)})`;
    });
    for (const r of rewrittenRefs) changes.push(`rewrote image reference ${r}`);

    let newRaw: string;
    if (serialize) {
      const before = fm.data!;
      const data: Record<string, unknown> = { ...before };
      const fmPatch = input.frontmatter?.find((p) => p.slug === slug);
      if (fmPatch) {
        for (const [key, value] of Object.entries(fmPatch.set ?? {})) data[key] = value;
        for (const key of fmPatch.unset ?? []) delete data[key];
      }
      delete data.typ;
      const allowed = new Set([...CATEGORY_FIELDS[typ!].required, ...CATEGORY_FIELDS[typ!].optional]);
      for (const key of Object.keys(data)) {
        if (!allowed.has(key)) delete data[key];
      }
      if (allowed.has('nakup') && Array.isArray(data.nakup) && data.nakup.length > 0) {
        data.nakup_hash = ingredientsHash(newImageText);
      } else if (allowed.has('nakup_hash')) {
        delete data.nakup_hash;
      }
      newRaw = serializeRecipe(data, newImageText, typ!);
      const after = splitFrontmatter(newRaw).data ?? {};
      const diff = frontmatterDiff(before, after);
      const sameOrder = Object.keys(before).join('\n') === Object.keys(after).join('\n');
      const block = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text)?.[0];
      if (diff.length > 0) changes.push(...diff);
      else if (!sameOrder) changes.push('normalized frontmatter');
      // Same values in the same order: keep the file's own YAML style (quotes etc.) so the PR shows no churn.
      else if (block !== undefined) newRaw = block + newImageText;
    } else {
      newRaw = newImageText;
    }

    const notFound: RecipeIssue[] = refs.missing.map((ref) => ({ slug, level: 'error', message: `image not found: ${ref}` }));
    revisions.push({
      slug,
      path: newPath,
      fromPath: path,
      changes,
      remainingIssues: [...lintRecipe(newPath, newRaw), ...notFound],
      changed: newRaw !== raw || newPath !== path,
      newRaw,
    });
  }

  const movedFrom = new Set(moves.map((m) => m.from));
  const deletes = [
    ...moves.map((m) => m.from).filter((from) => !unselectedRefs.has(from)),
    ...revisions.filter((r) => r.path !== r.fromPath).map((r) => r.fromPath),
  ];
  const orphanImages = files
    .map((f) => f.path)
    .filter((p) => p.startsWith(`${recipesDir}/`) && !p.startsWith(imgPrefix) && isImage(p))
    .filter((p) => !referenced.has(p) && !movedFrom.has(p));

  return {
    recipes: revisions,
    writes: revisions.filter((r) => r.changed).map((r) => ({ path: r.path, content: r.newRaw })),
    moves,
    deletes,
    orphanImages,
  };
}
