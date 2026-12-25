// Every skill CLI must run when started through a symlink.
// Agents install skills as symlinks (for example ~/.claude/skills/<skill> -> ~/.agents/skills/<skill>).
// Node gives a module its real path in import.meta.url, but process.argv[1] keeps the symlinked path,
// so an entry-point check that does not resolve both sides skips main() and prints nothing (issue #5).
// Run with: node --test tests/symlink_cli.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILLS_DIR = path.join(ROOT, 'skills');

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

// A CLI is any shipped script that reads its arguments; tests and test helpers are not shipped CLIs.
const cliScripts = walk(SKILLS_DIR)
  .filter((file) => file.endsWith('.mjs') && !file.endsWith('.test.mjs'))
  .filter((file) => !file.split(path.sep).some((part) => part === 'test' || part === 'testdata'))
  .filter((file) => readFileSync(file, 'utf8').includes('process.argv'))
  .map((file) => path.relative(SKILLS_DIR, file))
  .sort();

test('finds the skill CLIs', () => {
  assert.ok(cliScripts.length >= 8, `expected at least 8 CLI scripts, found ${cliScripts.join(', ')}`);
});

for (const script of cliScripts) {
  test(`${script} produces output when run through a symlinked skills folder`, (t) => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'fab-symlink-cli-'));
    t.after(() => rmSync(tempDir, { recursive: true, force: true }));
    const linkedSkills = path.join(tempDir, 'skills');
    symlinkSync(SKILLS_DIR, linkedSkills, 'dir');

    // No arguments: each CLI either prints usage or does its default work. Either way it must say something.
    const result = spawnSync(process.execPath, [path.join(linkedSkills, script)], {
      cwd: tempDir,
      encoding: 'utf8',
      input: '',
      timeout: 30_000,
    });
    assert.equal(result.error, undefined);
    assert.notEqual(`${result.stdout}${result.stderr}`.trim(), '', `${script} printed nothing (exit ${result.status})`);
  });
}
