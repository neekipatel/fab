#!/usr/bin/env node

import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isAgentsMdPath } from '../../create-tech-plan/assets/agents_md_chain.mjs';
import { InputValidationError, loadAndValidateInputs } from './validate_inputs.mjs';

export const STATE_SCHEMA_VERSION = 3;
/** The schema the older single execute stage wrote; its runs cannot be resumed by the split stages. */
const SINGLE_EXECUTE_STAGE_SCHEMA_VERSION = 2;
export const PROGRESS_STAGES = ['implement', 'agents_md', 'review'];
export const PROGRESS_VALUES = ['pending', 'done'];
export const MAX_FIX_RETEST_ROUNDS = 5;
export const EXECUTION_STATUSES = ['pending', 'in_progress', 'blocked', 'failed', 'completed'];
export const TASK_STATUSES = [
  'pending',
  'in_progress',
  'validating',
  'repairing',
  'committing',
  'blocked',
  'failed',
  'passed',
];
export const QA_GATES = ['PENDING', 'PASS', 'CONCERNS', 'FAIL', 'WAIVED'];
export const DISPATCH_MODES = ['native_named', 'emulated_definition', 'auto'];
export const CAPTURE_STATUSES = ['pending', 'in_progress', 'passed', 'blocked'];
export const EVIDENCE_ITEM_STATUSES = ['pending', 'failed', 'blocked', 'passed'];
export const EVIDENCE_FAILURE_CLASSES = ['capture_defect', 'product_defect', 'environment'];
export const EVIDENCE_CONDITION_RESULTS = ['PASS', 'FAIL', 'WAIVED'];
export const WAIVER_FIELDS = ['approver', 'reason', 'accepted_risk'];
export const EVIDENCE_MANIFEST_NAME = 'evidence-manifest.json';
export const AGENTS_MD_SYNC_PHASES = ['mid_run', 'final', 'post_review'];
export const AGENTS_MD_BASELINE_DECISIONS = ['fix', 'out_of_scope'];
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

const TASK_TRANSITIONS = {
  pending: ['in_progress', 'blocked', 'failed'],
  in_progress: ['validating', 'repairing', 'blocked', 'failed'],
  validating: ['repairing', 'blocked', 'failed'],
  repairing: ['validating', 'blocked', 'failed'],
  committing: ['blocked', 'failed'],
  blocked: ['in_progress'],
  failed: [],
  passed: [],
};

const EXECUTION_TRANSITIONS = {
  pending: ['in_progress', 'blocked', 'failed'],
  in_progress: ['blocked', 'failed', 'completed'],
  blocked: ['in_progress', 'failed'],
  failed: [],
  completed: [],
};

export class StateValidationError extends Error {
  constructor(diagnostics) {
    super(`Execution state validation failed with ${diagnostics.length} error${diagnostics.length === 1 ? '' : 's'}`);
    this.name = 'StateValidationError';
    this.diagnostics = diagnostics;
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function timestamp(now = new Date()) {
  const value = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(value.getTime())) throw new TypeError('now must be a valid date');
  return value.toISOString();
}

function nonEmptyString(value, name) {
  if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`${name} must be a non-empty string`);
  return value;
}

function canonicalPath(value, name) {
  return path.resolve(nonEmptyString(value, name));
}

/** Why a value is not a safe repository-relative path, or null when it is. */
function repoRelativePathProblem(value) {
  if (typeof value !== 'string' || value.trim() === '') return 'must be a non-empty string';
  if (value.includes('\\')) return 'must not contain a backslash';
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) return 'must be repository-relative, not absolute';
  if (value.split('/').includes('..')) return 'must not contain a .. segment';
  return null;
}

function repoRelativePath(value, name) {
  const problem = repoRelativePathProblem(value);
  if (problem) throw new TypeError(`${name} ${problem}`);
  return value;
}

/** Normalize the optional AGENTS.md provenance list ({path, sha256}) given to a dispatched agent. */
function normalizeAgentsMd(value, name) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new TypeError(`${name} must be an array of {path, sha256}`);
  return value.map((entry, index) => {
    if (!isRecord(entry)) throw new TypeError(`${name}[${index}] must be an object with path and sha256`);
    const file = repoRelativePath(entry.path, `${name}[${index}].path`);
    if (typeof entry.sha256 !== 'string' || !SHA256_PATTERN.test(entry.sha256)) {
      throw new TypeError(`${name}[${index}].sha256 must be 64 lowercase hex characters`);
    }
    return { path: file, sha256: entry.sha256 };
  });
}

/** A state written before the agents_md block existed has the integration off. */
function agentsMdEnabled(state) {
  return isRecord(state.agents_md) && state.agents_md.enabled === true;
}

function agentsMdStatus(state) {
  return isRecord(state.agents_md) ? clone(state.agents_md) : { enabled: false, syncs: [] };
}

function addHistory(state, event, {
  task_id = null,
  from = null,
  to = null,
  details = {},
  at,
} = {}) {
  state.history.push({
    sequence: state.history.length,
    at: at ?? state.updated_at,
    event,
    task_id,
    from,
    to,
    details: clone(details),
  });
}

function setUpdatedAt(state, now) {
  state.updated_at = timestamp(now);
  return state.updated_at;
}

function requireManifest(manifest) {
  if (!isRecord(manifest)
      || !isRecord(manifest.plan)
      || !Array.isArray(manifest.ordered_tasks)
      || typeof manifest.plan.plan_id !== 'string'
      || typeof manifest.plan.slug !== 'string'
      || typeof manifest.plan.fingerprint !== 'string'
      || typeof manifest.plan.path !== 'string'
      || typeof manifest.plan.version !== 'string'
      || !isRecord(manifest.evidence)
      || !Array.isArray(manifest.evidence.items)
      || typeof manifest.evidence.fingerprint !== 'string') {
    throw new TypeError('manifest must be normalized output from validate_inputs.mjs --json');
  }
}

function initialTaskState(entry) {
  return {
    task_id: entry.task_id,
    kind: entry.kind,
    phase: entry.phase,
    phase_name: entry.phase_name,
    sequence_index: entry.sequence_index,
    dependencies: [...entry.dependencies],
    declared_files: clone(entry.declared_files),
    planned_agent: entry.planned_agent,
    effective_agent: null,
    dispatch_mode: null,
    resolved_definition_source: null,
    fallback_reason: null,
    model: null,
    dispatches: [],
    status: 'pending',
    attempt_count: 0,
    repair_round_count: 0,
    fix_retest_round_count: 0,
    qa_gate: entry.kind === 'qa' ? 'PENDING' : null,
    waiver: null,
    started_at: null,
    completed_at: null,
    latest_validation_passed: false,
    validation_commands: [],
    acceptance_criteria_evidence: [],
    files_changed: [],
    pending_commit: null,
    plan_deviations: [],
    warnings: [],
    findings: [],
    blockers: [],
    rulings: [],
    commit_sha: null,
  };
}

function initialEvidenceItem(item) {
  return {
    evidence_id: item.evidence_id,
    question: item.question,
    change_types: [...item.change_types],
    source_refs: [...item.source_refs],
    declared_artifacts: [...item.artifacts],
    acceptance: [...item.acceptance],
    status: 'pending',
    attempt_count: 0,
    dispatches: [],
    artifacts: [],
    acceptance_results: [],
    commands: [],
    cleanup: [],
    findings: [],
  };
}

function initialEvidenceCapture(items) {
  return {
    status: 'pending',
    head_sha: null,
    bundle_path: null,
    capture_worktree: null,
    started_at: null,
    completed_at: null,
    manifest_sha256: null,
    items: items.map(initialEvidenceItem),
  };
}

function resetEvidenceCapture(state) {
  state.evidence_capture = initialEvidenceCapture(state.evidence_capture.items.map((item) => ({
    evidence_id: item.evidence_id,
    question: item.question,
    change_types: item.change_types,
    source_refs: item.source_refs,
    artifacts: item.declared_artifacts,
    acceptance: item.acceptance,
  })));
}

/** The commit evidence must be captured from: the last final-review fix, else the last task checkpoint. */
export function completedHead(state) {
  if (state.final_review.commit_shas.length > 0) return state.final_review.commit_shas.at(-1);
  const last = [...state.tasks].sort((a, b) => a.sequence_index - b.sequence_index).at(-1);
  return last?.commit_sha ?? null;
}

/**
 * The latest final or post_review AGENTS.md sync record, and whether it passed at the completed head.
 * evidence-start requires it to pass while the integration is on; the review stage is not done until it does.
 */
function agentsMdHeadSync(state) {
  const latest = state.agents_md.syncs.filter((sync) => sync.phase === 'final' || sync.phase === 'post_review').at(-1);
  const head = completedHead(state);
  return { latest, head, passed: Boolean(latest) && latest.check_exit === 0 && latest.head_sha === head };
}

/**
 * Each execution stage's completion, derived only from the rest of the state, as the scalar
 * `pending`/`done` fields fab's done checks read: exec-implement, exec-agents-md, exec-review.
 */
export function deriveProgress(state) {
  const done = (value) => (value ? 'done' : 'pending');
  const implement = state.tasks.every((task) => task.status === 'passed');
  const agentsMd = implement && (!agentsMdEnabled(state)
    || state.agents_md.syncs.some((sync) => sync.phase === 'final' && sync.check_exit === 0));
  const review = agentsMd
    && state.final_review.gate === 'PASS'
    && state.final_review.pending_commit === null
    && (!agentsMdEnabled(state) || agentsMdHeadSync(state).passed);
  return { implement: done(implement), agents_md: done(agentsMd), review: done(review) };
}

/** Store the derived progress on the state; every write goes through it so the file is always current. */
function withProgress(state) {
  state.progress = deriveProgress(state);
  return state;
}

export function createExecutionState(manifest, context, now = new Date()) {
  requireManifest(manifest);
  if (!isRecord(context)) throw new TypeError('context must be an object');
  if (Object.hasOwn(context, 'max_fix_retest_rounds')
      && context.max_fix_retest_rounds !== MAX_FIX_RETEST_ROUNDS) {
    throw new Error(`max_fix_retest_rounds is fixed at ${MAX_FIX_RETEST_ROUNDS}`);
  }

  const at = timestamp(now);
  const state = {
    schema_version: STATE_SCHEMA_VERSION,
    plan: {
      path: canonicalPath(manifest.plan.path, 'manifest.plan.path'),
      plan_id: manifest.plan.plan_id,
      slug: manifest.plan.slug,
      version: manifest.plan.version,
      fingerprint: manifest.plan.fingerprint,
    },
    inputs: {
      feature_id: nonEmptyString(manifest.feature_id, 'manifest.feature_id'),
      issue_url: manifest.issue_url ?? null,
      evidence: {
        path: canonicalPath(manifest.evidence.path, 'manifest.evidence.path'),
        version: manifest.evidence.version,
        fingerprint: manifest.evidence.fingerprint,
      },
      prd: manifest.prd ? {
        path: canonicalPath(manifest.prd.path, 'manifest.prd.path'),
        fingerprint: manifest.prd.fingerprint,
      } : null,
    },
    repository: {
      root: canonicalPath(context.repository_root, 'context.repository_root'),
      branch: nonEmptyString(context.branch, 'context.branch'),
      worktree_identity: nonEmptyString(context.worktree_identity, 'context.worktree_identity'),
    },
    base_commit: nonEmptyString(context.base_commit, 'context.base_commit'),
    harness: context.harness === undefined || context.harness === null
      ? null
      : nonEmptyString(context.harness, 'context.harness'),
    baseline: {
      worktree_status: Array.isArray(context.worktree_status) ? clone(context.worktree_status) : [],
    },
    status: 'pending',
    created_at: at,
    updated_at: at,
    completed_at: null,
    max_fix_retest_rounds: MAX_FIX_RETEST_ROUNDS,
    tasks: manifest.ordered_tasks.map(initialTaskState),
    final_review: {
      gate: 'PENDING',
      attempt_count: 0,
      repair_round_count: 0,
      latest_repair_validation_passed: false,
      validation_commands: [],
      repair_validation_commands: [],
      findings: [],
      dispatches: [],
      pending_commit: null,
      commit_shas: [],
      completed_at: null,
    },
    evidence_capture: initialEvidenceCapture(manifest.evidence.items),
    agents_md: { enabled: manifest.agents_md_root === true, syncs: [] },
    warnings: clone(manifest.warnings ?? []),
    rulings: [],
    history: [],
  };
  addHistory(state, 'execution_initialized', {
    details: {
      plan_id: state.plan.plan_id,
      fingerprint: state.plan.fingerprint,
      base_commit: state.base_commit,
      harness: state.harness,
      task_count: state.tasks.length,
      evidence_item_count: state.evidence_capture.items.length,
      evidence_fingerprint: state.inputs.evidence.fingerprint,
      agents_md_enabled: state.agents_md.enabled,
    },
    at,
  });
  validateState(withProgress(state));
  return state;
}

function diagnostic(errors, fieldPath, message) {
  errors.push({ path: fieldPath, message });
}

function validateString(value, fieldPath, errors, nullable = false) {
  if (nullable && value === null) return;
  if (typeof value !== 'string' || value.trim() === '') diagnostic(errors, fieldPath, 'must be a non-empty string');
}

