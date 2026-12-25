import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { DAY_MS, cleanRetros, defaultDir, displayPath, newRetro } from './retro_store.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), 'retro_store.mjs');
const NOW = 1766620800000; // 2025-12-25T00:00:00Z

function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fab-retro-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const touch = (dir, name) => writeFileSync(path.join(dir, name), 'x');

test('the default folder is ~/.agents/fab/retro, overridable with FAB_RETRO_DIR', () => {
  assert.equal(defaultDir({}, '/home/dev'), path.join('/home/dev', '.agents', 'fab', 'retro'));
  assert.equal(defaultDir({ FAB_RETRO_DIR: '/tmp/r' }, '/home/dev'), '/tmp/r');
  assert.equal(displayPath(path.join('/home/dev', '.agents', 'fab', 'retro', 'retro-1.md'), '/home/dev'), '~/.agents/fab/retro/retro-1.md');
  assert.equal(displayPath('/elsewhere/retro-1.md', '/home/dev'), '/elsewhere/retro-1.md');
});

test('new names the files by the Unix time in milliseconds and creates the folder', (t) => {
  const dir = path.join(tempDir(t), 'retro');
  const result = newRetro({ dir, now: NOW });
  assert.ok(existsSync(dir));
  assert.equal(result.timestamp, NOW);
  assert.equal(result.files.report, path.join(dir, `retro-${NOW}.md`));
  assert.equal(result.files.fab_prompt, path.join(dir, `retro-${NOW}-fab-prompt.md`));
  assert.equal(result.files.repo_issue, path.join(dir, `retro-${NOW}-repo-issue.md`));
  assert.deepEqual(readdirSync(dir), [], 'new creates no retro file');
});

test('new never reuses a timestamp that already has a file', (t) => {
  const dir = tempDir(t);
  touch(dir, `retro-${NOW}-fab-prompt.md`);
  assert.equal(newRetro({ dir, now: NOW }).timestamp, NOW + 1);
});

test('retros older than a week are removed; newer ones and other files are kept', (t) => {
  const dir = tempDir(t);
  const old = NOW - 7 * DAY_MS - 1;
  const edge = NOW - 7 * DAY_MS;
  const recent = NOW - DAY_MS;
  for (const name of [`retro-${old}.md`, `retro-${old}-fab-prompt.md`, `retro-${old}-repo-issue.md`, `retro-${edge}.md`, `retro-${recent}.md`, 'notes.md', `retro-${old}.txt`]) touch(dir, name);
  mkdirSync(path.join(dir, `retro-${old}.md.d`));

  const result = cleanRetros({ dir, now: NOW });
  assert.deepEqual(result.removed, [`retro-${old}-fab-prompt.md`, `retro-${old}-repo-issue.md`, `retro-${old}.md`].sort());
  assert.deepEqual(result.kept, [`retro-${edge}.md`, `retro-${recent}.md`].sort());
  assert.deepEqual(readdirSync(dir).sort(), [`retro-${edge}.md`, `retro-${old}.md.d`, `retro-${old}.txt`, `retro-${recent}.md`, 'notes.md'].sort());
});

test('new cleans old retros first, and clean on a missing folder is a no-op', (t) => {
  const dir = tempDir(t);
  touch(dir, `retro-${NOW - 8 * DAY_MS}.md`);
  assert.deepEqual(newRetro({ dir, now: NOW }).removed, [`retro-${NOW - 8 * DAY_MS}.md`]);
  assert.deepEqual(cleanRetros({ dir: path.join(dir, 'missing'), now: NOW }), { dir: path.join(dir, 'missing'), removed: [], kept: [] });
});

test('CLI prints JSON and rejects bad usage', (t) => {
  const dir = tempDir(t);
  touch(dir, `retro-${NOW - 30 * DAY_MS}.md`);
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

  const created = run('new', '--dir', dir, '--now', String(NOW));
  assert.equal(created.status, 0, created.stderr);
  const out = JSON.parse(created.stdout);
  assert.equal(out.timestamp, NOW);
  assert.deepEqual(out.removed, [`retro-${NOW - 30 * DAY_MS}.md`]);

  touch(dir, `retro-${NOW - 2 * DAY_MS}.md`);
  const cleaned = run('clean', '--dir', dir, '--now', String(NOW), '--max-age-days', '1');
  assert.equal(cleaned.status, 0, cleaned.stderr);
  assert.deepEqual(JSON.parse(cleaned.stdout).removed, [`retro-${NOW - 2 * DAY_MS}.md`]);

  assert.equal(run().status, 2);
  assert.equal(run('new', '--now', 'soon').status, 2);
  assert.equal(run('clean', '--bogus').status, 2);
});
