import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { LOW_COMPLEXITY_MAX_SOURCE_FILES, indexPlanMd, isTestPath, parseDocument, splitBlocks, splitRow, validatePlanMd } from './validate_plan_md.mjs';

const ASSET_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(ASSET_DIR, 'validate_plan_md.mjs');
const FIXTURE_PATH = path.join(ASSET_DIR, 'test/fixtures/valid-plan.md');
const VALID = readFileSync(FIXTURE_PATH, 'utf8');
const ISSUE_URL = 'https://github.com/acme/widgets/issues/27';

/** Replace exactly one occurrence so a typo in a test cannot silently no-op. */
function mutate(source, from, to) {
  const at = source.indexOf(from);
  assert.notEqual(at, -1, `fixture does not contain: ${from}`);
  assert.equal(source.indexOf(from, at + from.length), -1, `fixture contains more than one: ${from}`);
  return source.slice(0, at) + to + source.slice(at + from.length);
}

function errorsOf(markdown) {
  return validatePlanMd(markdown).errors.map((e) => e.message);
}

function assertError(markdown, pattern) {
  const errors = errorsOf(markdown);
  assert.ok(errors.some((m) => pattern.test(m)), `expected an error matching ${pattern}, got:\n${errors.join('\n') || '(none)'}`);
}

test('the fixture is valid and reports its metadata', () => {
  const result = validatePlanMd(VALID);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.valid, true);
  assert.deepEqual(result.meta, {
    title: 'Password reset via email — add self-service password reset with expiring email links',
    plan_id: 'PLAN-20261113-001',
    feature: 'password-reset-via-email',
    version: '0.1',
    status: 'Ready',
    issue_url: null,
    dev_tasks: 3,
    qa_tasks: 1,
  });
});

test('CRLF line endings are accepted', () => {
  assert.equal(validatePlanMd(VALID.replace(/\n/g, '\r\n')).valid, true);
});

test('the template in references/template.md is structurally complete', () => {
  // The template only fails on lines that still hold a {placeholder}; every
  // heading, table shape, and label in it passes the structural checks.
  const doc = readFileSync(path.join(ASSET_DIR, '../references/template.md'), 'utf8');
  const template = doc.match(/````markdown\n([\s\S]*?)\n````/)[1];
  const lines = template.split('\n');
  const result = validatePlanMd(template);
  assert.ok(result.errors.length > 0, 'the raw template must not validate');
  const structural = result.errors.filter((e) => !/\{[^}]+\}/.test(lines[e.line - 1]));
  assert.deepEqual(structural, []);
});

test('a linked plan exposes its issue URL', () => {
  const linked = mutate(VALID, '| **Source Artifacts** | `thoughts/password-reset-via-email/prd.md` |\n', `| **Source Artifacts** | \`thoughts/password-reset-via-email/prd.md\` |\n| **GitHub Issue** | [acme/widgets#27](${ISSUE_URL}) |\n`);
  const result = validatePlanMd(linked);
  assert.equal(result.valid, true, result.errors.map((e) => e.message).join('\n'));
  assert.equal(result.meta.issue_url, ISSUE_URL);
});

test('a GitHub Issue row whose text and URL disagree is rejected', () => {
  const linked = mutate(VALID, '| **Source Artifacts** | `thoughts/password-reset-via-email/prd.md` |\n', `| **Source Artifacts** | \`thoughts/password-reset-via-email/prd.md\` |\n| **GitHub Issue** | [acme/widgets#28](${ISSUE_URL}) |\n`);
  assertError(linked, /GitHub Issue must be/);
});

test('header rows must be present and in order', () => {
  assertError(mutate(VALID, '| **Version** | 0.1 |\n', ''), /fields must be .*\*\*Version\*\*/);
  const swapped = mutate(VALID, '| **Version** | 0.1 |\n| **Status** | Ready |\n', '| **Status** | Ready |\n| **Version** | 0.1 |\n');
  assertError(swapped, /in that order/);
});

