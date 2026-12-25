import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { artifactPathProblem, prdIds, validateEvidenceMd } from './validate_evidence_md.mjs';

const ASSET_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(ASSET_DIR, 'validate_evidence_md.mjs');
const EVIDENCE_PATH = path.join(ASSET_DIR, 'test/fixtures/valid-evidence.md');
const PRD_PATH = path.join(ASSET_DIR, 'test/fixtures/valid-prd.md');
const PLAN_PATH = path.join(ASSET_DIR, '../../create-tech-plan/assets/test/fixtures/valid-plan.md');
const VALID = readFileSync(EVIDENCE_PATH, 'utf8');
const PLAN = readFileSync(PLAN_PATH, 'utf8');
const PRD = readFileSync(PRD_PATH, 'utf8');
const ISSUE_ROW = '| **GitHub Issue** | [acme/widgets#27](https://github.com/acme/widgets/issues/27) |';

/** Replace exactly one occurrence so a typo in a test cannot silently no-op. */
function mutate(source, from, to) {
  const at = source.indexOf(from);
  assert.notEqual(at, -1, `source does not contain: ${from}`);
  assert.equal(source.indexOf(from, at + from.length), -1, `source contains more than one: ${from}`);
  return source.slice(0, at) + to + source.slice(at + from.length);
}

const check = (evidence, opts = { planMarkdown: PLAN, prdMarkdown: PRD }) => validateEvidenceMd(evidence, opts);

function assertError(evidence, pattern, opts) {
  const errors = check(evidence, opts).errors.map((e) => e.message);
  assert.ok(errors.some((m) => pattern.test(m)), `expected an error matching ${pattern}, got:\n${errors.join('\n') || '(none)'}`);
}

test('the fixture is valid against its plan and PRD and reports metadata', () => {
  const result = check(VALID);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.meta, {
    title: 'Password reset via email — confirm reset links work once, expire after 24 hours, and never reveal accounts',
    plan_id: 'PLAN-20261113-001',
    feature: 'password-reset-via-email',
    plan_version: '0.1',
    version: '0.1',
    status: 'Ready',
    issue_url: null,
    evidence_items: 2,
    change_types: ['database', 'service', 'api', 'security'],
    plan_checked: true,
    prd_checked: true,
  });
});

test('CRLF line endings are accepted', () => {
  assert.equal(check(VALID.replace(/\n/g, '\r\n')).valid, true);
});