function validateStringArray(value, fieldPath, errors) {
  if (!Array.isArray(value)) {
    diagnostic(errors, fieldPath, 'must be an array');
    return;
  }
  value.forEach((item, index) => validateString(item, `${fieldPath}[${index}]`, errors));
}

function validateDigest(value, fieldPath, errors) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) diagnostic(errors, fieldPath, 'must be a SHA-256 hex digest');
}

function validateRepoRelativePath(value, fieldPath, errors) {
  const problem = repoRelativePathProblem(value);
  if (problem) diagnostic(errors, fieldPath, problem);
}

/** agents_md may be absent on dispatch records written before the field existed. */
function validateDispatchAgentsMd(dispatch, fieldPath, errors) {
  if (!isRecord(dispatch) || dispatch.agents_md === undefined) return;
  if (!Array.isArray(dispatch.agents_md)) {
    diagnostic(errors, `${fieldPath}.agents_md`, 'must be an array');
    return;
  }
  dispatch.agents_md.forEach((entry, index) => {
    const entryPath = `${fieldPath}.agents_md[${index}]`;
    if (!isRecord(entry)) {
      diagnostic(errors, entryPath, 'must be an object with path and sha256');
      return;
    }
    validateRepoRelativePath(entry.path, `${entryPath}.path`, errors);
    if (typeof entry.sha256 !== 'string' || !SHA256_PATTERN.test(entry.sha256)) {
      diagnostic(errors, `${entryPath}.sha256`, 'must be 64 lowercase hex characters');
    }
  });
}

/** The agents_md block may be absent on states written before AGENTS.md integration existed. */
function validateAgentsMdBlock(state, errors) {
  if (state.agents_md === undefined) return;
  const block = state.agents_md;
  if (!isRecord(block)) {
    diagnostic(errors, 'agents_md', 'must be an object');
    return;
  }
  if (typeof block.enabled !== 'boolean') diagnostic(errors, 'agents_md.enabled', 'must be a boolean');
  if (!Array.isArray(block.syncs)) {
    diagnostic(errors, 'agents_md.syncs', 'must be an array');
    return;
  }
  if (block.enabled !== true && block.syncs.length > 0) {
    diagnostic(errors, 'agents_md.syncs', 'must be empty while AGENTS.md integration is off');
  }
  const outOfScope = validateAgentsMdBaseline(block, errors);
  const taskIds = new Set(Array.isArray(state.tasks) ? state.tasks.map((task) => task?.task_id) : []);
  block.syncs.forEach((sync, index) => {
    const fieldPath = `agents_md.syncs[${index}]`;
    if (!isRecord(sync)) {
      diagnostic(errors, fieldPath, 'must be an object');
      return;
    }
    if (!AGENTS_MD_SYNC_PHASES.includes(sync.phase)) {
      diagnostic(errors, `${fieldPath}.phase`, `must be one of: ${AGENTS_MD_SYNC_PHASES.join(', ')}`);
    }
    if (sync.phase === 'mid_run') {
      validateString(sync.after_task, `${fieldPath}.after_task`, errors);
      if (typeof sync.after_task === 'string' && !taskIds.has(sync.after_task)) {
        diagnostic(errors, `${fieldPath}.after_task`, `references unknown task ${sync.after_task}`);
      }
    } else if (sync.after_task !== null) {
      diagnostic(errors, `${fieldPath}.after_task`, 'must be null unless phase is mid_run');
    }
    if (!Array.isArray(sync.folders) || sync.folders.length === 0) {
      diagnostic(errors, `${fieldPath}.folders`, 'must be a non-empty array');
    } else {
      sync.folders.forEach((folder, folderIndex) => validateRepoRelativePath(folder, `${fieldPath}.folders[${folderIndex}]`, errors));
    }
    validateString(sync.commit, `${fieldPath}.commit`, errors, true);
    validateString(sync.head_sha, `${fieldPath}.head_sha`, errors);
    if (!Number.isInteger(sync.check_exit) || sync.check_exit < 0) {
      diagnostic(errors, `${fieldPath}.check_exit`, 'must be a non-negative integer');
    }
    if (sync.excluded_folders !== undefined) {
      if (!Array.isArray(sync.excluded_folders)) {
        diagnostic(errors, `${fieldPath}.excluded_folders`, 'must be an array');
      } else {
        sync.excluded_folders.forEach((folder, folderIndex) => {
          if (!outOfScope.has(folder)) {
            diagnostic(errors, `${fieldPath}.excluded_folders[${folderIndex}]`, 'must be an out_of_scope baseline folder');
          }
        });
      }
    }
    validateString(sync.at, `${fieldPath}.at`, errors);
  });
}

/**
 * The optional preflight baseline: folders whose AGENTS.md check already failed at the base commit,
 * and the user's decision. Returns the folders a sync may leave out of its gate check.
 */
function validateAgentsMdBaseline(block, errors) {
  const outOfScope = new Set();
  if (block.baseline === undefined) return outOfScope;
  const baseline = block.baseline;
  if (!isRecord(baseline)) {
    diagnostic(errors, 'agents_md.baseline', 'must be an object');
    return outOfScope;
  }
  if (block.enabled !== true) diagnostic(errors, 'agents_md.baseline', 'must be absent while AGENTS.md integration is off');
  validateString(baseline.head_sha, 'agents_md.baseline.head_sha', errors);
  if (!Array.isArray(baseline.folders) || baseline.folders.length === 0) {
    diagnostic(errors, 'agents_md.baseline.folders', 'must be a non-empty array');
  } else {
    baseline.folders.forEach((folder, index) => validateRepoRelativePath(folder, `agents_md.baseline.folders[${index}]`, errors));
  }
  if (!AGENTS_MD_BASELINE_DECISIONS.includes(baseline.decision)) {
    diagnostic(errors, 'agents_md.baseline.decision', `must be one of: ${AGENTS_MD_BASELINE_DECISIONS.join(', ')}`);
  }
  validateString(baseline.approver, 'agents_md.baseline.approver', errors);
  validateString(baseline.at, 'agents_md.baseline.at', errors);
  if (baseline.decision === 'out_of_scope' && Array.isArray(baseline.folders)) {
    baseline.folders.forEach((folder) => outOfScope.add(folder));
  }
  return outOfScope;
}

function validateEvidenceCapture(capture, errors) {
  if (!isRecord(capture)) {
    diagnostic(errors, 'evidence_capture', 'must be an object');
    return;
  }
  if (!CAPTURE_STATUSES.includes(capture.status)) {
    diagnostic(errors, 'evidence_capture.status', `must be one of: ${CAPTURE_STATUSES.join(', ')}`);
  }
  for (const key of ['head_sha', 'bundle_path', 'capture_worktree', 'started_at', 'completed_at']) {
    validateString(capture[key], `evidence_capture.${key}`, errors, true);
  }
  if (capture.status !== 'pending') {
    validateString(capture.head_sha, 'evidence_capture.head_sha', errors);
    validateString(capture.bundle_path, 'evidence_capture.bundle_path', errors);
  }
  if (capture.manifest_sha256 !== null) validateDigest(capture.manifest_sha256, 'evidence_capture.manifest_sha256', errors);
  if (!Array.isArray(capture.items) || capture.items.length === 0) {
    diagnostic(errors, 'evidence_capture.items', 'must be a non-empty array');
    return;
  }
  const ids = new Set();
  capture.items.forEach((item, index) => {
    const fieldPath = `evidence_capture.items[${index}]`;
    if (!isRecord(item)) {
      diagnostic(errors, fieldPath, 'must be an object');
      return;
    }
    validateString(item.evidence_id, `${fieldPath}.evidence_id`, errors);
    if (ids.has(item.evidence_id)) diagnostic(errors, `${fieldPath}.evidence_id`, 'must be unique');
    ids.add(item.evidence_id);
    if (!EVIDENCE_ITEM_STATUSES.includes(item.status)) {
      diagnostic(errors, `${fieldPath}.status`, `must be one of: ${EVIDENCE_ITEM_STATUSES.join(', ')}`);
    }
    if (!Number.isInteger(item.attempt_count) || item.attempt_count < 0 || item.attempt_count > MAX_FIX_RETEST_ROUNDS) {
      diagnostic(errors, `${fieldPath}.attempt_count`, `must be between 0 and ${MAX_FIX_RETEST_ROUNDS}`);
    }
    validateStringArray(item.declared_artifacts, `${fieldPath}.declared_artifacts`, errors);
    validateStringArray(item.acceptance, `${fieldPath}.acceptance`, errors);
    for (const key of ['change_types', 'source_refs', 'dispatches', 'artifacts', 'acceptance_results', 'commands', 'cleanup', 'findings']) {
      if (!Array.isArray(item[key])) diagnostic(errors, `${fieldPath}.${key}`, 'must be an array');
    }
    if (Array.isArray(item.dispatches)) {
      item.dispatches.forEach((dispatch, dispatchIndex) => validateDispatchAgentsMd(dispatch, `${fieldPath}.dispatches[${dispatchIndex}]`, errors));
    }
    if (Array.isArray(item.acceptance_results)) {
      item.acceptance_results.forEach((entry, resultIndex) => {
        if (entry?.result !== 'WAIVED') return;
        const waiverPath = `${fieldPath}.acceptance_results[${resultIndex}].waiver`;
        if (!isRecord(entry.waiver)) {
          diagnostic(errors, waiverPath, 'is required for a WAIVED condition');
        } else {
          for (const key of WAIVER_FIELDS) validateString(entry.waiver[key], `${waiverPath}.${key}`, errors);
        }
      });
    }
    if (item.status === 'passed'
        && (!Array.isArray(item.artifacts) || item.artifacts.length !== item.declared_artifacts?.length)) {
      diagnostic(errors, `${fieldPath}.artifacts`, 'a passed item must record every declared artifact');
    }
  });
  if (capture.status === 'passed') {
    if (capture.items.some((item) => item.status !== 'passed')) {
      diagnostic(errors, 'evidence_capture.status', 'cannot be passed until every evidence item has passed');
    }
    if (capture.manifest_sha256 === null) diagnostic(errors, 'evidence_capture.manifest_sha256', 'is required once capture has passed');
    validateString(capture.completed_at, 'evidence_capture.completed_at', errors);
  }
}

function validatePendingCommit(pending, fieldPath, errors) {
  if (pending === null) return;
  if (!isRecord(pending)) {
    diagnostic(errors, fieldPath, 'must be an object or null');
    return;
  }
  validateString(pending.expected_parent_sha, `${fieldPath}.expected_parent_sha`, errors);
  validateStringArray(pending.staged_paths, `${fieldPath}.staged_paths`, errors);
  validateString(pending.staged_tree_hash, `${fieldPath}.staged_tree_hash`, errors);
  validateString(pending.commit_message, `${fieldPath}.commit_message`, errors);
  validateString(pending.prepared_at, `${fieldPath}.prepared_at`, errors);
}