test('header values are format-checked', () => {
  assertError(mutate(VALID, '| **Plan ID** | PLAN-20261113-001 |', '| **Plan ID** | PLAN-1 |'), /Plan ID must look like/);
  assertError(mutate(VALID, '| **Version** | 0.1 |', '| **Version** | v1 |'), /Version must look like/);
  assertError(mutate(VALID, '| **Status** | Ready |', '| **Status** | Done |'), /Status must be one of/);
  assertError(mutate(VALID, '| **Created** | 2026-11-13T15:04:00Z |', '| **Created** | yesterday |'), /ISO 8601/);
  assertError(mutate(VALID, '| **Slug** | PLAN-20261113-001-password-reset-via-email |', '| **Slug** | password-reset |'), /Slug must be/);
});

test('the title needs the Plan: prefix and an em dash', () => {
  assertError(mutate(VALID, '# Plan: Password reset via email — add', '# Password reset via email — add'), /must start with "# Plan: "/);
  assertError(mutate(VALID, 'Password reset via email — add', 'Password reset via email - add'), /em dash/);
});

test('missing, renamed, or reordered sections are rejected', () => {
  assertError(mutate(VALID, '## 5. Execution Order', '## 5. Order'), /subsections must be/);
  assertError(mutate(VALID, '### 1.4 Dependencies', '### 1.4 Deps'), /1\. Analysis: subsections must be/);
  assertError(mutate(VALID, '#### Notes\n\nNever reveal', '#### Remarks\n\nNever reveal'), /DEV-002: subsections must be/);
});

test('an empty section must say _None_', () => {
  assertError(mutate(VALID, '#### Notes\n\n_None_\n\n### DEV-002', '#### Notes\n\n### DEV-002'), /DEV-001 Notes: missing content/);
  assertError(mutate(VALID, '**Blockers**\n\n_None_\n', '**Blockers**\n'), /6\. Summary: missing a list/);
});

test('field tables must hold exactly the listed fields', () => {
  assertError(mutate(VALID, '| **Related Docs** | `docs/architecture.md` |\n', ''), /DEV-002 Context: fields must be/);
  assertError(mutate(VALID, '| **Type** | happy_path |', '| Type | happy_path |'), /must be bold/);
});

test('list tables must hold exactly the listed columns', () => {
  assertError(mutate(VALID, '| Risk | Severity | Mitigation |', '| Risk | Level | Mitigation |'), /table header must be \| Risk \| Severity \| Mitigation \|/);
});

test('enumerated values are checked', () => {
  assertError(mutate(VALID, '| database | A new table', '| storage | A new table'), /Impacted area must be one of/);
  assertError(mutate(VALID, '| migration | 1 | S | auto |', '| migration | 9 | S | auto |'), /DEV-001 Priority must be one of/);
  assertError(mutate(VALID, '| **Type** | error_case |', '| **Type** | sad_path |'), /QA-001-S02 Type must be one of/);
  assertError(mutate(VALID, '| add | `PASSWORD_RESET_TTL_HOURS`', '| new | `PASSWORD_RESET_TTL_HOURS`'), /Environment variable change must be one of/);
});

