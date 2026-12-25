#!/usr/bin/env node
// agents-md-sync planner: decides which folders need an AGENTS.md created or updated,
// and groups them into top-down (shallowest-first) waves of subagent batches.
//
// Usage:
//   node plan.mjs [--root <dir>] [--mode init|sync|update] [--paths a,b]
//                 [--max-depth 4] [--min-files 3] [--min-lines 150]
//                 [--batch-size 6] [--ignore "glob1,glob2"] [--keep "dir1,dir2"] [--include-minor]
//                 [--format json|text] [--out plan.json] [--check]
// --check: print the text summary, exit 1 if anything needs create/update/remove, else 0.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, scan, detectChanges, detectRootChanges, git, dirOf, ancestors } from './lib.mjs';

const opts = parseArgs(process.argv.slice(2), {
  mode: 'sync', maxDepth: 4, minFiles: 3, minLines: 150, batchSize: 6,
});
const mode = String(opts.mode);
if (!['init', 'sync', 'update'].includes(mode)) { console.error(`Unknown --mode ${mode}`); process.exit(2); }
const checkMode = !!opts.check;
const format = opts.format && opts.format !== true ? String(opts.format) : (checkMode ? 'text' : 'json');

const s = scan(opts);
const { root, isGit } = s;
const onlyPaths = opts.paths ? String(opts.paths).split(',').map(p => p.trim().replace(/^\.\/|\/$/g, '')).filter(Boolean) : null;
const inScope = p => !onlyPaths || onlyPaths.some(q => p === q || p.startsWith(q + '/'));
const agentsOf = d => (d ? `${d}/AGENTS.md` : 'AGENTS.md');
const addChange = (entry, ch) => {
  entry.changes = entry.changes || [];
  if (!entry.changes.some(c => c.file === ch.file && c.status === ch.status)) entry.changes.push(ch);
};

// Entries for all eligible folders (out-of-scope ones are dropped after cross-folder computations).
const all = new Map();
for (const f of s.eligible) {
  const entry = { path: f.path, kind: f.kind, depth: f.depth, absDepth: f.absDepth, packageRoot: f.packageRoot,
    sourceFiles: f.sourceFiles, configFiles: f.configFiles, lines: f.lines, covers: f.covers };
  if (!f.hasAgentsMd) {
    entry.action = 'create';
  } else if (!inScope(f.path) || mode === 'init' || !isGit) {
    entry.action = 'ok';
  } else {
    const { base, changes } = detectChanges(root, f.path, f.ownedFiles);
    const significant = changes.filter(c => c.kind !== 'body-only');
    entry.lastAgentsCommit = base;
    entry.changes = changes;
    if (mode === 'update' || significant.length || (opts.includeMinor && changes.length)) entry.action = 'update';
    else entry.action = changes.length ? 'ok-minor-changes' : 'ok';
  }
  all.set(f.path, entry);
}
const hasAgents = new Map(s.eligible.map(f => [f.path, f.hasAgentsMd]));
const nearestEntry = (p, pred) => ancestors(p).find(a => a !== '' && all.has(a) && pred(a));

// A3: child create / orphan removal / fold-target change => nearest ancestor with an AGENTS.md updates.
const propagate = (target, childPath, status, note) => {
  if (!target || !inScope(target) || !hasAgents.get(target)) return;
  const e = all.get(target);
  addChange(e, { file: agentsOf(childPath), status, kind: 'structural', committed: false, note });
  if (e.action !== 'update') e.action = 'update';
};
for (const e of [...all.values()]) {
  if (e.action === 'create' && inScope(e.path)) propagate(nearestEntry(e.path, a => hasAgents.get(a)), e.path, 'A', 'child AGENTS.md added');
}
const removals = s.removals.filter(r => inScope(dirOf(r.path)));
for (const r of s.removals) { // propagate from all removals whose parent is in scope
  const d = dirOf(r.path);
  propagate(nearestEntry(d, a => hasAgents.get(a)), d, 'D', 'child AGENTS.md removed');
  const into = (s.folded.find(f => f.path === d) || {}).into;
  if (into && into !== '(root AGENTS.md)' && into !== nearestEntry(d, a => hasAgents.get(a))) propagate(into, d, 'D', 'child AGENTS.md removed (folded into this folder)');
}