export function validateState(state) {
  const errors = [];
  if (!isRecord(state)) throw new StateValidationError([{ path: 'state', message: 'must be an object' }]);

  if (state.schema_version === SINGLE_EXECUTE_STAGE_SCHEMA_VERSION) {
    throw new StateValidationError([{
      path: 'schema_version',
      message: `is ${SINGLE_EXECUTE_STAGE_SCHEMA_VERSION}: this run used the older single execute stage and cannot be `
        + 'resumed by the split execution stages; restart it: remove this execution state and run the exec-implement stage again',
    }]);
  }
  if (state.schema_version !== STATE_SCHEMA_VERSION) {
    diagnostic(errors, 'schema_version', `must equal ${STATE_SCHEMA_VERSION}`);
  }
  if (state.max_fix_retest_rounds !== MAX_FIX_RETEST_ROUNDS) {
    diagnostic(errors, 'max_fix_retest_rounds', `must equal fixed value ${MAX_FIX_RETEST_ROUNDS}`);
  }
  if (!isRecord(state.plan)) {
    diagnostic(errors, 'plan', 'must be an object');
  } else {
    for (const key of ['path', 'plan_id', 'slug', 'version', 'fingerprint']) validateString(state.plan[key], `plan.${key}`, errors);
    validateDigest(state.plan.fingerprint, 'plan.fingerprint', errors);
  }
  if (!isRecord(state.inputs)) {
    diagnostic(errors, 'inputs', 'must be an object');
  } else {
    validateString(state.inputs.feature_id, 'inputs.feature_id', errors);
    validateString(state.inputs.issue_url, 'inputs.issue_url', errors, true);
    if (!isRecord(state.inputs.evidence)) {
      diagnostic(errors, 'inputs.evidence', 'must be an object');
    } else {
      validateString(state.inputs.evidence.path, 'inputs.evidence.path', errors);
      validateString(state.inputs.evidence.version, 'inputs.evidence.version', errors);
      validateDigest(state.inputs.evidence.fingerprint, 'inputs.evidence.fingerprint', errors);
    }
    if (state.inputs.prd !== null) {
      if (!isRecord(state.inputs.prd)) diagnostic(errors, 'inputs.prd', 'must be an object or null');
      else {
        validateString(state.inputs.prd.path, 'inputs.prd.path', errors);
        validateDigest(state.inputs.prd.fingerprint, 'inputs.prd.fingerprint', errors);
      }
    }
  }
  if (!isRecord(state.repository)) {
    diagnostic(errors, 'repository', 'must be an object');
  } else {
    for (const key of ['root', 'branch', 'worktree_identity']) {
      validateString(state.repository[key], `repository.${key}`, errors);
    }
  }
  validateString(state.base_commit, 'base_commit', errors);
  validateString(state.harness, 'harness', errors, true);
  if (!isRecord(state.baseline) || !Array.isArray(state.baseline.worktree_status)) {
    diagnostic(errors, 'baseline.worktree_status', 'must be an array');
  }
  if (!EXECUTION_STATUSES.includes(state.status)) {
    diagnostic(errors, 'status', `must be one of: ${EXECUTION_STATUSES.join(', ')}`);
  }
  validateString(state.created_at, 'created_at', errors);
  validateString(state.updated_at, 'updated_at', errors);
  if (state.completed_at !== null) validateString(state.completed_at, 'completed_at', errors);

  if (!Array.isArray(state.tasks)) {
    diagnostic(errors, 'tasks', 'must be an array');
  } else {
    const ids = new Set();
    state.tasks.forEach((task, index) => {
      const fieldPath = `tasks[${index}]`;
      if (!isRecord(task)) {
        diagnostic(errors, fieldPath, 'must be an object');
        return;
      }
      validateString(task.task_id, `${fieldPath}.task_id`, errors);
      if (ids.has(task.task_id)) diagnostic(errors, `${fieldPath}.task_id`, 'must be unique');
      ids.add(task.task_id);
      if (!['dev', 'qa'].includes(task.kind)) diagnostic(errors, `${fieldPath}.kind`, 'must be dev or qa');
      if (!Number.isInteger(task.phase) || task.phase < 1) {
        diagnostic(errors, `${fieldPath}.phase`, 'must be a positive integer');
      }
      validateString(task.phase_name, `${fieldPath}.phase_name`, errors);
      if (task.sequence_index !== index) diagnostic(errors, `${fieldPath}.sequence_index`, `must equal ${index}`);
      validateStringArray(task.dependencies, `${fieldPath}.dependencies`, errors);
      if (!isRecord(task.declared_files)) diagnostic(errors, `${fieldPath}.declared_files`, 'must be an object');
      validateString(task.planned_agent, `${fieldPath}.planned_agent`, errors);
      if (task.effective_agent !== null) validateString(task.effective_agent, `${fieldPath}.effective_agent`, errors);
      validateString(task.resolved_definition_source, `${fieldPath}.resolved_definition_source`, errors, true);
      validateString(task.fallback_reason, `${fieldPath}.fallback_reason`, errors, true);
      if (task.dispatch_mode !== null && !DISPATCH_MODES.includes(task.dispatch_mode)) {
        diagnostic(errors, `${fieldPath}.dispatch_mode`, `must be one of: ${DISPATCH_MODES.join(', ')}`);
      }
      if (task.dispatch_mode === 'emulated_definition' && !task.resolved_definition_source) {
        diagnostic(errors, `${fieldPath}.resolved_definition_source`, 'is required for emulated_definition dispatch');
      }
      if (task.dispatch_mode === 'auto' && task.planned_agent !== 'auto' && !task.fallback_reason) {
        diagnostic(errors, `${fieldPath}.fallback_reason`, 'is required when a named agent falls back to auto');
      }
      // model may be absent on states written before the field existed.
      if (task.model !== undefined) {
        validateString(task.model, `${fieldPath}.model`, errors, true);
        if (task.model !== null && task.dispatch_mode !== 'auto') {
          diagnostic(errors, `${fieldPath}.model`, 'is only recorded for auto dispatches');
        }
      }
      if (!Array.isArray(task.dispatches)) {
        diagnostic(errors, `${fieldPath}.dispatches`, 'must be an array');
      } else {
        task.dispatches.forEach((dispatch, dispatchIndex) => {
          const dispatchPath = `${fieldPath}.dispatches[${dispatchIndex}]`;
          if (!isRecord(dispatch)) {
            diagnostic(errors, dispatchPath, 'must be an object');
            return;
          }
          validateString(dispatch.effective_agent, `${dispatchPath}.effective_agent`, errors);
          if (!DISPATCH_MODES.includes(dispatch.dispatch_mode)) {
            diagnostic(errors, `${dispatchPath}.dispatch_mode`, 'must be a valid dispatch mode');
          }
          if (dispatch.model !== undefined) {
            validateString(dispatch.model, `${dispatchPath}.model`, errors, true);
            if (dispatch.model !== null && dispatch.dispatch_mode !== 'auto') {
              diagnostic(errors, `${dispatchPath}.model`, 'is only recorded for auto dispatches');
            }
          }
          validateDispatchAgentsMd(dispatch, dispatchPath, errors);
        });
      }
      if (!TASK_STATUSES.includes(task.status)) {
        diagnostic(errors, `${fieldPath}.status`, `must be one of: ${TASK_STATUSES.join(', ')}`);
      }
      if (!Number.isInteger(task.attempt_count) || task.attempt_count < 0) {
        diagnostic(errors, `${fieldPath}.attempt_count`, 'must be a non-negative integer');
      }
      if (!Number.isInteger(task.repair_round_count)
          || task.repair_round_count < 0
          || task.repair_round_count > MAX_FIX_RETEST_ROUNDS) {
        diagnostic(errors, `${fieldPath}.repair_round_count`, `must be between 0 and ${MAX_FIX_RETEST_ROUNDS}`);
      }
      if (!Number.isInteger(task.fix_retest_round_count)
          || task.fix_retest_round_count < 0
          || task.fix_retest_round_count > MAX_FIX_RETEST_ROUNDS) {
        diagnostic(errors, `${fieldPath}.fix_retest_round_count`, `must be between 0 and ${MAX_FIX_RETEST_ROUNDS}`);
      }
      if (task.kind === 'qa' && !QA_GATES.includes(task.qa_gate)) {
        diagnostic(errors, `${fieldPath}.qa_gate`, `must be one of: ${QA_GATES.join(', ')}`);
      }
      if (task.kind === 'dev' && task.qa_gate !== null) {
        diagnostic(errors, `${fieldPath}.qa_gate`, 'must be null for development tasks');
      }
      validateString(task.started_at, `${fieldPath}.started_at`, errors, true);
      validateString(task.completed_at, `${fieldPath}.completed_at`, errors, true);
      if (typeof task.latest_validation_passed !== 'boolean') {
        diagnostic(errors, `${fieldPath}.latest_validation_passed`, 'must be a boolean');
      }
      for (const key of [
        'validation_commands', 'acceptance_criteria_evidence', 'files_changed', 'plan_deviations',
        'warnings', 'findings', 'blockers', 'rulings',
      ]) {
        if (!Array.isArray(task[key])) diagnostic(errors, `${fieldPath}.${key}`, 'must be an array');
      }
      validatePendingCommit(task.pending_commit, `${fieldPath}.pending_commit`, errors);
      validateString(task.commit_sha, `${fieldPath}.commit_sha`, errors, true);
      if (task.status === 'committing' && task.pending_commit === null) {
        diagnostic(errors, `${fieldPath}.pending_commit`, 'is required while task status is committing');
      }
      if (task.status === 'passed') {
        if (!task.latest_validation_passed
            || !Array.isArray(task.validation_commands)
            || task.validation_commands.length === 0
            || !Array.isArray(task.acceptance_criteria_evidence)
            || task.acceptance_criteria_evidence.length === 0) {
          diagnostic(errors, fieldPath, 'passed tasks require successful validation and acceptance evidence');
        }
        validateString(task.commit_sha, `${fieldPath}.commit_sha`, errors);
        if (task.effective_agent === null || !Array.isArray(task.dispatches) || task.dispatches.length === 0) {
          diagnostic(errors, fieldPath, 'passed tasks require a recorded agent resolution and dispatch');
        }
        if (task.pending_commit !== null) diagnostic(errors, `${fieldPath}.pending_commit`, 'must be null after passing');
        if (task.kind === 'qa' && !['PASS', 'WAIVED'].includes(task.qa_gate)) {
          diagnostic(errors, `${fieldPath}.qa_gate`, 'must be PASS or explicitly WAIVED before passing');
        }
      }
      if (task.qa_gate === 'WAIVED') {
        if (!isRecord(task.waiver)) {
          diagnostic(errors, `${fieldPath}.waiver`, 'is required for a WAIVED gate');
        } else {
          for (const key of WAIVER_FIELDS) {
            validateString(task.waiver[key], `${fieldPath}.waiver.${key}`, errors);
          }
        }
      }
    });
    const taskIndexes = new Map(state.tasks.map((task, index) => [task.task_id, index]));
    state.tasks.forEach((task, index) => {
      if (!Array.isArray(task.dependencies)) return;
      task.dependencies.forEach((dependency, dependencyIndex) => {
        const fieldPath = `tasks[${index}].dependencies[${dependencyIndex}]`;
        if (!taskIndexes.has(dependency)) {
          diagnostic(errors, fieldPath, `references unknown task ${dependency}`);
        } else if (taskIndexes.get(dependency) >= index) {
          diagnostic(errors, fieldPath, 'must reference an earlier task');
        }
      });
    });
  }

  if (!isRecord(state.final_review) || !QA_GATES.includes(state.final_review.gate)) {
    diagnostic(errors, 'final_review', 'must contain a valid gate');
  } else {
    if (state.final_review.gate === 'WAIVED') {
      diagnostic(errors, 'final_review.gate', 'cannot be WAIVED');
    }
    if (!Number.isInteger(state.final_review.attempt_count) || state.final_review.attempt_count < 0) {
      diagnostic(errors, 'final_review.attempt_count', 'must be a non-negative integer');
    }
    if (!Number.isInteger(state.final_review.repair_round_count)
        || state.final_review.repair_round_count < 0
        || state.final_review.repair_round_count > MAX_FIX_RETEST_ROUNDS) {
      diagnostic(
        errors,
        'final_review.repair_round_count',
        `must be between 0 and ${MAX_FIX_RETEST_ROUNDS}`,
      );
    }
    if (typeof state.final_review.latest_repair_validation_passed !== 'boolean') {
      diagnostic(errors, 'final_review.latest_repair_validation_passed', 'must be a boolean');
    }
    for (const key of [
      'validation_commands',
      'repair_validation_commands',
      'findings',
      'dispatches',
      'commit_shas',
    ]) {
      if (!Array.isArray(state.final_review[key])) {
        diagnostic(errors, `final_review.${key}`, 'must be an array');
      }
    }
    if (Array.isArray(state.final_review.dispatches)) {
      state.final_review.dispatches.forEach((dispatch, index) => validateDispatchAgentsMd(dispatch, `final_review.dispatches[${index}]`, errors));
    }
    validatePendingCommit(state.final_review.pending_commit, 'final_review.pending_commit', errors);
    validateString(state.final_review.completed_at, 'final_review.completed_at', errors, true);
  }
  validateEvidenceCapture(state.evidence_capture, errors);
  validateAgentsMdBlock(state, errors);
  if (!Array.isArray(state.history)) {
    diagnostic(errors, 'history', 'must be an array');
  } else {
    state.history.forEach((entry, index) => {
      if (!isRecord(entry)) diagnostic(errors, `history[${index}]`, 'must be an object');
      else {
        if (entry.sequence !== index) diagnostic(errors, `history[${index}].sequence`, `must equal ${index}`);
        validateString(entry.at, `history[${index}].at`, errors);
        validateString(entry.event, `history[${index}].event`, errors);
      }
    });
  }
  if (!Array.isArray(state.warnings)) diagnostic(errors, 'warnings', 'must be an array');
  if (!Array.isArray(state.rulings)) diagnostic(errors, 'rulings', 'must be an array');
  if (state.status === 'completed') {
    if (Array.isArray(state.tasks) && state.tasks.some((task) => task.status !== 'passed')) {
      diagnostic(errors, 'status', 'cannot be completed until every task has passed');
    }
    if (state.final_review?.gate !== 'PASS') {
      diagnostic(errors, 'final_review.gate', 'must be PASS before execution can complete');
    }
    if (state.evidence_capture?.status !== 'passed') {
      diagnostic(errors, 'evidence_capture.status', 'must be passed before execution can complete');
    } else if (Array.isArray(state.tasks) && isRecord(state.final_review)
        && Array.isArray(state.final_review.commit_shas)
        && state.evidence_capture.head_sha !== completedHead(state)) {
      diagnostic(errors, 'evidence_capture.head_sha', 'must equal the completed head commit');
    }
    if (state.completed_at === null) diagnostic(errors, 'completed_at', 'is required for completed execution');
  }
  validateProgress(state, errors);

  if (errors.length > 0) throw new StateValidationError(errors);
  return state;
}