test('task IDs must be sequential and well formed', () => {
  assertError(mutate(VALID, '### DEV-003: Add password reset endpoints', '### DEV-004: Add password reset endpoints'), /expected "### DEV-003: \{title\}"/);
  assertError(mutate(VALID, '##### QA-001-S02: Expired', '##### QA-001-S03: Expired'), /expected "##### QA-001-S02/);
});

test('references to unknown tasks are rejected', () => {
  assertError(mutate(VALID, '| api | 2 | S | auto | `DEV-002` | Yes |', '| api | 2 | S | auto | `DEV-009` | Yes |'), /DEV-003 Depends On references DEV-009/);
  assertError(mutate(VALID, '| 3 | QA | `QA-001` | No |', '| 3 | QA | `QA-002` | No |'), /unknown task QA-002/);
  assertError(mutate(VALID, '`DEV-001` → `DEV-002` → `DEV-003`', '`DEV-001` → `DEV-007`'), /Critical Path references unknown task DEV-007/);
});

test('ID lists must use backticks', () => {
  assertError(mutate(VALID, '| api | 2 | S | auto | `DEV-002` | Yes |', '| api | 2 | S | auto | DEV-002 | Yes |'), /wrap each item in backticks/);
});

test('summary counts and status must agree with the plan', () => {
  assertError(mutate(VALID, '| **Total Dev Tasks** | 3 |', '| **Total Dev Tasks** | 4 |'), /Total Dev Tasks is 4 but the plan has 3/);
  assertError(mutate(VALID, '| **Ready for Implementation** | Yes |', '| **Ready for Implementation** | No |'), /Status must be Draft/);
});

test('file paths must be concrete and created only once', () => {
  assertError(mutate(VALID, '| modify | `src/services/index.ts` |', '| modify | `src/services/*.ts` |'), /is a pattern/);
  assertError(mutate(VALID, '| modify | `src/services/index.ts` |', '| modify | `./src/services/index.ts` |'), /repository-relative/);
  assertError(mutate(VALID, '| modify | `src/services/index.ts` |', '| modify | `src/services/` |'), /is a directory/);
  assertError(mutate(VALID, '| modify | `src/api/auth/routes.ts` |', '| create | `src/services/password-reset/password-reset.service.ts` |'), /already created by DEV-002/);
  assertError(mutate(VALID, '| modify | `src/services/index.ts` |', '| rename | `src/services/index.ts` |'), /change must be one of/);
});

test('a dev task without file changes is a warning, a QA task is not', () => {
  const noDevFiles = mutate(VALID, '| Change | Path |\n|---|---|\n| create | `src/api/auth/password-reset.controller.ts` |\n| modify | `src/api/auth/routes.ts` |', '_None_');
  const result = validatePlanMd(noDevFiles);
  assert.equal(result.valid, true);
  assert.match(result.warnings[0].message, /DEV-003 Files/);

  const specMode = mutate(VALID, '| Change | Path |\n|---|---|\n| create | `src/services/password-reset/password-reset.service.test.ts` |', '_None_');
  assert.deepEqual(validatePlanMd(specMode).warnings, []);
});

test('migrations must agree with their scripts and the file manifest', () => {
  assertError(mutate(VALID, '| **Required** | Yes |\n| **Type** | database |', '| **Required** | No |\n| **Type** | database |'), /Migrations Required must be Yes exactly when/);
  assertError(
    mutate(VALID, '| **Scripts** | `db/migrations/20261113_password_reset_tokens.sql` |', '| **Scripts** | `db/migrations/other.sql` |'),
    /"db\/migrations\/other.sql" must also appear/,
  );
});

test('feature flags must agree with Required', () => {
  assertError(mutate(VALID, '| **Required** | No |\n\n**Flags**', '| **Required** | Yes |\n\n**Flags**'), /Feature Flags Required must be Yes exactly when/);
});

test('breaking change details must agree with the flag', () => {
  assertError(mutate(VALID, '| No | Yes |\n\n**Details**', '| Yes | Yes |\n\n**Details**'), /Details must list the changes/);
});

test('acceptance criteria must be checkboxes', () => {
  assertError(mutate(VALID, '- [ ] Both endpoints delegate', '- Both endpoints delegate'), /must be a "- \[ \] " checkbox/);
});

test('unreplaced placeholders are rejected outside code', () => {
  assertError(mutate(VALID, 'Never reveal whether', '{Additional context} Never reveal whether'), /placeholder \{Additional context\}/);
  // Inline JSON in code spans is not a placeholder.
  assert.equal(validatePlanMd(VALID).valid, true);
});

test('QA tasks may be _None_ when there are none', () => {
  let plan = VALID.slice(0, VALID.indexOf('### QA-001')) + '_None_\n\n' + VALID.slice(VALID.indexOf('## 4. Deployment'));
  plan = mutate(plan, '| 3 | QA | `QA-001` | No |\n', '');
  plan = mutate(plan, '| **Total QA Tasks** | 1 |', '| **Total QA Tasks** | 0 |');
  const result = validatePlanMd(plan);
  assert.deepEqual(result.errors, []);
  assert.equal(result.meta.qa_tasks, 0);
});

test('an unscheduled task is a warning', () => {
  const result = validatePlanMd(mutate(VALID, '| 3 | QA | `QA-001` | No |\n', ''));
  assert.equal(result.valid, true);
  assert.match(result.warnings[0].message, /does not schedule QA-001/);
});

test('headings inside code fences are ignored', () => {
  const { root } = parseDocument('# Plan: a — b\n\n```\n## not a heading\n```\n');
  assert.equal(root.children[0].children.length, 0);
});

test('splitRow honours escaped pipes', () => {
  assert.deepEqual(splitRow('| a \\| b | c |'), ['a | b', 'c']);
});

test('splitBlocks groups a numbered list with an indented code block', () => {
  const { root } = parseDocument('# T\n\n1. one\n\n   ```\n   code\n   ```\n2. two\n\nafter\n');
  const kinds = splitBlocks(root.children[0].body).map((b) => b.kind);
  assert.deepEqual(kinds, ['list', 'paragraph']);
});

test('CLI exits 0 for a valid plan and 1 with line numbers for an invalid one', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'plan-md-'));
  try {
    const ok = spawnSync(process.execPath, [CLI, FIXTURE_PATH], { encoding: 'utf8' });
    assert.equal(ok.status, 0);
    assert.match(ok.stdout, /valid \(3 dev tasks, 1 QA tasks\)/);

    const bad = path.join(dir, 'plan.md');
    writeFileSync(bad, mutate(VALID, '| **Total Dev Tasks** | 3 |', '| **Total Dev Tasks** | 5 |'));
    const fail = spawnSync(process.execPath, [CLI, bad], { encoding: 'utf8' });
    assert.equal(fail.status, 1);
    assert.match(fail.stdout, /plan\.md:\d+: error: Total Dev Tasks is 5/);

    const json = spawnSync(process.execPath, [CLI, bad, '--json'], { encoding: 'utf8' });
    assert.equal(json.status, 1);
    const parsed = JSON.parse(json.stdout);
    assert.equal(parsed.valid, false);
    assert.equal(parsed.meta.feature, 'password-reset-via-email');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI exits 2 on usage and read errors', () => {
  assert.equal(spawnSync(process.execPath, [CLI], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(process.execPath, [CLI, '/nonexistent/plan.md'], { encoding: 'utf8' }).status, 2);
});

