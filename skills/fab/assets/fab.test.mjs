import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { DEFAULT_FACTORY, KEYS, factoryGraph, findFactory, loadFactory, renderShellCommand, renderTemplate, validateFactory } from './factory.mjs';
import { kebab, mergeLedgers, parseLedger, readField, renderLedger } from './state.mjs';
import { parseYaml } from './yaml.mjs';

const ASSET_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(ASSET_DIR, 'fab.mjs');
const FAKE_GH = path.join(ASSET_DIR, 'testdata', 'fake_gh.mjs');
const ISSUE = 'https://github.com/acme/api/issues/27';
const DIR = 'thoughts/password-reset';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const issueRow = (linked) => (linked ? `| **GitHub Issue** | [acme/api#27](${ISSUE}) |\n` : '');
const prd = (status, version = '0.1', linked = false) => `# PRD: Password Reset

| Field | Value |
|---|---|
| **Feature** | Password Reset |
| **Version** | ${version} |
| **Status** | ${status} |
${issueRow(linked)}
---

## 12. Open Questions
`;
const plan = (status, version = '0.1', linked = false) => `# Plan: Password reset — Email link

| Field | Value |
|---|---|
| **Plan ID** | PLAN-20261202-001 |
| **Feature** | password-reset |
| **Version** | ${version} |
| **Status** | ${status} |
${issueRow(linked)}
---

## 1. Analysis
`;
const evidence = (status, version, planVersion, linked = false) => `# Evidence: Password reset

| Field | Value |
|---|---|
| **Feature** | password-reset |
| **Plan Version** | ${planVersion} |
| **Version** | ${version} |
| **Status** | ${status} |
${issueRow(linked)}
---

## 3. Summary

| Field | Value |
|---|---|
| **Evidence Complete** | ${status === 'Ready' ? 'Yes' : 'No'} |
`;
// `progress` holds the per-stage values of the four execution stages; leave it
// out for an old-format state, which has none.
const execState = (status, planVersion = '0.3', evidenceVersion = '0.2', progress = undefined) => `${JSON.stringify({
  schema_version: 2,
  status,
  ...(progress ? { progress } : {}),
  plan: { version: planVersion },
  inputs: { evidence: { version: evidenceVersion } },
  repository: { branch: 'feat/password-reset' },
}, null, 2)}\n`;
const progress = (implement = 'pending', agentsMd = 'pending', review = 'pending') => ({ implement, agents_md: agentsMd, review });

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'fab-test-'));
  const repo = path.join(root, 'repo');
  const bin = path.join(root, 'bin');
  mkdirSync(repo);
  mkdirSync(bin);
  const shim = path.join(bin, 'gh');
  writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_GH}" "$@"\n`);
  chmodSync(shim, 0o755);
  const ghState = path.join(root, 'gh-state.json');
  const world = {
    root,
    repo,
    gh: { artifacts: [], prs: {}, calls: [] },
    write(rel, text) {
      const file = path.join(repo, rel);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
    },
    read(rel) {
      return readFileSync(path.join(repo, rel), 'utf8');
    },
    artifact(name, body) {
      const existing = world.gh.artifacts.find((a) => a.name === name);
      if (existing) existing.body = body;
      else world.gh.artifacts.push({ number: world.gh.artifacts.length + 1, name, body, html_url: `${ISSUE}/artifacts/${world.gh.artifacts.length + 1}` });
    },
    run(...args) {
      writeFileSync(ghState, JSON.stringify(world.gh));
      const result = spawnSync(process.execPath, [CLI, ...args, '--repo-root', repo, '--by', 'tester'], {
        encoding: 'utf8',
        env: {
          ...process.env,
          HOME: root, // keep the user's own ~/.agents/fab/factory.yaml out of the tests
          GH_BIN: shim,
          FAKE_GH_STATE: ghState,
          FAB_TRUST_FILE: path.join(root, 'trust.json'),
          PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        },
      });
      world.gh = JSON.parse(readFileSync(ghState, 'utf8'));
      return result;
    },
    json(...args) {
      const result = world.run(...args, '--json');
      assert.equal(result.status, 0, `${args.join(' ')} failed: ${result.stdout}${result.stderr}`);
      return JSON.parse(result.stdout);
    },
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
  return world;
}

