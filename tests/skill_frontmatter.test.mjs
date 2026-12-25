// Every skills/*/SKILL.md must have frontmatter that a strict YAML parser accepts.
// The skills installer skips a skill whose frontmatter does not parse, so a bad one ships a factory with a skill missing.
// Run with: node --test tests/skill_frontmatter.test.mjs
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseYaml } from '../skills/fab/assets/yaml.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILLS_DIR = path.join(ROOT, 'skills');
const FIXTURES = path.join(ROOT, 'tests', 'fixtures', 'frontmatter');

/** Parse a SKILL.md's frontmatter strictly and check name and description. Throws on any problem. */
function checkSkillFrontmatter(file, folder) {
  const text = readFileSync(file, 'utf8');
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  assert.ok(match, `${file} has no frontmatter`);
  const data = parseYaml(match[1]);
  assert.ok(data && typeof data === 'object' && !Array.isArray(data), `${file} frontmatter is not a mapping`);
  assert.equal(data.name, folder, `${file} name must equal its folder`);
  assert.equal(typeof data.description, 'string', `${file} description must be a string`);
  assert.ok(data.description.trim() !== '', `${file} description must not be empty`);
  return data;
}

const skillFolders = readdirSync(SKILLS_DIR).filter((name) => existsSync(path.join(SKILLS_DIR, name, 'SKILL.md')));

test('there are skills to check', () => {
  assert.ok(skillFolders.length > 0);
});

for (const folder of skillFolders) {
  test(`skills/${folder}/SKILL.md frontmatter parses strictly, with its name and a description`, () => {
    checkSkillFrontmatter(path.join(SKILLS_DIR, folder, 'SKILL.md'), folder);
  });
}

test('an unquoted description containing ": " fails', () => {
  assert.throws(
    () => checkSkillFrontmatter(path.join(FIXTURES, 'unquoted-description.md'), 'exec-agents-md'),
    /line 2: a plain value cannot contain ": "; quote it/,
  );
});