// ---------------------------------------------------------------------------
// QA-002: AGENTS.md rules (FR-5 New Folders, FR-6 AGENTS.md in Files, FR-7 lint)
// ---------------------------------------------------------------------------

const DEV002_RELATED_DOCS = '| **Related Docs** | `docs/architecture.md` |\n';
const withNewFolders = (value) => mutate(VALID, DEV002_RELATED_DOCS, `${DEV002_RELATED_DOCS}| **New Folders** | ${value} |\n`);

test('QA-002-S01 / QA-003-S02: an AGENTS.md path in a dev or QA Files table is an error naming the exec-agents-md stage', () => {
  const fr6 = /"src\/services\/AGENTS\.md" is an AGENTS\.md file; the exec-agents-md stage owns AGENTS\.md upkeep, so leave it out of task Files/;

  const devRow = '| modify | `src/services/index.ts` |\n';
  const inDev = mutate(VALID, devRow, `${devRow}| modify | \`src/services/AGENTS.md\` |\n`);
  assert.equal(validatePlanMd(inDev).valid, false);
  assertError(inDev, /^DEV-002 Files: /);
  assertError(inDev, fr6);

  const qaRow = '| create | `src/services/password-reset/password-reset.service.test.ts` |\n';
  const inQa = mutate(VALID, qaRow, `${qaRow}| modify | \`src/services/AGENTS.md\` |\n`);
  assert.equal(validatePlanMd(inQa).valid, false);
  assertError(inQa, /^QA-001 Files: /);
  assertError(inQa, fr6);
});