// A2: ancestor chain = root + ancestors whose AGENTS.md exists now or is created this run.
const orphanSet = new Set(s.removals.map(r => r.path));
const willExist = d => (hasAgents.get(d) && !orphanSet.has(agentsOf(d))) || (all.get(d)?.action === 'create' && inScope(d));
const existsNow = new Set(s.existingAgents);
for (const e of all.values()) {
  const chain = ['AGENTS.md'];
  for (const a of ancestors(e.path).reverse()) {
    if (a === '') continue;
    if ((all.has(a) ? willExist(a) : existsNow.has(a) && !orphanSet.has(agentsOf(a)))) chain.push(agentsOf(a));
  }
  e.ancestorAgentsMd = chain;
  const kids = s.eligible.find(f => f.path === e.path).children;
  e.childAgentsMd = kids.filter(k => hasAgents.get(k) || (all.get(k).action === 'create' && inScope(k))).map(agentsOf);
}

let folders = [...all.values()].filter(e => inScope(e.path));
folders.sort((a, b) => a.absDepth - b.absDepth || a.path.localeCompare(b.path));
// --paths: a container is in scope only if its own path is, so containers whose children are all filtered out are dropped.

// Waves: shallowest absolute depth first; batches grouped by parent folder.
const work = folders.filter(f => f.action === 'create' || f.action === 'update');
const batchSize = Math.max(1, Number(opts.batchSize));
const waves = [];
for (const depth of [...new Set(work.map(f => f.absDepth))].sort((a, b) => a - b)) {
  const atDepth = work.filter(f => f.absDepth === depth);
  const byParent = new Map();
  for (const f of atDepth) { const p = dirOf(f.path); if (!byParent.has(p)) byParent.set(p, []); byParent.get(p).push(f.path); }
  const batches = [];
  let cur = [];
  for (const group of byParent.values()) {
    for (const p of group) { cur.push(p); if (cur.length === batchSize) { batches.push(cur); cur = []; } }
  }
  if (cur.length) batches.push(cur);
  waves.push({ absDepth: depth, batches });
}

// A4: root AGENTS.md has its own change detection.
const rootExists = fs.existsSync(path.join(root, 'AGENTS.md'));
const rootAgentsMd = { exists: rootExists, action: 'ok', lastCommit: null, changes: [] };
if (!rootExists) rootAgentsMd.action = 'create';
else if (isGit && !onlyPaths && mode !== 'init') {
  const { base, changes } = detectRootChanges(root, s);
  rootAgentsMd.lastCommit = base; rootAgentsMd.changes = changes;
  const significant = changes.filter(c => c.kind !== 'body-only');
  if (mode === 'update' || significant.length || (opts.includeMinor && changes.length)) rootAgentsMd.action = 'update';
  else if (changes.length) rootAgentsMd.action = 'ok-minor-changes';
} else if (isGit) {
  rootAgentsMd.lastCommit = (git(root, ['log', '-1', '--format=%H', '--', 'AGENTS.md']) || '').trim() || null;
}

const headSha = isGit ? ((git(root, ['rev-parse', 'HEAD']) || '').trim() || null) : null;
const dirtyAtPlan = isGit
  ? (git(root, ['status', '--porcelain', '--untracked-files=all']) || '').split('\n').filter(Boolean)
      .map(l => { const p = l.slice(3); return p.includes(' -> ') ? p.split(' -> ')[1] : p; })
  : [];
const dirtyAgentsFiles = dirtyAtPlan.filter(p => /(^|\/)(AGENTS|CLAUDE)\.md$/.test(p));
const foldedOut = onlyPaths ? s.folded.filter(f => inScope(f.path)) : s.folded;
const dataOnlyOut = onlyPaths ? s.dataOnlyFolded.filter(inScope) : s.dataOnlyFolded;