/** progress must hold exactly the value derived from the rest of the state; derive only from an otherwise valid state. */
function validateProgress(state, errors) {
  const progress = state.progress;
  if (!isRecord(progress)) {
    diagnostic(errors, 'progress', `must be an object with ${PROGRESS_STAGES.join(', ')}`);
    return;
  }
  const extra = Object.keys(progress).filter((key) => !PROGRESS_STAGES.includes(key));
  if (extra.length > 0) diagnostic(errors, 'progress', `has unknown fields: ${extra.join(', ')}`);
  for (const stage of PROGRESS_STAGES) {
    if (!PROGRESS_VALUES.includes(progress[stage])) {
      diagnostic(errors, `progress.${stage}`, `must be one of: ${PROGRESS_VALUES.join(', ')}`);
    }
  }
  if (errors.length > 0) return;
  const derived = deriveProgress(state);
  for (const stage of PROGRESS_STAGES) {
    if (progress[stage] !== derived[stage]) {
      diagnostic(errors, `progress.${stage}`, `must equal ${derived[stage]}, the value derived from the rest of the state`);
    }
  }
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]),
  );
}

export function serializeState(stateInput) {
  const state = validateState(withProgress(clone(stateInput)));
  return `${JSON.stringify(sortKeys(state), null, 2)}\n`;
}