function withWorld(fn) {
  return () => {
    const world = setup();
    try {
      fn(world);
    } finally {
      world.cleanup();
    }
  };
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

test('readField reads header rows, later bold rows, JSON paths, and front matter', () => {
  const doc = evidence('Blocked', '0.2', '0.3');
  assert.equal(readField(doc, 'Status'), 'Blocked');
  assert.equal(readField(doc, 'plan version'), '0.3');
  assert.equal(readField(doc, 'Evidence Complete'), 'No');
  assert.equal(readField(doc, 'Missing'), null);
  assert.equal(readField(execState('completed'), 'repository.branch'), 'feat/password-reset');
  assert.equal(readField('---\nstatus: done\nmeta:\n  owner: x\n---\n# Doc\n', 'meta.owner'), 'x');
  assert.equal(readField('# T\n\n| Field | Value |\n|---|---|\n| Version | `1.10` |\n', 'Version'), '1.10');
  // A plain (non-bold) row after the header is data, not a field.
  assert.equal(readField('# T\n\n## Body\n\n| Status | broken |\n', 'Status'), null);
});

test('kebab matches create-feature feature ids', () => {
  assert.equal(kebab('Workspace Invites'), 'workspace-invites');
  assert.equal(kebab('  Password Reset (v2) '), 'password-reset-v2');
});

test('templates substitute known tokens and keep literal braces', () => {
  const resolve = (token) => ({ id: 'x', 'plan.Version': '0.2' })[token] ?? null;
  assert.equal(renderTemplate('v{plan.Version} {{literal}} {a: .b}', resolve).text, 'v0.2 {literal} {a: .b}');
  assert.deepEqual(renderTemplate('{unknown.Field}', resolve).missing, ['unknown.Field']);
  assert.equal(renderTemplate('for {issue}?', resolve, { missingText: '(unknown)' }).text, 'for (unknown)?');
});

test('run commands receive values through environment variables, never as shell syntax', () => {
  const resolve = (token) => ({ a: 'feat/x', b: 'x$(touch pwned)y', 'skill:exec-implement': '/p q' })[token] ?? null;
  const rendered = renderShellCommand('{skill:exec-implement}/run.mjs {a} --search "{b} in:title" --jq \'.[0]\'', resolve);
  assert.equal(rendered.text, '"${FAB_1}"/run.mjs "${FAB_2}" --search "${FAB_3} in:title" --jq \'.[0]\'');
  assert.deepEqual(rendered.env, { FAB_1: '/p q', FAB_2: 'feat/x', FAB_3: 'x$(touch pwned)y' });
});

test('ledger renders, parses, and merges by event id', () => {
  const base = { schema: 'fab/run/v1', factory: 'f', id: 'x', issue: ISSUE, factory_sha256: null, events: [] };
  const e1 = { id: 'a', type: 'gate', at: '2026-12-01T10:00:00.000Z', by: 'me', stage: 'plan', gate: 'plan-review', answer: 'revise', feedback: 'Use | pipes\nand lines', fingerprints: { plan: 'h' }, versions: { plan: '0.1' } };
  const e2 = { id: 'b', type: 'route', at: '2026-12-02T10:00:00.000Z', by: 'me', stage: 'start', to: 'plan', reason: null, fingerprints: {}, versions: {} };
  const text = renderLedger({ ...base, events: [e1] });
  assert.match(text, /\| \*\*GitHub Issue\*\* \| \[acme\/api#27\]/);
  assert.match(text, /revise: Use \\\| pipes and lines/);
  assert.deepEqual(parseLedger(text).events, [e1]);
  const merged = mergeLedgers({ ...base, events: [e2] }, { ...base, events: [e1, e2] });
  assert.deepEqual(merged.events.map((e) => e.id), ['a', 'b']);
  assert.throws(() => parseLedger('# nothing here'), /no "## Data" JSON block/);
});

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

test('the bundled factory is valid', () => {
  const result = loadFactory(DEFAULT_FACTORY);
  assert.deepEqual(result.errors, []);
  assert.deepEqual([...result.factory.stages.keys()], ['feature', 'plan', 'evidence', 'implement', 'agents-md', 'review', 'evidence-capture', 'pull-request']);
  assert.deepEqual([...result.factory.gates.keys()], ['prd-review', 'plan-review']);
});

const minimal = () => ({
  schemaVersion: 'fab/v1',
  name: 'mini',
  start: 'spec',
  stages: {
    spec: { skill: 'create-feature', outputs: { spec: '{dir}/spec.md' }, done: [{ output: 'spec', field: 'Status', is: 'Ready' }], to: 'build' },
    build: { skill: 'exec-implement', done: { run: 'true' }, to: 'end' },
  },
});

test('a minimal factory needs no workItem block', () => {
  const result = validateFactory(minimal());
  assert.deepEqual(result.errors, []);
  assert.equal(result.factory.workItem.dir, 'thoughts/{feature_id}');
});

test('validation reports structural mistakes', () => {
  const cases = [
    [(f) => { f.extra = 1; }, '(root).extra', /unknown key/],
    [(f) => { f.schemaVersion = 'v1'; }, 'schemaVersion', /must be fab\/v1/],
    [(f) => { delete f.stages.spec.done; }, 'stages.spec.done', /is required/],
    [(f) => { f.stages.spec.to = 'nowhere'; }, 'stages.spec.to', /unknown stage "nowhere"/],
    [(f) => { f.stages.spec.done = ['The spec looks good']; }, 'stages.spec.done[0]', /only allowed in `to`/],
    [(f) => { f.stages.spec.done = [{ output: 'nope', exists: true }]; }, 'stages.spec.done[0].output', /unknown output "nope"/],
    [(f) => { f.stages.spec.gates = { review: { prompt: 'ok?', answers: ['approve', 'reject'] } }; }, 'stages.spec.gates.review.answers', /answer "reject" has no route/],
    [(f) => { f.stages.spec.gates = { review: { prompt: 'v{spec.Version} {bogus}' } }; }, 'stages.spec.gates.review.prompt', /unknown template value \{bogus\}/],
    [(f) => { f.stages.build.outputs = { spec: 'x.md' }; }, 'stages.build.outputs.spec', /already used by stage spec/],
    [(f) => { f.stages.orphan = { skill: 'x', done: { run: 'true' }, to: 'end' }; }, 'stages.orphan', /not reachable/],
    [(f) => { f.start = [{ stage: 'spec', when: { gate: 'g', answer: 'approve' } }]; }, 'start[0].when', /only allowed in a stage's `to`/],
    [(f) => { f.workItem = { dir: 'thoughts/fixed' }; }, 'workItem.dir', /must contain \{feature_id\}/],
    [(f) => { f.stages.spec.to = [{ stage: 'build' }]; }, 'stages.spec.to[0].when', /is required in a conditional list/],
    [(f) => { f.stages.spec.rework = [{ stage: 'spec', when: { output: 'spec', exists: true } }]; }, 'stages.spec.rework[0].stage', /earlier stage/],
    [(f) => { f.stages.spec.rework = [{ stage: 'build', when: { output: 'spec', exists: true } }]; }, 'stages.spec.rework[0].stage', /build does not come before spec/],
    [(f) => { f.stages.spec.outputs = { spec: '{dir}/{issue}.md' }; }, 'stages.spec.outputs.spec.path', /can use only \{feature_id\} and \{dir\}, not \{issue\}/],
    [(f) => { f.stages.build.done = { run: "gh pr list --jq '.[] | select(.id == \"{id}\")'" }; }, 'stages.build.done.run', /\{id\} is inside single quotes/],
    [(f) => { f.stages.spec.args = []; }, 'stages.spec.args', /non-empty list/],
  ];
  for (const [mutate, where, pattern] of cases) {
    const raw = minimal();
    mutate(raw);
    const { errors } = validateFactory(raw);
    assert.ok(errors.some((e) => e.path === where && pattern.test(e.message)), `${where} ${pattern}: got ${JSON.stringify(errors)}`);
  }
});

test('factory.schema.json allows exactly the keys the validator allows', () => {
  const schema = JSON.parse(readFileSync(path.join(ASSET_DIR, 'factory.schema.json'), 'utf8'));
  const keys = (def) => Object.keys(def.properties).sort();
  assert.deepEqual(keys(schema), [...KEYS.factory].sort());
  assert.deepEqual(keys(schema.$defs.workItem), [...KEYS.workItem].sort());
  assert.deepEqual(keys(schema.$defs.stage), [...KEYS.stage].sort());
  assert.deepEqual(keys(schema.$defs.gate), [...KEYS.gate].sort());
  assert.deepEqual(keys(schema.$defs.output.oneOf[1]), [...KEYS.output].sort());
  assert.deepEqual(keys(schema.$defs.rework), [...KEYS.rework].sort());
  assert.deepEqual(keys(schema.$defs.fieldCheck), [...KEYS.fieldCheck].sort());
  assert.deepEqual(keys(schema.$defs.existsCheck), [...KEYS.existsCheck].sort());
  assert.deepEqual(keys(schema.$defs.runCheck), [...KEYS.runCheck].sort());
  assert.deepEqual(keys(schema.$defs.gateCondition), [...KEYS.gateCondition].sort());
  assert.deepEqual(keys(schema.$defs.stage.properties.model), [...KEYS.model].sort());
});

test('QA-001-S01 a stage model mapping for both CLIs validates and is kept on the stage', () => {
  const raw = minimal();
  raw.stages.spec.model = { claude: 'sonnet', opencode: 'anthropic/claude-sonnet-5-5' };
  const { errors, factory } = validateFactory(raw);
  assert.deepEqual(errors, []);
  assert.deepEqual(factory.stages.get('spec').model, { claude: 'sonnet', opencode: 'anthropic/claude-sonnet-5-5' });
  assert.equal(factory.stages.get('build').model, null);
});

test('QA-001-S02 a stage model naming only claude validates with only that entry', () => {
  const raw = minimal();
  raw.stages.spec.model = { claude: 'haiku' };
  const { errors, factory } = validateFactory(raw);
  assert.deepEqual(errors, []);
  assert.deepEqual(factory.stages.get('spec').model, { claude: 'haiku' });
});

test('QA-001-S03 invalid stage model shapes name the stage and model field', () => {
  const cases = [
    [{ claude: '' }, 'stages.spec.model.claude', /must be a non-empty string/],
    [{ claude: 'sonnet', codex: 'gpt' }, 'stages.spec.model.codex', /unknown key \(allowed: claude, opencode\)/],
    [{}, 'stages.spec.model', /must be a mapping with at least one of: claude, opencode/],
    ['sonnet', 'stages.spec.model', /must be a mapping with at least one of: claude, opencode/],
  ];
  for (const [model, where, pattern] of cases) {
    const raw = minimal();
    raw.stages.spec.model = model;
    const { errors } = validateFactory(raw);
    assert.ok(errors.some((e) => e.path === where && pattern.test(e.message)), `${JSON.stringify(model)}: got ${JSON.stringify(errors)}`);
  }
});

test('QA-001-S05 the bundled factory is valid and sets no stage model', () => {
  const { errors, factory } = loadFactory(DEFAULT_FACTORY);
  assert.deepEqual(errors, []);
  for (const stage of factory.stages.values()) assert.equal(stage.model, null, stage.name);
});

test('the authoring guide examples are valid factories', () => {
  const guide = readFileSync(path.join(ASSET_DIR, '..', 'references', 'authoring.md'), 'utf8');
  const blocks = [...guide.matchAll(/```yaml\n([\s\S]*?)```/g)].map((m) => m[1]).filter((b) => b.includes('schemaVersion: fab/v1'));
  assert.ok(blocks.length >= 3, 'expected at least three complete example factories');
  for (const block of blocks) {
    const { errors } = validateFactory(parseYaml(block));
    assert.deepEqual(errors, [], block);
  }
});

test('graph draws gates, rework, and end', () => {
  const graph = factoryGraph(loadFactory(DEFAULT_FACTORY).factory);
  assert.match(graph, /s_gate_plan_review\{\{"plan-review"\}\}/);
  assert.match(graph, /s_gate_plan_review -->\|revise\| s_plan/);
  assert.match(graph, /s_evidence -\.->\|"rework: /);
  assert.match(graph, /s_pull_request --> fab_end/);
});

// ---------------------------------------------------------------------------
// The default factory, local only
// ---------------------------------------------------------------------------

test('walks the default factory from a Draft PRD to the pull request', withWorld((w) => {
  w.write(`${DIR}/prd.md`, prd('Draft'));
  let s = w.json('status', 'password-reset');
  assert.equal(s.current.stage, 'feature');
  assert.equal(s.current.action, 'continue');
  assert.match(s.current.failing[0], /prd\.md Status is Draft, needs Ready/);
  assert.equal(s.current.args, `${DIR}/prd.md`); // create-feature takes no feature_id: the first args alternative that resolves
  assert.equal(s.current.review_gate, 'prd-review'); // the gate, not the skill, asks the user to sign off
  assert.match(s.display, /● feature .*prd\.md v0\.1 Draft.*← here/);

  // Ready PRD: the PRD gate opens.
  w.write(`${DIR}/prd.md`, prd('Ready', '0.2'));
  s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.action, s.current.gate, s.current.answers], ['gate', 'prd-review', ['approve', 'revise']]);
  assert.match(s.current.prompt, /prd\.md v0\.2/);

  // Gate answers are validated.
  let r = w.run('record', 'gate', 'password-reset', 'plan-review', 'approve');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /plan-review is not waiting for an answer; fab is at: gate feature prd-review\. To send an approved stage back, run its skill as a revision; the new output version reopens the gate\./);
  r = w.run('record', 'gate', 'password-reset', 'prd-review', 'revise');
  assert.match(r.stderr, /needs --feedback/);

  w.json('record', 'gate', 'password-reset', 'prd-review', 'approve');
  assert.match(w.read(`${DIR}/factory-run.md`), /\| feature \| gate prd-review \| approve \| tester \| prd v0\.2 \|/);
  s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.stage, s.current.action, s.current.skill], ['plan', 'start', 'create-tech-plan']);

  // Plan review: revise sends feedback back to the plan stage.
  w.write(`${DIR}/plan.md`, plan('Ready', '0.1'));
  s = w.json('status', 'password-reset');
  assert.equal(s.current.gate, 'plan-review');
  w.json('record', 'gate', 'password-reset', 'plan-review', 'revise', '--feedback', 'Drop the cache layer');
  s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.stage, s.current.action, s.current.feedback], ['plan', 'revise', 'Drop the cache layer']);

  // The revised plan reopens the gate and says what changed.
  w.write(`${DIR}/plan.md`, plan('Ready', '0.2'));
  s = w.json('status', 'password-reset');
  assert.equal(s.current.action, 'gate');
  assert.deepEqual(s.current.stale.changed, [{ output: 'plan', from: '0.1', to: '0.2' }]);
  w.json('record', 'gate', 'password-reset', 'plan-review', 'approve');
  s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.stage, s.current.action], ['evidence', 'start']);

  // Evidence blocked against the current plan: rework goes back to the plan.
  w.write(`${DIR}/evidence.md`, evidence('Blocked', '0.1', '0.2'));
  s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.stage, s.current.action, s.current.from], ['plan', 'revise', 'evidence']);
  assert.match(s.current.feedback, /evidence\.md v0\.1\) is Blocked/);

  // The plan is revised, so the plan gate asks again before anything else.
  w.write(`${DIR}/plan.md`, plan('Ready', '0.3'));
  s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.stage, s.current.action], ['plan', 'gate']);
  w.json('record', 'gate', 'password-reset', 'plan-review', 'approve');

  // The evidence plan now refers to an old plan version: rerun it, no rework.
  s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.stage, s.current.action], ['evidence', 'continue']);
  assert.match(s.current.failing.join(' '), /Plan Version is 0\.2, needs 0\.3/);

  w.write(`${DIR}/evidence.md`, evidence('Ready', '0.2', '0.3'));
  s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.stage, s.current.action], ['implement', 'start']);
  assert.equal(s.current.review_gate, null);
  w.write(`${DIR}/execution-state.yml`, execState('in_progress', '0.3', '0.2', progress('in_progress')));
  s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.stage, s.current.action], ['implement', 'continue']);

  // Each execution stage is done when its own progress value is done; the later
  // stages declare no outputs, so an unfinished one starts.
  w.write(`${DIR}/execution-state.yml`, execState('in_progress', '0.3', '0.2', progress('done')));
  s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.stage, s.current.action, s.current.skill], ['agents-md', 'start', 'exec-agents-md']);
  w.write(`${DIR}/execution-state.yml`, execState('in_progress', '0.3', '0.2', progress('done', 'done')));
  s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.stage, s.current.action, s.current.skill], ['review', 'start', 'exec-review']);
  w.write(`${DIR}/execution-state.yml`, execState('in_progress', '0.3', '0.2', progress('done', 'done', 'done')));
  s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.stage, s.current.action, s.current.skill], ['evidence-capture', 'start', 'exec-evidence']);

  // No pull request yet: the run check fails, so the PR stage starts.
  w.write(`${DIR}/execution-state.yml`, execState('completed', '0.3', '0.2', progress('done', 'done', 'done')));
  s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.stage, s.current.action], ['pull-request', 'start']);
  assert.match(s.current.failing[0], /`gh pr view feat\/password-reset --json isDraft --jq \.isDraft` exited 1/);

  w.gh.prs['feat/password-reset'] = { isDraft: true };
  s = w.json('status', 'password-reset');
  assert.equal(s.current.action, 'start');
  w.gh.prs['feat/password-reset'] = { isDraft: false };
  s = w.json('status', 'password-reset');
  assert.equal(s.done, true);
  assert.match(s.display, /Next: done/);
}));