const plan = {
  root, isGit, mode, generatedAt: new Date().toISOString(), headSha,
  settings: { maxDepth: s.maxDepth, minFiles: s.minFiles, minLines: s.minLines, batchSize, keep: opts.keep && opts.keep !== true ? String(opts.keep) : '' },
  rootFiles: {
    claudeMd: fs.existsSync(path.join(root, 'CLAUDE.md')),
    agentsMd: rootExists,
  },
  rootAgentsMd,
  packageRoots: s.packageRoots,
  submodulesSkipped: s.submodules,
  generatedFilesSkipped: s.generatedSkipped,
  summary: {
    eligible: folders.length,
    containers: folders.filter(f => f.kind === 'container').length,
    create: folders.filter(f => f.action === 'create').length,
    update: folders.filter(f => f.action === 'update').length,
    ok: folders.filter(f => f.action.startsWith('ok')).length,
    remove: removals.length,
    folded: foldedOut.length,
    dataOnlyFolded: dataOnlyOut.length,
    waves: waves.length,
    subagentBatches: waves.reduce((n, w) => n + w.batches.length, 0),
  },
  waves,
  folders,
  folded: foldedOut,
  dataOnlyFolded: dataOnlyOut,
  removals,
  dirtyAtPlan,
  dirtyAgentsFiles,
};

const sm = plan.summary;
const needed = sm.create + sm.update + sm.remove + (['create', 'update'].includes(rootAgentsMd.action) ? 1 : 0) + (plan.rootFiles.claudeMd ? 0 : 1);

let output;
if (format === 'text') {
  const L = [];
  L.push(`Repo: ${root}${isGit ? '' : ' (not a git repo: change detection off)'}`);
  L.push(`Head: ${headSha || '(none)'}`);
  L.push(`Mode: ${mode}  maxDepth=${s.maxDepth}  small-folder: <${s.minFiles} files & <${s.minLines} lines`);
  L.push(`Root CLAUDE.md: ${plan.rootFiles.claudeMd ? 'exists' : 'MISSING'}`);
  L.push(`Root AGENTS.md: ${rootExists ? 'exists' : 'MISSING'} (${rootAgentsMd.action})${rootAgentsMd.changes.length ? ' — ' + rootAgentsMd.changes.map(c => `${c.status} ${c.file} (${c.kind})`).join(', ') : ''}`);
  if (s.packageRoots.length) L.push(`Package roots: ${s.packageRoots.join(', ')}`);
  L.push(`Eligible folders: ${sm.eligible} (containers: ${sm.containers})  create: ${sm.create}  update: ${sm.update}  ok: ${sm.ok}  remove: ${sm.remove}  folded: ${sm.folded}`);
  L.push('');
  for (const w of waves) {
    L.push(`Wave depth ${w.absDepth}:`);
    w.batches.forEach((b, i) => {
      L.push(`  batch ${i + 1}:`);
      for (const p of b) {
        const f = folders.find(x => x.path === p);
        let why = '';
        if (f.action === 'update') why = ' — ' + (f.changes?.length ? f.changes.map(c => `${c.status} ${c.file.startsWith(p + '/') ? c.file.slice(p.length + 1) : c.file} (${c.kind})`).join(', ') : '(requested)');
        L.push(`    ${f.action.padEnd(6)} ${p}${f.kind === 'container' ? '  [container]' : ''}${why}`);
      }
    });
  }
  if (plan.removals.length) {
    L.push('', 'Remove (orphan):');
    for (const r of plan.removals) L.push(`  ${r.path} — ${r.reason}`);
  }
  if (plan.folded.length) {
    L.push('', 'Folded into an ancestor:');
    for (const f of plan.folded) L.push(`  ${f.path} -> ${f.into} (${f.reason})`);
  }
  const minor = folders.filter(f => f.action === 'ok-minor-changes');
  if (minor.length) {
    L.push('', 'Body-only changes (not updated; use --include-minor to force):');
    for (const f of minor) L.push(`  ${f.path}: ${f.changes.map(c => path.basename(c.file)).join(', ')}`);
  }
  if (dirtyAgentsFiles.length) {
    L.push('', 'Uncommitted AGENTS.md/CLAUDE.md:');
    for (const p of dirtyAgentsFiles) L.push(`  ${p}`);
  }
  if (checkMode) L.push('', needed ? `CHECK: ${needed} change(s) needed` : 'CHECK: in sync');
  output = L.join('\n') + '\n';
} else {
  output = JSON.stringify(plan, null, 2) + '\n';
  if (checkMode) process.stderr.write(needed ? `CHECK: ${needed} change(s) needed\n` : 'CHECK: in sync\n');
}

if (opts.out) fs.writeFileSync(String(opts.out), JSON.stringify(plan, null, 2) + '\n');
process.stdout.write(output);
if (checkMode) process.exitCode = needed ? 1 : 0;