test('the template in references/template.md is structurally complete', () => {
  const doc = readFileSync(path.join(ASSET_DIR, '../references/template.md'), 'utf8');
  const template = doc.match(/````markdown\n([\s\S]*?)\n````/)[1];
  const lines = template.split('\n');
  const errors = validateEvidenceMd(template).errors;
  for (const e of errors) {
    assert.match(lines[e.line - 1] ?? '', /\{/, `template line ${e.line} fails for a structural reason: ${e.message}`);
  }
});

test('title and header are enforced', () => {
  assertError(VALID.replace('# Evidence:', '# Evidence plan:'), /title must start with "# Evidence: "/);
  assertError(mutate(VALID, '| **Plan Version** | 0.1 |\n', ''), /fields must be/);
  assertError(mutate(VALID, '| **Status** | Ready |', '| **Status** | Draft |'), /Status must be one of Ready, Blocked/);
  assertError(mutate(VALID, '| **Created** | 2026-11-13T18:00:00Z |', '| **Created** | yesterday |'), /ISO 8601/);
});

test('headings are fixed and evidence IDs are sequential', () => {
  assertError(mutate(VALID, '### 1.4 Classification Notes', '### 1.4 Notes'), /subsections must be/);
  assertError(mutate(VALID, '### EVID-002:', '### EVID-003:'), /expected "### EVID-002: \{title\}"/);
  assertError(mutate(VALID, '#### Acceptance\n\n- Known', '#### Acceptance Criteria\n\n- Known'), /subsections must be/);
});

test('change types are a closed list and security never stands alone', () => {
  assertError(mutate(VALID, '| **Change Types** | `database` |', '| **Change Types** | `db` |'), /change type must be one of/);
  assertError(mutate(VALID, '| **Change Types** | `database` |', '| **Change Types** | `security` |'), /security is an overlay and must be paired/);
  assertError(mutate(VALID, '| **Change Types** | `database` |', '| **Change Types** | `database`, `database` |'), /lists database more than once/);
});

test('every declared type is evidenced and every evidenced type is declared', () => {
  const extra = mutate(VALID, '| security | Reset', '| ui | The reset form | `DEV-003` |\n| security | Reset');
  assertError(extra, /Change Type ui is detected in 1.2 but no evidence item covers it/);
  const undeclared = mutate(VALID, '| **Change Types** | `database` |', '| **Change Types** | `database`, `config` |');
  assertError(undeclared, /uses change type config, which 1.2 Change Types does not list/);
});

test('artifact paths must be exact, unique, bundle-relative files', () => {
  for (const [bad, pattern] of [
    ['/tmp/report.md', /is absolute/],
    ['../report.md', /contains "\.", "\.\.", or an empty segment/],
    ['https://example.com/a.png', /is a URL/],
    ['screens/', /is a directory/],
    ['ui-{scenario}.png', /placeholder/],
    ['report', /no file extension/],
    ['my report.md', /whitespace/],
  ]) {
    assertError(mutate(VALID, '| `database-review-report.md` |', `| \`${bad}\` |`), pattern);
  }
  assertError(mutate(VALID, '| `database-schema-diff.sql` |', '| `api-review-report.html` |'), /already declared by EVID-001/);
  assertError(mutate(VALID, '| `database-review-kit.zip` |', '| `evidence-manifest.json` |'), /defined once for the whole bundle/);
  assertError(mutate(VALID, '| `database-review-kit.zip` |', '| `database-review-kit.zip` — the kit |'), /exactly one path per row/);
});

test('artifactPathProblem accepts nested bundle paths', () => {
  assert.equal(artifactPathProblem('ui/ui-invite-1280x800-sent.png'), null);
  assert.equal(artifactPathProblem('a//b.png'), 'contains ".", "..", or an empty segment');
});

test('instructions must be specific and acceptance must be plain bullets', () => {
  const generic = mutate(
    VALID,
    'Start the documented disposable local database, seed two synthetic users, and run `npm run db:migrate`. Record the schema before and after, then apply `db/migrations/20261113_password_reset_tokens.down.sql` and confirm the original schema and both users are unchanged.',
    'Attach screenshots.',
  );
  assertError(generic, /Instructions are generic/);
  assertError(mutate(VALID, '- The schema diff', '- [ ] The schema diff'), /plain "- " bullets/);
  assertError(mutate(VALID, '#### Acceptance\n\n- The schema diff adds only the password reset token table and its index.\n- The down migration restores the original schema and leaves both synthetic users untouched.', '#### Acceptance\n\n_None_'), /expected a list|cannot be _None_/);
});

test('summary totals, types, overlay, blockers, and status agree', () => {
  assertError(mutate(VALID, '| **Total Evidence Items** | 2 |', '| **Total Evidence Items** | 3 |'), /Total Evidence Items is 3/);
  assertError(mutate(VALID, '| **Primary Change Types** | `database`, `service`, `api` |', '| **Primary Change Types** | `database`, `service` |'), /Primary Change Types must match/);
  assertError(mutate(VALID, '| **Security Overlay** | Yes |', '| **Security Overlay** | No |'), /Security Overlay must be Yes/);
  assertError(mutate(VALID, '**Blockers**\n\n_None_', '**Blockers**\n\n- No disposable database runner exists; add a QA task for one'), /Evidence Complete must be No/);

  let blocked = mutate(VALID, '**Blockers**\n\n_None_', '**Blockers**\n\n- No disposable database runner exists; add a QA task for one');
  blocked = mutate(blocked, '| **Evidence Complete** | Yes |', '| **Evidence Complete** | No |');
  assertError(blocked, /Header Status must be Blocked/);
  blocked = mutate(blocked, '| **Status** | Ready |', '| **Status** | Blocked |');
  assert.deepEqual(check(blocked).errors, []);
});

test('plan cross-checks catch stale versions, wrong IDs, and unknown references', () => {
  assertError(VALID, /plan is now Version 0\.2.*stale/, { planMarkdown: PLAN.replace('| **Version** | 0.1 |', '| **Version** | 0.2 |'), prdMarkdown: PRD });
  assertError(mutate(VALID, '| **Plan ID** | PLAN-20261113-001 |', '| **Plan ID** | PLAN-20261113-002 |'), /does not match the source plan's PLAN-20261113-001/);
  assertError(mutate(VALID, '| **Source Refs** | `DEV-001` |', '| **Source Refs** | `DEV-009` |'), /references DEV-009, which does not exist in the source plan/);
  assertError(mutate(VALID, '`QA-001-S01`, `QA-001-S02` |', '`QA-001-S01`, `QA-001-S07` |'), /references QA-001-S07/);
  assertError(mutate(VALID, '`npx jest src/services/password-reset/password-reset.service.test.ts` | `QA-001` |', '`npx jest x.test.ts` | `QA-004` |'), /Evidence capability Source references QA-004/);
});

test('the GitHub Issue row must match the plan', () => {
  const linkedPlan = PLAN.replace('| **Source Artifacts** | `thoughts/password-reset-via-email/prd.md` |', `| **Source Artifacts** | \`thoughts/password-reset-via-email/prd.md\` |\n${ISSUE_ROW}`);
  assertError(VALID, /source plan is linked to https:\/\/github.com\/acme\/widgets\/issues\/27/, { planMarkdown: linkedPlan, prdMarkdown: PRD });
  const linkedEvidence = VALID.replace(/(\| \*\*Source Artifacts\*\* \| .*\|)/, `$1\n${ISSUE_ROW}`);
  assert.deepEqual(check(linkedEvidence, { planMarkdown: linkedPlan, prdMarkdown: PRD }).errors, []);
  assertError(linkedEvidence, /must not have one either/);
});

test('evidence outputs listed in a plan Files table are a plan defect', () => {
  const plan = mutate(PLAN, '| modify | `src/services/index.ts` |', '| modify | `src/services/index.ts` |\n| create | `docs/review/database-schema-diff.sql` |');
  assertError(VALID, /listed in DEV-002's Files table; evidence outputs are never source files/, { planMarkdown: plan, prdMarkdown: PRD });
});

test('capabilities citing a task warn when the task does not create the path', () => {
  const evidence = mutate(VALID, '`npx jest src/services/password-reset/password-reset.service.test.ts` | `QA-001` |', '`npm test` | `QA-001` |');
  const result = check(evidence);
  assert.equal(result.valid, true);
  assert.match(result.warnings.map((w) => w.message).join('\n'), /cites QA-001, but none of that task's created or modified files appear/);
});

test('PRD cross-checks reject unknown US and FR references', () => {
  assertError(mutate(VALID, '| `DEV-003`, `FR-1` |', '| `DEV-003`, `FR-9` |'), /references FR-9, which does not exist in the PRD/);
  assertError(mutate(VALID, '`FR-3`, `US-2` |', '`FR-3`, `US-5` |'), /references US-5/);
  assert.equal(check(mutate(VALID, '| `DEV-003`, `FR-1` |', '| `DEV-003`, `FR-9` |'), { planMarkdown: PLAN }).valid, true);
});

test('prdIds reads user stories and functional requirements', () => {
  assert.deepEqual([...prdIds(PRD)].sort(), ['FR-1', 'FR-2', 'FR-3', 'US-1', 'US-2']);
});

test('leftover placeholders are rejected', () => {
  assertError(mutate(VALID, 'Signed-out users can', '{Summary} Signed-out users can'), /placeholder \{Summary\} was not replaced/);
});

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function run(args, cwd) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd });
}

test('CLI finds sibling plan.md and prd.md and reports JSON', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'evidence-md-'));
  try {
    copyFileSync(EVIDENCE_PATH, path.join(dir, 'evidence.md'));
    copyFileSync(PLAN_PATH, path.join(dir, 'plan.md'));
    copyFileSync(PRD_PATH, path.join(dir, 'prd.md'));
    const ok = run([path.join(dir, 'evidence.md'), '--json']);
    assert.equal(ok.status, 0, ok.stderr);
    const json = JSON.parse(ok.stdout);
    assert.equal(json.valid, true);
    assert.equal(json.meta.plan_checked, true);
    assert.equal(json.meta.prd_checked, true);

    writeFileSync(path.join(dir, 'plan.md'), PLAN.replace('| **Version** | 0.1 |', '| **Version** | 0.3 |'));
    const stale = run([path.join(dir, 'evidence.md')]);
    assert.equal(stale.status, 1);
    assert.match(stale.stdout, /evidence\.md:\d+: error: .*stale/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI requires a plan unless --no-plan, and rejects bad usage', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'evidence-md-'));
  try {
    copyFileSync(EVIDENCE_PATH, path.join(dir, 'evidence.md'));
    const missing = run([path.join(dir, 'evidence.md')]);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /cannot find the source plan/);
    const standalone = run([path.join(dir, 'evidence.md'), '--no-plan']);
    assert.equal(standalone.status, 0, standalone.stdout);
    const explicit = run([path.join(dir, 'evidence.md'), '--plan', PLAN_PATH, '--prd', PRD_PATH]);
    assert.equal(explicit.status, 0, explicit.stdout);
    assert.match(explicit.stdout, /cross-checked plan and PRD/);
    assert.equal(run([]).status, 2);
    assert.equal(run([path.join(dir, 'evidence.md'), '--plan']).status, 2);
    assert.equal(run([path.join(dir, 'evidence.md'), '--plan', PLAN_PATH, '--no-plan']).status, 2);
    assert.equal(run([path.join(dir, 'nope.md'), '--no-plan']).status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