export function writeStateAtomic(statePath, state) {
  const target = path.resolve(nonEmptyString(statePath, 'statePath'));
  const serialized = serializeState(state);
  const temporary = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${process.pid}.${Date.now()}.tmp`,
  );
  try {
    writeFileSync(temporary, serialized, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    renameSync(temporary, target);
  } catch (error) {
    if (existsSync(temporary)) unlinkSync(temporary);
    throw error;
  }
  return target;
}

export function loadState(statePath) {
  const target = path.resolve(nonEmptyString(statePath, 'statePath'));
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(target, 'utf8'));
  } catch (error) {
    const wrapped = new Error(`Cannot read execution state ${target}: ${error.message}`, { cause: error });
    wrapped.name = 'ExecutionStateReadError';
    throw wrapped;
  }
  return validateState(parsed);
}

export function initializeStateFile(statePath, manifest, context, now = new Date()) {
  const target = path.resolve(nonEmptyString(statePath, 'statePath'));
  if (existsSync(target)) throw new Error(`Execution state already exists: ${target}`);
  const state = createExecutionState(manifest, context, now);
  writeStateAtomic(target, state);
  return state;
}

export function assertStateIdentity(state, expected) {
  validateState(state);
  if (!isRecord(expected)) throw new TypeError('expected identity must be an object');
  const manifest = expected.manifest;
  if (manifest !== undefined) requireManifest(manifest);
  const comparisons = [
    ['plan.path', state.plan.path, canonicalPath(manifest?.plan.path ?? expected.plan_path, 'expected.plan_path')],
    ['plan.plan_id', state.plan.plan_id, manifest?.plan.plan_id ?? expected.plan_id],
    ['plan.slug', state.plan.slug, manifest?.plan.slug ?? expected.slug],
    ['plan.version', state.plan.version, manifest?.plan.version ?? expected.version],
    ['plan.fingerprint', state.plan.fingerprint, manifest?.plan.fingerprint ?? expected.fingerprint],
    ['inputs.feature_id', state.inputs.feature_id, manifest?.feature_id ?? expected.feature_id],
    ['inputs.issue_url', state.inputs.issue_url, manifest ? (manifest.issue_url ?? null) : (expected.issue_url ?? null)],
    ['inputs.evidence.fingerprint', state.inputs.evidence.fingerprint, manifest?.evidence.fingerprint ?? expected.evidence_fingerprint],
    ['inputs.prd.fingerprint', state.inputs.prd?.fingerprint ?? null, manifest ? (manifest.prd?.fingerprint ?? null) : (expected.prd_fingerprint ?? null)],
    ['repository.root', state.repository.root, canonicalPath(expected.repository_root, 'expected.repository_root')],
    ['repository.branch', state.repository.branch, expected.branch],
    ['repository.worktree_identity', state.repository.worktree_identity, expected.worktree_identity],
  ];
  const mismatches = comparisons
    .filter(([, actual, wanted]) => actual !== wanted)
    .map(([field, actual, wanted]) => `${field}: state=${JSON.stringify(actual)}, current=${JSON.stringify(wanted)}`);
  if (mismatches.length > 0) throw new Error(`Execution state identity mismatch:\n${mismatches.join('\n')}`);
  return state;
}

function taskById(state, taskId) {
  const task = state.tasks.find((entry) => entry.task_id === taskId);
  if (!task) throw new Error(`Unknown task: ${taskId}`);
  return task;
}

function ensureTransition(current, next, transitions, label) {
  if (!transitions[current]?.includes(next)) {
    throw new Error(`Invalid ${label} transition: ${current} -> ${next}`);
  }
}

function applyTaskDetails(task, details) {
  if (!isRecord(details)) throw new TypeError('details must be an object');
  const appendable = [
    'validation_commands',
    'acceptance_criteria_evidence',
    'plan_deviations',
    'warnings',
    'findings',
    'blockers',
    'rulings',
  ];
  for (const key of appendable) {
    if (!Object.hasOwn(details, key)) continue;
    if (!Array.isArray(details[key])) throw new TypeError(`details.${key} must be an array`);
    task[key].push(...clone(details[key]));
  }
  if (Object.hasOwn(details, 'files_changed')) {
    if (!Array.isArray(details.files_changed)) throw new TypeError('details.files_changed must be an array');
    task.files_changed = clone(details.files_changed);
  }
}

export function transitionTask(stateInput, taskId, nextStatus, details = {}, now = new Date()) {
  const state = clone(validateState(stateInput));
  const task = taskById(state, taskId);
  if (nextStatus === 'committing' || nextStatus === 'passed') {
    throw new Error(`Use ${nextStatus === 'committing' ? 'prepareTaskCommit' : 'completeTaskCommit'} for ${nextStatus} transitions`);
  }
  if (!TASK_STATUSES.includes(nextStatus)) throw new Error(`Unknown task status: ${nextStatus}`);
  ensureTransition(task.status, nextStatus, TASK_TRANSITIONS, 'task');
  if (nextStatus === 'in_progress') {
    const statusById = new Map(state.tasks.map((entry) => [entry.task_id, entry.status]));
    const incomplete = task.dependencies.filter((dependency) => statusById.get(dependency) !== 'passed');
    if (incomplete.length > 0) {
      throw new Error(`Task ${taskId} has incomplete dependencies: ${incomplete.join(', ')}`);
    }
  }
  const previous = task.status;
  const at = setUpdatedAt(state, now);
  applyTaskDetails(task, details);
  task.status = nextStatus;
  if (nextStatus === 'in_progress' && task.started_at === null) task.started_at = at;
  if (nextStatus === 'blocked') state.status = 'blocked';
  if (nextStatus === 'failed') state.status = 'failed';
  if (state.status === 'pending' && nextStatus === 'in_progress') state.status = 'in_progress';
  addHistory(state, 'task_transition', { task_id: taskId, from: previous, to: nextStatus, details, at });
  validateState(withProgress(state));
  return state;
}

export function transitionExecution(stateInput, nextStatus, details = {}, now = new Date()) {
  const state = clone(validateState(stateInput));
  if (!EXECUTION_STATUSES.includes(nextStatus)) throw new Error(`Unknown execution status: ${nextStatus}`);
  if (state.status === nextStatus) {
    if (nextStatus === 'completed') return state;
    throw new Error(`Execution is already ${nextStatus}`);
  }
  ensureTransition(state.status, nextStatus, EXECUTION_TRANSITIONS, 'execution');
  if (nextStatus === 'completed') {
    if (state.tasks.some((task) => task.status !== 'passed')) throw new Error('Every task must pass before completion');
    if (state.final_review.gate !== 'PASS') throw new Error('Final review must pass before completion');
    if (state.evidence_capture.status !== 'passed') throw new Error('Evidence capture must pass before completion');
    if (state.evidence_capture.head_sha !== completedHead(state)) {
      throw new Error('Evidence was captured from a different commit than the completed head; recapture it');
    }
  }
  const previous = state.status;
  const at = setUpdatedAt(state, now);
  state.status = nextStatus;
  if (nextStatus === 'completed') state.completed_at = at;
  if (Array.isArray(details.rulings)) state.rulings.push(...clone(details.rulings));
  addHistory(state, 'execution_transition', { from: previous, to: nextStatus, details, at });
  validateState(withProgress(state));
  return state;
}

/** Record the harness running this invocation; a change is logged with the controller's reason. */
export function recordHarness(stateInput, harness, reason = null, now = new Date()) {
  const state = clone(validateState(stateInput));
  const name = nonEmptyString(harness, 'harness');
  if (state.harness === name) return state;
  const previous = state.harness;
  if (previous !== null && (typeof reason !== 'string' || reason.trim() === '')) {
    throw new Error(`Changing harness from ${previous} to ${name} requires a reason`);
  }
  const at = setUpdatedAt(state, now);
  state.harness = name;
  if (previous !== null) {
    state.rulings.push({ code: 'harness-changed', from: previous, to: name, reason });
    state.warnings.push({ code: 'harness-changed', message: `Execution resumed under ${name} (was ${previous}): ${reason}` });
  }
  addHistory(state, 'harness_recorded', { from: previous, to: name, details: { reason }, at });
  validateState(withProgress(state));
  return state;
}

function normalizeResolution(task, resolution) {
  if (!isRecord(resolution)) throw new TypeError('resolution must be an object');
  const mode = resolution.dispatch_mode;
  if (!DISPATCH_MODES.includes(mode)) throw new Error(`Unknown dispatch mode: ${mode}`);
  const effectiveAgent = nonEmptyString(resolution.effective_agent, 'resolution.effective_agent');
  const definitionSource = resolution.resolved_definition_source ?? null;
  const fallbackReason = resolution.fallback_reason ?? null;
  const model = resolution.model ?? null;
  if (model !== null) nonEmptyString(model, 'resolution.model');
  if (mode === 'emulated_definition' && !definitionSource) {
    throw new Error('emulated_definition dispatch requires resolved_definition_source');
  }
  if (mode === 'auto' && task.planned_agent !== 'auto' && !fallbackReason) {
    throw new Error('Named-agent fallback to auto requires fallback_reason');
  }
  if (model !== null && mode !== 'auto') {
    throw new Error('A model override is only recorded for auto dispatches; named agents keep their pinned model');
  }
  return {
    effective_agent: effectiveAgent,
    dispatch_mode: mode,
    resolved_definition_source: definitionSource,
    fallback_reason: fallbackReason,
    model,
  };
}

function recordFallbackWarning(state, task, taskId, resolution) {
  if (resolution.dispatch_mode !== 'auto' || task.planned_agent === 'auto') return;
  const warning = `Agent ${task.planned_agent} was unavailable; using auto: ${resolution.fallback_reason}`;
  if (!task.warnings.includes(warning)) task.warnings.push(warning);
  if (!state.warnings.some((entry) => entry.code === 'agent-fallback' && entry.task_id === taskId)) {
    state.warnings.push({ code: 'agent-fallback', task_id: taskId, message: warning });
  }
}

export function recordAgentResolution(stateInput, taskId, resolutionInput, now = new Date()) {
  const state = clone(validateState(stateInput));
  const task = taskById(state, taskId);
  if (task.status === 'passed') throw new Error(`Cannot change agent resolution for passed task ${taskId}`);
  const resolution = normalizeResolution(task, resolutionInput);
  const at = setUpdatedAt(state, now);
  task.effective_agent = resolution.effective_agent;
  task.dispatch_mode = resolution.dispatch_mode;
  task.resolved_definition_source = resolution.resolved_definition_source;
  task.fallback_reason = resolution.fallback_reason;
  task.model = resolution.model;
  recordFallbackWarning(state, task, taskId, resolution);
  addHistory(state, 'agent_resolved', { task_id: taskId, details: resolution, at });
  validateState(withProgress(state));
  return state;
}

export function recordTaskDispatch(stateInput, taskId, resolutionInput, now = new Date()) {
  const state = clone(validateState(stateInput));
  const task = taskById(state, taskId);
  if (!['in_progress', 'repairing'].includes(task.status)) {
    throw new Error(`Task ${taskId} must be in_progress or repairing before dispatch`);
  }
  const resolution = normalizeResolution(task, resolutionInput);
  const agentsMd = normalizeAgentsMd(resolutionInput.agents_md, 'resolution.agents_md');
  const purpose = resolutionInput.purpose ?? 'primary';
  if (purpose === 'primary' && task.effective_agent !== null) {
    const persisted = [
      task.effective_agent,
      task.dispatch_mode,
      task.resolved_definition_source,
      task.fallback_reason,
      task.model ?? null,
    ];
    const current = [
      resolution.effective_agent,
      resolution.dispatch_mode,
      resolution.resolved_definition_source,
      resolution.fallback_reason,
      resolution.model,
    ];
    if (persisted.some((value, index) => value !== current[index])) {
      throw new Error(`Dispatch for ${taskId} does not match its persisted agent resolution`);
    }
  }

  const at = setUpdatedAt(state, now);
  const dispatch = {
    attempt: task.attempt_count + 1,
    at,
    purpose,
    responsible_task_id: resolutionInput.responsible_task_id ?? taskId,
    ...resolution,
    agents_md: agentsMd,
  };
  task.attempt_count += 1;
  task.dispatches.push(dispatch);
  if (task.effective_agent === null || dispatch.purpose === 'primary') {
    task.effective_agent = resolution.effective_agent;
    task.dispatch_mode = resolution.dispatch_mode;
    task.resolved_definition_source = resolution.resolved_definition_source;
    task.fallback_reason = resolution.fallback_reason;
    task.model = resolution.model;
  }
  recordFallbackWarning(state, task, taskId, resolution);
  addHistory(state, 'task_dispatched', { task_id: taskId, details: dispatch, at });
  validateState(withProgress(state));
  return state;
}

export function recordValidationEvidence(stateInput, taskId, evidence, now = new Date()) {
  const state = clone(validateState(stateInput));
  const task = taskById(state, taskId);
  if (!['in_progress', 'validating', 'repairing'].includes(task.status)) {
    throw new Error(`Task ${taskId} is not in a validation-capable state`);
  }
  if (!isRecord(evidence) || typeof evidence.passed !== 'boolean') {
    throw new TypeError('evidence must be an object with a passed boolean');
  }
  if (!Array.isArray(evidence.validation_commands) || evidence.validation_commands.length === 0) {
    throw new Error('validation_commands must contain at least one command outcome');
  }
  evidence.validation_commands.forEach((entry, index) => {
    if (!isRecord(entry)
        || typeof entry.command !== 'string'
        || entry.command.trim() === ''
        || typeof entry.outcome !== 'string'
        || entry.outcome.trim() === '') {
      throw new TypeError(`validation_commands[${index}] must contain command and outcome strings`);
    }
  });
  if (!Array.isArray(evidence.acceptance_criteria_evidence)
      || evidence.acceptance_criteria_evidence.length === 0) {
    throw new Error('acceptance_criteria_evidence must not be empty');
  }

  const at = setUpdatedAt(state, now);
  task.latest_validation_passed = evidence.passed;
  task.validation_commands.push(...clone(evidence.validation_commands));
  task.acceptance_criteria_evidence.push(...clone(evidence.acceptance_criteria_evidence));
  if (Array.isArray(evidence.files_changed)) task.files_changed = clone(evidence.files_changed);
  for (const key of ['plan_deviations', 'warnings', 'findings', 'blockers', 'rulings']) {
    if (Array.isArray(evidence[key])) task[key].push(...clone(evidence[key]));
  }
  addHistory(state, 'validation_recorded', {
    task_id: taskId,
    details: {
      passed: evidence.passed,
      command_count: evidence.validation_commands.length,
      evidence_count: evidence.acceptance_criteria_evidence.length,
    },
    at,
  });
  validateState(withProgress(state));
  return state;
}

export function setQaGate(stateInput, taskId, gate, approval = null, now = new Date()) {
  const state = clone(validateState(stateInput));
  const task = taskById(state, taskId);
  if (task.kind !== 'qa') throw new Error(`Task ${taskId} is not a QA task`);
  if (!QA_GATES.includes(gate)) throw new Error(`Unknown QA gate: ${gate}`);
  if (!['in_progress', 'validating', 'repairing'].includes(task.status)) {
    throw new Error(`QA gate cannot be changed while task ${taskId} is ${task.status}`);
  }
  if (gate === 'WAIVED') {
    if (!isRecord(approval)) throw new Error('WAIVED requires explicit approval');
    for (const key of WAIVER_FIELDS) nonEmptyString(approval[key], `approval.${key}`);
  }
  const previous = task.qa_gate;
  const at = setUpdatedAt(state, now);
  task.qa_gate = gate;
  task.waiver = gate === 'WAIVED' ? clone(approval) : null;
  addHistory(state, 'qa_gate_changed', {
    task_id: taskId,
    from: previous,
    to: gate,
    details: gate === 'WAIVED' ? { approval } : {},
    at,
  });
  validateState(withProgress(state));
  return state;
}

export function recordRepairFailure(stateInput, taskId, diagnostics, now = new Date()) {
  const state = clone(validateState(stateInput));
  const task = taskById(state, taskId);
  if (!['validating', 'repairing'].includes(task.status)) {
    throw new Error(`Task ${taskId} must be validating or repairing to record a repair failure`);
  }
  const items = Array.isArray(diagnostics) ? diagnostics : [diagnostics];
  items.forEach((item, index) => nonEmptyString(item, `diagnostics[${index}]`));
  const previous = task.status;
  const at = setUpdatedAt(state, now);
  task.repair_round_count += 1;
  if (task.kind === 'qa') task.fix_retest_round_count += 1;
  task.findings.push(...items);

  const exhausted = task.repair_round_count >= MAX_FIX_RETEST_ROUNDS;
  task.status = exhausted ? 'blocked' : 'repairing';
  if (exhausted) {
    task.blockers.push(`Repair budget exhausted after ${MAX_FIX_RETEST_ROUNDS} rounds`);
    state.status = 'blocked';
  }
  addHistory(state, exhausted ? 'repair_budget_exhausted' : 'repair_round_failed', {
    task_id: taskId,
    from: previous,
    to: task.status,
    details: { round: task.repair_round_count, diagnostics: items },
    at,
  });
  validateState(withProgress(state));
  return state;
}

function requireCommitReadiness(task) {
  if (task.status !== 'validating') throw new Error(`Task ${task.task_id} must be validating before commit`);
  if (!task.latest_validation_passed
      || task.validation_commands.length === 0
      || task.acceptance_criteria_evidence.length === 0) {
    throw new Error(`Task ${task.task_id} requires passing validation and acceptance evidence before commit`);
  }
  if (task.effective_agent === null || task.dispatches.length === 0) {
    throw new Error(`Task ${task.task_id} requires a recorded agent resolution and dispatch before commit`);
  }
  if (task.kind === 'qa' && !['PASS', 'WAIVED'].includes(task.qa_gate)) {
    throw new Error(`QA task ${task.task_id} requires PASS or an explicitly approved WAIVED gate`);
  }
}

function normalizePendingCommit(metadata, at) {
  if (!isRecord(metadata)) throw new TypeError('commit metadata must be an object');
  const stagedPaths = metadata.staged_paths;
  if (!Array.isArray(stagedPaths)) throw new TypeError('staged_paths must be an array');
  stagedPaths.forEach((entry, index) => nonEmptyString(entry, `staged_paths[${index}]`));
  if (new Set(stagedPaths).size !== stagedPaths.length) throw new Error('staged_paths must not contain duplicates');
  return {
    expected_parent_sha: nonEmptyString(metadata.expected_parent_sha, 'expected_parent_sha'),
    staged_paths: [...stagedPaths].sort(),
    staged_tree_hash: nonEmptyString(metadata.staged_tree_hash, 'staged_tree_hash'),
    commit_message: nonEmptyString(metadata.commit_message, 'commit_message'),
    prepared_at: at,
  };
}

/** Task and final-review fix commits never carry AGENTS.md; the controller's sync step owns them. */
function refuseAgentsMdStaged(pending, label) {
  const offending = pending.staged_paths.filter((file) => isAgentsMdPath(file));
  if (offending.length > 0) {
    throw new Error(`${label} must not stage AGENTS.md files (${offending.join(', ')}); `
      + 'revert them and let the controller sync step commit AGENTS.md changes');
  }
}

export function prepareTaskCommit(stateInput, taskId, metadata, now = new Date()) {
  const state = clone(validateState(stateInput));
  const task = taskById(state, taskId);
  requireCommitReadiness(task);
  const pending = normalizePendingCommit(metadata, timestamp(now));
  refuseAgentsMdStaged(pending, `Task ${taskId} commit`);
  const at = setUpdatedAt(state, now);
  task.pending_commit = pending;
  task.status = 'committing';
  addHistory(state, 'task_commit_prepared', {
    task_id: taskId,
    from: 'validating',
    to: 'committing',
    details: task.pending_commit,
    at,
  });
  validateState(withProgress(state));
  return state;
}

function equalStringArrays(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function completeTaskCommit(stateInput, taskId, actual, now = new Date()) {
  const state = clone(validateState(stateInput));
  const task = taskById(state, taskId);
  if (task.status !== 'committing' || task.pending_commit === null) {
    throw new Error(`Task ${taskId} has no pending commit to reconcile`);
  }
  if (!isRecord(actual)) throw new TypeError('actual commit metadata must be an object');
  const changedPaths = actual.changed_paths;
  if (!Array.isArray(changedPaths)) throw new TypeError('actual.changed_paths must be an array');
  const normalizedActualPaths = [...changedPaths].sort();
  const comparisons = [
    ['parent SHA', actual.parent_sha, task.pending_commit.expected_parent_sha],
    ['tree hash', actual.tree_hash, task.pending_commit.staged_tree_hash],
    ['commit message', actual.message, task.pending_commit.commit_message],
  ];
  const mismatches = comparisons
    .filter(([, value, expected]) => value !== expected)
    .map(([label, value, expected]) => `${label}: actual=${JSON.stringify(value)}, expected=${JSON.stringify(expected)}`);
  if (!equalStringArrays(normalizedActualPaths, task.pending_commit.staged_paths)) {
    mismatches.push(
      `changed paths: actual=${JSON.stringify(normalizedActualPaths)}, expected=${JSON.stringify(task.pending_commit.staged_paths)}`,
    );
  }
  if (mismatches.length > 0) throw new Error(`Pending commit does not match HEAD:\n${mismatches.join('\n')}`);

  const at = setUpdatedAt(state, now);
  const pending = task.pending_commit;
  task.commit_sha = nonEmptyString(actual.commit_sha, 'actual.commit_sha');
  task.pending_commit = null;
  task.status = 'passed';
  task.completed_at = at;
  addHistory(state, 'task_commit_completed', {
    task_id: taskId,
    from: 'committing',
    to: 'passed',
    details: {
      commit_sha: task.commit_sha,
      expected_parent_sha: pending.expected_parent_sha,
      staged_tree_hash: pending.staged_tree_hash,
      staged_paths: pending.staged_paths,
    },
    at,
  });
  validateState(withProgress(state));
  return state;
}

export const recoverPendingCommit = completeTaskCommit;

export function assessInterruptedTask(stateInput, taskId, reconciliation) {
  const state = validateState(stateInput);
  const task = taskById(state, taskId);
  if (!['in_progress', 'validating', 'repairing'].includes(task.status)) {
    throw new Error(`Task ${taskId} is not in an interruptible active state`);
  }
  if (!isRecord(reconciliation)
      || !Array.isArray(reconciliation.changed_paths)
      || !Array.isArray(reconciliation.attributable_paths)) {
    throw new TypeError('reconciliation requires changed_paths and attributable_paths arrays');
  }
  const attributable = new Set(reconciliation.attributable_paths);
  const unexplainedPaths = reconciliation.changed_paths.filter((file) => !attributable.has(file));
  return {
    task_id: taskId,
    status: task.status,
    safe_to_resume: unexplainedPaths.length === 0,
    attributable_paths: reconciliation.changed_paths.filter((file) => attributable.has(file)),
    unexplained_paths: unexplainedPaths,
  };
}

export function selectNextTask(stateInput) {
  const state = validateState(stateInput);
  if (state.status === 'completed') return null;
  const task = state.tasks.find((entry) => entry.status !== 'passed');
  if (!task) return null;
  const statusById = new Map(state.tasks.map((entry) => [entry.task_id, entry.status]));
  const incompleteDependencies = task.dependencies.filter((dependency) => statusById.get(dependency) !== 'passed');
  return {
    task: clone(task),
    dependencies_passed: incompleteDependencies.length === 0,
    incomplete_dependencies: incompleteDependencies,
  };
}

export function recordFinalReview(stateInput, result, now = new Date()) {
  const state = clone(validateState(stateInput));
  if (state.status === 'completed') throw new Error('Execution is completed; a final review cannot be recorded');
  if (state.tasks.some((task) => task.status !== 'passed')) {
    throw new Error('Final review cannot be recorded until every planned task has passed');
  }
  if (!isRecord(result) || !['PASS', 'CONCERNS', 'FAIL'].includes(result.gate)) {
    throw new Error('Final review gate must be PASS, CONCERNS, or FAIL');
  }
  if (!Array.isArray(result.validation_commands)
      || !Array.isArray(result.findings)
      || !Array.isArray(result.commit_shas ?? [])) {
    throw new TypeError('Final review requires validation_commands, findings, and optional commit_shas arrays');
  }
  if (result.gate === 'PASS' && result.validation_commands.length === 0) {
    throw new Error('A passing final review requires validation command evidence');
  }
  if (state.final_review.pending_commit !== null) {
    throw new Error('Reconcile the pending final-review commit before recording another review');
  }
  const agentsMd = normalizeAgentsMd(result.agents_md, 'result.agents_md');
  if (agentsMdEnabled(state)
      && !state.agents_md.syncs.some((sync) => sync.phase === 'final' && sync.check_exit === 0)) {
    throw new Error('AGENTS.md integration is on: run the AGENTS.md sync step and `plan.mjs --check`, then record a passing '
      + '`execution_state.mjs agents-md-sync <state.yml> --sync-json` with phase "final" (check_exit 0) before the final review');
  }
  const at = setUpdatedAt(state, now);
  resetEvidenceCapture(state);
  state.final_review.gate = result.gate;
  state.final_review.attempt_count += 1;
  state.final_review.validation_commands.push(...clone(result.validation_commands));
  state.final_review.findings.push(...clone(result.findings));
  state.final_review.commit_shas.push(...clone(result.commit_shas ?? []));
  state.final_review.completed_at = result.gate === 'PASS' ? at : null;
  if (result.gate !== 'PASS'
      && state.final_review.repair_round_count >= MAX_FIX_RETEST_ROUNDS) {
    state.status = 'blocked';
    state.warnings.push({
      code: 'final-review-repair-budget-exhausted',
      message: `Final review repair budget exhausted after ${MAX_FIX_RETEST_ROUNDS} rounds`,
    });
  }
  addHistory(state, 'final_review_recorded', {
    details: {
      gate: result.gate,
      attempt: state.final_review.attempt_count,
      findings: result.findings,
      commit_shas: result.commit_shas ?? [],
      agents_md: agentsMd,
    },
    at,
  });
  validateState(withProgress(state));
  return state;
}

export function recordFinalRepairDispatch(stateInput, responsibleTaskId, resolutionInput, now = new Date()) {
  const state = clone(validateState(stateInput));
  if (!['CONCERNS', 'FAIL'].includes(state.final_review.gate)) {
    throw new Error('Final review must have CONCERNS or FAIL before repair dispatch');
  }
  if (state.final_review.repair_round_count >= MAX_FIX_RETEST_ROUNDS) {
    throw new Error(`Final review repair budget is exhausted at ${MAX_FIX_RETEST_ROUNDS} rounds`);
  }
  const responsibleTask = taskById(state, responsibleTaskId);
  if (responsibleTask.status !== 'passed') {
    throw new Error(`Responsible task ${responsibleTaskId} must already be passed`);
  }
  const resolution = normalizeResolution(responsibleTask, resolutionInput);
  const agentsMd = normalizeAgentsMd(resolutionInput.agents_md, 'resolution.agents_md');
  const at = setUpdatedAt(state, now);
  state.final_review.repair_round_count += 1;
  state.final_review.latest_repair_validation_passed = false;
  const dispatch = {
    round: state.final_review.repair_round_count,
    at,
    responsible_task_id: responsibleTaskId,
    ...resolution,
    agents_md: agentsMd,
  };
  state.final_review.dispatches.push(dispatch);
  recordFallbackWarning(state, responsibleTask, responsibleTaskId, resolution);
  addHistory(state, 'final_review_repair_dispatched', {
    task_id: responsibleTaskId,
    details: dispatch,
    at,
  });
  validateState(withProgress(state));
  return state;
}

export function recordFinalRepairEvidence(stateInput, evidence, now = new Date()) {
  const state = clone(validateState(stateInput));
  if (!['CONCERNS', 'FAIL'].includes(state.final_review.gate)) {
    throw new Error('Final review must have CONCERNS or FAIL before repair validation');
  }
  if (!isRecord(evidence)
      || typeof evidence.passed !== 'boolean'
      || !Array.isArray(evidence.validation_commands)
      || evidence.validation_commands.length === 0) {
    throw new TypeError('Final repair evidence requires passed and non-empty validation_commands');
  }
  const at = setUpdatedAt(state, now);
  state.final_review.latest_repair_validation_passed = evidence.passed;
  state.final_review.repair_validation_commands.push(...clone(evidence.validation_commands));
  addHistory(state, 'final_review_repair_validated', {
    details: {
      round: state.final_review.repair_round_count,
      passed: evidence.passed,
      validation_commands: evidence.validation_commands,
    },
    at,
  });
  validateState(withProgress(state));
  return state;
}

export function prepareFinalReviewCommit(stateInput, metadata, now = new Date()) {
  const state = clone(validateState(stateInput));
  if (!['CONCERNS', 'FAIL'].includes(state.final_review.gate)) {
    throw new Error('Final review fix commit requires a CONCERNS or FAIL gate');
  }
  if (state.final_review.dispatches.length === 0) {
    throw new Error('Record the responsible repair dispatch before preparing a final-review fix commit');
  }
  if (!state.final_review.latest_repair_validation_passed) {
    throw new Error('Final-review repair validation must pass before preparing a fix commit');
  }
  const pending = normalizePendingCommit(metadata, timestamp(now));
  refuseAgentsMdStaged(pending, 'A final-review fix commit');
  const at = setUpdatedAt(state, now);
  state.final_review.pending_commit = pending;
  addHistory(state, 'final_review_commit_prepared', {
    details: state.final_review.pending_commit,
    at,
  });
  validateState(withProgress(state));
  return state;
}

export function completeFinalReviewCommit(stateInput, actual, now = new Date()) {
  const state = clone(validateState(stateInput));
  const pending = state.final_review.pending_commit;
  if (pending === null) throw new Error('Final review has no pending commit to reconcile');
  if (!isRecord(actual)) throw new TypeError('actual commit metadata must be an object');
  if (!Array.isArray(actual.changed_paths)) throw new TypeError('actual.changed_paths must be an array');
  const normalizedActualPaths = [...actual.changed_paths].sort();
  const comparisons = [
    ['parent SHA', actual.parent_sha, pending.expected_parent_sha],
    ['tree hash', actual.tree_hash, pending.staged_tree_hash],
    ['commit message', actual.message, pending.commit_message],
  ];
  const mismatches = comparisons
    .filter(([, value, expected]) => value !== expected)
    .map(([label, value, expected]) => `${label}: actual=${JSON.stringify(value)}, expected=${JSON.stringify(expected)}`);
  if (!equalStringArrays(normalizedActualPaths, pending.staged_paths)) {
    mismatches.push(
      `changed paths: actual=${JSON.stringify(normalizedActualPaths)}, expected=${JSON.stringify(pending.staged_paths)}`,
    );
  }
  if (mismatches.length > 0) throw new Error(`Pending final-review commit does not match HEAD:\n${mismatches.join('\n')}`);

  const at = setUpdatedAt(state, now);
  const commitSha = nonEmptyString(actual.commit_sha, 'actual.commit_sha');
  state.final_review.commit_shas.push(commitSha);
  state.final_review.pending_commit = null;
  state.final_review.gate = 'PENDING';
  resetEvidenceCapture(state);
  state.final_review.latest_repair_validation_passed = false;
  addHistory(state, 'final_review_commit_completed', {
    details: { commit_sha: commitSha, round: state.final_review.repair_round_count },
    at,
  });
  validateState(withProgress(state));
  return state;
}

// ---------------------------------------------------------------------------
// AGENTS.md sync records
// ---------------------------------------------------------------------------

/**
 * Record one controller AGENTS.md sync step: the folders synced, its `docs: sync AGENTS.md`
 * commit (null when nothing changed), HEAD afterwards, and the `plan.mjs --check` exit code.
 * A final or post_review commit becomes the completed head via final_review.commit_shas.
 */
export function recordAgentsMdSync(stateInput, recordInput, now = new Date()) {
  const state = clone(validateState(stateInput));
  if (!agentsMdEnabled(state)) {
    throw new Error('AGENTS.md integration is off for this execution (no root AGENTS.md); sync records are not accepted');
  }
  if (state.status === 'completed') throw new Error('Execution is completed; an AGENTS.md sync cannot be recorded');
  if (!isRecord(recordInput)) throw new TypeError('sync record must be an object');
  const phase = recordInput.phase;
  if (!AGENTS_MD_SYNC_PHASES.includes(phase)) {
    throw new Error(`sync phase must be one of: ${AGENTS_MD_SYNC_PHASES.join(', ')}`);
  }
  let afterTask = null;
  if (phase === 'mid_run') {
    afterTask = nonEmptyString(recordInput.after_task, 'sync.after_task');
    const task = taskById(state, afterTask);
    if (task.status !== 'passed') throw new Error(`A mid_run sync needs ${afterTask} passed (it is ${task.status})`);
    const unstarted = state.tasks.filter((entry) => entry.sequence_index > task.sequence_index
      && entry.status === 'pending' && entry.started_at === null);
    if (unstarted.length === 0) {
      throw new Error(`A mid_run sync after ${afterTask} needs a later task not yet started; use phase "final" once every task has passed`);
    }
  } else if (recordInput.after_task !== undefined && recordInput.after_task !== null) {
    throw new Error(`sync.after_task is only recorded for mid_run syncs, not ${phase}`);
  }
  if (!Array.isArray(recordInput.folders) || recordInput.folders.length === 0) {
    throw new TypeError('sync.folders must be a non-empty array of repository-relative folders');
  }
  const folders = recordInput.folders.map((folder, index) => repoRelativePath(folder, `sync.folders[${index}]`));
  const commit = recordInput.commit === undefined || recordInput.commit === null
    ? null
    : nonEmptyString(recordInput.commit, 'sync.commit');
  const headSha = nonEmptyString(recordInput.head_sha, 'sync.head_sha');
  if (commit !== null && headSha !== commit) {
    throw new Error(`sync.head_sha ${headSha} must equal the sync commit ${commit}`);
  }
  if (!Number.isInteger(recordInput.check_exit) || recordInput.check_exit < 0) {
    throw new TypeError('sync.check_exit must be the non-negative integer exit code of plan.mjs --check');
  }
  const excludedInput = recordInput.excluded_folders ?? [];
  if (!Array.isArray(excludedInput)) throw new TypeError('sync.excluded_folders must be an array');
  const excluded = excludedInput.map((folder, index) => repoRelativePath(folder, `sync.excluded_folders[${index}]`));
  if (excluded.length > 0) {
    const baseline = state.agents_md.baseline;
    if (!isRecord(baseline) || baseline.decision !== 'out_of_scope') {
      throw new Error('sync.excluded_folders needs an out_of_scope AGENTS.md baseline recorded with agents-md-baseline');
    }
    const unknown = excluded.filter((folder) => !baseline.folders.includes(folder));
    if (unknown.length > 0) {
      throw new Error(`sync.excluded_folders may only name out_of_scope baseline folders; not in the baseline: ${unknown.join(', ')}`);
    }
  }

  if (phase === 'final') {
    if (state.tasks.some((task) => task.status !== 'passed')) {
      throw new Error('A final AGENTS.md sync needs every task passed');
    }
    if (state.final_review.gate === 'PASS') {
      throw new Error('The final review has already passed; record a post_review sync instead');
    }
  }
  if (phase === 'post_review' && state.final_review.attempt_count === 0) {
    throw new Error('A post_review AGENTS.md sync needs a recorded final review; record a final sync before the review');
  }
  if (phase !== 'mid_run' && state.final_review.pending_commit !== null) {
    throw new Error('Reconcile the pending final-review commit before recording an AGENTS.md sync');
  }

  const at = setUpdatedAt(state, now);
  const record = {
    phase,
    after_task: afterTask,
    folders,
    commit,
    head_sha: headSha,
    check_exit: recordInput.check_exit,
    at,
  };
  if (excluded.length > 0) record.excluded_folders = excluded;
  state.agents_md.syncs.push(record);
  if (commit !== null && phase !== 'mid_run') {
    // The sync commit is the new completed head: evidence must be captured from it.
    state.final_review.commit_shas.push(commit);
    resetEvidenceCapture(state);
  }
  addHistory(state, 'agents_md_sync_recorded', { task_id: afterTask, details: record, at });
  validateState(withProgress(state));
  return state;
}

/**
 * Record, once and before any task starts, the folders whose AGENTS.md check already fails at the
 * base commit, and the user's decision: `fix` (the final sync covers them in its own commit) or
 * `out_of_scope` (final and post_review gate checks may leave them out via excluded_folders).
 */
export function recordAgentsMdBaseline(stateInput, baselineInput, now = new Date()) {
  const state = clone(validateState(stateInput));
  if (!agentsMdEnabled(state)) {
    throw new Error('AGENTS.md integration is off for this execution (no root AGENTS.md); a baseline is not accepted');
  }
  if (state.agents_md.baseline !== undefined) throw new Error('An AGENTS.md baseline is already recorded');
  if (state.tasks.some((task) => task.started_at !== null)) {
    throw new Error('Record the AGENTS.md baseline during preflight, before any task starts');
  }
  if (!isRecord(baselineInput)) throw new TypeError('baseline must be an object');
  const headSha = nonEmptyString(baselineInput.head_sha, 'baseline.head_sha');
  if (headSha !== state.base_commit) {
    throw new Error(`baseline.head_sha ${headSha} must equal the base commit ${state.base_commit}`);
  }
  if (!Array.isArray(baselineInput.folders) || baselineInput.folders.length === 0) {
    throw new TypeError('baseline.folders must be a non-empty array of the folders the base-commit check reported');
  }
  const folders = baselineInput.folders.map((folder, index) => repoRelativePath(folder, `baseline.folders[${index}]`));
  if (!AGENTS_MD_BASELINE_DECISIONS.includes(baselineInput.decision)) {
    throw new Error(`baseline.decision must be one of: ${AGENTS_MD_BASELINE_DECISIONS.join(', ')}`);
  }
  const approver = nonEmptyString(baselineInput.approver, 'baseline.approver');
  const at = setUpdatedAt(state, now);
  state.agents_md.baseline = { head_sha: headSha, folders, decision: baselineInput.decision, approver, at };
  addHistory(state, 'agents_md_baseline_recorded', { details: clone(state.agents_md.baseline), at });
  validateState(withProgress(state));
  return state;
}

// ---------------------------------------------------------------------------
// Evidence capture
// ---------------------------------------------------------------------------

function evidenceItemById(state, evidenceId) {
  const item = state.evidence_capture.items.find((entry) => entry.evidence_id === evidenceId);
  if (!item) throw new Error(`Unknown evidence item: ${evidenceId}`);
  return item;
}

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/** Hash every declared artifact, refusing anything missing, empty, symlinked, or outside the bundle. */
export function inspectArtifacts(bundlePath, declaredArtifacts) {
  const bundle = realpathSync(bundlePath);
  return declaredArtifacts.map((artifact) => {
    const file = path.join(bundle, ...artifact.split('/'));
    let stat;
    try {
      stat = lstatSync(file);
    } catch {
      throw new Error(`Artifact ${artifact} is missing from the evidence bundle`);
    }
    if (stat.isSymbolicLink()) throw new Error(`Artifact ${artifact} is a symlink`);
    if (!stat.isFile()) throw new Error(`Artifact ${artifact} is not a regular file`);
    if (stat.size === 0) {
      // An empty file looks the same as a capture that never ran, so it is never accepted as proof.
      throw new Error(`Artifact ${artifact} is empty: an empty file cannot show the capture ran. `
        + 'When the correct output is empty (for example a search with no matches), recapture it with the '
        + 'command and its exit status written into the file, for example `{ cmd; echo "exit=$?"; } > file`');
    }
    const real = realpathSync(file);
    if (!real.startsWith(`${bundle}${path.sep}`)) throw new Error(`Artifact ${artifact} resolves outside the evidence bundle`);
    return { path: artifact, bytes: stat.size, sha256: sha256File(file) };
  });
}

function listBundleFiles(root, prefix = '') {
  return readdirSync(path.join(root, prefix), { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? listBundleFiles(root, relative) : [relative];
  });
}

function normalizeCommandList(value, name) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new TypeError(`${name} must be an array`);
  value.forEach((entry, index) => {
    if (!isRecord(entry) || typeof entry.command !== 'string' || entry.command.trim() === ''
        || typeof entry.outcome !== 'string' || entry.outcome.trim() === '') {
      throw new TypeError(`${name}[${index}] must contain command and outcome strings`);
    }
  });
  return clone(value);
}

export function startEvidenceCapture(stateInput, capture, now = new Date()) {
  const state = clone(validateState(stateInput));
  if (state.status !== 'in_progress') throw new Error(`Execution must be in_progress to capture evidence (is ${state.status})`);
  if (state.tasks.some((task) => task.status !== 'passed')) throw new Error('Every task must pass before evidence capture');
  if (state.final_review.gate !== 'PASS' || state.final_review.pending_commit !== null) {
    throw new Error('Final review must PASS, with no pending fix commit, before evidence capture');
  }
  if (state.evidence_capture.status === 'passed') throw new Error('Evidence capture has already passed for this head');
  if (agentsMdEnabled(state)) {
    const { latest, head, passed } = agentsMdHeadSync(state);
    if (!passed) {
      const found = latest
        ? `the latest ${latest.phase} sync record has check_exit ${latest.check_exit} at ${latest.head_sha}`
        : 'no final or post_review sync record exists';
      throw new Error(`AGENTS.md integration is on and ${found}: rerun \`plan.mjs --check\` on the affected folders `
        + `(re-sync on failure), then record a passing \`execution_state.mjs agents-md-sync <state.yml> --sync-json\` `
        + `with phase "post_review" and head_sha ${head} before evidence-start`);
    }
  }
  if (!isRecord(capture)) throw new TypeError('capture must be an object');
  const headSha = nonEmptyString(capture.head_sha, 'capture.head_sha');
  if (headSha !== completedHead(state)) {
    throw new Error(`Evidence must be captured from the completed head ${completedHead(state)}, not ${headSha}`);
  }
  const bundlePath = canonicalPath(capture.bundle_path, 'capture.bundle_path');
  const worktree = capture.capture_worktree === undefined || capture.capture_worktree === null
    ? null
    : canonicalPath(capture.capture_worktree, 'capture.capture_worktree');
  const at = setUpdatedAt(state, now);
  const ec = state.evidence_capture;
  const resumed = ec.head_sha === headSha && ec.bundle_path === bundlePath;
  if (!resumed) {
    resetEvidenceCapture(state);
    state.evidence_capture.started_at = at;
  }
  state.evidence_capture.status = 'in_progress';
  state.evidence_capture.head_sha = headSha;
  state.evidence_capture.bundle_path = bundlePath;
  state.evidence_capture.capture_worktree = worktree;
  for (const item of state.evidence_capture.items) {
    // A blocked item may be retried after the user resolves its cause, unless its budget is spent.
    if (item.status === 'blocked' && item.attempt_count < MAX_FIX_RETEST_ROUNDS) item.status = 'pending';
  }
  addHistory(state, resumed ? 'evidence_capture_resumed' : 'evidence_capture_started', {
    details: { head_sha: headSha, bundle_path: bundlePath, capture_worktree: worktree },
    at,
  });
  validateState(withProgress(state));
  return state;
}

