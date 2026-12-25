import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { InputValidationError, loadAndValidateInputs, normalizeIssueRef } from './validate_inputs.mjs';

const ASSET_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = path.join(ASSET_DIR, 'test/fixtures/password-reset-via-email');
const CLI = path.join(ASSET_DIR, 'validate_inputs.mjs');
const read = (name) => readFileSync(path.join(FIXTURE_DIR, name), 'utf8');

/** Copy the fixture feature into a temp thoughts/{folder}/, applying text edits per file. */
function feature(t, { folder = 'password-reset-via-email', edits = {}, omit = [] } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-inputs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'thoughts', folder);
  mkdirSync(dir, { recursive: true });
  for (const name of ['plan.md', 'evidence.md', 'prd.md']) {
    if (omit.includes(name)) continue;
    let text = read(name);
    for (const [from, to] of edits[name] ?? []) {
      assert.ok(text.includes(from), `fixture ${name} must contain ${JSON.stringify(from)}`);
      text = text.replace(from, to);
    }
    writeFileSync(path.join(dir, name), text);
  }
  return path.join(dir, 'plan.md');
}

function diagnostics(fn) {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof InputValidationError, error.message);
    return error.diagnostics.map((d) => `${d.path}: ${d.message}`).join('\n');
  }
  assert.fail('expected validation to fail');
  return '';
}