test('a PRD change after the plan was approved reopens the PRD gate first', withWorld((w) => {
  w.write(`${DIR}/prd.md`, prd('Ready', '0.2'));
  w.json('record', 'gate', 'password-reset', 'prd-review', 'approve');
  w.write(`${DIR}/plan.md`, plan('Ready', '0.1'));
  w.json('record', 'gate', 'password-reset', 'plan-review', 'approve');
  assert.equal(w.json('status', 'password-reset').current.stage, 'evidence');

  w.write(`${DIR}/prd.md`, prd('Ready', '0.3'));
  const s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.stage, s.current.gate], ['feature', 'prd-review']);
  w.json('record', 'gate', 'password-reset', 'prd-review', 'approve');
  // The plan was approved against PRD v0.2, so its gate asks again too.
  const next = w.json('status', 'password-reset');
  assert.deepEqual([next.current.gate, next.current.stale.changed], ['plan-review', [{ output: 'prd', from: '0.2', to: '0.3' }]]);
}));

test('an approved stage is sent back by revising its output, never by a new gate answer', withWorld((w) => {
  w.write(`${DIR}/prd.md`, prd('Ready', '0.2'));
  w.json('record', 'gate', 'password-reset', 'prd-review', 'approve');
  w.write(`${DIR}/plan.md`, plan('Ready', '0.1'));
  w.json('record', 'gate', 'password-reset', 'plan-review', 'approve');
  assert.equal(w.json('status', 'password-reset').current.stage, 'evidence');

  // A later stage finds a defect in the approved PRD: recording a new answer is refused, with the route to take.
  const r = w.run('record', 'gate', 'password-reset', 'prd-review', 'revise', '--feedback', 'the PRD counts 13 skills but lists 12');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /prd-review is not waiting for an answer; fab is at: start evidence\. To send an approved stage back, run its skill as a revision; the new output version reopens the gate\./);

  // Rerunning the feature stage's skill as a revision bumps the PRD version, which reopens its gate as changed.
  w.write(`${DIR}/prd.md`, prd('Ready', '0.3'));
  const s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.stage, s.current.action, s.current.gate], ['feature', 'gate', 'prd-review']);
  assert.deepEqual(s.current.stale.changed, [{ output: 'prd', from: '0.2', to: '0.3' }]);
}));

