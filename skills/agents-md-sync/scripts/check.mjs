#!/usr/bin/env node
// agents-md-sync checker: validates AGENTS.md / CLAUDE.md files after generation.
//
// Usage:
//   node check.mjs [--root <dir>] [--plan plan.json] [--max-depth 4] [--min-files 3]
//                  [--min-lines 150] [--ignore "glob1,glob2"] [--keep "a,b"] [--format json|text]
// Exit code 0 = no errors (warnings allowed), 1 = errors found.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, scan, git, dirOf, isPruned, segCount, CONFIG_EXT, CONFIG_NAMES, SOURCE_EXT, MARKER_RE } from './lib.mjs';

const PATH_EXT = new Set([...SOURCE_EXT, ...CONFIG_EXT, '.md', '.lock', '.env', '.txt', '.sql', '.html', '.css', '.scss']);
const isComment = l => /^\s*<!--.*-->\s*$/.test(l);
const normWs = t => t.replace(/\s+/g, ' ').trim();

const MAX_LINES = 300;
const WARN_LINES = 150;
const REQUIRED_HEADINGS = ['## Architecture & Conventions', '## Boundaries & Gotchas'];

const opts = parseArgs(process.argv.slice(2), { format: 'text' });
let plan = null;
if (opts.plan) {
  plan = JSON.parse(fs.readFileSync(String(opts.plan), 'utf8'));
  // Reuse the planner's settings unless overridden.
  for (const k of ['maxDepth', 'minFiles', 'minLines']) if (opts[k] === undefined) opts[k] = plan.settings[k];
  if (!opts.root) opts.root = plan.root;
  if (opts.keep === undefined && plan.settings?.keep) opts.keep = plan.settings.keep;
}
const s = scan(opts);
const { root, isGit } = s;

const results = new Map(); // file -> {errors:[], warnings:[]}
const global = { errors: [], warnings: [] };
const r = f => { if (!results.has(f)) results.set(f, { errors: [], warnings: [] }); return results.get(f); };

// 1. Root files.
const claudePath = path.join(root, 'CLAUDE.md');
if (!fs.existsSync(claudePath)) global.errors.push('Root CLAUDE.md is missing.');
else if (!/@(\.\/)?AGENTS\.md|AGENTS\.md/.test(fs.readFileSync(claudePath, 'utf8'))) r('CLAUDE.md').errors.push('Does not import or reference AGENTS.md (expected "@AGENTS.md").');
if (!fs.existsSync(path.join(root, 'AGENTS.md'))) global.errors.push('Root AGENTS.md is missing.');
else {
  const rootText = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  const assetPath = fileURLToPath(new URL('../assets/root-context-block.md', import.meta.url));
  if (fs.existsSync(assetPath)) {
    if (!normWs(rootText).includes(normWs(fs.readFileSync(assetPath, 'utf8'))))
      r('AGENTS.md').warnings.push('Root AGENTS.md is missing the standard "Folder-level context" block.');
  } else {
    r('AGENTS.md').warnings.push('assets/root-context-block.md is missing; used loose check for the folder-level context block.');
    if (!/AGENTS\.md/.test(rootText.replace(/^#.*$/m, ''))) r('AGENTS.md').warnings.push('No folder-level AGENTS.md convention block found.');
  }
}

// 2. Coverage: every eligible folder has an AGENTS.md.
for (const f of s.eligible) {
  if (!fs.existsSync(path.join(root, f.path, 'AGENTS.md')))
    global.errors.push(`Missing AGENTS.md for eligible folder: ${f.path}`);
}

// 3. Placement: no AGENTS.md inside pruned areas or below maxDepth.
const eligibleSet = new Set(s.eligible.map(f => f.path));
const changedNow = new Set(isGit
  ? (git(root, ['status', '--porcelain', '--untracked-files=all']) || '').split('\n').filter(Boolean).map(l => l.slice(3)).map(p => (p.includes(' -> ') ? p.split(' -> ')[1] : p))
  : []);
// s.allFiles comes from `git ls-files -co --exclude-standard` (or a pruned walk without git),
// so gitignored dependency trees like node_modules are never traversed.
const orphans = new Map(); // path -> reason (from plan.removals)
for (const x of plan?.removals || []) if (fs.existsSync(path.join(root, x.path))) orphans.set(x.path, x.reason || 'no longer eligible');
const keepRes = s.keepRes ?? [];
const agentsFiles = s.allFiles.filter(f => /(^|\/)AGENTS\.md$/.test(f) && fs.existsSync(path.join(root, f))).sort();
for (const f of agentsFiles) {
  const d = dirOf(f);
  if (d === '') continue;
  const inPruned = isPruned(f, s.submodules, s.ignoreRes, keepRes);
  if (inPruned) {
    // AGENTS.md shipped inside a dependency is not ours; only flag ones we created.
    if (changedNow.has(f)) r(f).errors.push('Created inside an ignored/dependency/build folder.');
    continue;
  }
  if (orphans.has(f)) continue;
  if (!eligibleSet.has(d)) {
    const pkg = s.packageRoots.find(p => d === p || d.startsWith(p + '/')) || '';
    const depth = segCount(d) - segCount(pkg);
    const msg = depth > s.maxDepth ? `Below maxDepth ${s.maxDepth} (depth ${depth}).` : 'Folder is not eligible (folded into an ancestor or has no source).';
    (changedNow.has(f) ? r(f).errors : r(f).warnings).push(msg);
  }
}

// 4. Per-file content checks.
const PATH_TOKEN = /`([^`\s]+)`/g;
const looksLikePath = t => {
  if (!t || /[()=<>{}*?$|,;:'"]/.test(t) || /^\.?\d/.test(t) || /^v\d/.test(t) || /^https?:/.test(t)) return false;
  if (/^(process|import\.meta|Deno|Bun|os)\.env$/.test(t)) return false;
  const base = t.slice(t.lastIndexOf('/') + 1);
  return t.includes('/') || PATH_EXT.has(path.extname(t).toLowerCase()) || CONFIG_NAMES.has(base);
};
function sentenceCount(text) {
  const t = text.replace(/`[^`]*`/g, 'X').replace(/\b(e\.g|i\.e|etc|vs|approx|incl)\./gi, '$1').replace(/\s+/g, ' ').trim();
  if (!t) return 0;
  return t.split(/[.!?](?:\s|$)/).filter(x => x.trim().length > 0).length;
}