test('builds an ordered execution manifest from plan.md, evidence.md, and prd.md', () => {
  const manifest = loadAndValidateInputs(path.join(FIXTURE_DIR, 'plan.md'));
  assert.equal(manifest.schema_version, 2);
  assert.equal(manifest.feature_id, 'password-reset-via-email');
  assert.equal(manifest.issue_url, null);
  assert.equal(manifest.plan.plan_id, 'PLAN-20261113-001');
  assert.equal(manifest.plan.slug, 'PLAN-20261113-001-password-reset-via-email');
  assert.equal(manifest.plan.version, '0.1');
  assert.equal(manifest.plan.fingerprint, createHash('sha256').update(readFileSync(path.join(FIXTURE_DIR, 'plan.md'))).digest('hex'));
  assert.match(manifest.evidence.fingerprint, /^[a-f0-9]{64}$/);
  assert.match(manifest.prd.fingerprint, /^[a-f0-9]{64}$/);
  assert.deepEqual(manifest.ordered_tasks.map((task) => [task.task_id, task.phase, task.sequence_index]), [
    ['DEV-001', 1, 0], ['DEV-002', 2, 1], ['DEV-003', 2, 2], ['QA-001', 3, 3],
  ]);
  const [dev1, dev2, , qa1] = manifest.ordered_tasks;
  assert.equal(dev1.planned_agent, 'hono-developer');
  assert.deepEqual(dev1.declared_files.create, [
    'db/migrations/20261113_password_reset_tokens.sql',
    'db/migrations/20261113_password_reset_tokens.down.sql',
  ]);
  assert.deepEqual(dev2.dependencies, ['DEV-001']);
  assert.deepEqual(dev2.task.acceptance_criteria, [
    'Tokens are 32 random bytes and only their hash is stored.',
    'A used or expired token is rejected.',
  ]);
  assert.match(dev2.task.markdown, /^### DEV-002: Create password reset service\n/);
  assert.ok(!dev2.task.markdown.includes('DEV-003'), 'a task section stops at the next task');
  assert.deepEqual(qa1.declared_files.test_directories, ['src/services/password-reset/']);
  assert.equal(qa1.declared_files.filename_pattern, '*.test.ts');
  assert.deepEqual(qa1.task.scenarios.map((s) => s.scenario_id), ['QA-001-S01', 'QA-001-S02']);
  assert.deepEqual(manifest.evidence.items.map((item) => item.evidence_id), ['EVID-001', 'EVID-002']);
  assert.deepEqual(manifest.evidence.items[0].artifacts, [
    'database-review-report.md', 'database-schema-diff.sql', 'database-review-kit.zip',
  ]);
  assert.equal(manifest.evidence.items[1].acceptance.length, 3);
  assert.deepEqual(manifest.declared_file_scope.migration_scripts, ['db/migrations/20261113_password_reset_tokens.sql']);
  assert.deepEqual(manifest.warnings, []);
});

test('rejects a Draft plan', (t) => {
  const plan = feature(t, {
    edits: { 'plan.md': [['| **Status** | Ready |', '| **Status** | Draft |'], ['| **Ready for Implementation** | Yes |', '| **Ready for Implementation** | No |']] },
  });
  assert.match(diagnostics(() => loadAndValidateInputs(plan)), /plan Status is Draft/);
});

test('requires evidence.md and points to create-evidence-plan', (t) => {
  const plan = feature(t, { omit: ['evidence.md'] });
  assert.match(diagnostics(() => loadAndValidateInputs(plan)), /run \/create-evidence-plan before executing/);
});

test('rejects a stale evidence plan written against an older plan Version', (t) => {
  const plan = feature(t, { edits: { 'plan.md': [['| **Version** | 0.1 |', '| **Version** | 0.2 |']] } });
  const message = diagnostics(() => loadAndValidateInputs(plan));
  assert.match(message, /stale/);
});

test('rejects a Blocked evidence plan', (t) => {
  const plan = feature(t, {
    edits: {
      'evidence.md': [
        ['| **Status** | Ready |', '| **Status** | Blocked |'],
        ['| **Evidence Complete** | Yes |', '| **Evidence Complete** | No |'],
        ['**Blockers**\n\n_None_', '**Blockers**\n\n- No disposable database is documented for EVID-001.'],
      ],
    },
  });
  assert.match(diagnostics(() => loadAndValidateInputs(plan)), /evidence Status is Blocked/);
});

test('rejects a plan whose folder does not match its Feature', (t) => {
  const plan = feature(t, { folder: 'other-feature' });
  assert.match(diagnostics(() => loadAndValidateInputs(plan)), /does not match its folder thoughts\/other-feature\//);
});

test('checks the requested issue against the plan GitHub Issue row', (t) => {
  const plan = feature(t);
  assert.match(
    diagnostics(() => loadAndValidateInputs(plan, { issue: 'acme/widgets#27' })),
    /no GitHub Issue row, so it is not linked to https:\/\/github\.com\/acme\/widgets\/issues\/27/,
  );
  assert.match(diagnostics(() => loadAndValidateInputs(plan, { issue: 'not an issue' })), /not a GitHub issue URL/);
});

test('normalizes issue references', () => {
  assert.equal(normalizeIssueRef('acme/widgets#27'), 'https://github.com/acme/widgets/issues/27');
  assert.equal(
    normalizeIssueRef('https://github.com/acme/widgets/issues/27#issuecomment-1'),
    'https://github.com/acme/widgets/issues/27',
  );
  assert.equal(normalizeIssueRef('https://github.com/acme/widgets/pull/27'), null);
});

test('rejects unscheduled tasks and tasks scheduled before their dependencies', (t) => {
  const unscheduled = feature(t, {
    edits: { 'plan.md': [['| 3 | QA | `QA-001` | No |\n', '']] },
  });
  assert.match(diagnostics(() => loadAndValidateInputs(unscheduled)), /does not schedule QA-001/);
  const reordered = feature(t, {
    edits: { 'plan.md': [['| 2 | Core Implementation | `DEV-002`, `DEV-003` | No |', '| 2 | Core Implementation | `DEV-003`, `DEV-002` | No |']] },
  });
  assert.match(diagnostics(() => loadAndValidateInputs(reordered)), /DEV-003 is scheduled before its dependency DEV-002/);
});

test('warns that a parallel phase still runs sequentially', (t) => {
  const plan = feature(t, {
    edits: { 'plan.md': [['| 2 | Core Implementation | `DEV-002`, `DEV-003` | No |', '| 2 | Core Implementation | `DEV-002`, `DEV-003` | Yes |']] },
  });
  const manifest = loadAndValidateInputs(plan);
  assert.deepEqual(manifest.warnings.map((w) => w.code), ['parallel-execution-ignored']);
});

test('CLI exits 0 for valid inputs, 1 for invalid inputs, and 2 for usage errors', (t) => {
  const valid = spawnSync(process.execPath, [CLI, path.join(FIXTURE_DIR, 'plan.md')], { encoding: 'utf8' });
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /valid: PLAN-20261113-001 v0\.1; 4 sequential tasks; 2 evidence items/);
  const invalid = spawnSync(process.execPath, [CLI, feature(t, { omit: ['evidence.md'] })], { encoding: 'utf8' });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /error: evidence\.md: missing/);
  const usage = spawnSync(process.execPath, [CLI], { encoding: 'utf8' });
  assert.equal(usage.status, 2);
});