export function recordEvidenceItem(stateInput, evidenceId, result, now = new Date()) {
  const state = clone(validateState(stateInput));
  const ec = state.evidence_capture;
  if (ec.status !== 'in_progress') throw new Error(`Evidence capture must be in_progress (is ${ec.status})`);
  const item = evidenceItemById(state, evidenceId);
  if (!['pending', 'failed'].includes(item.status)) throw new Error(`Evidence item ${evidenceId} is ${item.status}`);
  if (item.attempt_count >= MAX_FIX_RETEST_ROUNDS) throw new Error(`Evidence item ${evidenceId} has exhausted its ${MAX_FIX_RETEST_ROUNDS} attempts`);
  if (!isRecord(result) || !['PASS', 'FAIL', 'BLOCKED'].includes(result.result)) {
    throw new Error('Evidence result must be PASS, FAIL, or BLOCKED');
  }
  if (!isRecord(result.dispatch)) throw new TypeError('result.dispatch must record the capture agent');
  const model = result.dispatch.model ?? null;
  if (model !== null) nonEmptyString(model, 'result.dispatch.model');
  const agentsMd = normalizeAgentsMd(result.dispatch.agents_md, 'result.dispatch.agents_md');
  const commands = normalizeCommandList(result.commands, 'commands');
  const cleanup = normalizeCommandList(result.cleanup, 'cleanup');
  const findings = result.findings ?? [];
  if (!Array.isArray(findings)) throw new TypeError('findings must be an array');
  const acceptance = result.acceptance_results ?? [];
  if (!Array.isArray(acceptance)) throw new TypeError('acceptance_results must be an array');
  acceptance.forEach((entry, index) => {
    if (!isRecord(entry) || typeof entry.condition !== 'string'
        || !EVIDENCE_CONDITION_RESULTS.includes(entry.result) || typeof entry.reason !== 'string' || entry.reason.trim() === '') {
      throw new TypeError(`acceptance_results[${index}] must contain condition, PASS/FAIL/WAIVED result, and reason`);
    }
    // A person may waive one condition, like a QA gate: the waiver records who approved it, why, and the accepted risk.
    if (entry.result === 'WAIVED') {
      if (!isRecord(entry.waiver)) throw new Error(`acceptance_results[${index}] is WAIVED without explicit approval`);
      for (const key of WAIVER_FIELDS) nonEmptyString(entry.waiver[key], `acceptance_results[${index}].waiver.${key}`);
    } else if (entry.waiver !== undefined) {
      throw new TypeError(`acceptance_results[${index}] carries a waiver but is ${entry.result}, not WAIVED`);
    }
  });
  const waivers = acceptance
    .filter((entry) => entry.result === 'WAIVED')
    .map((entry) => ({ condition: entry.condition, waiver: entry.waiver }));

  let artifacts = [];
  if (result.result === 'PASS') {
    if (commands.length === 0) throw new Error('A passing evidence item requires the capture commands that produced it');
    const conditions = acceptance.map((entry) => entry.condition);
    if (conditions.length !== item.acceptance.length || conditions.some((c, k) => c !== item.acceptance[k])) {
      throw new Error(`${evidenceId} must report every Acceptance condition exactly, in order`);
    }
    const failing = acceptance.filter((entry) => entry.result === 'FAIL');
    if (failing.length > 0) throw new Error(`${evidenceId} cannot PASS with failing acceptance: ${failing.map((e) => e.condition).join('; ')}`);
    artifacts = inspectArtifacts(ec.bundle_path, item.declared_artifacts);
  } else if (result.result === 'FAIL' && !EVIDENCE_FAILURE_CLASSES.includes(result.classification)) {
    throw new Error(`A failed evidence item needs a classification: ${EVIDENCE_FAILURE_CLASSES.join(', ')}`);
  }

  const at = setUpdatedAt(state, now);
  item.attempt_count += 1;
  item.dispatches.push({
    attempt: item.attempt_count, at, effective_agent: 'auto', dispatch_mode: 'auto', model, agents_md: agentsMd,
  });
  item.commands.push(...commands);
  item.cleanup.push(...cleanup);
  item.findings.push(...clone(findings));
  item.acceptance_results = clone(acceptance);
  item.artifacts = artifacts;

  const classification = result.result === 'BLOCKED' ? 'environment' : result.classification ?? null;
  let event = 'evidence_item_passed';
  if (result.result === 'PASS') {
    item.status = 'passed';
  } else if (classification === 'product_defect') {
    // The implementation is wrong: reopen the final review so the bounded repair loop owns the fix.
    item.status = 'failed';
    ec.status = 'pending';
    state.final_review.gate = 'FAIL';
    state.final_review.completed_at = null;
    state.final_review.findings.push(...findings.map((f) => `${evidenceId}: ${typeof f === 'string' ? f : JSON.stringify(f)}`));
    if (findings.length === 0) state.final_review.findings.push(`${evidenceId}: evidence acceptance failed on the implementation`);
    if (state.final_review.repair_round_count >= MAX_FIX_RETEST_ROUNDS) {
      state.status = 'blocked';
      state.warnings.push({
        code: 'final-review-repair-budget-exhausted',
        message: `Evidence ${evidenceId} found a product defect after the final review repair budget was exhausted`,
      });
    }
    event = 'evidence_item_product_defect';
  } else if (classification === 'environment' || item.attempt_count >= MAX_FIX_RETEST_ROUNDS) {
    item.status = 'blocked';
    ec.status = 'blocked';
    state.status = 'blocked';
    event = classification === 'environment' ? 'evidence_item_blocked' : 'evidence_item_budget_exhausted';
  } else {
    item.status = 'failed';
    event = 'evidence_item_failed';
  }
  addHistory(state, event, {
    details: {
      evidence_id: evidenceId,
      attempt: item.attempt_count,
      result: result.result,
      classification,
      findings,
      ...(waivers.length > 0 ? { waivers } : {}),
    },
    at,
  });
  validateState(withProgress(state));
  return state;
}

