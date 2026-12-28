// The GitHub Pages site in site/ (see site/AGENTS.md).
// Keeps it honest: the generated scenes are current, the page names the skills that ship and the
// stages of the bundled factory, and every link inside the published pages resolves.
// Run with: node --test tests/site.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildPage, PAGES } from '../site/build.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'site');
const PUBLIC = path.join(SITE, 'public');
const read = (file) => readFileSync(file, 'utf8');
const index = read(path.join(PUBLIC, 'index.html'));
const ids = (html) => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));

function bundledFactory() {
  const run = spawnSync(process.execPath, ['skills/fab/assets/fab.mjs', 'validate', '--json'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout).stages;
}

test('site: every page carries the scenes site/scenes draws (run node site/build.mjs)', () => {
  for (const page of PAGES) {
    const html = read(path.join(SITE, page));
    assert.match(html, /<!-- scene:floor\b/, `site/${page} has no floor scene`);
    assert.equal(buildPage(html), html, `site/${page} is out of date: run node site/build.mjs`);
  }
  assert.match(index, /<!-- scene:closeup\b/, 'site/public/index.html has no close-up scene');
});

test('site: the skills list names every shipped skill once, fab-onboard and fab first', () => {
  const shipped = readdirSync(path.join(ROOT, 'skills')).filter((name) => existsSync(path.join(ROOT, 'skills', name, 'SKILL.md')));
  const listed = [...index.matchAll(/<dt>([a-z-]+)<\/dt>/g)].map((m) => m[1]);
  assert.deepEqual([...listed].sort(), [...shipped].sort(), 'update "The N skills" in site/public/index.html');
  assert.deepEqual(listed.slice(0, 2), ['fab-onboard', 'fab']);
  assert.match(index, new RegExp(`>The ${shipped.length} skills<`));
});

test('site: the floor walks the bundled factory, stage by stage and gate by gate', () => {
  const stages = bundledFactory();
  const skills = stages.map((s) => s.skill);
  const stations = [...index.matchAll(/Stage (\d+) of (\d+), run by ([a-z-]+)/g)];
  assert.deepEqual(stations.map((m) => m[3]), skills, 'the side panel stations must follow skills/fab/factory.yaml');
  stations.forEach((m, i) => assert.deepEqual([Number(m[1]), Number(m[2])], [i + 1, skills.length], `station "${m[0]}"`));
  // After fab-onboard and fab, the skills list names the stage skills in factory order.
  const listed = [...index.matchAll(/<dt>([a-z-]+)<\/dt>/g)].map((m) => m[1]);
  assert.deepEqual(listed.slice(2, 2 + skills.length), skills);
  const gates = stages.flatMap((s) => s.gates ?? []);
  const shown = [...index.matchAll(/Gate (\d+) of (\d+)/g)];
  assert.deepEqual(shown.map((m) => [Number(m[1]), Number(m[2])]), gates.map((_, i) => [i + 1, gates.length]));
});

test('site: the install command is the README one', () => {
  assert.ok(read(path.join(ROOT, 'README.md')).includes('npx skills add neekipatel/fab'));
  assert.ok(index.includes('data-copy="npx skills add neekipatel/fab"'));
});

test('site: every local link and anchor in the published pages resolves', () => {
  const problems = [];
  for (const name of readdirSync(PUBLIC).filter((f) => f.endsWith('.html'))) {
    const html = read(path.join(PUBLIC, name));
    for (const [, url] of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
      if (/^(https?:|mailto:)/.test(url)) continue;
      // 404.html sets <base href="/fab/">, the site root on GitHub Pages.
      const [file, hash] = url.replace(/^\/fab\//, './').split('#');
      if (!file) {
        if (!ids(html).has(hash)) problems.push(`${name}: #${hash} has no element with that id`);
        continue;
      }
      const target = path.join(PUBLIC, file === './' ? 'index.html' : file);
      if (!existsSync(target)) problems.push(`${name}: ${url} is not in site/public`);
      else if (hash && !ids(read(target)).has(hash)) problems.push(`${name}: ${url} has no element with id ${hash}`);
    }
  }
  assert.deepEqual(problems, []);
});