// ---------------------------------------------------------------------------
// QA-003: AGENTS.md chains, root-absent skip, path escapes, New Folders, shared rule
// ---------------------------------------------------------------------------

/** The temp repository root of a feature() plan: two folders above thoughts/{folder}/plan.md. */
const repoOf = (plan) => path.resolve(path.dirname(plan), '..', '..');

/** Write an AGENTS.md in each repository-relative folder ('' is the root). */
function writeAgentsMd(root, folders) {
  for (const folder of folders) {
    mkdirSync(path.join(root, folder), { recursive: true });
    writeFileSync(path.join(root, folder, 'AGENTS.md'), `# ${folder || 'root'}\n`);
  }
}

const chains = (manifest) => Object.fromEntries(manifest.ordered_tasks.map((task) => [task.task_id, task.agents_md]));

test('QA-003-S01: each task gets its AGENTS.md chain, root first', (t) => {
  const plan = feature(t);
  const root = repoOf(plan);
  writeAgentsMd(root, [
    '', 'db', 'db/migrations', 'src', 'src/services', 'src/services/password-reset', 'src/api/auth',
    'docs', 'src/clients', // AGENTS.md files no task declares a path under
  ]);
  const manifest = loadAndValidateInputs(plan, { repoRoot: root });
  assert.equal(manifest.agents_md_root, true);
  assert.deepEqual(chains(manifest), {
    'DEV-001': ['AGENTS.md', 'db/AGENTS.md', 'db/migrations/AGENTS.md'],
    'DEV-002': ['AGENTS.md', 'src/AGENTS.md', 'src/services/AGENTS.md', 'src/services/password-reset/AGENTS.md'],
    'DEV-003': ['AGENTS.md', 'src/AGENTS.md', 'src/api/auth/AGENTS.md'],
    'QA-001': ['AGENTS.md', 'src/AGENTS.md', 'src/services/AGENTS.md', 'src/services/password-reset/AGENTS.md'],
  });
  // repoRoot defaults to two folders above the plan folder.
  assert.deepEqual(chains(loadAndValidateInputs(plan)), chains(manifest));
});

test('QA-003-S02: the chain follows the disk between runs with no plan change', (t) => {
  const plan = feature(t);
  const root = repoOf(plan);
  writeAgentsMd(root, ['']);
  const first = loadAndValidateInputs(plan, { repoRoot: root });
  assert.deepEqual(chains(first), {
    'DEV-001': ['AGENTS.md'], 'DEV-002': ['AGENTS.md'], 'DEV-003': ['AGENTS.md'], 'QA-001': ['AGENTS.md'],
  });
  writeAgentsMd(root, ['src/api/auth']);
  const second = loadAndValidateInputs(plan, { repoRoot: root });
  assert.equal(second.plan.fingerprint, first.plan.fingerprint, 'plan.md is unchanged');
  assert.deepEqual(chains(second), {
    'DEV-001': ['AGENTS.md'], 'DEV-002': ['AGENTS.md'], 'DEV-003': ['AGENTS.md', 'src/api/auth/AGENTS.md'], 'QA-001': ['AGENTS.md'],
  });
});