test('QA-002-S02: a valid New Folders row is accepted and indexed', () => {
  const plan = withNewFolders('`src/services/password-reset`');
  const result = validatePlanMd(plan);
  assert.deepEqual(result.errors, []);
  assert.equal(result.valid, true);

  const index = indexPlanMd(plan);
  assert.equal(index.valid, true);
  const byId = Object.fromEntries(index.tasks.dev.map((t) => [t.id, t]));
  assert.deepEqual(byId['DEV-002'].new_folders, ['src/services/password-reset']);
  assert.deepEqual(byId['DEV-001'].new_folders, []);
  assert.deepEqual(byId['DEV-003'].new_folders, []);
  assert.deepEqual(indexPlanMd(VALID).tasks.dev.map((t) => t.new_folders), [[], [], []]);
});

test('QA-002-S03: malformed New Folders rows are rejected', () => {
  const outOfOrder = mutate(VALID, DEV002_RELATED_DOCS, `| **New Folders** | \`src/services/password-reset\` |\n${DEV002_RELATED_DOCS}`);
  assert.equal(validatePlanMd(outOfOrder).valid, false);
  assertError(outOfOrder, /DEV-002 Context: fields must be .*in that order/);

  const variants = [
    ['_None_', /DEV-002 New Folders: cannot be _None_/],
    ['`src/services/password-reset/`', /"src\/services\/password-reset\/" must not end with a slash/],
    ['`src/services/*`', /"src\/services\/\*" is a pattern/],
    ['`src/api/auth`', /"src\/api\/auth" is not created by DEV-002/],
  ];
  for (const [value, pattern] of variants) {
    const plan = withNewFolders(value);
    assert.equal(validatePlanMd(plan).valid, false, `New Folders ${value} should be invalid`);
    assertError(plan, pattern);
  }
});

test('QA-002-S04: --repo-root lint warns about an unlisted AGENTS.md folder without failing', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'plan-md-agents-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  mkdirSync(path.join(repo, 'src/api/auth'), { recursive: true });
  writeFileSync(path.join(repo, 'AGENTS.md'), '# Root\n');
  writeFileSync(path.join(repo, 'src/api/auth/AGENTS.md'), '# Auth\n');

  // Impacted Areas names src/api/ instead of src/api/auth/, so the auth folder is unlisted.
  const apiRow = '| api | Two new endpoints accept reset requests and new passwords | `src/api/auth/` |';
  const unlisted = path.join(dir, 'unlisted.md');
  writeFileSync(unlisted, mutate(VALID, apiRow, apiRow.replace('`src/api/auth/`', '`src/api/`')));
  const listed = path.join(dir, 'listed.md');
  writeFileSync(listed, VALID);

  const warn = spawnSync(process.execPath, [CLI, unlisted, '--repo-root', repo], { encoding: 'utf8' });
  assert.equal(warn.status, 0, warn.stdout + warn.stderr);
  const warnings = warn.stdout.split('\n').filter((l) => l.includes(': warning: '));
  assert.equal(warnings.length, 1, warn.stdout);
  assert.match(warnings[0], /"src\/api\/auth\/AGENTS\.md" applies to src\/api\/auth\/password-reset\.controller\.ts, but src\/api\/auth does not appear in 1\.3 Impacted Areas/);
  assert.match(warn.stdout, /valid \(3 dev tasks, 1 QA tasks, 1 warnings\)/);

  const json = spawnSync(process.execPath, [CLI, unlisted, '--json', '--repo-root', repo], { encoding: 'utf8' });
  assert.equal(json.status, 0);
  const parsed = JSON.parse(json.stdout);
  assert.equal(parsed.valid, true);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.warnings.length, 1);

  const clean = spawnSync(process.execPath, [CLI, listed, '--repo-root', repo], { encoding: 'utf8' });
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.doesNotMatch(clean.stdout, /warning/);
  assert.match(clean.stdout, /valid \(3 dev tasks, 1 QA tasks\)\n$/);
});