test('a new work item from a description starts at the first stage', withWorld((w) => {
  const s = w.json('status', '--new', '--description', 'Let users reset their password');
  assert.deepEqual([s.current.stage, s.current.action, s.current.args], ['feature', 'start', 'Let users reset their password']);
  assert.match(s.current.skill_path, /create-feature\/SKILL\.md$/);
}));

test('list shows each work item and where it is', withWorld((w) => {
  w.write(`${DIR}/prd.md`, prd('Draft'));
  w.write('thoughts/other/prd.md', prd('Ready'));
  w.write('thoughts/notes/readme.txt', 'not a work item');
  const rows = w.json('list');
  assert.deepEqual(rows.map((r) => [r.id, r.stage, r.action, r.gate]), [
    ['other', 'feature', 'gate', 'prd-review'],
    ['password-reset', 'feature', 'continue', null],
  ]);
}));

// ---------------------------------------------------------------------------
// Linked to a GitHub issue
// ---------------------------------------------------------------------------

test('an issue resumes from its artifacts even with no local files', withWorld((w) => {
  w.artifact('prd.md', prd('Draft', '0.2', true));
  const s = w.json('status', ISSUE);
  assert.equal(s.work_item.id, 'password-reset');
  assert.match(s.work_item.resolved_from, /Feature of the issue's prd\.md/);
  assert.deepEqual([s.current.stage, s.current.action, s.current.args], ['feature', 'continue', ISSUE]);
  assert.equal(s.stages[0].outputs[0].source, 'issue');
}));

test('an issue with no artifacts yet starts the first stage with the issue', withWorld((w) => {
  const s = w.json('status', 'acme/api#27');
  assert.equal(s.work_item.id, null);
  assert.deepEqual([s.current.stage, s.current.action, s.current.args], ['feature', 'start', ISSUE]);
}));

test('a local copy that differs from the issue is reconciled first', withWorld((w) => {
  w.artifact('prd.md', prd('Ready', '0.2', true));
  w.write(`${DIR}/prd.md`, prd('Ready', '0.3', true));
  let s = w.json('status', ISSUE);
  assert.deepEqual([s.current.stage, s.current.action], ['feature', 'reconcile']);
  assert.deepEqual(s.current.drift, [{ output: 'prd', path: `${DIR}/prd.md`, drift: 'differs' }]);

  // Linked locally but never uploaded counts as drift too.
  w.gh.artifacts = [];
  s = w.json('status', 'password-reset');
  assert.equal(s.work_item.issue, ISSUE);
  assert.deepEqual([s.current.action, s.current.drift[0].drift], ['reconcile', 'local-only']);
}));

test('gate answers are mirrored to the issue and found from another checkout', withWorld((w) => {
  w.artifact('prd.md', prd('Ready', '0.2', true));
  w.write(`${DIR}/prd.md`, prd('Ready', '0.2', true));
  const recorded = w.json('record', 'gate', ISSUE, 'prd-review', 'approve');
  assert.equal(recorded.issue_artifact.action, 'created');
  const ledger = w.gh.artifacts.find((a) => a.name === 'factory-run.md');
  assert.ok(ledger);
  assert.equal(parseLedger(ledger.body).events[0].gate, 'prd-review');

  // A second checkout with no local files sees the approval.
  rmSync(path.join(w.repo, 'thoughts'), { recursive: true });
  const s = w.json('status', ISSUE);
  assert.match(s.work_item.resolved_from, /factory-run\.md/);
  assert.deepEqual([s.current.stage, s.current.action], ['plan', 'start']);

  // The next answer merges with the issue's ledger and updates it in place.
  w.artifact('plan.md', plan('Ready', '0.1', true));
  const again = w.json('record', 'gate', ISSUE, 'plan-review', 'approve');
  assert.equal(again.issue_artifact.action, 'updated');
  const events = parseLedger(w.gh.artifacts.find((a) => a.name === 'factory-run.md').body).events;
  assert.deepEqual(events.map((e) => e.gate), ['prd-review', 'plan-review']);
  assert.deepEqual(parseLedger(w.read(`${DIR}/factory-run.md`)).events.map((e) => e.gate), ['prd-review', 'plan-review']);
}));

test('an unavailable artifacts API falls back to local files with a warning', withWorld((w) => {
  w.gh.artifacts = null;
  w.write(`${DIR}/prd.md`, prd('Draft', '0.1', true));
  const s = w.json('status', 'password-reset');
  assert.equal(s.current.action, 'continue');
  assert.match(s.warnings.join(' '), /could not read the issue's artifacts/);
  w.write(`${DIR}/prd.md`, prd('Ready', '0.1', true));
  const r = w.json('record', 'gate', 'password-reset', 'prd-review', 'approve', '--local');
  assert.equal(r.issue_artifact.action, 'skipped');
}));

test('a pending revise can be replaced by a new answer', withWorld((w) => {
  w.write(`${DIR}/prd.md`, prd('Ready', '0.2'));
  w.json('record', 'gate', 'password-reset', 'prd-review', 'revise', '--feedback', 'Shorter');
  assert.equal(w.json('status', 'password-reset').current.action, 'revise');
  // The reviewer changes their mind before anything was revised.
  w.json('record', 'gate', 'password-reset', 'prd-review', 'approve');
  const s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.stage, s.current.action], ['plan', 'start']);
}));

