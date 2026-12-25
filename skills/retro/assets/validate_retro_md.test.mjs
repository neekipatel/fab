import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { detectKind, siblingReport, validate, validateFabPrompt, validateRetroMd } from './validate_retro_md.mjs';

const ASSET_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(ASSET_DIR, 'validate_retro_md.mjs');
const REPORT_PATH = path.join(ASSET_DIR, 'test/fixtures/valid-retro.md');
const PROMPT_PATH = path.join(ASSET_DIR, 'test/fixtures/valid-retro-fab-prompt.md');
const REPORT = readFileSync(REPORT_PATH, 'utf8');
const PROMPT = readFileSync(PROMPT_PATH, 'utf8');

function mutate(source, from, to) {
  const at = source.indexOf(from);
  assert.notEqual(at, -1, `source does not contain: ${from}`);
  assert.equal(source.indexOf(from, at + from.length), -1, `source contains more than one: ${from}`);
  return source.slice(0, at) + to + source.slice(at + from.length);
}

function messages(result) {
  return result.errors.map((e) => e.message);
}

function assertError(result, pattern) {
  const errors = messages(result);
  assert.ok(errors.some((m) => pattern.test(m)), `expected an error matching ${pattern}, got:\n${errors.join('\n') || '(none)'}`);
}

const checkReport = (md) => validateRetroMd(md);
const checkPrompt = (md, reportMarkdown = REPORT) => validateFabPrompt(md, { reportMarkdown });

function templateBlock(heading) {
  const doc = readFileSync(path.join(ASSET_DIR, '../references/template.md'), 'utf8');
  const section = doc.slice(doc.indexOf(heading));
  return section.match(/````markdown\n([\s\S]*?)\n````/)[1];
}

test('the dry-run report is valid and reports its metadata', () => {
  const result = checkReport(REPORT);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.meta.kind, 'report');
  assert.equal(result.meta.feature, 'mcp-authorization');
  assert.equal(result.meta.date, '2026-11-29');
  assert.deepEqual(result.meta.skills, ['create-feature@1.6.0', 'create-tech-plan@1.6.0', 'github-issue-artifacts@1.6.0']);
  assert.equal(result.meta.fab_repository, 'neekipatel/fab');
  assert.equal(result.meta.target_repository, 'acme/api');
  assert.equal(result.meta.issue_url, 'https://github.com/acme/api/issues/10');
  assert.deepEqual(
    result.meta.root_causes.map((rc) => rc.category),
    ['skill-instructions', 'skill-compliance', 'skill-instructions', 'skill-instructions', 'input-quality', 'skill-instructions', 'repo-conventions', 'model-judgment'],
  );
  assert.equal(result.meta.fab_prompt, '~/.agents/fab/retro/retro-1795930200000-fab-prompt.md');
  assert.deepEqual(result.meta.filed_issues, ['https://github.com/neekipatel/fab/issues/35']);
});

test('the dry run names the incident root causes the issue asks for', () => {
  const evidence = checkReport(REPORT).meta.root_causes.flatMap((rc) => rc.evidence).join('\n');
  assert.match(evidence, /architecture-principles\.md/);
  assert.match(evidence, /create-tech-plan\/SKILL\.md:234-239/);
  assert.match(evidence, /create-tech-plan\/SKILL\.md:190-197/);
  assert.match(evidence, /create-feature\/SKILL\.md:101/);
  assert.match(REPORT, /RC-6: Corrections were saved only to agent-local memory/);
});

test('the dry-run fab prompt is valid against the report', () => {
  const result = checkPrompt(PROMPT);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.meta.kind, 'prompt');
  assert.equal(result.meta.version_that_ran, '1.6.0');
  assert.equal(result.meta.report_checked, true);
  assert.deepEqual(result.meta.root_causes.map((rc) => rc.id), ['RC-1', 'RC-2', 'RC-3', 'RC-4', 'RC-6']);
});

test('CRLF line endings are accepted', () => {
  assert.equal(checkReport(REPORT.replace(/\n/g, '\r\n')).valid, true);
  assert.equal(checkPrompt(PROMPT.replace(/\n/g, '\r\n')).valid, true);
});

