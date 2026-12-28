// QA-001: Repository contract tests (PLAN-20261224-001).
// Run with: node --test tests/repo.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILLS_DIR = path.join(ROOT, 'skills');
const README = path.join(ROOT, 'README.md');

const EXPECTED_SKILLS = [
  'agents-md-sync',
  'create-dev-agent',
  'create-evidence-plan',
  'create-feature',
  'create-github-pr',
  'create-tech-plan',
  'exec-agents-md',
  'exec-evidence',
  'exec-implement',
  'exec-review',
  'fab',
  'fab-onboard',
  'github-issue-artifacts',
  'retro',
];

const TEXT_EXTENSIONS = new Set(['.md', '.mjs', '.js', '.json', '.yaml', '.yml', '.txt', '.sh']);

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

const skillTextFiles = () => walk(SKILLS_DIR).filter((file) => TEXT_EXTENSIONS.has(path.extname(file)));
const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');

function frontmatterName(file) {
  const match = readFileSync(file, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  assert.ok(match, `${rel(file)} has no frontmatter`);
  const line = match[1].split(/\r?\n/).find((l) => /^name:/.test(l));
  assert.ok(line, `${rel(file)} frontmatter has no name`);
  return line.slice('name:'.length).trim().replace(/^['"]|['"]$/g, '');
}

function firstFencedBlock(text) {
  const match = text.match(/^```[^\n]*\n([\s\S]*?)\n```[ \t]*$/m);
  return match ? match[1] : null;
}

test('QA-001-S01: exactly the 14 skills, each named after its folder', () => {
  const folders = readdirSync(SKILLS_DIR).filter((name) => existsSync(path.join(SKILLS_DIR, name, 'SKILL.md')));
  for (const folder of folders) {
    assert.equal(frontmatterName(path.join(SKILLS_DIR, folder, 'SKILL.md')), folder, `skills/${folder}/SKILL.md name`);
  }
  assert.equal(folders.length, 14);
  assert.deepEqual([...folders].sort(), [...EXPECTED_SKILLS].sort());
  assert.ok(folders.includes('fab-onboard'));
  assert.ok(!folders.includes('setup'));
});

test('QA-001-S02: every cross-skill reference resolves inside the repository', () => {
  // Matches `../name/`, `../../name/`, ... The lookbehind skips `.../name/`, which the
  // github-issue-artifacts SKILL.md uses as an ellipsis in REST API paths
  // (`POST .../artifacts`), not as a relative filesystem path.
  const REF = /(?<![.\w])((?:\.\.\/)+)([A-Za-z0-9_.-]+)\//g;
  const problems = [];
  let count = 0;
  // Agent definitions quote example paths from other repositories (`../../packages/`), not skill references.
  for (const file of skillTextFiles().filter((f) => !rel(f).includes('/agents/'))) {
    const skill = path.relative(SKILLS_DIR, file).split(path.sep)[0];
    const skillDir = path.join(SKILLS_DIR, skill);
    // Markdown writes paths relative to the skill folder (`<skill-dir>/../x/`); code
    // (import specifiers, `new URL(..., import.meta.url)`, path.join(ASSET_DIR, ...))
    // resolves them against the file's own folder.
    const base = path.extname(file) === '.md' ? skillDir : path.dirname(file);
    for (const match of readFileSync(file, 'utf8').matchAll(REF)) {
      count += 1;
      const target = path.resolve(base, match[1] + match[2]);
      const where = `${rel(file)}: ${match[0]} -> ${rel(target)}`;
      const inSkills = path.dirname(target) === SKILLS_DIR && EXPECTED_SKILLS.includes(path.basename(target));
      const inSameSkill = target.startsWith(skillDir + path.sep);
      if (!inSkills && !inSameSkill) problems.push(`${where} (outside the bundled skills)`);
      else if (!existsSync(target) || !statSync(target).isDirectory()) problems.push(`${where} (missing folder)`);
    }
  }
  assert.ok(count > 0, 'expected at least one ../<name>/ reference');
  assert.deepEqual(problems, []);
});

test('QA-001-S03: the bundled factory validates and finds every stage skill', () => {
  const run = spawnSync(process.execPath, ['skills/fab/assets/fab.mjs', 'validate', '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout);
  assert.equal(result.valid, true);
  assert.deepEqual(result.errors, []);
  assert.ok(result.stages.length > 0);
  for (const stage of result.stages) {
    assert.ok(stage.skill_path, `stage ${stage.name} has no skill_path`);
    const resolved = path.resolve(ROOT, stage.skill_path);
    assert.ok(resolved.startsWith(SKILLS_DIR + path.sep), `stage ${stage.name}: ${stage.skill_path} is not under skills/`);
    assert.ok(existsSync(resolved), `stage ${stage.name}: ${stage.skill_path} does not exist`);
  }
});

test('QA-001-S04: no reference to the old skill name', () => {
  const patterns = [
    // Boundary so `/fab-onboard` and `fab-onboard` do not match.
    /(^|[^\w-])\/setup\b/,
    /`setup` skill/,
    /name: setup\b/,
  ];
  const hits = [];
  for (const file of [...skillTextFiles(), README]) {
    readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .forEach((line, i) => {
        for (const pattern of patterns) {
          if (pattern.test(line)) hits.push(`${rel(file)}:${i + 1}: ${pattern} :: ${line.trim()}`);
        }
      });
  }
  assert.deepEqual(hits, []);
});

test('issue #10: the migrated retro skill never names the repository it came from', () => {
  const hits = [];
  for (const file of [...skillTextFiles(), README, path.join(ROOT, 'AGENTS.md')]) {
    readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .forEach((line, i) => {
        if (/home[.-]agents/i.test(line)) hits.push(`${rel(file)}:${i + 1}: ${line.trim()}`);
      });
  }
  assert.deepEqual(hits, []);
});

test('issue #11: exec-implement ships its agents with portable frontmatter and tells the controller where they live', () => {
  const dir = path.join(SKILLS_DIR, 'exec-implement', 'agents');
  const files = readdirSync(dir).filter((f) => f.endsWith('.agent.md'));
  assert.deepEqual(files.sort(), ['graphql-developer.agent.md', 'hono-developer.agent.md', 'laravel-rust-developer.agent.md']);
  for (const f of files) {
    const fm = readFileSync(path.join(dir, f), 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/);
    assert.ok(fm, `${f} has frontmatter`);
    assert.match(fm[1], /^name: [^:\-][^:]*$/m, `${f} name`);
    assert.match(fm[1], /^description: .+/m, `${f} description`);
    assert.doesNotMatch(fm[1], /^(tools|model|handoffs):/m, `${f} stays portable`);
  }
  assert.match(readFileSync(path.join(SKILLS_DIR, 'exec-implement', 'references', 'shared.md'), 'utf8'), /<skill-dir>\/agents\/\*\.agent\.md/);
});

test('QA-001-S05: README opens with the fab-onboard banner', () => {
  const readme = readFileSync(README, 'utf8');
  const banner = firstFencedBlock(readFileSync(path.join(SKILLS_DIR, 'fab-onboard', 'SKILL.md'), 'utf8'));
  assert.ok(banner, 'skills/fab-onboard/SKILL.md has no fenced block');
  assert.equal(firstFencedBlock(readme), banner);
  assert.ok(readme.includes('npx skills add neekipatel/fab'));
});

test('PLAN-20261224-002 QA-001-S01: the factory schema URL is the fab URL in all three places', () => {
  const expectedUrl = 'https://raw.githubusercontent.com/neekipatel/fab/main/skills/fab/assets/factory.schema.json';
  const prefix = '# yaml-language-server: $schema=';
  const factoryLine = readFileSync(path.join(ROOT, 'skills', 'fab', 'factory.yaml'), 'utf8').split(/\r?\n/)[0];
  const authoringLines = readFileSync(path.join(ROOT, 'skills', 'fab', 'references', 'authoring.md'), 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.startsWith(prefix));
  const schema = JSON.parse(readFileSync(path.join(ROOT, 'skills', 'fab', 'assets', 'factory.schema.json'), 'utf8'));

  assert.equal(factoryLine, prefix + expectedUrl);
  assert.equal(authoringLines.length, 1, 'authoring.md must have exactly one schema modeline');
  assert.equal(authoringLines[0], factoryLine);
  assert.equal(schema.$id, expectedUrl);
});
