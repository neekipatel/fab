// package.json holds the fab version; releases are git tags `v<version>`, which `npx skills add neekipatel/fab@v<version>` pins.
// These tests keep the two in step: the version is semver, no release tag is ahead of it, and a tag on HEAD matches it.
// Run with: node --test tests/version.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

// The same release form the skills installer accepts as a pin, without build metadata.
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/** Compare two semver strings; a prerelease sorts before its release. */
function compareSemver(a, b) {
  const [, ...pa] = a.match(SEMVER);
  const [, ...pb] = b.match(SEMVER);
  for (let i = 0; i < 3; i += 1) {
    const diff = Number(pa[i]) - Number(pb[i]);
    if (diff !== 0) return diff;
  }
  if (pa[3] === pb[3]) return 0;
  if (pa[3] === undefined) return 1;
  if (pb[3] === undefined) return -1;
  return pa[3] < pb[3] ? -1 : 1;
}

/** Version of every `v<semver>` tag in the checkout. Other tags, such as the evidence prereleases, are ignored. */
function releaseTags(...args) {
  const out = spawnSync('git', ['tag', '--list', 'v*', ...args], { cwd: ROOT, encoding: 'utf8' });
  if (out.status !== 0) return [];
  return out.stdout.split('\n').map((t) => t.trim().slice(1)).filter((v) => SEMVER.test(v));
}

test('package.json is private and has a semver version', () => {
  assert.equal(pkg.private, true, 'package.json must stay private: fab installs from git, not npm');
  assert.match(pkg.version, SEMVER, `package.json version ${pkg.version} is not semver (major.minor.patch)`);
});

test('no release tag is ahead of the package.json version', () => {
  const ahead = releaseTags().filter((v) => compareSemver(v, pkg.version) > 0);
  assert.deepEqual(ahead, [], `tags newer than package.json ${pkg.version}: bump the version before the next release`);
});

test('a release tag on HEAD matches the package.json version', () => {
  for (const v of releaseTags('--points-at', 'HEAD')) {
    assert.equal(v, pkg.version, `HEAD is tagged v${v} but package.json says ${pkg.version}`);
  }
});

test('semver comparison orders releases and prereleases', () => {
  assert.ok(compareSemver('0.10.0', '0.9.0') > 0);
  assert.ok(compareSemver('1.0.0', '1.0.0-rc.1') > 0);
  assert.ok(compareSemver('1.0.0-alpha', '1.0.0-beta') < 0);
  assert.equal(compareSemver('2.3.4', '2.3.4'), 0);
});