test('an execution of an older plan does not count as done', withWorld((w) => {
  w.write(`${DIR}/prd.md`, prd('Ready', '0.2'));
  w.json('record', 'gate', 'password-reset', 'prd-review', 'approve');
  w.write(`${DIR}/plan.md`, plan('Ready', '0.3'));
  w.json('record', 'gate', 'password-reset', 'plan-review', 'approve');
  w.write(`${DIR}/evidence.md`, evidence('Ready', '0.2', '0.3'));
  w.write(`${DIR}/execution-state.yml`, execState('completed', '0.1', '0.2', progress('done', 'done', 'done')));
  const s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.stage, s.current.action], ['implement', 'continue']);
  assert.match(s.current.failing.join(' '), /plan\.version is 0\.1, needs 0\.3/);
}));

// ---------------------------------------------------------------------------
// The four execution stages of the default factory (QA-002)
// ---------------------------------------------------------------------------

// An approved PRD v0.2, an approved plan v0.3, and a Ready evidence plan v0.2.
function readyToExecute(w) {
  w.write(`${DIR}/prd.md`, prd('Ready', '0.2'));
  w.json('record', 'gate', 'password-reset', 'prd-review', 'approve');
  w.write(`${DIR}/plan.md`, plan('Ready', '0.3'));
  w.json('record', 'gate', 'password-reset', 'plan-review', 'approve');
  w.write(`${DIR}/evidence.md`, evidence('Ready', '0.2', '0.3'));
}