/** Build the deterministic evidence-manifest.json body from state alone; no absolute paths. */
export function buildEvidenceManifest(state) {
  const relative = (file) => path.relative(state.repository.root, file).split(path.sep).join('/');
  return {
    schema_version: 1,
    feature_id: state.inputs.feature_id,
    issue_url: state.inputs.issue_url,
    plan: {
      path: relative(state.plan.path),
      plan_id: state.plan.plan_id,
      slug: state.plan.slug,
      version: state.plan.version,
      sha256: state.plan.fingerprint,
    },
    evidence_plan: {
      path: relative(state.inputs.evidence.path),
      version: state.inputs.evidence.version,
      sha256: state.inputs.evidence.fingerprint,
    },
    prd: state.inputs.prd ? { path: relative(state.inputs.prd.path), sha256: state.inputs.prd.fingerprint } : null,
    repository: { branch: state.repository.branch, base_commit: state.base_commit, head_sha: state.evidence_capture.head_sha },
    final_review: { gate: state.final_review.gate, validation_commands: state.final_review.validation_commands },
    items: state.evidence_capture.items.map((item) => ({
      evidence_id: item.evidence_id,
      question: item.question,
      change_types: item.change_types,
      source_refs: item.source_refs,
      acceptance_results: item.acceptance_results,
      commands: item.commands,
      cleanup: item.cleanup,
      artifacts: item.artifacts,
    })),
  };
}

