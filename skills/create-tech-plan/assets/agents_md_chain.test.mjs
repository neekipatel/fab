import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { agentsMdChain, hasRootAgentsMd } from './agents_md_chain.mjs';

/** Create a real temp repository holding the given repository-relative files; removed after the test. */
function makeRepo(t, files) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agents-md-chain-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const rel of files) {
    const abs = path.join(root, ...rel.split('/'));
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, `# ${rel}\n`);
  }
  return root;
}

test('QA-001-S01: Chain is root first and closest last', (t) => {
  const repo = makeRepo(t, ['AGENTS.md', 'src/AGENTS.md', 'src/api/AGENTS.md']);
  assert.deepEqual(agentsMdChain(repo, ['src/api/users/handler.ts']), [
    'AGENTS.md',
    'src/AGENTS.md',
    'src/api/AGENTS.md',
  ]);
});

test('QA-001-S02: Several paths are merged without duplicates', (t) => {
  const repo = makeRepo(t, ['AGENTS.md', 'src/AGENTS.md', 'src/api/AGENTS.md', 'lib/AGENTS.md']);
  // lib/ and src/ are same-depth siblings on disk; lib/ is listed last in the
  // input but must sort first (depth, then name).
  assert.deepEqual(agentsMdChain(repo, ['src/api/a.ts', 'src/api/b.ts', 'lib/c.ts']), [
    'AGENTS.md',
    'lib/AGENTS.md',
    'src/AGENTS.md',
    'src/api/AGENTS.md',
  ]);
});

test('QA-001-S03: Folders that do not exist yet', (t) => {
  const repo = makeRepo(t, ['AGENTS.md', 'src/AGENTS.md']);
  assert.deepEqual(agentsMdChain(repo, ['src/new/deep/file.ts']), ['AGENTS.md', 'src/AGENTS.md']);
});

test('QA-001-S04: No root AGENTS.md turns the chain off', (t) => {
  const repo = makeRepo(t, ['src/AGENTS.md']);
  assert.deepEqual(agentsMdChain(repo, ['src/a.ts']), []);
  assert.equal(hasRootAgentsMd(repo), false);
});

test('QA-001-S05: Unsafe paths are rejected', (t) => {
  const repo = makeRepo(t, ['AGENTS.md']);
  const outside = mkdtempSync(path.join(os.tmpdir(), 'agents-md-chain-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(path.join(outside, 'AGENTS.md'), '# outside\n');
  symlinkSync(outside, path.join(repo, 'link'), 'dir');

  for (const bad of ['/etc/passwd', '../x.ts', 'link/x.ts']) {
    assert.throws(
      () => agentsMdChain(repo, [bad]),
      (err) => err instanceof Error && err.message.includes(bad),
      `expected agentsMdChain to throw naming ${bad}`,
    );
  }
});
