import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  MAX_FIX_RETEST_ROUNDS,
  StateValidationError,
  assertStateIdentity,
  assessInterruptedTask,
  completeEvidenceCapture,
  completeFinalReviewCommit,
  completeTaskCommit,
  completedHead,
  createExecutionState,
  initializeStateFile,
  loadState,
  prepareTaskCommit,
  prepareFinalReviewCommit,
  recordAgentsMdBaseline,
  recordAgentsMdSync,
  recordHarness,
  recordAgentResolution,
  recordEvidenceItem,
  recordFinalReview,
  recordFinalRepairDispatch,
  recordFinalRepairEvidence,
  recordRepairFailure,
  recordTaskDispatch,
  recordValidationEvidence,
  selectNextTask,
  serializeState,
  setQaGate,
  startEvidenceCapture,
  transitionExecution,
  transitionTask,
  validateState,
  verifyEvidenceBundle,
  writeStateAtomic,
} from './execution_state.mjs';
import { loadAndValidateInputs } from './validate_inputs.mjs';

const ASSET_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = path.join(ASSET_DIR, 'test/fixtures/password-reset-via-email/plan.md');
const MANIFEST = loadAndValidateInputs(FIXTURE_PATH);
const FIXED_NOW = '2026-08-19T16:00:00.000Z';

function context(repositoryRoot) {
  return {
    repository_root: repositoryRoot,
    branch: 'feature/exec-implement',
    worktree_identity: 'worktree-test-1',
    base_commit: '1111111111111111111111111111111111111111',
    worktree_status: [{ path: 'user-notes.txt', status: '??' }],
  };
}

function newState(repositoryRoot) {
  return createExecutionState(MANIFEST, context(repositoryRoot), FIXED_NOW);
}

function dispatchResolution(mode = 'auto') {
  if (mode === 'native_named') {
    return {
      effective_agent: 'hono-developer',
      dispatch_mode: mode,
    };
  }
  if (mode === 'emulated_definition') {
    return {
      effective_agent: 'hono-developer',
      dispatch_mode: mode,
      resolved_definition_source: 'plugins/np/agents/hono-developer.agent.md',
    };
  }
  return {
    effective_agent: 'auto',
    dispatch_mode: 'auto',
  };
}

function validationEvidence(id) {
  return {
    passed: true,
    validation_commands: [{ command: `node --test ${id}`, outcome: 'passed' }],
    acceptance_criteria_evidence: [{ criterion: `${id} criteria`, evidence: 'verified' }],
    files_changed: [`changes/${id}.txt`],
  };
}

function stagedPathsFor(task) {
  if (task.kind === 'qa') return [`test/${task.task_id.toLowerCase()}.test.mjs`];
  return [...task.declared_files.create, ...task.declared_files.modify, ...task.declared_files.delete];
}

function passTask(stateInput, taskId, mode = 'auto') {
  let state = transitionTask(stateInput, taskId, 'in_progress', {}, FIXED_NOW);
  const task = state.tasks.find((entry) => entry.task_id === taskId);
  let resolution = dispatchResolution(mode);
  if (mode === 'auto' && task.planned_agent !== 'auto') {
    resolution = {
      ...resolution,
      fallback_reason: 'The named agent is not exposed by the runtime.',
    };
  }
  state = recordTaskDispatch(state, taskId, resolution, FIXED_NOW);
  state = transitionTask(state, taskId, 'validating', {}, FIXED_NOW);
  state = recordValidationEvidence(state, taskId, validationEvidence(taskId), FIXED_NOW);
  if (task.kind === 'qa') state = setQaGate(state, taskId, 'PASS', null, FIXED_NOW);
  const pending = {
    expected_parent_sha: `parent-${taskId}`,
    staged_paths: stagedPathsFor(task),
    staged_tree_hash: `tree-${taskId}`,
    commit_message: `feat: complete ${taskId}`,
  };
  state = prepareTaskCommit(state, taskId, pending, FIXED_NOW);
  return completeTaskCommit(state, taskId, {
    commit_sha: `commit-${taskId}`,
    parent_sha: pending.expected_parent_sha,
    changed_paths: pending.staged_paths,
    tree_hash: pending.staged_tree_hash,
    message: pending.commit_message,
  }, FIXED_NOW);
}

function passDevelopmentTasks(state) {
  return passTask(passTask(passTask(state, 'DEV-001'), 'DEV-002'), 'DEV-003');
}

function passFinalReview(state) {
  return recordFinalReview(state, {
    gate: 'PASS',
    validation_commands: [{ command: 'node --test', outcome: 'passed' }],
    findings: [],
    commit_shas: [],
  }, FIXED_NOW);
}

function reviewedState(tempDir) {
  return passFinalReview(passTask(passDevelopmentTasks(newState(tempDir)), 'QA-001'));
}

