/**
 * Resolve which AGENTS.md files apply to a set of repository-relative paths.
 *
 * Shared by the create-tech-plan plan validator and the exec-implement input
 * validator; keep this the single source of that answer.
 *
 * Precedence rule used by both skills:
 * task instructions > closest AGENTS.md > ancestor AGENTS.md > root AGENTS.md
 *
 * No root AGENTS.md means the integration is off: the chain is empty.
 * Zero dependencies; Node.js 18+. No side effects on import.
 */
import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

export const AGENTS_MD = 'AGENTS.md';

/** Split a repository-relative path into segments, dropping empty and `.` segments. */
const segments = p => String(p).split('/').filter(s => s !== '' && s !== '.');

/** True when the repository-relative path's last segment is exactly `AGENTS.md`. */
export function isAgentsMdPath(p) {
  const segs = segments(p);
  return segs.length > 0 && segs[segs.length - 1] === AGENTS_MD;
}

/** Throw when a repository-relative path is absolute, has `..` segments, or uses backslashes. */
function assertSafeRelPath(relPath) {
  const p = String(relPath);
  if (p.includes('\\')) throw new Error(`Unsafe path (backslash): ${p}`);
  if (path.isAbsolute(p) || p.startsWith('/') || /^[A-Za-z]:/.test(p)) throw new Error(`Unsafe path (absolute): ${p}`);
  if (p.split('/').includes('..')) throw new Error(`Unsafe path (.. segment): ${p}`);
}

/**
 * Ancestor folders of a repository-relative file or folder path, root ('') first,
 * closest last. A trailing slash marks a folder, which is then its own closest folder.
 */
export function ancestorFolders(relPath) {
  assertSafeRelPath(relPath);
  const isFolder = String(relPath).endsWith('/');
  const segs = segments(relPath);
  const depth = isFolder ? segs.length : segs.length - 1;
  const out = [''];
  for (let i = 1; i <= depth; i++) out.push(segs.slice(0, i).join('/'));
  return out;
}

/** Throw when the nearest existing ancestor of relPath resolves outside the repository. */
function assertInsideRepo(realRoot, repoRoot, relPath) {
  let abs = path.join(repoRoot, ...segments(relPath));
  while (!existsSync(abs)) {
    const parent = path.dirname(abs);
    if (parent === abs) break;
    abs = parent;
  }
  const real = realpathSync(abs);
  const rel = path.relative(realRoot, real);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`Unsafe path (resolves outside repository): ${relPath}`);
  }
}

/** True when an existing path under repoRoot is a directory (default filesystem only). */
function isDirectory(repoRoot, relPath) {
  try { return statSync(path.join(repoRoot, ...segments(relPath))).isDirectory(); } catch { return false; }
}

/** Default existence check: does `<repoRoot>/<folder>/AGENTS.md` exist on disk? */
const defaultExists = repoRoot => folder => existsSync(path.join(repoRoot, folder, AGENTS_MD));

/** True when the repository root has an AGENTS.md. */
export function hasRootAgentsMd(repoRoot, { exists } = {}) {
  return (exists ?? defaultExists(repoRoot))('');
}

/**
 * Ordered, deduplicated repository-relative AGENTS.md paths that apply to relPaths:
 * root first, then by folder depth, then alphabetically. Empty when root AGENTS.md is absent.
 * `exists(folder)` is injectable for tests; with the default, symlink escapes are rejected
 * and existing directories given without a trailing slash count as folders.
 */
export function agentsMdChain(repoRoot, relPaths, { exists } = {}) {
  const useFs = !exists;
  const check = exists ?? defaultExists(repoRoot);
  const list = Array.isArray(relPaths) ? relPaths : [relPaths];
  const realRoot = useFs ? realpathSync(repoRoot) : null;
  const folders = new Set();
  for (const rel of list) {
    assertSafeRelPath(rel);
    if (useFs) assertInsideRepo(realRoot, repoRoot, rel);
    const asFolder = useFs && !String(rel).endsWith('/') && segments(rel).length > 0 && isDirectory(repoRoot, rel)
      ? `${rel}/` : rel;
    for (const f of ancestorFolders(asFolder)) folders.add(f);
  }
  if (!check('')) return [];
  const depth = f => (f === '' ? 0 : f.split('/').length);
  return [...folders]
    .filter(check)
    .sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : a > b ? 1 : 0))
    .map(f => (f === '' ? AGENTS_MD : `${f}/${AGENTS_MD}`));
}