test('QA-002-S01 the bundled factory validates with the four execution stages and no execute', withWorld((w) => {
  const v = w.json('validate');
  assert.equal(v.valid, true);
  assert.equal(v.source, 'default');
  assert.deepEqual(v.errors, []);
  const names = v.stages.map((stage) => stage.name);
  assert.deepEqual(names.slice(names.indexOf('evidence') + 1), ['implement', 'agents-md', 'review', 'evidence-capture', 'pull-request']);
  assert.ok(!names.includes('execute'));
  assert.deepEqual(v.stages.slice(3, 7).map((stage) => [stage.skill, Boolean(stage.skill_path)]), [
    ['exec-implement', true], ['exec-agents-md', true], ['exec-review', true], ['exec-evidence', true],
  ]);
}));

test('QA-002-S02 status resumes at the first unfinished execution stage', withWorld((w) => {
  readyToExecute(w);
  w.write(`${DIR}/execution-state.yml`, execState('in_progress', '0.3', '0.2', progress('done', 'pending', 'pending')));
  const s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.stage, s.current.action, s.current.skill], ['agents-md', 'start', 'exec-agents-md']);
  assert.match(s.current.failing.join(' '), /progress\.agents_md/);
}));

test('QA-002-S03 a completed state with matching versions advances to the pull request stage', withWorld((w) => {
  readyToExecute(w);
  w.write(`${DIR}/execution-state.yml`, execState('completed', '0.3', '0.2', progress('done', 'done', 'done')));
  const s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.stage, s.current.action], ['pull-request', 'start']);
}));

test('QA-002-S04 a state from an older plan version leaves implement unfinished', withWorld((w) => {
  readyToExecute(w);
  w.write(`${DIR}/execution-state.yml`, execState('in_progress', '0.1', '0.2', progress('done', 'pending', 'pending')));
  const s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.stage, s.current.action], ['implement', 'continue']);
  assert.match(s.current.failing.join(' '), /plan\.version is 0\.1, needs 0\.3/);
  assert.doesNotMatch(s.current.failing.join(' '), /progress\.implement/);
}));

test('QA-002-S05 an old-format state with no progress does not count as done', withWorld((w) => {
  readyToExecute(w);
  w.write(`${DIR}/execution-state.yml`, execState('completed'));
  const s = w.json('status', 'password-reset');
  assert.equal(s.current.stage, 'implement');
  assert.notEqual(s.current.stage, 'pull-request');
  assert.match(s.current.failing.join(' '), /progress\.implement/);
}));

test('QA-002 FR-4 a claude model on agents-md in a repository copy of the bundled factory is reported by status', withWorld((w) => {
  const bundled = readFileSync(DEFAULT_FACTORY, 'utf8');
  const copy = bundled.replace('    skill: exec-agents-md\n', '    skill: exec-agents-md\n    model: { claude: sonnet }\n');
  assert.notEqual(copy, bundled);
  w.write('.agents/factory.yaml', copy);
  const v = w.json('validate');
  assert.deepEqual([v.valid, v.source, v.errors], [true, 'repository', []]);
  w.json('trust'); // the copy keeps the pull-request run check
  readyToExecute(w);
  w.write(`${DIR}/execution-state.yml`, execState('in_progress', '0.3', '0.2', progress('done')));
  let s = w.json('status', 'password-reset');
  assert.equal(s.factory.source, 'repository');
  assert.deepEqual([s.current.stage, s.current.model], ['agents-md', { claude: 'sonnet' }]);
  // The next stage sets no model.
  w.write(`${DIR}/execution-state.yml`, execState('in_progress', '0.3', '0.2', progress('done', 'done')));
  s = w.json('status', 'password-reset');
  assert.deepEqual([s.current.stage, s.current.model], ['review', null]);
}));