function writeArtifacts(bundle, item) {
  for (const artifact of item.declared_artifacts) {
    const file = path.join(bundle, artifact);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${item.evidence_id} ${artifact}\n`);
  }
}

function evidencePass(item) {
  return {
    result: 'PASS',
    dispatch: { model: 'claude-opus-5-5' },
    commands: [{ command: `capture ${item.evidence_id}`, outcome: 'exit 0' }],
    cleanup: [{ command: 'docker compose down', outcome: 'exit 0' }],
    acceptance_results: item.acceptance.map((condition) => ({ condition, result: 'PASS', reason: 'observed in artifact' })),
  };
}

function captureAll(state, bundle) {
  let next = startEvidenceCapture(state, { head_sha: 'commit-QA-001', bundle_path: bundle }, FIXED_NOW);
  for (const item of next.evidence_capture.items) {
    writeArtifacts(bundle, item);
    next = recordEvidenceItem(next, item.evidence_id, evidencePass(item), FIXED_NOW);
  }
  return next;
}

test('initializes complete per-task state from a normalized plan', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-state-init-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const state = newState(tempDir);

  assert.equal(state.schema_version, 3);
  assert.equal(state.plan.fingerprint, MANIFEST.plan.fingerprint);
  assert.equal(state.plan.version, '0.1');
  assert.equal(state.inputs.feature_id, 'password-reset-via-email');
  assert.equal(state.inputs.evidence.fingerprint, MANIFEST.evidence.fingerprint);
  assert.equal(state.inputs.prd.fingerprint, MANIFEST.prd.fingerprint);
  assert.equal(state.evidence_capture.status, 'pending');
  assert.deepEqual(state.evidence_capture.items.map((item) => item.evidence_id), ['EVID-001', 'EVID-002']);
  assert.equal(state.repository.root, path.resolve(tempDir));
  assert.equal(state.max_fix_retest_rounds, 5);
  assert.deepEqual(state.tasks.map((task) => task.task_id), ['DEV-001', 'DEV-002', 'DEV-003', 'QA-001']);
  assert.equal(state.tasks[0].planned_agent, 'hono-developer');
  assert.equal(state.tasks[3].qa_gate, 'PENDING');
  assert.equal(state.history[0].event, 'execution_initialized');
  assert.throws(
    () => createExecutionState(MANIFEST, { ...context(tempDir), max_fix_retest_rounds: 4 }),
    /fixed at 5/,
  );
});

test('serializes deterministically and writes valid JSON-compatible YAML atomically', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-state-write-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const statePath = path.join(tempDir, 'execution-state.yml');
  const state = newState(tempDir);

  assert.equal(serializeState(state), serializeState(state));
  writeStateAtomic(statePath, state);
  assert.deepEqual(loadState(statePath), state);
  assert.deepEqual(readdirSync(tempDir), ['execution-state.yml']);
  assert.doesNotThrow(() => JSON.parse(readFileSync(statePath, 'utf8')));
});

test('supports valid task transitions and rejects invalid transitions or incomplete dependencies', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-state-transition-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const initial = newState(tempDir);
  const active = transitionTask(initial, 'DEV-001', 'in_progress', {}, FIXED_NOW);
  const validating = transitionTask(active, 'DEV-001', 'validating', {}, FIXED_NOW);

  assert.equal(active.status, 'in_progress');
  assert.equal(validating.tasks[0].status, 'validating');
  assert.throws(
    () => transitionTask(initial, 'DEV-001', 'validating'),
    /Invalid task transition/,
  );
  assert.throws(
    () => transitionTask(initial, 'DEV-002', 'in_progress'),
    /incomplete dependencies: DEV-001/,
  );
});

test('requires validation evidence and commit metadata before a task can pass', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-state-pass-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  let state = transitionTask(newState(tempDir), 'DEV-001', 'in_progress', {}, FIXED_NOW);
  state = transitionTask(state, 'DEV-001', 'validating', {}, FIXED_NOW);
  assert.throws(
    () => prepareTaskCommit(state, 'DEV-001', {
      expected_parent_sha: 'parent',
      staged_paths: [],
      staged_tree_hash: 'tree',
      commit_message: 'feat: checkpoint',
    }),
    /requires passing validation and acceptance evidence/,
  );

  state = recordValidationEvidence(state, 'DEV-001', validationEvidence('DEV-001'), FIXED_NOW);
  const passed = passTask(newState(tempDir), 'DEV-001');
  assert.equal(passed.tasks[0].status, 'passed');
  assert.equal(passed.tasks[0].commit_sha, 'commit-DEV-001');
  assert.equal(passed.tasks[0].pending_commit, null);

  const corrupt = structuredClone(passed);
  corrupt.tasks[0].commit_sha = null;
  assert.throws(() => validateState(corrupt), StateValidationError);
});

test('persists pending commit metadata and safely recovers a simulated interruption', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-state-recover-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const statePath = path.join(tempDir, 'execution-state.yml');
  let state = transitionTask(newState(tempDir), 'DEV-001', 'in_progress', {}, FIXED_NOW);
  state = recordTaskDispatch(state, 'DEV-001', dispatchResolution('emulated_definition'), FIXED_NOW);
  state = transitionTask(state, 'DEV-001', 'validating', {}, FIXED_NOW);
  state = recordValidationEvidence(state, 'DEV-001', validationEvidence('DEV-001'), FIXED_NOW);
  state = prepareTaskCommit(state, 'DEV-001', {
    expected_parent_sha: 'parent-sha',
    staged_paths: ['src/service.mjs', 'migrations/001-add-record.sql'],
    staged_tree_hash: 'tree-sha',
    commit_message: 'feat: complete migration',
  }, FIXED_NOW);
  writeStateAtomic(statePath, state);

  const interrupted = loadState(statePath);
  assert.equal(interrupted.tasks[0].status, 'committing');
  assert.throws(
    () => completeTaskCommit(interrupted, 'DEV-001', {
      commit_sha: 'commit-sha',
      parent_sha: 'wrong-parent',
      changed_paths: ['migrations/001-add-record.sql', 'src/service.mjs'],
      tree_hash: 'tree-sha',
      message: 'feat: complete migration',
    }),
    /parent SHA/,
  );
  const recovered = completeTaskCommit(interrupted, 'DEV-001', {
    commit_sha: 'commit-sha',
    parent_sha: 'parent-sha',
    changed_paths: ['migrations/001-add-record.sql', 'src/service.mjs'],
    tree_hash: 'tree-sha',
    message: 'feat: complete migration',
  }, FIXED_NOW);
  assert.equal(recovered.tasks[0].status, 'passed');
  assert.equal(recovered.tasks[0].commit_sha, 'commit-sha');
});

test('records native, emulated-definition, and visible auto fallback dispatches', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-state-dispatch-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));

  for (const mode of ['native_named', 'emulated_definition']) {
    let state = transitionTask(newState(tempDir), 'DEV-001', 'in_progress', {}, FIXED_NOW);
    state = recordAgentResolution(state, 'DEV-001', dispatchResolution(mode), FIXED_NOW);
    state = recordTaskDispatch(state, 'DEV-001', dispatchResolution(mode), FIXED_NOW);
    assert.equal(state.tasks[0].dispatch_mode, mode);
    if (mode === 'emulated_definition') {
      assert.equal(
        state.tasks[0].resolved_definition_source,
        'plugins/np/agents/hono-developer.agent.md',
      );
    }
  }

  let fallback = transitionTask(newState(tempDir), 'DEV-001', 'in_progress', {}, FIXED_NOW);
  const fallbackResolution = {
    effective_agent: 'auto',
    dispatch_mode: 'auto',
    fallback_reason: 'No exact native child or agent definition was available.',
  };
  fallback = recordAgentResolution(fallback, 'DEV-001', fallbackResolution, FIXED_NOW);
  fallback = recordTaskDispatch(fallback, 'DEV-001', fallbackResolution, FIXED_NOW);
  assert.equal(fallback.tasks[0].fallback_reason, 'No exact native child or agent definition was available.');
  assert.match(fallback.tasks[0].warnings[0], /using auto/);
  assert.ok(fallback.history.some((entry) => entry.event === 'task_dispatched'));
});

test('persists a model override for auto dispatches and rejects it elsewhere', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-state-model-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));

  const modelResolution = {
    effective_agent: 'auto',
    dispatch_mode: 'auto',
    model: 'claude-opus-5',
  };
  let state = transitionTask(passTask(newState(tempDir), 'DEV-001'), 'DEV-002', 'in_progress', {}, FIXED_NOW);
  state = recordAgentResolution(state, 'DEV-002', modelResolution, FIXED_NOW);
  assert.equal(state.tasks[1].model, 'claude-opus-5');
  state = recordTaskDispatch(state, 'DEV-002', modelResolution, FIXED_NOW);
  assert.equal(state.tasks[1].dispatches[0].model, 'claude-opus-5');

  assert.throws(
    () => recordTaskDispatch(state, 'DEV-002', { ...modelResolution, model: 'gpt-5.6-sol' }, FIXED_NOW),
    /does not match its persisted agent resolution/,
  );

  let fallback = transitionTask(newState(tempDir), 'DEV-001', 'in_progress', {}, FIXED_NOW);
  fallback = recordTaskDispatch(fallback, 'DEV-001', {
    effective_agent: 'auto',
    dispatch_mode: 'auto',
    fallback_reason: 'The named agent is not exposed by the runtime.',
    model: 'claude-opus-5',
  }, FIXED_NOW);
  assert.equal(fallback.tasks[0].model, 'claude-opus-5');
  assert.match(fallback.tasks[0].warnings[0], /using auto/);

  for (const mode of ['native_named', 'emulated_definition']) {
    assert.throws(
      () => recordAgentResolution(newState(tempDir), 'DEV-001', {
        ...dispatchResolution(mode),
        model: 'claude-opus-5',
      }, FIXED_NOW),
      /only recorded for auto dispatches/,
    );
  }
});

test('accepts states written before the model field existed', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-state-model-compat-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));

  let state = transitionTask(newState(tempDir), 'DEV-001', 'in_progress', {}, FIXED_NOW);
  state = recordAgentResolution(state, 'DEV-001', dispatchResolution('native_named'), FIXED_NOW);
  const legacy = structuredClone(state);
  legacy.tasks.forEach((task) => {
    delete task.model;
    task.dispatches.forEach((dispatch) => delete dispatch.model);
  });
  assert.doesNotThrow(() => validateState(legacy));

  const dispatched = recordTaskDispatch(legacy, 'DEV-001', dispatchResolution('native_named'), FIXED_NOW);
  assert.equal(dispatched.tasks[0].model, null);
  assert.equal(dispatched.tasks[0].dispatches[0].model, null);
});

test('enforces QA gates and explicit waiver approval', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-state-qa-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  let state = passDevelopmentTasks(newState(tempDir));
  state = transitionTask(state, 'QA-001', 'in_progress', {}, FIXED_NOW);
  state = recordTaskDispatch(state, 'QA-001', dispatchResolution(), FIXED_NOW);
  state = transitionTask(state, 'QA-001', 'validating', {}, FIXED_NOW);
  state = recordValidationEvidence(state, 'QA-001', validationEvidence('QA-001'), FIXED_NOW);

  assert.throws(() => setQaGate(state, 'QA-001', 'WAIVED'), /requires explicit approval/);
  const waived = setQaGate(state, 'QA-001', 'WAIVED', {
    approver: 'Product Owner',
    reason: 'External system is unavailable.',
    accepted_risk: 'The integration scenario remains unverified.',
  }, FIXED_NOW);
  assert.equal(waived.tasks[3].qa_gate, 'WAIVED');
  assert.equal(waived.tasks[3].waiver.approver, 'Product Owner');
});

test('blocks execution after exactly five failed repair rounds', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-state-retries-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  let state = transitionTask(newState(tempDir), 'DEV-001', 'in_progress', {}, FIXED_NOW);
  state = transitionTask(state, 'DEV-001', 'validating', {}, FIXED_NOW);

  for (let round = 1; round <= MAX_FIX_RETEST_ROUNDS; round += 1) {
    state = recordRepairFailure(state, 'DEV-001', [`round ${round} failed`], FIXED_NOW);
    if (round < MAX_FIX_RETEST_ROUNDS) {
      assert.equal(state.tasks[0].status, 'repairing');
      state = transitionTask(state, 'DEV-001', 'validating', {}, FIXED_NOW);
    }
  }

  assert.equal(state.tasks[0].repair_round_count, 5);
  assert.equal(state.tasks[0].status, 'blocked');
  assert.equal(state.status, 'blocked');
  assert.match(state.tasks[0].blockers[0], /budget exhausted/);
});

test('selects and resumes the first incomplete task in declared order', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-state-next-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const initial = newState(tempDir);
  assert.equal(selectNextTask(initial).task.task_id, 'DEV-001');

  const afterFirst = passTask(initial, 'DEV-001');
  assert.equal(selectNextTask(afterFirst).task.task_id, 'DEV-002');

  const activeSecond = transitionTask(afterFirst, 'DEV-002', 'in_progress', {}, FIXED_NOW);
  assert.equal(selectNextTask(activeSecond).task.status, 'in_progress');
});

test('classifies interrupted task diffs as attributable or unexplained', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-state-interrupt-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const state = transitionTask(newState(tempDir), 'DEV-001', 'in_progress', {}, FIXED_NOW);

  assert.equal(assessInterruptedTask(state, 'DEV-001', {
    changed_paths: ['src/service.mjs'],
    attributable_paths: ['src/service.mjs'],
  }).safe_to_resume, true);
  const unsafe = assessInterruptedTask(state, 'DEV-001', {
    changed_paths: ['src/service.mjs', 'unrelated.txt'],
    attributable_paths: ['src/service.mjs'],
  });
  assert.equal(unsafe.safe_to_resume, false);
  assert.deepEqual(unsafe.unexplained_paths, ['unrelated.txt']);
});

test('completes idempotently only after all tasks, final review, and evidence capture pass', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-state-complete-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  let state = passDevelopmentTasks(newState(tempDir));
  state = passTask(state, 'QA-001');
  assert.throws(() => transitionExecution(state, 'completed'), /Final review must pass/);
  state = passFinalReview(state);
  assert.throws(() => transitionExecution(state, 'completed'), /Evidence capture must pass/);
  const bundle = path.join(tempDir, 'evidence');
  mkdirSync(bundle);
  const captured = completeEvidenceCapture(captureAll(state, bundle), FIXED_NOW);
  state = captured.state;
  assert.equal(state.evidence_capture.status, 'passed');
  state = transitionExecution(state, 'completed', {}, FIXED_NOW);
  assert.equal(state.status, 'completed');
  assert.deepEqual(transitionExecution(state, 'completed'), state);
  assert.equal(selectNextTask(state), null);
});

test('persists bounded final-review repair dispatches and fix commits', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-state-final-repair-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  let state = passTask(passDevelopmentTasks(newState(tempDir)), 'QA-001');
  state = recordFinalReview(state, {
    gate: 'CONCERNS',
    validation_commands: [{ command: 'node --test', outcome: 'failed' }],
    findings: ['DEV-002 missed a boundary condition.'],
    commit_shas: [],
  }, FIXED_NOW);
  state = recordFinalRepairDispatch(state, 'DEV-002', dispatchResolution(), FIXED_NOW);
  state = recordFinalRepairEvidence(state, {
    passed: true,
    validation_commands: [{ command: 'node --test src/api.test.mjs', outcome: 'passed' }],
  }, FIXED_NOW);
  state = prepareFinalReviewCommit(state, {
    expected_parent_sha: 'review-parent',
    staged_paths: ['src/api.mjs'],
    staged_tree_hash: 'review-tree',
    commit_message: 'fix: address final review',
  }, FIXED_NOW);
  state = completeFinalReviewCommit(state, {
    commit_sha: 'review-fix-commit',
    parent_sha: 'review-parent',
    changed_paths: ['src/api.mjs'],
    tree_hash: 'review-tree',
    message: 'fix: address final review',
  }, FIXED_NOW);

  assert.equal(state.final_review.repair_round_count, 1);
  assert.equal(state.final_review.gate, 'PENDING');
  assert.deepEqual(state.final_review.commit_shas, ['review-fix-commit']);
  assert.equal(state.final_review.pending_commit, null);
});

test('rejects plan, repository, branch, and worktree identity mismatches', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-state-identity-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const state = newState(tempDir);
  const expected = {
    manifest: MANIFEST,
    repository_root: tempDir,
    branch: 'feature/exec-implement',
    worktree_identity: 'worktree-test-1',
  };
  assert.doesNotThrow(() => assertStateIdentity(state, expected));
  assert.throws(
    () => assertStateIdentity(state, { ...expected, branch: 'feature/other' }),
    /repository\.branch/,
  );
  assert.throws(
    () => assertStateIdentity(state, { ...expected, repository_root: path.join(tempDir, 'other') }),
    /repository\.root/,
  );
  assert.throws(
    () => assertStateIdentity(state, { ...expected, worktree_identity: 'worktree-other' }),
    /repository\.worktree_identity/,
  );
  const changedManifest = structuredClone(MANIFEST);
  changedManifest.plan.fingerprint = 'different-fingerprint';
  assert.throws(
    () => assertStateIdentity(state, { ...expected, manifest: changedManifest }),
    /plan\.fingerprint/,
  );
  const changedId = structuredClone(MANIFEST);
  changedId.plan.plan_id = 'PLAN-20260819-XYZ';
  assert.throws(
    () => assertStateIdentity(state, { ...expected, manifest: changedId }),
    /plan\.plan_id/,
  );
  const changedSlug = structuredClone(MANIFEST);
  changedSlug.plan.slug = 'PLAN-20260819-ABC-other';
  assert.throws(
    () => assertStateIdentity(state, { ...expected, manifest: changedSlug }),
    /plan\.slug/,
  );
  const changedEvidence = structuredClone(MANIFEST);
  changedEvidence.evidence.fingerprint = 'f'.repeat(64);
  assert.throws(
    () => assertStateIdentity(state, { ...expected, manifest: changedEvidence }),
    /inputs\.evidence\.fingerprint/,
  );
  const changedPrd = structuredClone(MANIFEST);
  changedPrd.prd = null;
  assert.throws(
    () => assertStateIdentity(state, { ...expected, manifest: changedPrd }),
    /inputs\.prd\.fingerprint/,
  );
  const relinked = structuredClone(MANIFEST);
  relinked.issue_url = 'https://github.com/acme/widgets/issues/27';
  assert.throws(
    () => assertStateIdentity(state, { ...expected, manifest: relinked }),
    /inputs\.issue_url/,
  );
});

test('rejects corrupt state without replacing it', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-state-corrupt-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const statePath = path.join(tempDir, 'execution-state.yml');
  const corrupt = '{"schema_version":1,"broken":';
  writeFileSync(statePath, corrupt);
  assert.throws(() => loadState(statePath), /Cannot read execution state/);
  assert.equal(readFileSync(statePath, 'utf8'), corrupt);
});

test('reports a corrupt dependency once with its exact state path', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-state-dependency-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const state = newState(tempDir);
  state.tasks[0].dependencies = ['DEV-999'];
  assert.throws(
    () => validateState(state),
    (error) => {
      assert.ok(error instanceof StateValidationError);
      const dependencyErrors = error.diagnostics.filter(
        (entry) => entry.path === 'tasks[0].dependencies[0]',
      );
      assert.deepEqual(dependencyErrors, [{
        path: 'tasks[0].dependencies[0]',
        message: 'references unknown task DEV-999',
      }]);
      return true;
    },
  );
});

test('CLI initializes, validates, selects a task, and fails invalid transitions', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-state-cli-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const statePath = path.join(tempDir, 'execution-state.yml');
  const cli = path.join(ASSET_DIR, 'execution_state.mjs');
  const common = [
    '--repository-root', tempDir,
    '--branch', 'feature/exec-implement',
    '--worktree-identity', 'cli-worktree',
    '--base-commit', '1111111111111111111111111111111111111111',
  ];

  const init = spawnSync(process.execPath, [cli, 'init', FIXTURE_PATH, statePath, ...common], {
    encoding: 'utf8',
  });
  assert.equal(init.status, 0, init.stderr);
  assert.match(init.stdout, /initialized:/);

  const valid = spawnSync(process.execPath, [
    cli,
    'validate',
    statePath,
    '--plan',
    FIXTURE_PATH,
    '--repository-root',
    tempDir,
    '--branch',
    'feature/exec-implement',
    '--worktree-identity',
    'cli-worktree',
  ], { encoding: 'utf8' });
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /execution pending/);

  const next = spawnSync(process.execPath, [cli, 'next', statePath, '--json'], { encoding: 'utf8' });
  assert.equal(next.status, 0, next.stderr);
  assert.equal(JSON.parse(next.stdout).task.task_id, 'DEV-001');

  const invalid = spawnSync(
    process.execPath,
    [cli, 'transition', statePath, 'DEV-001', 'validating'],
    { encoding: 'utf8' },
  );
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /Invalid task transition/);
});

test('initialization CLI refuses to overwrite existing state', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-state-existing-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const statePath = path.join(tempDir, 'execution-state.yml');
  initializeStateFile(statePath, MANIFEST, context(tempDir), FIXED_NOW);
  assert.throws(
    () => initializeStateFile(statePath, MANIFEST, context(tempDir), FIXED_NOW),
    /already exists/,
  );
});

test('captures evidence from the completed head and writes a hashed manifest', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-evidence-pass-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const bundle = path.join(tempDir, 'evidence');
  mkdirSync(bundle);
  let state = reviewedState(tempDir);
  assert.throws(
    () => startEvidenceCapture(state, { head_sha: 'some-other-sha', bundle_path: bundle }, FIXED_NOW),
    /completed head commit-QA-001/,
  );
  state = captureAll(state, bundle);
  const { state: done, manifestBody } = completeEvidenceCapture(state, FIXED_NOW);
  const manifest = JSON.parse(manifestBody);
  assert.equal(manifest.repository.head_sha, 'commit-QA-001');
  assert.equal(manifest.plan.sha256, MANIFEST.plan.fingerprint);
  assert.equal(manifest.evidence_plan.sha256, MANIFEST.evidence.fingerprint);
  assert.equal(manifest.items[0].artifacts.length, 3);
  assert.match(manifest.items[0].artifacts[0].sha256, /^[a-f0-9]{64}$/);
  assert.ok(!manifestBody.includes(tempDir), 'manifest must not contain absolute local paths');
  assert.match(done.evidence_capture.manifest_sha256, /^[a-f0-9]{64}$/);
});

test('rejects a passing evidence item with missing, empty, symlinked, or unassessed artifacts', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-evidence-artifacts-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const bundle = path.join(tempDir, 'evidence');
  mkdirSync(bundle);
  const state = startEvidenceCapture(reviewedState(tempDir), { head_sha: 'commit-QA-001', bundle_path: bundle }, FIXED_NOW);
  const item = state.evidence_capture.items[0];
  assert.throws(() => recordEvidenceItem(state, 'EVID-001', evidencePass(item), FIXED_NOW), /missing from the evidence bundle/);
  writeArtifacts(bundle, item);
  writeFileSync(path.join(bundle, item.declared_artifacts[0]), '');
  assert.throws(() => recordEvidenceItem(state, 'EVID-001', evidencePass(item), FIXED_NOW), /is empty: .*exit status/);
  rmSync(path.join(bundle, item.declared_artifacts[0]));
  writeFileSync(path.join(tempDir, 'outside.md'), 'secret');
  symlinkSync(path.join(tempDir, 'outside.md'), path.join(bundle, item.declared_artifacts[0]));
  assert.throws(() => recordEvidenceItem(state, 'EVID-001', evidencePass(item), FIXED_NOW), /is a symlink/);
  rmSync(path.join(bundle, item.declared_artifacts[0]));
  writeArtifacts(bundle, item);
  const partial = evidencePass(item);
  partial.acceptance_results = partial.acceptance_results.slice(1);
  assert.throws(() => recordEvidenceItem(state, 'EVID-001', partial, FIXED_NOW), /every Acceptance condition/);
  const failing = evidencePass(item);
  failing.acceptance_results[0].result = 'FAIL';
  assert.throws(() => recordEvidenceItem(state, 'EVID-001', failing, FIXED_NOW), /cannot PASS with failing acceptance/);
});

test('passes an evidence item with one explicitly waived condition and records the waiver', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-evidence-waiver-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const bundle = path.join(tempDir, 'evidence');
  mkdirSync(bundle);
  let state = startEvidenceCapture(reviewedState(tempDir), { head_sha: 'commit-QA-001', bundle_path: bundle }, FIXED_NOW);
  const item = state.evidence_capture.items[0];
  const waiver = {
    approver: 'Tech Lead',
    reason: 'The repository-wide lint already fails at the base commit.',
    accepted_risk: 'Lint findings outside the changed files remain unreviewed.',
  };
  const waived = () => {
    const result = evidencePass(item);
    result.acceptance_results[0] = {
      condition: item.acceptance[0],
      result: 'WAIVED',
      reason: 'Twelve lint errors, all in files this run did not change.',
      waiver: { ...waiver },
    };
    return result;
  };

  assert.throws(() => recordEvidenceItem(state, 'EVID-001', waived(), FIXED_NOW), /missing from the evidence bundle/);
  writeArtifacts(bundle, item);
  const unapproved = waived();
  delete unapproved.acceptance_results[0].waiver;
  assert.throws(() => recordEvidenceItem(state, 'EVID-001', unapproved, FIXED_NOW), /WAIVED without explicit approval/);
  const noRisk = waived();
  noRisk.acceptance_results[0].waiver.accepted_risk = ' ';
  assert.throws(() => recordEvidenceItem(state, 'EVID-001', noRisk, FIXED_NOW), /waiver\.accepted_risk must be a non-empty string/);
  const stray = evidencePass(item);
  stray.acceptance_results[0].waiver = { ...waiver };
  assert.throws(() => recordEvidenceItem(state, 'EVID-001', stray, FIXED_NOW), /carries a waiver but is PASS/);

  state = recordEvidenceItem(state, 'EVID-001', waived(), FIXED_NOW);
  assert.equal(state.evidence_capture.items[0].status, 'passed');
  assert.equal(state.evidence_capture.items[0].acceptance_results[0].result, 'WAIVED');
  assert.deepEqual(state.evidence_capture.items[0].acceptance_results[0].waiver, waiver);
  assert.deepEqual(state.history.at(-1).details.waivers, [{ condition: item.acceptance[0], waiver }]);

  const hand = JSON.parse(JSON.stringify(state));
  delete hand.evidence_capture.items[0].acceptance_results[0].waiver;
  assert.throws(() => validateState(hand), (error) => error instanceof StateValidationError
    && error.diagnostics.some((entry) => entry.path === 'evidence_capture.items[0].acceptance_results[0].waiver'));

  const second = state.evidence_capture.items[1];
  writeArtifacts(bundle, second);
  state = recordEvidenceItem(state, 'EVID-002', evidencePass(second), FIXED_NOW);
  const { manifestBody } = completeEvidenceCapture(state, FIXED_NOW);
  const manifest = JSON.parse(manifestBody);
  assert.equal(manifest.items[0].acceptance_results[0].result, 'WAIVED');
  assert.deepEqual(manifest.items[0].acceptance_results[0].waiver, waiver);
  assert.ok(!('waiver' in manifest.items[0].acceptance_results[1]), 'only the waived condition carries a waiver');
});

test('refuses to complete evidence when the bundle holds undeclared files or artifacts changed', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-evidence-bundle-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const bundle = path.join(tempDir, 'evidence');
  mkdirSync(bundle);
  const state = captureAll(reviewedState(tempDir), bundle);
  writeFileSync(path.join(bundle, 'notes.txt'), 'scratch');
  assert.throws(() => completeEvidenceCapture(state, FIXED_NOW), /undeclared files: notes\.txt/);
  rmSync(path.join(bundle, 'notes.txt'));
  writeFileSync(path.join(bundle, state.evidence_capture.items[1].declared_artifacts[0]), 'tampered');
  assert.throws(() => completeEvidenceCapture(state, FIXED_NOW), /changed after EVID-002 passed/);
});

test('a product defect found by evidence reopens the final review and invalidates capture', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-evidence-defect-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const bundle = path.join(tempDir, 'evidence');
  mkdirSync(bundle);
  let state = startEvidenceCapture(reviewedState(tempDir), { head_sha: 'commit-QA-001', bundle_path: bundle }, FIXED_NOW);
  state = recordEvidenceItem(state, 'EVID-002', {
    result: 'FAIL',
    classification: 'product_defect',
    dispatch: { model: null },
    findings: ['Unknown emails return 404 while known emails return 202.'],
  }, FIXED_NOW);
  assert.equal(state.final_review.gate, 'FAIL');
  assert.equal(state.evidence_capture.status, 'pending');
  assert.match(state.final_review.findings.at(-1), /^EVID-002: Unknown emails/);
  state = recordFinalRepairDispatch(state, 'DEV-003', dispatchResolution(), FIXED_NOW);
  state = recordFinalRepairEvidence(state, {
    passed: true,
    validation_commands: [{ command: 'npx jest', outcome: 'passed' }],
  }, FIXED_NOW);
  state = prepareFinalReviewCommit(state, {
    expected_parent_sha: 'commit-QA-001',
    staged_paths: ['src/api/auth/password-reset.controller.ts'],
    staged_tree_hash: 'fix-tree',
    commit_message: 'fix: do not reveal accounts on reset request',
  }, FIXED_NOW);
  state = completeFinalReviewCommit(state, {
    commit_sha: 'fix-commit',
    parent_sha: 'commit-QA-001',
    changed_paths: ['src/api/auth/password-reset.controller.ts'],
    tree_hash: 'fix-tree',
    message: 'fix: do not reveal accounts on reset request',
  }, FIXED_NOW);
  state = passFinalReview(state);
  assert.equal(state.evidence_capture.items[1].attempt_count, 0, 'a new head resets evidence attempts');
  assert.throws(
    () => startEvidenceCapture(state, { head_sha: 'commit-QA-001', bundle_path: bundle }, FIXED_NOW),
    /completed head fix-commit/,
  );
  state = startEvidenceCapture(state, { head_sha: 'fix-commit', bundle_path: bundle }, FIXED_NOW);
  assert.equal(state.evidence_capture.status, 'in_progress');
});

test('blocks an environment failure, resumes it, and exhausts capture retries after five attempts', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-evidence-budget-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const bundle = path.join(tempDir, 'evidence');
  mkdirSync(bundle);
  const capture = { head_sha: 'commit-QA-001', bundle_path: bundle };
  let state = startEvidenceCapture(reviewedState(tempDir), capture, FIXED_NOW);
  state = recordEvidenceItem(state, 'EVID-001', {
    result: 'BLOCKED',
    dispatch: { model: null },
    findings: ['Docker is not running.'],
  }, FIXED_NOW);
  assert.equal(state.status, 'blocked');
  assert.equal(state.evidence_capture.status, 'blocked');
  assert.throws(() => startEvidenceCapture(state, capture, FIXED_NOW), /must be in_progress/);
  state = transitionExecution(state, 'in_progress', {}, FIXED_NOW);
  state = startEvidenceCapture(state, capture, FIXED_NOW);
  assert.equal(state.evidence_capture.items[0].status, 'pending');
  assert.equal(state.evidence_capture.items[0].attempt_count, 1, 'resuming the same head keeps attempts');
  for (let attempt = 2; attempt <= 5; attempt += 1) {
    state = recordEvidenceItem(state, 'EVID-001', {
      result: 'FAIL',
      classification: 'capture_defect',
      dispatch: { model: null },
      findings: [`attempt ${attempt} wrote the wrong schema diff`],
    }, FIXED_NOW);
  }
  assert.equal(state.evidence_capture.items[0].status, 'blocked');
  assert.equal(state.status, 'blocked');
  state = transitionExecution(state, 'in_progress', {}, FIXED_NOW);
  state = startEvidenceCapture(state, capture, FIXED_NOW);
  assert.equal(state.evidence_capture.items[0].status, 'blocked', 'an exhausted item stays blocked');
  assert.throws(
    () => recordEvidenceItem(state, 'EVID-001', { result: 'FAIL', classification: 'capture_defect', dispatch: {} }, FIXED_NOW),
    /is blocked/,
  );
});

test('CLI captures evidence and writes evidence-manifest.json into the bundle', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-evidence-cli-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const statePath = path.join(tempDir, 'execution-state.yml');
  const bundle = path.join(tempDir, 'evidence');
  mkdirSync(bundle);
  writeStateAtomic(statePath, captureAll(reviewedState(tempDir), bundle));
  const cli = path.join(ASSET_DIR, 'execution_state.mjs');
  const done = spawnSync(process.execPath, [cli, 'evidence-complete', statePath], { encoding: 'utf8' });
  assert.equal(done.status, 0, done.stderr);
  const manifest = JSON.parse(readFileSync(path.join(bundle, 'evidence-manifest.json'), 'utf8'));
  assert.deepEqual(manifest.items.map((item) => item.evidence_id), ['EVID-001', 'EVID-002']);
  const complete = spawnSync(process.execPath, [cli, 'execution', statePath, 'completed'], { encoding: 'utf8' });
  assert.equal(complete.status, 0, complete.stderr);
  const status = spawnSync(process.execPath, [cli, 'status', statePath], { encoding: 'utf8' });
  assert.match(status.stdout, /completed: 4\/4 tasks passed; final review PASS; evidence passed \(2\/2\)/);
});

test('records the harness at init and requires a reason to change it on resume', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-harness-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  assert.equal(newState(tempDir).harness, null);
  let state = createExecutionState(MANIFEST, { ...context(tempDir), harness: 'claude-code' }, FIXED_NOW);
  assert.equal(state.harness, 'claude-code');
  assert.deepEqual(recordHarness(state, 'claude-code', null, FIXED_NOW), state);
  assert.throws(() => recordHarness(state, 'opencode', null, FIXED_NOW), /requires a reason/);
  state = recordHarness(state, 'opencode', 'User resumed the run in OpenCode.', FIXED_NOW);
  assert.equal(state.harness, 'opencode');
  assert.equal(state.rulings.at(-1).code, 'harness-changed');
  assert.equal(state.warnings.at(-1).code, 'harness-changed');
  assert.equal(state.history.at(-1).event, 'harness_recorded');
});

test('verifies a published bundle read-only and detects tampering', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-evidence-verify-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const bundle = path.join(tempDir, 'evidence');
  mkdirSync(bundle);
  const { state: captured, manifestBody } = completeEvidenceCapture(captureAll(reviewedState(tempDir), bundle), FIXED_NOW);
  writeFileSync(path.join(bundle, 'evidence-manifest.json'), manifestBody);
  const state = transitionExecution(captured, 'completed', {}, FIXED_NOW);
  const result = verifyEvidenceBundle(state);
  assert.equal(result.head_sha, 'commit-QA-001');
  assert.equal(result.manifest_sha256, state.evidence_capture.manifest_sha256);
  assert.deepEqual(result.items.map((item) => item.evidence_id), ['EVID-001', 'EVID-002']);

  writeFileSync(path.join(bundle, 'evidence-manifest.json'), `${manifestBody} `);
  assert.throws(() => verifyEvidenceBundle(state), /does not match the manifest recorded/);
  writeFileSync(path.join(bundle, 'evidence-manifest.json'), manifestBody);
  writeFileSync(path.join(bundle, state.evidence_capture.items[0].declared_artifacts[1]), 'edited');
  assert.throws(() => verifyEvidenceBundle(state), /changed after EVID-001 was captured/);
  assert.throws(() => verifyEvidenceBundle(reviewedState(tempDir)), /has not passed/);
});

// ---------------------------------------------------------------------------
// AGENTS.md provenance, sync records, and gates (QA-004)
// ---------------------------------------------------------------------------

const CLI = path.join(ASSET_DIR, 'execution_state.mjs');
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const AGENTS_MD_PROVENANCE = [{ path: 'AGENTS.md', sha256: EMPTY_SHA256 }];

/** A temp repo holding the fixture plan and a root AGENTS.md, so the manifest enables integration. */
function enabledFixture(t, prefix) {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const repo = path.join(tempDir, 'repo');
  const featureDir = path.join(repo, 'thoughts', 'password-reset-via-email');
  mkdirSync(featureDir, { recursive: true });
  cpSync(path.dirname(FIXTURE_PATH), featureDir, { recursive: true });
  writeFileSync(path.join(repo, 'AGENTS.md'), '# Repository rules\n');
  const planPath = path.join(featureDir, 'plan.md');
  const manifest = loadAndValidateInputs(planPath);
  assert.equal(manifest.agents_md_root, true);
  return { tempDir, repo, planPath, manifest };
}

function enabledState(t, prefix) {
  const fixture = enabledFixture(t, prefix);
  return { ...fixture, state: createExecutionState(fixture.manifest, context(fixture.repo), FIXED_NOW) };
}

/** The resolution passTask would use for a task, plus any extra fields (agents_md, purpose). */
function resolutionFor(state, taskId, extra = {}) {
  const task = state.tasks.find((entry) => entry.task_id === taskId);
  const resolution = dispatchResolution();
  if (task.planned_agent !== 'auto') resolution.fallback_reason = 'The named agent is not exposed by the runtime.';
  return { ...resolution, ...extra };
}

function passAllTasks(state) {
  return passTask(passDevelopmentTasks(state), 'QA-001');
}

function syncRecord(phase, headSha, overrides = {}) {
  return {
    phase,
    folders: ['src/services'],
    commit: null,
    head_sha: headSha,
    check_exit: 0,
    ...overrides,
  };
}

function runCliCommand(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
}

test('QA-004-S01: dispatches record AGENTS.md paths and hashes', (t) => {
  const { tempDir, state: initial } = enabledState(t, 'exec-implement-agents-md-provenance-');
  assert.deepEqual(initial.agents_md, { enabled: true, syncs: [] });

  // Primary dispatch, then a repair dispatch after a failed validation round.
  let state = transitionTask(initial, 'DEV-001', 'in_progress', {}, FIXED_NOW);
  state = recordTaskDispatch(state, 'DEV-001', resolutionFor(state, 'DEV-001', { agents_md: AGENTS_MD_PROVENANCE }), FIXED_NOW);
  state = transitionTask(state, 'DEV-001', 'validating', {}, FIXED_NOW);
  state = recordRepairFailure(state, 'DEV-001', ['first validation failed'], FIXED_NOW);
  assert.equal(state.tasks[0].status, 'repairing');
  state = recordTaskDispatch(state, 'DEV-001', resolutionFor(state, 'DEV-001', {
    purpose: 'repair',
    agents_md: AGENTS_MD_PROVENANCE,
  }), FIXED_NOW);
  assert.deepEqual(state.tasks[0].dispatches.map((dispatch) => dispatch.purpose), ['primary', 'repair']);
  for (const dispatch of state.tasks[0].dispatches) assert.deepEqual(dispatch.agents_md, AGENTS_MD_PROVENANCE);

  // Final-repair dispatch after a final review with concerns.
  let reviewed = passAllTasks(initial);
  reviewed = recordAgentsMdSync(reviewed, syncRecord('final', completedHead(reviewed)), FIXED_NOW);
  reviewed = recordFinalReview(reviewed, {
    gate: 'CONCERNS',
    validation_commands: [{ command: 'node --test', outcome: 'failed' }],
    findings: ['DEV-002 missed a boundary condition.'],
    commit_shas: [],
    agents_md: AGENTS_MD_PROVENANCE,
  }, FIXED_NOW);
  const reviewEvent = reviewed.history.filter((entry) => entry.event === 'final_review_recorded').at(-1);
  assert.deepEqual(reviewEvent.details.agents_md, AGENTS_MD_PROVENANCE);
  reviewed = recordFinalRepairDispatch(
    reviewed,
    'DEV-002',
    resolutionFor(reviewed, 'DEV-002', { agents_md: AGENTS_MD_PROVENANCE }),
    FIXED_NOW,
  );
  assert.deepEqual(reviewed.final_review.dispatches[0].agents_md, AGENTS_MD_PROVENANCE);

  // Evidence capture dispatch.
  let captured = passFinalReview(recordAgentsMdSync(passAllTasks(initial), syncRecord('final', 'commit-QA-001'), FIXED_NOW));
  const bundle = path.join(tempDir, 'evidence');
  mkdirSync(bundle);
  captured = startEvidenceCapture(captured, { head_sha: 'commit-QA-001', bundle_path: bundle }, FIXED_NOW);
  const item = captured.evidence_capture.items[0];
  writeArtifacts(bundle, item);
  const pass = evidencePass(item);
  pass.dispatch.agents_md = AGENTS_MD_PROVENANCE;
  captured = recordEvidenceItem(captured, item.evidence_id, pass, FIXED_NOW);
  assert.deepEqual(captured.evidence_capture.items[0].dispatches[0].agents_md, AGENTS_MD_PROVENANCE);

  // The provenance survives a write and reload, and a dispatch without it stores [].
  const statePath = path.join(tempDir, 'execution-state.yml');
  writeStateAtomic(statePath, state);
  assert.deepEqual(loadState(statePath).tasks[0].dispatches[1].agents_md, AGENTS_MD_PROVENANCE);
  const bare = recordTaskDispatch(
    transitionTask(initial, 'DEV-001', 'in_progress', {}, FIXED_NOW),
    'DEV-001',
    resolutionFor(initial, 'DEV-001'),
    FIXED_NOW,
  );
  assert.deepEqual(bare.tasks[0].dispatches[0].agents_md, []);
});

test('QA-004-S02: malformed provenance is rejected', (t) => {
  const { tempDir, state: initial } = enabledState(t, 'exec-implement-agents-md-malformed-');
  const state = transitionTask(initial, 'DEV-001', 'in_progress', {}, FIXED_NOW);
  const statePath = path.join(tempDir, 'execution-state.yml');
  writeStateAtomic(statePath, state);
  const before = readFileSync(statePath);
  const snapshot = structuredClone(state);

  const malformed = [
    [{ path: 'AGENTS.md', sha256: EMPTY_SHA256.toUpperCase() }, /sha256 must be 64 lowercase hex/],
    [{ path: 'AGENTS.md', sha256: EMPTY_SHA256.slice(0, 40) }, /sha256 must be 64 lowercase hex/],
    [{ path: '/etc/AGENTS.md', sha256: EMPTY_SHA256 }, /must be repository-relative, not absolute/],
    [{ path: '../AGENTS.md', sha256: EMPTY_SHA256 }, /must not contain a \.\. segment/],
    [{ path: 'src\\AGENTS.md', sha256: EMPTY_SHA256 }, /must not contain a backslash/],
    [{ path: '', sha256: EMPTY_SHA256 }, /must be a non-empty string/],
  ];
  for (const [entry, pattern] of malformed) {
    const resolution = resolutionFor(state, 'DEV-001', { agents_md: [entry] });
    assert.throws(() => recordTaskDispatch(state, 'DEV-001', resolution, FIXED_NOW), pattern);
    assert.deepEqual(state, snapshot, 'a refused dispatch must not mutate its input');

    const result = runCliCommand(['dispatch', statePath, 'DEV-001', '--resolution-json', JSON.stringify(resolution)]);
    assert.notEqual(result.status, 0, `CLI accepted ${JSON.stringify(entry)}`);
    assert.match(result.stderr, pattern);
    assert.deepEqual(readFileSync(statePath), before, 'a refused dispatch must leave the state file unchanged');
  }
});

test('QA-004-S03: state written before this change still loads', (t) => {
  const { tempDir, state: initial } = enabledState(t, 'exec-implement-agents-md-legacy-');
  let state = passTask(initial, 'DEV-001');
  state = transitionTask(state, 'DEV-002', 'in_progress', {}, FIXED_NOW);
  state = recordTaskDispatch(state, 'DEV-002', resolutionFor(state, 'DEV-002'), FIXED_NOW);

  const legacy = structuredClone(state);
  delete legacy.agents_md;
  for (const task of legacy.tasks) task.dispatches.forEach((dispatch) => delete dispatch.agents_md);
  for (const entry of legacy.history) if (entry.details) delete entry.details.agents_md;
  assert.doesNotThrow(() => validateState(legacy));

  const statePath = path.join(tempDir, 'execution-state.yml');
  writeStateAtomic(statePath, legacy);
  let next = loadState(statePath);
  assert.equal(next.agents_md, undefined);

  // Dispatch again and finish DEV-002.
  next = recordTaskDispatch(next, 'DEV-002', resolutionFor(next, 'DEV-002'), FIXED_NOW);
  assert.equal(next.tasks[1].dispatches.length, 2);
  next = transitionTask(next, 'DEV-002', 'validating', {}, FIXED_NOW);
  next = recordValidationEvidence(next, 'DEV-002', validationEvidence('DEV-002'), FIXED_NOW);
  const task = next.tasks[1];
  next = prepareTaskCommit(next, 'DEV-002', {
    expected_parent_sha: 'parent-DEV-002',
    staged_paths: stagedPathsFor(task),
    staged_tree_hash: 'tree-DEV-002',
    commit_message: 'feat: complete DEV-002',
  }, FIXED_NOW);
  next = completeTaskCommit(next, 'DEV-002', {
    commit_sha: 'commit-DEV-002',
    parent_sha: 'parent-DEV-002',
    changed_paths: stagedPathsFor(task),
    tree_hash: 'tree-DEV-002',
    message: 'feat: complete DEV-002',
  }, FIXED_NOW);
  next = passTask(passTask(next, 'DEV-003'), 'QA-001');

  // No sync gate applies: final review and evidence start succeed without any sync record.
  next = passFinalReview(next);
  assert.equal(next.final_review.gate, 'PASS');
  const bundle = path.join(tempDir, 'evidence');
  mkdirSync(bundle);
  next = startEvidenceCapture(next, { head_sha: 'commit-QA-001', bundle_path: bundle }, FIXED_NOW);
  assert.equal(next.evidence_capture.status, 'in_progress');
  assert.equal(next.agents_md, undefined);
  assert.throws(
    () => recordAgentsMdSync(next, syncRecord('post_review', 'commit-QA-001'), FIXED_NOW),
    /integration is off/,
  );

  writeStateAtomic(statePath, next);
  const status = runCliCommand(['status', statePath, '--json']);
  assert.equal(status.status, 0, status.stderr);
  assert.deepEqual(JSON.parse(status.stdout).agents_md, { enabled: false, syncs: [] });
});

test('QA-004-S04: final review waits for a passing final sync', (t) => {
  const { state: initial } = enabledState(t, 'exec-implement-agents-md-review-gate-');
  let state = passAllTasks(initial);

  assert.throws(() => passFinalReview(state), /AGENTS\.md integration is on/);
  state = recordAgentsMdSync(state, syncRecord('final', 'commit-QA-001', { check_exit: 1 }), FIXED_NOW);
  assert.throws(() => passFinalReview(state), /AGENTS\.md integration is on/);
  assert.equal(state.final_review.attempt_count, 0);
  state = recordAgentsMdSync(state, syncRecord('final', 'commit-QA-001'), FIXED_NOW);
  state = passFinalReview(state);
  assert.equal(state.final_review.gate, 'PASS');
  assert.deepEqual(state.agents_md.syncs.map((sync) => sync.check_exit), [1, 0]);
});

test('QA-004-S05: a sync commit becomes the completed head', (t) => {
  const { tempDir, state: initial } = enabledState(t, 'exec-implement-agents-md-head-');
  let state = passAllTasks(initial);
  assert.equal(completedHead(state), 'commit-QA-001');

  state = recordAgentsMdSync(state, syncRecord('final', 'sync-commit', { commit: 'sync-commit' }), FIXED_NOW);
  assert.equal(completedHead(state), 'sync-commit');
  assert.equal(state.final_review.commit_shas.at(-1), 'sync-commit');
  assert.equal(state.agents_md.syncs.at(-1).commit, 'sync-commit');

  state = passFinalReview(state);
  const bundle = path.join(tempDir, 'evidence');
  mkdirSync(bundle);
  assert.throws(
    () => startEvidenceCapture(state, { head_sha: 'commit-QA-001', bundle_path: bundle }, FIXED_NOW),
    /completed head sync-commit/,
  );
  state = startEvidenceCapture(state, { head_sha: 'sync-commit', bundle_path: bundle }, FIXED_NOW);
  assert.equal(state.evidence_capture.head_sha, 'sync-commit');
});

test('QA-004-S06: a review fix needs a fresh check before evidence', (t) => {
  const { tempDir, state: initial } = enabledState(t, 'exec-implement-agents-md-post-review-');
  const bundle = path.join(tempDir, 'evidence');
  mkdirSync(bundle);
  let state = recordAgentsMdSync(passAllTasks(initial), syncRecord('final', 'commit-QA-001'), FIXED_NOW);
  state = passFinalReview(state);
  state = startEvidenceCapture(state, { head_sha: 'commit-QA-001', bundle_path: bundle }, FIXED_NOW);

  // Evidence finds a product defect; the repair loop lands a final-review fix commit.
  state = recordEvidenceItem(state, 'EVID-002', {
    result: 'FAIL',
    classification: 'product_defect',
    dispatch: { model: null },
    findings: ['Unknown emails return 404 while known emails return 202.'],
  }, FIXED_NOW);
  state = recordFinalRepairDispatch(state, 'DEV-003', resolutionFor(state, 'DEV-003'), FIXED_NOW);
  state = recordFinalRepairEvidence(state, {
    passed: true,
    validation_commands: [{ command: 'npx jest', outcome: 'passed' }],
  }, FIXED_NOW);
  const fix = {
    staged_paths: ['src/api/auth/password-reset.controller.ts'],
    tree: 'fix-tree',
    message: 'fix: do not reveal accounts on reset request',
  };
  state = prepareFinalReviewCommit(state, {
    expected_parent_sha: 'commit-QA-001',
    staged_paths: fix.staged_paths,
    staged_tree_hash: fix.tree,
    commit_message: fix.message,
  }, FIXED_NOW);
  state = completeFinalReviewCommit(state, {
    commit_sha: 'fix-commit',
    parent_sha: 'commit-QA-001',
    changed_paths: fix.staged_paths,
    tree_hash: fix.tree,
    message: fix.message,
  }, FIXED_NOW);
  state = passFinalReview(state);
  assert.equal(completedHead(state), 'fix-commit');

  const capture = { head_sha: 'fix-commit', bundle_path: bundle };
  assert.throws(
    () => startEvidenceCapture(state, capture, FIXED_NOW),
    /latest final sync record has check_exit 0 at commit-QA-001.*head_sha fix-commit/,
  );
  state = recordAgentsMdSync(state, syncRecord('post_review', 'fix-commit'), FIXED_NOW);
  state = startEvidenceCapture(state, capture, FIXED_NOW);
  assert.equal(state.evidence_capture.status, 'in_progress');
  assert.equal(state.evidence_capture.head_sha, 'fix-commit');
});

test('QA-004-S07: mid-run sync rules', (t) => {
  const { state: initial } = enabledState(t, 'exec-implement-agents-md-mid-run-');
  let state = passTask(initial, 'DEV-001');
  const headBefore = completedHead(state);

  state = recordAgentsMdSync(state, syncRecord('mid_run', 'mid-sync-commit', {
    after_task: 'DEV-001',
    commit: 'mid-sync-commit',
  }), FIXED_NOW);
  assert.equal(state.agents_md.syncs.length, 1);
  assert.deepEqual(
    { phase: state.agents_md.syncs[0].phase, after_task: state.agents_md.syncs[0].after_task, commit: state.agents_md.syncs[0].commit },
    { phase: 'mid_run', after_task: 'DEV-001', commit: 'mid-sync-commit' },
  );
  assert.equal(completedHead(state), headBefore);
  assert.deepEqual(state.final_review.commit_shas, []);

  const snapshot = structuredClone(state);
  assert.throws(
    () => recordAgentsMdSync(state, syncRecord('mid_run', 'mid-sync-2', { after_task: 'DEV-002' }), FIXED_NOW),
    /needs DEV-002 passed/,
  );
  assert.deepEqual(state, snapshot);
});

test('QA-004-S08: task and fix commits cannot include AGENTS.md', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-agents-md-commit-ban-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const staged = ['src/AGENTS.md', 'src/api/auth/password-reset.controller.ts'];

  // A validated task.
  let task = transitionTask(newState(tempDir), 'DEV-001', 'in_progress', {}, FIXED_NOW);
  task = recordTaskDispatch(task, 'DEV-001', resolutionFor(task, 'DEV-001'), FIXED_NOW);
  task = transitionTask(task, 'DEV-001', 'validating', {}, FIXED_NOW);
  task = recordValidationEvidence(task, 'DEV-001', validationEvidence('DEV-001'), FIXED_NOW);
  const taskPath = path.join(tempDir, 'task-state.yml');
  writeStateAtomic(taskPath, task);
  const taskBefore = readFileSync(taskPath);
  const taskCommit = runCliCommand(['prepare-commit', taskPath, 'DEV-001', '--commit-json', JSON.stringify({
    expected_parent_sha: 'parent-DEV-001',
    staged_paths: staged,
    staged_tree_hash: 'tree-DEV-001',
    commit_message: 'feat: complete DEV-001',
  })]);
  assert.notEqual(taskCommit.status, 0);
  assert.match(taskCommit.stderr, /must not stage AGENTS\.md files \(src\/AGENTS\.md\)/);
  assert.deepEqual(readFileSync(taskPath), taskBefore);

  // A validated final-review repair.
  let review = passAllTasks(newState(tempDir));
  review = recordFinalReview(review, {
    gate: 'CONCERNS',
    validation_commands: [{ command: 'node --test', outcome: 'failed' }],
    findings: ['DEV-003 leaks account existence.'],
    commit_shas: [],
  }, FIXED_NOW);
  review = recordFinalRepairDispatch(review, 'DEV-003', resolutionFor(review, 'DEV-003'), FIXED_NOW);
  review = recordFinalRepairEvidence(review, {
    passed: true,
    validation_commands: [{ command: 'npx jest', outcome: 'passed' }],
  }, FIXED_NOW);
  const reviewPath = path.join(tempDir, 'review-state.yml');
  writeStateAtomic(reviewPath, review);
  const reviewBefore = readFileSync(reviewPath);
  const fixCommit = runCliCommand(['prepare-final-commit', reviewPath, '--commit-json', JSON.stringify({
    expected_parent_sha: 'commit-QA-001',
    staged_paths: staged,
    staged_tree_hash: 'fix-tree',
    commit_message: 'fix: address final review',
  })]);
  assert.notEqual(fixCommit.status, 0);
  assert.match(fixCommit.stderr, /must not stage AGENTS\.md files \(src\/AGENTS\.md\)/);
  assert.deepEqual(readFileSync(reviewPath), reviewBefore);
});

test('QA-004-S09: sync records are refused when integration is off', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-agents-md-off-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const statePath = path.join(tempDir, 'execution-state.yml');
  const init = runCliCommand([
    'init', FIXTURE_PATH, statePath,
    '--repository-root', tempDir,
    '--branch', 'feature/exec-implement',
    '--worktree-identity', 'cli-worktree',
    '--base-commit', '1111111111111111111111111111111111111111',
  ]);
  assert.equal(init.status, 0, init.stderr);
  const status = runCliCommand(['status', statePath, '--json']);
  assert.equal(status.status, 0, status.stderr);
  assert.deepEqual(JSON.parse(status.stdout).agents_md, { enabled: false, syncs: [] });

  const before = readFileSync(statePath);
  for (const record of [
    syncRecord('final', 'commit-QA-001'),
    syncRecord('mid_run', 'mid-sync-commit', { after_task: 'DEV-001', commit: 'mid-sync-commit' }),
  ]) {
    const result = runCliCommand(['agents-md-sync', statePath, '--sync-json', JSON.stringify(record)]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /AGENTS\.md integration is off/);
    assert.deepEqual(readFileSync(statePath), before);
  }
});

const BASE = '1111111111111111111111111111111111111111';

function baselineRecord(overrides = {}) {
  return { head_sha: BASE, folders: ['src/legacy'], decision: 'out_of_scope', approver: 'user', ...overrides };
}

test('an out_of_scope AGENTS.md baseline lets final and post_review syncs leave its folders out', (t) => {
  const { state: initial } = enabledState(t, 'exec-implement-agents-md-baseline-');
  let state = recordAgentsMdBaseline(initial, baselineRecord(), FIXED_NOW);
  assert.deepEqual(state.agents_md.baseline.folders, ['src/legacy']);
  assert.throws(() => recordAgentsMdBaseline(state, baselineRecord(), FIXED_NOW), /already recorded/);

  state = passAllTasks(state);
  assert.throws(
    () => recordAgentsMdSync(state, syncRecord('final', 'commit-QA-001', { excluded_folders: ['src/services'] }), FIXED_NOW),
    /not in the baseline: src\/services/,
  );
  state = recordAgentsMdSync(state, syncRecord('final', 'commit-QA-001', { excluded_folders: ['src/legacy'] }), FIXED_NOW);
  assert.deepEqual(state.agents_md.syncs.at(-1).excluded_folders, ['src/legacy']);
  assert.equal(passFinalReview(state).final_review.gate, 'PASS');

  const tampered = structuredClone(state);
  tampered.agents_md.syncs.at(-1).excluded_folders = ['src/other'];
  assert.throws(() => validateState(tampered), StateValidationError);
});

test('an AGENTS.md baseline is checked against the base commit, the decision, and task progress', (t) => {
  const { tempDir, state: initial } = enabledState(t, 'exec-implement-agents-md-baseline-guards-');
  assert.throws(() => recordAgentsMdBaseline(initial, baselineRecord({ head_sha: 'other' }), FIXED_NOW), /base commit/);
  assert.throws(() => recordAgentsMdBaseline(initial, baselineRecord({ decision: 'ignore' }), FIXED_NOW), /decision/);
  assert.throws(() => recordAgentsMdBaseline(initial, baselineRecord({ folders: [] }), FIXED_NOW), /non-empty/);
  assert.throws(() => recordAgentsMdBaseline(passAllTasks(initial), baselineRecord(), FIXED_NOW), /before any task starts/);

  const statePath = path.join(tempDir, 'state.yml');
  writeStateAtomic(statePath, initial);
  const result = runCliCommand(['agents-md-baseline', statePath, '--baseline-json', JSON.stringify(baselineRecord())]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(loadState(statePath).agents_md.baseline.decision, 'out_of_scope');

  const fixed = recordAgentsMdBaseline(initial, baselineRecord({ decision: 'fix' }), FIXED_NOW);
  assert.throws(
    () => recordAgentsMdSync(passAllTasks(fixed), syncRecord('final', 'commit-QA-001', { excluded_folders: ['src/legacy'] }), FIXED_NOW),
    /out_of_scope AGENTS\.md baseline/,
  );
});

// ---------------------------------------------------------------------------
// Per-stage progress and the schema version check (QA-001 of the split-stage plan)
// ---------------------------------------------------------------------------

const ALL_PENDING = { implement: 'pending', agents_md: 'pending', review: 'pending' };

function failingFinalReview(state) {
  return recordFinalReview(state, {
    gate: 'FAIL',
    validation_commands: [{ command: 'node --test', outcome: 'failed' }],
    findings: ['DEV-002 broke the reset email.'],
    commit_shas: [],
  }, FIXED_NOW);
}

test('QA-001-S01: new state starts with every stage pending', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-progress-init-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const statePath = path.join(tempDir, 'execution-state.yml');

  const result = runCliCommand([
    'init', FIXTURE_PATH, statePath,
    '--repository-root', tempDir,
    '--branch', 'feature/exec-implement',
    '--worktree-identity', 'progress-worktree',
    '--base-commit', '1111111111111111111111111111111111111111',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(loadState(statePath).progress, ALL_PENDING);
  assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')).progress, ALL_PENDING);

  const status = runCliCommand(['status', statePath, '--json']);
  assert.equal(status.status, 0, status.stderr);
  assert.deepEqual(JSON.parse(status.stdout).progress, ALL_PENDING);

  assert.deepEqual(newState(tempDir).progress, ALL_PENDING);
});

test('QA-001-S02: each stage becomes done at its rule', (t) => {
  const { state: initial } = enabledState(t, 'exec-implement-progress-rules-');
  let state = initial;
  for (const taskId of ['DEV-001', 'DEV-002', 'DEV-003']) {
    state = passTask(state, taskId);
    assert.deepEqual(state.progress, ALL_PENDING, `after ${taskId} only some tasks have passed`);
  }

  state = passTask(state, 'QA-001');
  assert.deepEqual(state.progress, { implement: 'done', agents_md: 'pending', review: 'pending' });

  // A failing final sync does not finish the folder-guide stage; a passing one does.
  state = recordAgentsMdSync(state, syncRecord('final', 'commit-QA-001', { check_exit: 1 }), FIXED_NOW);
  assert.equal(state.progress.agents_md, 'pending');
  state = recordAgentsMdSync(state, syncRecord('final', 'commit-QA-001'), FIXED_NOW);
  assert.deepEqual(state.progress, { implement: 'done', agents_md: 'done', review: 'pending' });

  state = passFinalReview(state);
  assert.deepEqual(state.progress, { implement: 'done', agents_md: 'done', review: 'done' });
  assert.doesNotThrow(() => validateState(state));
});

test('QA-001-S03: a failing final review resets review progress to pending', (t) => {
  const { state: initial } = enabledState(t, 'exec-implement-progress-review-reset-');
  let state = recordAgentsMdSync(passAllTasks(initial), syncRecord('final', 'commit-QA-001'), FIXED_NOW);
  state = passFinalReview(state);
  assert.equal(state.progress.review, 'done');

  state = failingFinalReview(state);
  assert.equal(state.final_review.gate, 'FAIL');
  assert.deepEqual(state.progress, { implement: 'done', agents_md: 'done', review: 'pending' });
  assert.doesNotThrow(() => validateState(state));

  // The same holds with the integration off.
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-progress-review-reset-off-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const reviewed = reviewedState(tempDir);
  assert.equal(reviewed.progress.review, 'done');
  assert.equal(failingFinalReview(reviewed).progress.review, 'pending');
});

test('QA-001-S04: integration off finishes the folder-guide stage once every task passed', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-progress-integration-off-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const initial = newState(tempDir);
  assert.equal(initial.agents_md.enabled, false);

  const partial = passDevelopmentTasks(initial);
  assert.deepEqual(partial.progress, ALL_PENDING);

  const state = passAllTasks(initial);
  assert.equal(state.agents_md.syncs.length, 0);
  assert.deepEqual(state.progress, { implement: 'done', agents_md: 'done', review: 'pending' });
  assert.doesNotThrow(() => validateState(state));
});

test('QA-001-S05: a state with schema_version 2 is refused with a restart message', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-progress-schema-2-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const statePath = path.join(tempDir, 'execution-state.yml');
  const old = structuredClone(newState(tempDir));
  old.schema_version = 2;
  delete old.progress;
  writeFileSync(statePath, `${JSON.stringify(old, null, 2)}\n`);
  const before = readFileSync(statePath);

  const refusedAsOld = (error) => {
    assert.ok(error instanceof StateValidationError);
    assert.equal(error.diagnostics.length, 1);
    assert.equal(error.diagnostics[0].path, 'schema_version');
    assert.match(error.diagnostics[0].message, /older single execute stage/);
    assert.match(error.diagnostics[0].message, /restart/);
    return true;
  };
  assert.throws(() => validateState(old), refusedAsOld);
  assert.throws(() => loadState(statePath), refusedAsOld);

  const result = runCliCommand(['validate', statePath]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /schema_version/);
  assert.match(result.stderr, /restart/);
  assert.match(result.stderr, /exec-implement/);
  assert.deepEqual(readFileSync(statePath), before, 'a refused state must not be rewritten');
});

test('QA-001-S06: a hand-edited progress value is rejected by validate', (t) => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'exec-implement-progress-hand-edit-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const statePath = path.join(tempDir, 'execution-state.yml');
  const state = passAllTasks(newState(tempDir));
  assert.equal(state.final_review.gate, 'PENDING');
  assert.equal(state.progress.review, 'pending');
  writeStateAtomic(statePath, state);
  assert.equal(runCliCommand(['validate', statePath]).status, 0);

  const edited = structuredClone(state);
  edited.progress.review = 'done';
  writeFileSync(statePath, `${JSON.stringify(edited, null, 2)}\n`);

  assert.throws(() => validateState(edited), (error) => {
    assert.ok(error instanceof StateValidationError);
    assert.deepEqual(error.diagnostics, [{
      path: 'progress.review',
      message: 'must equal pending, the value derived from the rest of the state',
    }]);
    return true;
  });
  const result = runCliCommand(['validate', statePath]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /progress\.review/);
  assert.match(result.stderr, /derived from the rest of the state/);

  // An unknown stage or value is refused too.
  const unknown = structuredClone(state);
  unknown.progress.evidence = 'done';
  const diagnosticsOf = (input) => {
    try {
      validateState(input);
    } catch (error) {
      assert.ok(error instanceof StateValidationError);
      return error.diagnostics;
    }
    assert.fail('validateState accepted a hand-edited progress');
  };
  assert.deepEqual(diagnosticsOf(unknown), [{ path: 'progress', message: 'has unknown fields: evidence' }]);
  const badValue = structuredClone(state);
  badValue.progress.implement = 'finished';
  assert.deepEqual(diagnosticsOf(badValue), [{ path: 'progress.implement', message: 'must be one of: pending, done' }]);
});