test('QA-003-S03: no root AGENTS.md skips the integration (CLI --json)', (t) => {
  const plan = feature(t);
  const root = repoOf(plan);
  writeAgentsMd(root, ['db/migrations', 'src', 'src/services/password-reset', 'src/api/auth']);
  const run = spawnSync(process.execPath, [CLI, plan, '--repo-root', root, '--json'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const manifest = JSON.parse(run.stdout);
  assert.equal(manifest.agents_md_root, false);
  assert.equal(manifest.ordered_tasks.length, 4);
  for (const task of manifest.ordered_tasks) assert.deepEqual(task.agents_md, [], task.task_id);
  const byDefault = spawnSync(process.execPath, [CLI, plan, '--json'], { encoding: 'utf8' });
  assert.equal(byDefault.status, 0, byDefault.stderr);
  assert.equal(JSON.parse(byDefault.stdout).agents_md_root, false);
});

test('QA-003-S04: a declared path under a symlink out of the repository is an input error', (t) => {
  const plan = feature(t);
  const root = repoOf(plan);
  writeAgentsMd(root, ['']);
  const outside = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'src/api'), { recursive: true });
  symlinkSync(outside, path.join(root, 'src/api/auth'), 'dir');

  const unsafe = 'Unsafe path (resolves outside repository): src/api/auth/password-reset.controller.ts';
  const message = diagnostics(() => loadAndValidateInputs(plan, { repoRoot: root }));
  assert.ok(message.split('\n').includes(`plan.md#DEV-003: ${unsafe}`), message);
  assert.ok(!/plan\.md#(DEV-001|DEV-002|QA-001)/.test(message), message);

  const run = spawnSync(process.execPath, [CLI, plan, '--repo-root', root], { encoding: 'utf8' });
  assert.equal(run.status, 1, run.stderr);
  assert.ok(run.stderr.includes(`error: plan.md#DEV-003: ${unsafe}`), run.stderr);
});

test('QA-003-S05: New Folders reach the manifest for that task only', (t) => {
  const relatedDocs = '| **Related Docs** | `docs/architecture.md` |\n';
  const plan = feature(t, {
    edits: { 'plan.md': [[relatedDocs, `${relatedDocs}| **New Folders** | \`src/services/password-reset\` |\n`]] },
  });
  const manifest = loadAndValidateInputs(plan);
  assert.deepEqual(
    Object.fromEntries(manifest.ordered_tasks.map((task) => [task.task_id, task.new_folders])),
    { 'DEV-001': [], 'DEV-002': ['src/services/password-reset'], 'DEV-003': [], 'QA-001': [] },
  );
});

/** Every Markdown file of a skill: its SKILL.md plus anything under references/. */
function skillDocs(skillDir) {
  const references = path.join(skillDir, 'references');
  const extra = existsSync(references)
    ? readdirSync(references).filter((name) => name.endsWith('.md')).map((name) => path.join(references, name))
    : [];
  return [path.join(skillDir, 'SKILL.md'), ...extra];
}

test('QA-003-S06: both skills state the same precedence rule exactly once', () => {
  const rule = 'task instructions > closest AGENTS.md > ancestor AGENTS.md > root AGENTS.md';
  const skillsDir = path.join(ASSET_DIR, '../..');
  // The planning side is create-tech-plan; the execution side is exec-implement.
  for (const name of ['create-tech-plan', 'exec-implement']) {
    assert.ok(existsSync(path.join(skillsDir, name, 'SKILL.md')), `${name} has no SKILL.md`);
    const count = skillDocs(path.join(skillsDir, name))
      .flatMap((file) => readFileSync(file, 'utf8').split(/\r?\n/))
      .filter((line) => line === rule).length;
    assert.equal(count, 1, name);
  }
});