test('the approved answer wins over approvedWhen, and approvedWhen answers when nobody has', withWorld((w) => {
  w.write('.agents/factory.yaml', `schemaVersion: fab/v1
name: auto
start: spec
stages:
  spec:
    skill: create-feature
    outputs:
      spec: "{dir}/spec.md"
    done:
      - { output: spec, exists: true }
    gates:
      review:
        prompt: Approve?
        approvedWhen: { output: spec, field: Approved By, is: lead }
    to: end
`);
  w.write('thoughts/x/spec.md', '# Spec\n\n| Field | Value |\n|---|---|\n| **Approved By** | lead |\n');
  assert.equal(w.json('status', 'x').done, true);
  w.write('thoughts/x/spec.md', '# Spec\n\n| Field | Value |\n|---|---|\n| **Approved By** | nobody |\n');
  assert.equal(w.json('status', 'x').current.gate, 'review');
  w.json('record', 'gate', 'x', 'review', 'revise', '--feedback', 'More detail');
  w.write('thoughts/x/spec.md', '# Spec\n\n| Field | Value |\n|---|---|\n| **Approved By** | nobody |\n\nMore detail.\n');
  // The revised file reopens the gate; the person's revise for the old file no longer applies.
  assert.equal(w.json('status', 'x').current.action, 'gate');
}));

const modelFactory = (specModel) => `schemaVersion: fab/v1
name: models
start: spec
stages:
  spec:
    skill: create-feature
${specModel}
    outputs:
      spec: "{dir}/spec.md"
    done:
      - { output: spec, exists: true }
    to: build
  build:
    skill: exec-implement
    outputs:
      build: "{dir}/build.md"
    done:
      - { output: build, exists: true }
    to: end
`;

test('QA-001-S04 status reports the current stage model, or null when it sets none', withWorld((w) => {
  w.write('.agents/factory.yaml', modelFactory('    model:\n      claude: sonnet\n      opencode: anthropic/claude-sonnet-5-5'));
  let s = w.json('status', 'x');
  assert.equal(s.current.stage, 'spec');
  assert.deepEqual(s.current.model, { claude: 'sonnet', opencode: 'anthropic/claude-sonnet-5-5' });
  w.write('thoughts/x/spec.md', '# Spec\n');
  s = w.json('status', 'x');
  assert.equal(s.current.stage, 'build');
  assert.equal(s.current.model, null);
}));

test('QA-001-S02 status shows only the claude model when a stage names only claude', withWorld((w) => {
  w.write('.agents/factory.yaml', modelFactory('    model: { claude: haiku }'));
  const s = w.json('status', 'x');
  assert.equal(s.current.stage, 'spec');
  assert.deepEqual(s.current.model, { claude: 'haiku' });
}));

test('an issue resolves to the local folder already linked to it before deriving an id', withWorld((w) => {
  w.artifact('prd.md', prd('Draft', '0.1', true).replace('Password Reset', "User's Profile"));
  w.write('thoughts/users-profile/prd.md', prd('Draft', '0.1', true).replace('Password Reset', "User's Profile"));
  const s = w.json('status', ISSUE);
  assert.equal(s.work_item.id, 'users-profile');
  assert.equal(s.work_item.resolved_from, 'local thoughts/users-profile');
  assert.equal(s.current.action, 'continue');
}));