for (const f of agentsFiles) {
  if (isPruned(f, s.submodules, s.ignoreRes, keepRes)) continue;
  const abs = path.join(root, f);
  const text = fs.readFileSync(abs, 'utf8');
  const lines = text.replace(/\n$/, '').split('\n').filter(l => !isComment(l));
  const res = r(f);
  if (lines.length > MAX_LINES) res.errors.push(`${lines.length} lines (max ${MAX_LINES}).`);
  else if (lines.length > WARN_LINES) res.warnings.push(`${lines.length} lines (target <= ${WARN_LINES}).`);

  // Path references resolve (relative to the file's folder, then repo root).
  const d = dirOf(f);
  const pkg = s.packageRoots.filter(p => d === p || d.startsWith(p + '/')).sort((a, b) => b.length - a.length)[0];
  const bases = [...new Set([d, pkg, ''].filter(x => x !== undefined))];
  let inFence = false;
  const bad = new Set();
  for (const line of lines) {
    if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    for (const m of line.matchAll(PATH_TOKEN)) {
      const tok = m[1].replace(/\/$/, '').replace(/#L?\d+(-L?\d+)?$/, '');
      if (!looksLikePath(tok)) continue;
      const ok = bases.some(b => fs.existsSync(path.join(root, b, tok)));
      if (!ok) bad.add(m[1]);
    }
  }
  if (bad.size) res.errors.push(`Path references that do not exist: ${[...bad].join(', ')}`);

  // Secrets smell test.
  if (/(api[_-]?key|secret|password|token)\s*[:=]\s*['"][^'"]{8,}/i.test(text) || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text))
    res.errors.push('Looks like it contains a secret.');

  if (d === '') continue; // root AGENTS.md has its own structure

  if (changedNow.has(f) && !MARKER_RE.test(text)) res.warnings.push('Missing provenance marker (<!-- agents-md-sync: sha=... date=... -->).');

  // Template: "# title", purpose (<= 2 sentences), then exactly the two required H2s in order.
  const nonEmpty = lines.map((l, i) => ({ l, i })).filter(x => x.l.trim());
  if (!nonEmpty.length || !/^# \S/.test(nonEmpty[0].l)) res.errors.push('First line must be a "# <folder path>" title.');
  const h2 = lines.map((l, i) => ({ l: l.trim(), i })).filter(x => /^##\s/.test(x.l));
  const h2Names = h2.map(x => x.l);
  if (JSON.stringify(h2Names) !== JSON.stringify(REQUIRED_HEADINGS))
    res.errors.push(`Sections must be exactly ${REQUIRED_HEADINGS.map(h => `"${h}"`).join(' then ')}; found ${h2Names.length ? h2Names.map(h => `"${h}"`).join(', ') : 'none'}.`);
  const firstH2 = h2.length ? h2[0].i : lines.length;
  const titleIdx = nonEmpty.length ? nonEmpty[0].i : 0;
  const purposeLines = lines.slice(titleIdx + 1, firstH2).filter(l => l.trim());
  if (purposeLines.some(l => /^#{3,}\s/.test(l))) res.errors.push('Purpose must be plain text, not headings.');
  const n = sentenceCount(purposeLines.join(' '));
  if (n === 0) res.errors.push('Missing the 1-2 sentence purpose statement after the title.');
  else if (n > 2) res.errors.push(`Purpose is ${n} sentences (max 2).`);
  if (/^###/m.test(text)) res.warnings.push('Uses ### subheadings; prefer bullets under the two sections.');
}

// 4b. Orphans flagged by the plan still exist.
for (const [f, reason] of orphans) r(f).errors.push(`Orphan AGENTS.md should be removed (${reason}).`);

// 5. Only AGENTS.md / CLAUDE.md changed (relative to the tree state at plan time).
if (isGit) {
  const before = new Set(plan?.dirtyAtPlan || []);
  const unexpected = [...changedNow].map(p => (p.includes(' -> ') ? p.split(' -> ')[1] : p))
    .filter(p => !/(^|\/)(AGENTS|CLAUDE)\.md$/.test(p) && !before.has(p));
  if (unexpected.length) global.errors.push(`Files other than AGENTS.md/CLAUDE.md changed: ${unexpected.join(', ')}`);
}

// Output.
const files = [...results.entries()].filter(([, v]) => v.errors.length || v.warnings.length)
  .map(([file, v]) => ({ file, ...v })).sort((a, b) => a.file.localeCompare(b.file));
const errorCount = global.errors.length + files.reduce((n, f) => n + f.errors.length, 0);
const warningCount = global.warnings.length + files.reduce((n, f) => n + f.warnings.length, 0);
const misplaced = files.filter(f => f.errors.some(e => /^(Created inside|Below maxDepth|Folder is not eligible)/.test(e))).map(f => f.file);
const remove = [...new Set([...misplaced, ...orphans.keys()])].sort();
const redispatch = [...new Set([
  ...files.filter(f => f.errors.length && f.file.endsWith('AGENTS.md') && dirOf(f.file) !== '' && eligibleSet.has(dirOf(f.file)) && !remove.includes(f.file)).map(f => dirOf(f.file)),
  ...global.errors.filter(e => e.startsWith('Missing AGENTS.md for')).map(e => e.split(': ')[1]),
])].sort();
const report = { root, ok: errorCount === 0, errorCount, warningCount, checkedFiles: agentsFiles.length, global, files, redispatch, remove };

if (opts.format === 'json') process.stdout.write(JSON.stringify(report, null, 2) + '\n');
else {
  const L = [`Checked ${agentsFiles.length} AGENTS.md file(s) in ${root}`, `${report.ok ? 'PASS' : 'FAIL'}: ${errorCount} error(s), ${warningCount} warning(s)`];
  for (const e of global.errors) L.push(`  ERROR ${e}`);
  for (const w of global.warnings) L.push(`  WARN  ${w}`);
  for (const f of files) {
    L.push(`  ${f.file}`);
    for (const e of f.errors) L.push(`    ERROR ${e}`);
    for (const w of f.warnings) L.push(`    WARN  ${w}`);
  }
  if (redispatch.length) L.push(`Re-dispatch: ${redispatch.join(', ')}`);
  const mis = misplaced.filter(f => !orphans.has(f));
  if (mis.length) L.push(`Remove (misplaced): ${mis.join(', ')}`);
  if (orphans.size) L.push(`Remove (orphan): ${[...orphans.keys()].sort().join(', ')}`);
  process.stdout.write(L.join('\n') + '\n');
}
process.exit(report.ok ? 0 : 1);