test('the templates fail only on their placeholders', () => {
  for (const [heading, run] of [['## Retro report', validateRetroMd], ['## Fab prompt', (md) => validateFabPrompt(md)]]) {
    const template = templateBlock(heading);
    const lines = template.split('\n');
    for (const e of run(template).errors) {
      assert.match(lines[e.line - 1] ?? '', /\{/, `${heading} template line ${e.line} fails for a structural reason: ${e.message}`);
    }
  }
});

test('detectKind and validate dispatch on the title', () => {
  assert.equal(detectKind(REPORT), 'report');
  assert.equal(detectKind(PROMPT), 'prompt');
  assert.equal(detectKind('# Plan: x'), null);
  assertError(validate('# Plan: x\n'), /first line must be/);
  assert.equal(validate(REPORT).valid, true);
});

test('report title and header are enforced', () => {
  assertError(checkReport(REPORT.replace('# Retro: MCP', '# Retrospective: MCP')), /title must start with "# Retro: "/);
  assertError(checkReport(mutate(REPORT, 'plan — create-tech-plan', 'plan - create-tech-plan')), /em dash/);
  assertError(checkReport(mutate(REPORT, '| **Date** | 2026-11-29 |', '| **Date** | today |')), /Date must look like/);
  assertError(checkReport(mutate(REPORT, '| **Session Source** | transcript |', '| **Session Source** | memory |')), /Session Source must be one of/);
  assertError(checkReport(mutate(REPORT, '`create-feature@1.6.0`, ', '`create-feature 1.6`, ')), /Skills Ran: "create-feature 1.6"/);
  assertError(checkReport(mutate(REPORT, '| **Fab Repository** | `neekipatel/fab` |', '| **Fab Repository** | fab |')), /Fab Repository must be one value in backticks/);
  assertError(checkReport(mutate(REPORT, '| **Feature** | mcp-authorization |\n', '')), /fields must be/);
  assertError(checkReport(mutate(REPORT, '\n---\n\n## 1. Summary', '\n## 1. Summary')), /add a --- rule/);
});

test('a report without a feature or target repository is allowed', () => {
  let md = mutate(REPORT, '| **Feature** | mcp-authorization |', '| **Feature** | _None_ |');
  const result = checkReport(md);
  assert.equal(result.meta.feature, null);
  assert.deepEqual(messages(result), []);
  md = mutate(REPORT, '| **Target Repository** | `acme/api` |', '| **Target Repository** | _None_ |');
  assertError(checkReport(md), /repo-fix issue needs a Target Repository/);
});

test('sections and root cause headings are fixed', () => {
  assertError(checkReport(mutate(REPORT, '## 7. Not Fixable', '## 7. Judgment Calls')), /subsections must be/);
  assertError(checkReport(mutate(REPORT, '### RC-2: The existing', '### RC-3: The existing')), /expected "### RC-2: \{title\}"/);
  assertError(checkReport(mutate(REPORT, '#### Current Coverage\n\n_None_\n\n### RC-6', '#### Coverage\n\n_None_\n\n### RC-6')), /subsections must be/);
  assertError(checkReport(mutate(REPORT, '### 5.3 Input Clarity', '### 5.3 Was the Input Unclear')), /subsections must be/);
});

test('timeline steps are sequential and skills match the header', () => {
  assertError(checkReport(mutate(REPORT, '| `T3` | `create-tech-plan@1.6.0` | Asked', '| `T9` | `create-tech-plan@1.6.0` | Asked')), /expected ID T3/);
  assertError(checkReport(mutate(REPORT, '| `T2` | `create-tech-plan@1.6.0` |', '| `T2` | `exec-implement@1.6.0` |')), /exec-implement@1.6.0 is not listed in the header's Skills Ran/);
});

test('corrections are quoted, point at real steps, and are all explained', () => {
  assertError(checkReport(mutate(REPORT, '| `C1` | `T5` |', '| `C1` | `T42` |')), /Step T42 does not exist/);
  assertError(checkReport(mutate(REPORT, '| "I liked the domain approch, but the middelware should have went into the middelware folder as it\'s a root level thing." |', '| The user wanted the middleware folder. |')), /the option they chose, in double quotes/);
  let md = mutate(REPORT, '| **Corrections** | `C3` |', '| **Corrections** | _None_ |');
  assertError(checkReport(md), /correction C3 is not explained by any root cause/);
  md = mutate(REPORT, '| **Corrections** | `C3` |', '| **Corrections** | `C3`, `C9` |');
  assertError(checkReport(md), /references C9, which does not exist/);
});

test('root cause categories set evidence and general-rule requirements', () => {
  assertError(checkReport(mutate(REPORT, '| **Category** | skill-compliance |', '| **Category** | skill-bug |')), /Category must be one of/);
  assertError(
    checkReport(mutate(REPORT, '| **Evidence** | `skills/create-tech-plan/SKILL.md:301-317` |', '| **Evidence** | _None_ |')),
    /RC-6: a skill-instructions root cause must cite at least one `path:line`/,
  );
  assertError(
    checkReport(mutate(REPORT, '| **Evidence** | `skills/create-tech-plan/SKILL.md:301-317` |', '| **Evidence** | `skills/create-tech-plan/SKILL.md` |')),
    /must be `path:line` or `path:start-end`/,
  );
  assertError(checkReport(mutate(REPORT, '| **Evidence** | `apps/api/src/AGENTS.md:18` |', '| **Evidence** | _None_ |')), /repo-conventions root cause must cite/);
  assertError(
    checkReport(mutate(REPORT, '#### General Rule\n\n_None_\n\n#### Current Coverage\n\n_None_\n\n## 5.', '#### General Rule\n\nBe careful.\n\n#### Current Coverage\n\n_None_\n\n## 5.')),
    /model-judgment root cause has no durable fix/,
  );
  const noRule = mutate(
    REPORT,
    '#### General Rule\n\nA repository\'s folder AGENTS.md states which kinds of new code belong in each folder, not only what is there today, so a planner can place new files without a human correcting it.',
    '#### General Rule\n\n_None_',
  );
  assertError(checkReport(noRule), /RC-7: state the repo-conventions fix as a General Rule/);
});

test('a root cause already fixed in the current skill needs no fab change', () => {
  const covered = mutate(
    REPORT,
    '#### Current Coverage\n\n_None_\n\n### RC-3',
    '#### Current Coverage\n\nFixed since the run: `skills/create-tech-plan/SKILL.md:283` (Minimal design first).\n\n### RC-3',
  );
  let result = checkReport(covered);
  assert.deepEqual(messages(result), []);
  assert.ok(result.warnings.some((w) => /RC-2 is already fixed in the current skill/.test(w.message)));
  let md = mutate(covered, '| `skills/create-tech-plan/assets/validate_plan_md.mjs` | `RC-2` |', '| `skills/create-tech-plan/assets/validate_plan_md.mjs` | `RC-1` |');
  md = mutate(md, '| `skills/create-tech-plan/SKILL.md` | `RC-1`, `RC-2`, `RC-3`, `RC-6` |', '| `skills/create-tech-plan/SKILL.md` | `RC-1`, `RC-3`, `RC-6` |');
  result = checkReport(md);
  assert.deepEqual(messages(result), []);
  assert.deepEqual(result.warnings, []);
  const prompt = PROMPT.split('\n').filter((l) => !l.startsWith('| `RC-2`')).join('\n');
  assert.deepEqual(messages(checkPrompt(prompt, covered)), []);
});

test('a chosen option can be quoted with a note', () => {
  const md = mutate(
    REPORT,
    '| "I liked the domain approch, but the middelware should have went into the middelware folder as it\'s a root level thing." |',
    '| "auto" (chosen over the recommended option) |',
  );
  assert.deepEqual(messages(checkReport(md)), []);
});

test('model-judgment causes must be listed in Not Fixable', () => {
  const md = mutate(REPORT, '- `RC-8`: reading a memory note too broadly is a judgment error; moving the rule from memory into `AGENTS.md` (RC-7) narrows the room for it, but no instruction can rule it out.', '_None_');
  assertError(checkReport(md), /list RC-8, a model-judgment root cause/);
});

test('fab changes must cover every skill root cause and never target memory', () => {
  let md = mutate(REPORT, '| `skills/create-tech-plan/assets/validate_plan_md.mjs` | `RC-2` |', '| `skills/create-tech-plan/assets/validate_plan_md.mjs` | `RC-1` |');
  md = mutate(md, '| `skills/create-tech-plan/SKILL.md` | `RC-1`, `RC-2`, `RC-3`, `RC-6` |', '| `skills/create-tech-plan/SKILL.md` | `RC-1`, `RC-3`, `RC-6` |');
  assertError(checkReport(md), /RC-2 is skill-compliance, is not fixed in the current skill, and no fab change fixes it/);
  md = mutate(REPORT, '| `skills/create-tech-plan/assets/validate_plan_md.mjs` | `RC-2` |', '| `skills/create-tech-plan/assets/validate_plan_md.mjs` | `RC-2`, `RC-7` |');
  assertError(checkReport(md), /RC-7 is repo-conventions, not a skill root cause/);
  md = mutate(REPORT, '| `skills/create-tech-plan/assets/validate_plan_md.mjs` | `RC-2` |', '| `memory/right-size-structure.md` | `RC-2` |');
  assertError(checkReport(md), /agent-local memory/);
});

test('repo-conventions causes need an AGENTS.md diff, and changes need follow-up issues', () => {
  const start = REPORT.indexOf('```diff');
  const end = REPORT.indexOf('```\n', start + 7) + 4;
  const noDiff = `${REPORT.slice(0, start)}_None_\n${REPORT.slice(end)}`;
  assertError(checkReport(noDiff), /repo-conventions root cause needs a proposed AGENTS.md diff/);
  assertError(checkReport(REPORT.replace('```diff', '```text')), /must be marked ```diff/);
  let md = mutate(REPORT, '| `neekipatel/fab` | fab-fix | `~/.agents/fab/retro/retro-1795930200000-fab-prompt.md` | [neekipatel/fab#35](https://github.com/neekipatel/fab/issues/35) |\n', '');
  assertError(checkReport(md), /add a fab-fix row/);
  md = mutate(REPORT, '| `acme/api` | repo-fix | `~/.agents/fab/retro/retro-1795930200000-repo-issue.md` | Proposed |\n', '');
  assertError(checkReport(md), /add a repo-fix row/);
  md = mutate(REPORT, '| `acme/api` | repo-fix |', '| `neekipatel/fab` | repo-fix |');
  assertError(checkReport(md), /a repo-fix issue is filed in acme\/api/);
  md = mutate(REPORT, 'retro-1795930200000-repo-issue.md` | Proposed |', 'retro-1795930200000-repo-issue.md` | Maybe |');
  assertError(checkReport(md), /Issue must be Proposed, Declined/);
});

test('an input-quality cause without an issue-template change is a warning', () => {
  const start = REPORT.indexOf('Add a required "Out of Scope" textarea');
  const end = REPORT.indexOf('\n\n### 6.4', start);
  const md = `${REPORT.slice(0, start)}_None_${REPORT.slice(end)}`;
  const result = checkReport(md);
  assert.equal(result.valid, true);
  assert.ok(result.warnings.some((w) => /input-quality root cause usually deserves/.test(w.message)));
});

test('placeholders are rejected', () => {
  assertError(checkReport(mutate(REPORT, 'Little. The issue', '{Plain answer.} The issue')), /placeholder \{Plain answer.\}/);
});

test('fab prompt structure, constraints, and re-run check are enforced', () => {
  assertError(checkPrompt(PROMPT.replace('# Factory Fix:', '# Fix:')), /title must start with "# Factory Fix: "/);
  assertError(checkPrompt(mutate(PROMPT, '| **Version That Ran** | 1.6.0 |', '| **Version That Ran** | latest |')), /Version That Ran must look like/);
  assertError(checkPrompt(mutate(PROMPT, '### `skills/create-feature/SKILL.md`', '### skills/create-feature/SKILL.md')), /expected "### `\{path\}`"/);
  assertError(checkPrompt(mutate(PROMPT, '- Keep the skills generic; mention this incident only as a clearly labelled example, with no repository-specific rules.\n', '')), /must include: keep the skills generic/);
  assertError(checkPrompt(mutate(PROMPT, '- Bump the fab version (minor) in `package.json` with `npm version minor --no-git-tag-version`, and update the README.\n', '')), /must include: bump the fab version/);
  let md = mutate(PROMPT, '- Re-run `/create-tech-plan', '- Run `/create-tech-plan');
  md = mutate(md, '- Re-run `/create-feature` on the same issue', '- Run `/create-feature` on the same issue');
  assertError(checkPrompt(md), /must include re-running the failed scenario/);
  assertError(checkPrompt(mutate(PROMPT, '| `RC-4` | skill-instructions |', '| `RC-4` | input-quality |')), /Category must be one of skill-instructions/);
});

test('the fab prompt is cross-checked against the report', () => {
  assertError(checkPrompt(mutate(PROMPT, '| `RC-2` | skill-compliance |', '| `RC-2` | skill-instructions |')), /RC-2 is skill-compliance in the retro report/);
  const withoutRc6 = PROMPT.split('\n').filter((l) => !l.startsWith('| `RC-6`')).join('\n');
  assertError(checkPrompt(withoutRc6), /add RC-6, a skill-instructions root cause/);
  assertError(checkPrompt(mutate(PROMPT, '| `RC-4` | skill-instructions | `skills/create-feature/SKILL.md:32`, ', '| `RC-4` | skill-instructions | ')), /RC-4 must cite the report's evidence skills\/create-feature\/SKILL.md:32/);
  const start = PROMPT.indexOf('### `skills/create-tech-plan/assets/validate_plan_md.mjs`');
  const end = PROMPT.indexOf('### `skills/create-feature/SKILL.md`');
  assertError(checkPrompt(PROMPT.slice(0, start) + PROMPT.slice(end)), /add a section for skills\/create-tech-plan\/assets\/validate_plan_md.mjs/);
  assertError(checkPrompt(mutate(PROMPT, '### `skills/create-feature/SKILL.md`', '### `skills/exec-implement/SKILL.md`')), /skills\/exec-implement\/SKILL.md is not listed in the report's 6.1/);
  assertError(checkPrompt(mutate(PROMPT, '| **Source Issue** | [acme/api#10](https://github.com/acme/api/issues/10) |\n', '')), /add a \*\*Source Issue\*\* row/);
  assertError(checkPrompt(PROMPT, mutate(REPORT, '| **Date** | 2026-11-29 |', '| **Date** | soon |')), /the retro report is invalid/);
});

test('siblingReport maps a fab prompt to its report', () => {
  assert.equal(siblingReport('~/.agents/fab/retro/retro-1795930200000-fab-prompt.md'), path.join('~/.agents/fab/retro', 'retro-1795930200000.md'));
  assert.equal(siblingReport('~/.agents/fab/retro/retro-1795930200001-fab-prompt.md'), path.join('~/.agents/fab/retro', 'retro-1795930200001.md'));
  assert.equal(siblingReport('~/.agents/fab/retro/retro-1795930200000-repo-issue.md'), null);
  assert.equal(siblingReport('thoughts/x/plan.md'), null);
});

test('CLI validates both documents and finds the sibling report', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'retro-cli-'));
  try {
    const report = path.join(dir, 'retro-1795930200000.md');
    const prompt = path.join(dir, 'retro-1795930200000-fab-prompt.md');
    copyFileSync(REPORT_PATH, report);
    copyFileSync(PROMPT_PATH, prompt);
    let run = spawnSync(process.execPath, [CLI, report], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /valid \(retro report; 8 root causes\)/);
    run = spawnSync(process.execPath, [CLI, prompt, '--json'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.equal(JSON.parse(run.stdout).meta.report_checked, true);
    run = spawnSync(process.execPath, [CLI, PROMPT_PATH], { encoding: 'utf8' });
    assert.equal(run.status, 2);
    assert.match(run.stderr, /cannot find the retro report/);
    run = spawnSync(process.execPath, [CLI, PROMPT_PATH, '--no-report'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    run = spawnSync(process.execPath, [CLI], { encoding: 'utf8' });
    assert.equal(run.status, 2);
    run = spawnSync(process.execPath, [CLI, path.join(dir, 'missing.md')], { encoding: 'utf8' });
    assert.equal(run.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