test('QA-002-S05: without a repo root the unmodified fixture matches the pre-change baseline', () => {
  const baseline = { valid: true, errors: [], warnings: [] };
  const pick = ({ valid, errors, warnings }) => ({ valid, errors, warnings });
  assert.deepEqual(pick(validatePlanMd(VALID)), baseline);
  assert.deepEqual(pick(validatePlanMd(VALID, {})), baseline);
  assert.deepEqual(pick(validatePlanMd(VALID, { repoRoot: undefined })), baseline);
});

// ---------------------------------------------------------------------------
// Proportionality warnings for low complexity plans
// ---------------------------------------------------------------------------

const LOW = mutate(VALID, '| medium | M |', '| low | S |');
const DEV002_FILE_ROW = '| modify | `src/services/index.ts` |\n';
const proportionality = (result) => result.warnings.map((w) => w.message).filter((m) => /^Complexity is low/.test(m));

/** Add `count` extra created source files to DEV-002's Files table. */
function withExtraFiles(source, count, folder = 'src/services/password-reset') {
  const rows = Array.from({ length: count }, (_, k) => `| create | \`${folder}/extra-${k + 1}.ts\` |\n`).join('');
  return mutate(source, DEV002_FILE_ROW, `${DEV002_FILE_ROW}${rows}`);
}

test('a low complexity plan within the minimal footprint has no proportionality warnings', () => {
  const result = validatePlanMd(LOW);
  assert.equal(result.valid, true, result.errors.map((e) => e.message).join('\n'));
  assert.deepEqual(result.warnings, []);
});

test('a low complexity plan creating more than the source file limit warns without failing', () => {
  // The fixture's dev tasks create 4 source files; 2 more pushes it to 6.
  const plan = withExtraFiles(LOW, 2);
  const result = validatePlanMd(plan);
  assert.equal(result.valid, true, result.errors.map((e) => e.message).join('\n'));
  const warnings = proportionality(result);
  assert.equal(warnings.length, 1, warnings.join('\n'));
  assert.match(warnings[0], new RegExp(`creates 6 source files \\(test files excluded\\), more than ${LOW_COMPLEXITY_MAX_SOURCE_FILES}`));
  assert.equal(result.warnings[0].line, LOW.split('\n').indexOf('| low | S |') + 1);

  // Exactly at the limit is fine.
  assert.deepEqual(proportionality(validatePlanMd(withExtraFiles(LOW, 1))), []);
});

test('test and documentation files do not count toward the source file limit', () => {
  const extras = [
    '`src/services/password-reset/a.test.ts`',
    '`src/services/password-reset/b.spec.ts`',
    '`src/services/password-reset/__tests__/c.ts`',
    '`tests/helpers/d.ts`',
    '`docs/password-reset.md`',
    '`src/services/password-reset/README.md`',
  ];
  const rows = extras.map((p) => `| create | ${p} |\n`).join('');
  const result = validatePlanMd(mutate(LOW, DEV002_FILE_ROW, `${DEV002_FILE_ROW}${rows}`));
  assert.equal(result.valid, true, result.errors.map((e) => e.message).join('\n'));
  assert.deepEqual(proportionality(result), []);
});