export function completeEvidenceCapture(stateInput, now = new Date()) {
  const state = clone(validateState(stateInput));
  const ec = state.evidence_capture;
  if (ec.status !== 'in_progress') throw new Error(`Evidence capture must be in_progress (is ${ec.status})`);
  const open = ec.items.filter((item) => item.status !== 'passed').map((item) => item.evidence_id);
  if (open.length > 0) throw new Error(`Evidence items have not passed: ${open.join(', ')}`);
  for (const item of ec.items) {
    const current = inspectArtifacts(ec.bundle_path, item.declared_artifacts);
    current.forEach((artifact, index) => {
      if (artifact.sha256 !== item.artifacts[index].sha256) throw new Error(`Artifact ${artifact.path} changed after ${item.evidence_id} passed`);
    });
  }
  const declared = new Set(ec.items.flatMap((item) => item.declared_artifacts));
  const extra = listBundleFiles(realpathSync(ec.bundle_path))
    .filter((file) => file !== EVIDENCE_MANIFEST_NAME && !declared.has(file));
  if (extra.length > 0) throw new Error(`Evidence bundle contains undeclared files: ${extra.join(', ')}`);

  const at = setUpdatedAt(state, now);
  ec.status = 'passed';
  ec.completed_at = at;
  const body = `${JSON.stringify(sortKeys(buildEvidenceManifest(state)), null, 2)}\n`;
  ec.manifest_sha256 = createHash('sha256').update(body).digest('hex');
  addHistory(state, 'evidence_capture_completed', {
    details: { head_sha: ec.head_sha, manifest_sha256: ec.manifest_sha256, items: ec.items.length },
    at,
  });
  validateState(withProgress(state));
  return { state, manifestBody: body };
}

/**
 * Read-only check that a passed bundle is exactly what capture recorded: every artifact
 * re-hashes to its recorded SHA-256, no undeclared file exists, and evidence-manifest.json
 * is byte-identical to the manifest rebuilt from state. Returns the publishable facts.
 */
export function verifyEvidenceBundle(stateInput) {
  const state = validateState(stateInput);
  const ec = state.evidence_capture;
  if (ec.status !== 'passed') throw new Error(`Evidence capture has not passed (is ${ec.status})`);
  const bundle = realpathSync(ec.bundle_path);
  for (const item of ec.items) {
    inspectArtifacts(bundle, item.declared_artifacts).forEach((artifact, index) => {
      if (artifact.sha256 !== item.artifacts[index].sha256 || artifact.bytes !== item.artifacts[index].bytes) {
        throw new Error(`Artifact ${artifact.path} changed after ${item.evidence_id} was captured`);
      }
    });
  }
  const declared = new Set(ec.items.flatMap((item) => item.declared_artifacts));
  const extra = listBundleFiles(bundle).filter((file) => file !== EVIDENCE_MANIFEST_NAME && !declared.has(file));
  if (extra.length > 0) throw new Error(`Evidence bundle contains undeclared files: ${extra.join(', ')}`);
  const manifestPath = path.join(bundle, EVIDENCE_MANIFEST_NAME);
  let onDisk;
  try {
    onDisk = readFileSync(manifestPath, 'utf8');
  } catch {
    throw new Error(`${EVIDENCE_MANIFEST_NAME} is missing from the evidence bundle`);
  }
  const rebuilt = `${JSON.stringify(sortKeys(buildEvidenceManifest(state)), null, 2)}\n`;
  const diskSha = createHash('sha256').update(onDisk).digest('hex');
  if (diskSha !== ec.manifest_sha256 || onDisk !== rebuilt) {
    throw new Error(`${EVIDENCE_MANIFEST_NAME} does not match the manifest recorded at capture`);
  }
  return {
    head_sha: ec.head_sha,
    bundle_path: bundle,
    manifest_path: manifestPath,
    manifest_sha256: ec.manifest_sha256,
    items: ec.items.map((item) => ({
      evidence_id: item.evidence_id,
      question: item.question,
      change_types: item.change_types,
      source_refs: item.source_refs,
      acceptance_results: item.acceptance_results,
      artifacts: item.artifacts,
    })),
  };
}

function option(args, name, { required = false, json = false } = {}) {
  const index = args.indexOf(name);
  if (index === -1) {
    if (required) throw new Error(`Missing required option ${name}`);
    return undefined;
  }
  if (index === args.length - 1 || args[index + 1].startsWith('--')) {
    throw new Error(`Option ${name} requires a value`);
  }
  const value = args[index + 1];
  if (!json) return value;
  const jsonText = value.startsWith('@')
    ? readFileSync(path.resolve(value.slice(1)), 'utf8')
    : value;
  return JSON.parse(jsonText);
}

function mutateStateFile(statePath, operation) {
  const state = loadState(statePath);
  const updated = operation(state);
  writeStateAtomic(statePath, updated);
  return updated;
}

function printTask(taskResult, json) {
  if (json) {
    process.stdout.write(`${JSON.stringify(taskResult, null, 2)}\n`);
  } else if (taskResult === null) {
    process.stdout.write('no remaining task\n');
  } else {
    process.stdout.write(
      `${taskResult.task.task_id}: ${taskResult.task.status}; dependencies ${taskResult.dependencies_passed ? 'passed' : 'incomplete'}\n`,
    );
  }
}

function runCli(argv) {
  const [command, ...args] = argv;
  const json = args.includes('--json');

  if (command === 'init') {
    const [planPath, statePath] = args;
    if (!planPath || !statePath) {
      throw new Error('usage: execution_state.mjs init <plan.md> <state.yml> --repository-root <path> --branch <name> --worktree-identity <id> --base-commit <sha> [--issue <url>]');
    }
    const manifest = loadAndValidateInputs(planPath, { issue: option(args, '--issue') ?? null });
    const state = initializeStateFile(statePath, manifest, {
      repository_root: option(args, '--repository-root', { required: true }),
      branch: option(args, '--branch', { required: true }),
      worktree_identity: option(args, '--worktree-identity', { required: true }),
      base_commit: option(args, '--base-commit', { required: true }),
      worktree_status: option(args, '--worktree-status-json', { json: true }) ?? [],
      harness: option(args, '--harness') ?? null,
    });
    process.stdout.write(`${json ? JSON.stringify(state, null, 2) : `initialized: ${path.resolve(statePath)}`}\n`);
    return;
  }

  const statePath = args[0];
  if (!statePath) throw new Error(`usage: execution_state.mjs ${command ?? '<command>'} <state.yml> ...`);

  if (command === 'validate') {
    const state = loadState(statePath);
    const planPath = option(args, '--plan');
    if (planPath) {
      assertStateIdentity(state, {
        manifest: loadAndValidateInputs(planPath, { issue: option(args, '--issue') ?? null }),
        repository_root: option(args, '--repository-root', { required: true }),
        branch: option(args, '--branch', { required: true }),
        worktree_identity: option(args, '--worktree-identity', { required: true }),
      });
    }
    process.stdout.write(`valid: ${state.plan.plan_id}; execution ${state.status}\n`);
    return;
  }

  if (command === 'status') {
    const state = loadState(statePath);
    if (json) process.stdout.write(`${JSON.stringify({ ...state, agents_md: agentsMdStatus(state) }, null, 2)}\n`);
    else {
      const passed = state.tasks.filter((task) => task.status === 'passed').length;
      const captured = state.evidence_capture.items.filter((item) => item.status === 'passed').length;
      const syncs = agentsMdEnabled(state) ? state.agents_md.syncs : null;
      const syncSummary = syncs === null
        ? ''
        : `; AGENTS.md syncs ${syncs.length}${syncs.length > 0 ? ` (latest ${syncs.at(-1).phase}, check exit ${syncs.at(-1).check_exit})` : ''}`;
      process.stdout.write(
        `${state.status}: ${passed}/${state.tasks.length} tasks passed; final review ${state.final_review.gate}; `
        + `evidence ${state.evidence_capture.status} (${captured}/${state.evidence_capture.items.length})${syncSummary}; `
        + `progress ${PROGRESS_STAGES.map((stage) => `${stage} ${state.progress[stage]}`).join(', ')}\n`,
      );
    }
    return;
  }

  if (command === 'evidence-verify') {
    const result = verifyEvidenceBundle(loadState(statePath));
    process.stdout.write(json
      ? `${JSON.stringify(result, null, 2)}\n`
      : `verified: ${result.items.length} evidence items at ${result.head_sha.slice(0, 12)}; manifest ${result.manifest_sha256.slice(0, 12)}\n`);
    return;
  }

  if (command === 'next') {
    printTask(selectNextTask(loadState(statePath)), json);
    return;
  }

  const taskId = args[1];
  if (command === 'transition') {
    const nextStatus = args[2];
    mutateStateFile(statePath, (state) => transitionTask(
      state,
      taskId,
      nextStatus,
      option(args, '--details-json', { json: true }) ?? {},
    ));
  } else if (command === 'harness') {
    mutateStateFile(statePath, (state) => recordHarness(state, args[1], option(args, '--reason') ?? null));
  } else if (command === 'execution') {
    const nextStatus = args[1];
    mutateStateFile(statePath, (state) => transitionExecution(
      state,
      nextStatus,
      option(args, '--details-json', { json: true }) ?? {},
    ));
  } else if (command === 'resolve-agent') {
    mutateStateFile(statePath, (state) => recordAgentResolution(
      state,
      taskId,
      option(args, '--resolution-json', { required: true, json: true }),
    ));
  } else if (command === 'dispatch') {
    mutateStateFile(statePath, (state) => recordTaskDispatch(
      state,
      taskId,
      option(args, '--resolution-json', { required: true, json: true }),
    ));
  } else if (command === 'evidence') {
    mutateStateFile(statePath, (state) => recordValidationEvidence(
      state,
      taskId,
      option(args, '--evidence-json', { required: true, json: true }),
    ));
  } else if (command === 'qa-gate') {
    mutateStateFile(statePath, (state) => setQaGate(
      state,
      taskId,
      args[2],
      option(args, '--approval-json', { json: true }) ?? null,
    ));
  } else if (command === 'repair-failure') {
    mutateStateFile(statePath, (state) => recordRepairFailure(
      state,
      taskId,
      option(args, '--diagnostics-json', { required: true, json: true }),
    ));
  } else if (command === 'prepare-commit') {
    mutateStateFile(statePath, (state) => prepareTaskCommit(
      state,
      taskId,
      option(args, '--commit-json', { required: true, json: true }),
    ));
  } else if (command === 'complete-commit') {
    mutateStateFile(statePath, (state) => completeTaskCommit(
      state,
      taskId,
      option(args, '--actual-json', { required: true, json: true }),
    ));
  } else if (command === 'final-review') {
    mutateStateFile(statePath, (state) => recordFinalReview(
      state,
      option(args, '--result-json', { required: true, json: true }),
    ));
  } else if (command === 'final-repair-dispatch') {
    mutateStateFile(statePath, (state) => recordFinalRepairDispatch(
      state,
      taskId,
      option(args, '--resolution-json', { required: true, json: true }),
    ));
  } else if (command === 'final-repair-evidence') {
    mutateStateFile(statePath, (state) => recordFinalRepairEvidence(
      state,
      option(args, '--evidence-json', { required: true, json: true }),
    ));
  } else if (command === 'prepare-final-commit') {
    mutateStateFile(statePath, (state) => prepareFinalReviewCommit(
      state,
      option(args, '--commit-json', { required: true, json: true }),
    ));
  } else if (command === 'evidence-start') {
    mutateStateFile(statePath, (state) => startEvidenceCapture(
      state,
      option(args, '--capture-json', { required: true, json: true }),
    ));
  } else if (command === 'evidence-item') {
    mutateStateFile(statePath, (state) => recordEvidenceItem(
      state,
      taskId,
      option(args, '--result-json', { required: true, json: true }),
    ));
  } else if (command === 'evidence-complete') {
    const { state, manifestBody } = completeEvidenceCapture(loadState(statePath));
    const manifestPath = path.join(state.evidence_capture.bundle_path, EVIDENCE_MANIFEST_NAME);
    writeFileSync(manifestPath, manifestBody, { encoding: 'utf8', mode: 0o600 });
    writeStateAtomic(statePath, state);
    process.stdout.write(`evidence manifest: ${manifestPath}\n`);
  } else if (command === 'agents-md-sync') {
    mutateStateFile(statePath, (state) => recordAgentsMdSync(
      state,
      option(args, '--sync-json', { required: true, json: true }),
    ));
  } else if (command === 'agents-md-baseline') {
    mutateStateFile(statePath, (state) => recordAgentsMdBaseline(
      state,
      option(args, '--baseline-json', { required: true, json: true }),
    ));
  } else if (command === 'complete-final-commit') {
    mutateStateFile(statePath, (state) => completeFinalReviewCommit(
      state,
      option(args, '--actual-json', { required: true, json: true }),
    ));
  } else {
    throw new Error('unknown command; use init, validate, status, next, transition, harness, execution, resolve-agent, dispatch, evidence, qa-gate, repair-failure, prepare-commit, complete-commit, final-review, final-repair-dispatch, final-repair-evidence, prepare-final-commit, complete-final-commit, agents-md-baseline, agents-md-sync, evidence-start, evidence-item, evidence-complete, or evidence-verify');
  }
  process.stdout.write(`updated: ${path.resolve(statePath)}\n`);
}

function formatError(error) {
  if (error instanceof StateValidationError || error instanceof InputValidationError) {
    return error.diagnostics.map((entry) => `error: ${entry.path}: ${entry.message}`).join('\n');
  }
  return `error: ${error.message}`;
}

// Node runs a module from its real path, so import.meta.url never names a symlink,
// while argv[1] keeps the path the caller typed (for example ~/.claude/skills/...).
// Compare real paths, or the CLI silently does nothing when run through a symlink.
function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

const isCli = isMainModule();

if (isCli) {
  try {
    runCli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${formatError(error)}\n`);
    process.exitCode = 1;
  }
}