test('the plan artifact names the feature_id exactly', withWorld((w) => {
  w.artifact('prd.md', prd('Ready', '0.1', true).replace('Password Reset', "User's Profile"));
  w.artifact('plan.md', plan('Draft', '0.1', true).replace('| **Feature** | password-reset |', '| **Feature** | users-profile |'));
  const s = w.json('status', ISSUE);
  assert.equal(s.work_item.id, 'users-profile');
  assert.match(s.work_item.resolved_from, /Feature of the issue's plan\.md/);
}));

test('a closed issue and duplicate artifacts are warnings, not failures', withWorld((w) => {
  w.gh.issueState = 'closed';
  w.artifact('prd.md', prd('Draft', '0.1', true));
  w.gh.artifacts.push({ number: 9, name: 'plan.md', body: plan('Ready'), html_url: `${ISSUE}/artifacts/9` });
  w.gh.artifacts.push({ number: 10, name: 'plan.md', body: plan('Draft'), html_url: `${ISSUE}/artifacts/10` });
  const s = w.json('status', ISSUE);
  assert.match(s.warnings.join('\n'), /acme\/api#27 is closed/);
  assert.match(s.warnings.join('\n'), /more than one plan\.md artifact/);
  assert.equal(s.current.stage, 'feature');
}));

test('a failed issue sync still records the answer locally and exits 0', withWorld((w) => {
  w.artifact('prd.md', prd('Ready', '0.2', true));
  w.gh.failWrites = true;
  const r = w.run('record', 'gate', ISSUE, 'prd-review', 'approve', '--json');
  assert.equal(r.status, 0);
  const json = JSON.parse(r.stdout);
  assert.equal(json.issue_artifact.action, 'failed');
  assert.equal(parseLedger(w.read(`${DIR}/factory-run.md`)).events[0].answer, 'approve');
}));

test('run checks never execute shell syntax from artifact content', withWorld((w) => {
  const marker = path.join(w.root, 'pwned');
  w.write('.agents/factory.yaml', `schemaVersion: fab/v1
name: injection
start: s
stages:
  s:
    skill: create-feature
    outputs:
      note: "{dir}/note.md"
    done:
      - run: test "{note.Title}" = "x" && echo ok
        is: ok
    to: end
`);
  w.write('thoughts/x/note.md', `# Note\n\n| Field | Value |\n|---|---|\n| **Title** | x"; touch ${marker}; echo " |\n`);
  w.json('trust');
  const s = w.json('status', 'x');
  assert.equal(s.current.action, 'continue');
  assert.throws(() => readFileSync(marker), /ENOENT/);
  w.write('thoughts/x/note.md', '# Note\n\n| Field | Value |\n|---|---|\n| **Title** | x |\n');
  assert.equal(w.json('status', 'x').done, true);
}));

// ---------------------------------------------------------------------------
// Repository factories: trust, routing, and custom answers
// ---------------------------------------------------------------------------

const REPO_FACTORY = `schemaVersion: fab/v1
name: docs-or-code
workItem:
  id: slug
  dir: work/{slug}
start:
  - { stage: docs, when: "The request only changes documentation." }
  - { stage: spec, when: "The request needs a code change." }
stages:
  docs:
    skill: { path: skills/docs/SKILL.md }
    outputs:
      page: { path: "{dir}/page.md" }
    done:
      - { output: page, exists: true }
    to: end
  spec:
    skill: { path: skills/spec/SKILL.md }
    outputs:
      spec: "{dir}/spec.md"
    done:
      - { output: spec, field: Status, is: [Ready, Approved] }
    gates:
      spec-review:
        prompt: Approve spec v{spec.Version}?
        answers: [approve, revise, abandon]
    to:
      - { stage: end, when: { gate: spec-review, answer: abandon } }
      - { stage: build, when: { gate: spec-review, answer: approve } }
  build:
    skill: { path: skills/build/SKILL.md }
    done:
      - run: test -f {dir}/built.txt
    to: end
`;

function repoFactory(w) {
  w.write('.agents/factory.yaml', REPO_FACTORY);
  for (const name of ['docs', 'spec', 'build']) w.write(`.agents/skills/${name}/SKILL.md`, `---\nname: ${name}\n---\n`);
}

test('a repository factory with run checks must be trusted first', withWorld((w) => {
  repoFactory(w);
  let s = w.json('status', 'login');
  assert.equal(s.factory.source, 'repository');
  assert.deepEqual([s.current.action, s.current.commands], ['trust', ['test -f {dir}/built.txt']]);
  assert.match(w.run('validate').stdout, /not trusted yet/);
  w.json('trust');
  s = w.json('status', 'login');
  assert.equal(s.current.action, 'route');
  // Changing a command withdraws the trust.
  w.write('.agents/factory.yaml', REPO_FACTORY.replace('test -f', 'test -e'));
  assert.equal(w.json('status', 'login').current.action, 'trust');
}));

test('plain-English conditions are decided once and recorded', withWorld((w) => {
  repoFactory(w);
  w.json('trust');
  w.write('work/login/.keep', '');
  let s = w.json('status', 'login');
  assert.equal(s.current.action, 'route');
  assert.deepEqual(s.current.candidates.map((c) => c.stage), ['docs', 'spec']);
  assert.match(w.run('record', 'route', 'login', 'start', 'build').stderr, /not one of the candidates/);
  w.json('record', 'route', 'login', 'start', 'spec', '--reason', 'Adds an endpoint');
  s = w.json('status', 'login');
  assert.deepEqual([s.current.stage, s.current.action], ['spec', 'start']);
  assert.match(s.current.skill_path, /\.agents\/skills\/spec\/SKILL\.md$/);

  // Field checks accept any listed value; a custom answer routes to end.
  w.write('work/login/spec.md', '# Spec\n\n| Field | Value |\n|---|---|\n| **Version** | 1.10 |\n| **Status** | Approved |\n');
  s = w.json('status', 'login');
  assert.deepEqual([s.current.gate, s.current.prompt, s.current.answers], ['spec-review', 'Approve spec v1.10?', ['approve', 'revise', 'abandon']]);
  w.json('record', 'gate', 'login', 'spec-review', 'approve');
  s = w.json('status', 'login');
  assert.deepEqual([s.current.stage, s.current.action], ['build', 'start']);
  w.write('work/login/built.txt', 'ok');
  assert.equal(w.json('status', 'login').done, true);
}));

test('a plain-English start can be chosen before the work item exists', withWorld((w) => {
  repoFactory(w);
  w.json('trust');
  let s = w.json('status', '--new', '--description', 'Fix the login copy');
  assert.equal(s.current.action, 'route');
  s = w.json('status', '--new', '--description', 'Fix the login copy', '--start', 'docs');
  assert.deepEqual([s.current.stage, s.current.action, s.current.args], ['docs', 'start', 'Fix the login copy']);
  assert.equal(w.run('status', '--new', '--start', 'build').status, 2);
}));

test('a custom gate answer follows its route', withWorld((w) => {
  repoFactory(w);
  w.json('trust');
  w.write('work/login/spec.md', '# Spec\n\n| Field | Value |\n|---|---|\n| **Status** | Ready |\n');
  w.json('record', 'route', 'login', 'start', 'spec');
  w.json('record', 'gate', 'login', 'spec-review', 'abandon', '--feedback', 'Not needed after all');
  const s = w.json('status', 'login');
  assert.equal(s.done, true);
  assert.match(s.current.reason, /spec-review answered abandon/);
}));

test('an invalid repository factory stops with its errors', withWorld((w) => {
  w.write('.agents/factory.yaml', 'schemaVersion: fab/v1\nname: broken\nstart: a\nstages:\n  a:\n    skill: x\n    to: end\n');
  const r = w.run('status', 'x');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /invalid factory/);
  assert.match(r.stderr, /stages\.a\.done: is required/);
  const v = w.run('validate', '--json');
  assert.equal(v.status, 1);
  assert.equal(JSON.parse(v.stdout).valid, false);
}));

test('findFactory prefers repo, then ~/.agents/fab/factory.yaml, then the bundled default', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'fab-find-'));
  const repoRoot = path.join(root, 'repo');
  const home = path.join(root, 'home');
  try {
    mkdirSync(repoRoot, { recursive: true });
    assert.deepEqual(findFactory({ repoRoot, home }), { path: DEFAULT_FACTORY, source: 'default' });

    mkdirSync(path.join(home, '.agents', 'fab'), { recursive: true });
    const userFile = path.join(home, '.agents', 'fab', 'factory.yaml');
    writeFileSync(userFile, 'x');
    assert.deepEqual(findFactory({ repoRoot, home }), { path: userFile, source: 'user' });

    mkdirSync(path.join(repoRoot, '.agents'), { recursive: true });
    const repoFile = path.join(repoRoot, '.agents', 'factory.yaml');
    writeFileSync(repoFile, 'x');
    assert.deepEqual(findFactory({ repoRoot, home }), { path: repoFile, source: 'repository' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
