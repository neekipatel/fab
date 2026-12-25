import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { scan } from './lib.mjs';

const SCRIPTS = path.dirname(fileURLToPath(import.meta.url));
const PLAN = path.join(SCRIPTS, 'plan.mjs');
const CHECK = path.join(SCRIPTS, 'check.mjs');

const ts = (n) => Array.from({ length: n }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n';

// A Drizzle-style project: src/db holds source, src/db/migrations holds SQL, and
// src/db/migrations/meta holds only drizzle-kit's generated JSON snapshots.
function drizzleRepo({ metaAgentsMd = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-md-sync-'));
  const files = {
    'package.json': '{ "name": "api" }\n',
    'src/index.ts': ts(5),
    'src/server.ts': ts(5),
    'src/app.ts': ts(5),
    'src/db/client.ts': ts(5),
    'src/db/schema.ts': ts(5),
    'src/db/migrate.ts': ts(5),
    'src/db/migrations/0000_init.sql': 'CREATE TABLE a (id int);\n',
    'src/db/migrations/0001_more.sql': 'CREATE TABLE b (id int);\n',
    'src/db/migrations/0002_view.sql': 'CREATE VIEW c AS SELECT 1;\n',
    'src/db/migrations/meta/_journal.json': '{ "version": "7", "entries": [] }\n',
    'src/db/migrations/meta/0000_snapshot.json': '{ "id": "0", "tables": {} }\n',
  };
  if (metaAgentsMd) files['src/db/migrations/meta/AGENTS.md'] = '# meta\n';
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.join(root, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  }
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  git('init', '-q');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  return root;
}

const META = 'src/db/migrations/meta';

test('scan folds a JSON-only generated folder into its nearest source ancestor', (t) => {
  const root = drizzleRepo();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const s = scan({ root, minFiles: 1, minLines: 1 });
  const paths = s.eligible.map((e) => e.path);
  assert.ok(!paths.includes(META), `meta/ must not be eligible: ${paths.join(', ')}`);
  assert.deepEqual(s.dataOnlyFolded, [META]);
  const fold = s.folded.find((f) => f.path === META);
  assert.equal(fold.into, 'src/db/migrations');
  assert.equal(fold.reason, 'data or config files only');
  const owner = s.eligible.find((e) => e.path === 'src/db/migrations');
  assert.ok(owner.covers.includes(META));
  assert.ok(owner.ownedFiles.includes(`${META}/_journal.json`));
});

test('plan proposes no AGENTS.md in a data-only folder', (t) => {
  const root = drizzleRepo();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const mode of ['init', 'sync']) {
    const r = spawnSync('node', [PLAN, '--root', root, '--mode', mode, '--min-files', '1', '--min-lines', '1'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const plan = JSON.parse(r.stdout);
    assert.ok(!plan.folders.some((f) => f.path === META), `${mode}: meta/ planned`);
    assert.deepEqual(plan.dataOnlyFolded, [META]);
    assert.equal(plan.summary.dataOnlyFolded, 1);
  }
});

test('plan removes an existing AGENTS.md from a data-only folder and check rejects it', (t) => {
  const root = drizzleRepo({ metaAgentsMd: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const r = spawnSync('node', [PLAN, '--root', root, '--mode', 'sync', '--min-files', '1', '--min-lines', '1'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const plan = JSON.parse(r.stdout);
  assert.ok(!plan.folders.some((f) => f.path === META));
  const removal = plan.removals.find((x) => x.path === `${META}/AGENTS.md`);
  assert.ok(removal, 'meta/AGENTS.md must be a removal');
  assert.match(removal.reason, /folded into src\/db\/migrations/);

  const c = spawnSync('node', [CHECK, '--root', root, '--min-files', '1', '--min-lines', '1', '--format', 'json'], { encoding: 'utf8' });
  assert.equal(c.status, 1);
  assert.match(c.stdout, /src\/db\/migrations\/meta\/AGENTS\.md/);
});

test('a data-only package root stays eligible', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-md-sync-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'packages/config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'packages/config/package.json'), '{ "name": "config" }\n');
  fs.writeFileSync(path.join(root, 'packages/config/tsconfig.base.json'), '{}\n');
  const s = scan({ root, minFiles: 1, minLines: 1 });
  assert.ok(s.eligible.some((e) => e.path === 'packages/config' && e.kind === 'package'));
  assert.deepEqual(s.dataOnlyFolded, []);
});

test('a data-only folder with no source ancestor folds into the root AGENTS.md', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-md-sync-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'k8s'), { recursive: true });
  for (const n of ['a', 'b', 'c', 'd']) fs.writeFileSync(path.join(root, `k8s/${n}.yaml`), 'kind: x\n');
  const s = scan({ root });
  assert.ok(!s.eligible.some((e) => e.path === 'k8s'));
  assert.equal(s.folded.find((f) => f.path === 'k8s').into, '(root AGENTS.md)');
  assert.ok(s.rootFolded.includes('k8s/a.yaml'));
});