test('only low complexity plans get proportionality warnings', () => {
  for (const level of ['medium', 'high', 'critical']) {
    const plan = withExtraFiles(mutate(VALID, '| medium | M |', `| ${level} | M |`), 4);
    const withFolder = mutate(plan, DEV002_RELATED_DOCS, `${DEV002_RELATED_DOCS}| **New Folders** | \`src/services/password-reset\` |\n`);
    assert.deepEqual(validatePlanMd(withFolder).warnings, [], level);
  }
});

test('a low complexity plan that declares a New Folders row warns about the new folder', () => {
  const plan = mutate(LOW, DEV002_RELATED_DOCS, `${DEV002_RELATED_DOCS}| **New Folders** | \`src/services/password-reset\` |\n`);
  const result = validatePlanMd(plan);
  assert.equal(result.valid, true, result.errors.map((e) => e.message).join('\n'));
  const warnings = proportionality(result);
  assert.equal(warnings.length, 1, warnings.join('\n'));
  assert.match(warnings[0], /DEV-002 creates the new source folder "src\/services\/password-reset"; reuse an existing folder/);
});

test('with --repo-root a low complexity plan warns once per new source folder and exits 0', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'plan-md-proportion-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  // Everything the fixture creates sits in an existing folder except src/services/password-reset.
  for (const folder of ['db/migrations', 'src/services', 'src/api/auth']) mkdirSync(path.join(repo, folder), { recursive: true });

  const planPath = path.join(dir, 'plan.md');
  writeFileSync(planPath, withExtraFiles(LOW, 1, 'src/services/password-reset/deep'));
  const run = spawnSync(process.execPath, [CLI, planPath, '--json', '--repo-root', repo], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const parsed = JSON.parse(run.stdout);
  assert.equal(parsed.valid, true);
  const warnings = proportionality(parsed);
  assert.equal(warnings.length, 1, warnings.join('\n'));
  assert.match(warnings[0], /DEV-002 creates the new source folder "src\/services\/password-reset";/);

  // Once the folder exists, nothing is new; and medium complexity never warns.
  mkdirSync(path.join(repo, 'src/services/password-reset/deep'), { recursive: true });
  const clean = spawnSync(process.execPath, [CLI, planPath, '--repo-root', repo], { encoding: 'utf8' });
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.doesNotMatch(clean.stdout, /warning/);

  rmSync(path.join(repo, 'src/services/password-reset'), { recursive: true, force: true });
  const mediumPath = path.join(dir, 'medium.md');
  writeFileSync(mediumPath, VALID);
  const medium = spawnSync(process.execPath, [CLI, mediumPath, '--repo-root', repo], { encoding: 'utf8' });
  assert.equal(medium.status, 0, medium.stdout + medium.stderr);
  assert.doesNotMatch(medium.stdout, /warning/);
});

test('with --repo-root a new folder holding only test files is not a new source folder', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'plan-md-proportion-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  for (const folder of ['db/migrations', 'src/services/password-reset', 'src/api/auth']) mkdirSync(path.join(repo, folder), { recursive: true });
  const plan = mutate(LOW, DEV002_FILE_ROW, `${DEV002_FILE_ROW}| create | \`src/services/__tests__/helper.ts\` |\n`);
  assert.deepEqual(validatePlanMd(plan, { repoRoot: repo }).warnings, []);
});

test('isTestPath recognises common test naming conventions', () => {
  for (const p of ['src/a.test.ts', 'src/a.spec.tsx', 'pkg/a_test.go', 'app/test_views.py', 'src/__tests__/a.ts', 'tests/a.ts', 'test/a.ts', 'e2e/login.ts', 'spec/models/user_spec.rb', 'src/__mocks__/x.ts', 'test/fixtures/a.json']) {
    assert.equal(isTestPath(p), true, p);
  }
  for (const p of ['src/middleware/bearer-token.ts', 'src/config/env.ts', 'src/testing-utils.ts', 'src/latest/a.ts', 'contest/a.ts']) {
    assert.equal(isTestPath(p), false, p);
  }
});
