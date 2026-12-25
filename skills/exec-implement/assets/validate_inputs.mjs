#!/usr/bin/env node
/**
 * Validate the three execution inputs for one feature and build the normalized
 * execution manifest that execution_state.mjs consumes.
 *
 *   node validate_inputs.mjs <thoughts/{feature_id}/plan.md> [--issue <url|owner/repo#n>] [--repo-root <dir>] [--json]
 *
 * Reads the plan, its sibling evidence.md (required) and prd.md (optional).
 * The plan and evidence are checked with the create-tech-plan and
 * create-evidence-plan validators, then with the stricter execution rules
 * here: a Ready plan, a Ready evidence plan written against the same plan
 * Version, every task scheduled exactly once after its dependencies, and a
 * feature folder that matches the plan's Feature.
 *
 * Each task also gets its AGENTS.md chain (`agents_md`), computed from the
 * filesystem under the repository root (default: two folders above the plan's
 * thoughts/{feature_id}/ folder) every time the script runs, so rerunning it
 * before a dispatch refreshes the chain. It only reads files.
 *
 * Exit codes: 0 valid (warnings allowed), 1 invalid, 2 usage or read error.
 * Zero dependencies; Node.js 18+.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  NONE,
  indexPlanMd,
  parseDocument,
  splitBlocks,
  splitRow,
  validatePlanMd,
} from '../../create-tech-plan/assets/validate_plan_md.mjs';
import { validateEvidenceMd } from '../../create-evidence-plan/assets/validate_evidence_md.mjs';
import { agentsMdChain, hasRootAgentsMd } from '../../create-tech-plan/assets/agents_md_chain.mjs';

export const MANIFEST_SCHEMA_VERSION = 2;

export class InputValidationError extends Error {
  constructor(diagnostics) {
    super(`Execution input validation failed with ${diagnostics.length} error${diagnostics.length === 1 ? '' : 's'}`);
    this.name = 'InputValidationError';
    this.diagnostics = diagnostics;
  }
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** The repository root in the exec-implement stage's layout: two folders above thoughts/{feature_id}/plan.md. */
export const defaultRepoRoot = (planPath) => path.resolve(path.dirname(planPath), '..', '..');

const isDirectory = (dir) => {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
};

/** Normalize an issue URL or owner/repo#n reference to its canonical URL, or null. */
export function normalizeIssueRef(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const url = text.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/(\d+)(?:[/?#].*)?$/);
  if (url) return `https://github.com/${url[1]}/${url[2]}/issues/${url[3]}`;
  const short = text.match(/^([\w.-]+)\/([\w.-]+)#(\d+)$/);
  if (short) return `https://github.com/${short[1]}/${short[2]}/issues/${short[3]}`;
  return null;
}

// ---------------------------------------------------------------------------
// Extraction from an already-validated document
// ---------------------------------------------------------------------------

function child(node, text) {
  return node?.children.find((c) => c.text === text) ?? null;
}

function tables(node) {
  return splitBlocks(node.body)
    .filter((b) => b.kind === 'table')
    .map((b) => {
      const [head, , ...rest] = b.lines;
      const columns = splitRow(head.text);
      return rest.map((line) => {
        const cells = splitRow(line.text);
        return Object.fromEntries(columns.map((c, k) => [c, cells[k] ?? '']));
      });
    });
}

function fields(node) {
  const rows = tables(node)[0] ?? [];
  return Object.fromEntries(rows.map((r) => [r.Field.replace(/^\*\*(.+)\*\*$/, '$1'), r.Value]));
}

function codeList(cell) {
  if (!cell || cell === NONE) return [];
  return [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
}

const unquote = (cell) => (cell ?? '').replace(/^`([^`]*)`$/, '$1').trim();

/** Top-level list items of a node's body, with continuation lines folded in. */
function listItems(node, { checkbox }) {
  const items = [];
  for (const block of splitBlocks(node.body)) {
    if (block.kind !== 'list') continue;
    for (const line of block.lines) {
      const top = line.text.match(checkbox ? /^- \[[ xX]\] (.+)$/ : /^- (.+)$/);
      if (top && !line.fenced) items.push(top[1].trim());
      else if (items.length && line.text.trim() !== '') items[items.length - 1] += ` ${line.text.trim()}`;
    }
  }
  return items;
}

/** The exact Markdown of a heading's section: its heading through its last descendant line. */
function sectionMarkdown(lines, node) {
  let end = lines.length;
  for (let k = node.no; k < lines.length; k++) {
    const line = lines[k];
    const h = !line.fenced && line.text.match(/^(#{1,6})\s/);
    if (h && h[1].length <= node.level) {
      end = k;
      break;
    }
  }
  return lines.slice(node.no - 1, end).map((l) => l.text).join('\n').replace(/\s+$/, '');
}

function extractPlan(markdown) {
  const { root, lines } = parseDocument(markdown);
  const h1 = root.children[0];
  const header = fields(h1);
  const tasks = [];
  for (const [section, kind] of [['2. Implementation Tasks', 'dev'], ['3. QA Tasks', 'qa']]) {
    for (const node of child(h1, section)?.children ?? []) {
      const [, id, title] = node.text.match(/^((?:DEV|QA)-\d{3}): (.+)$/);
      const meta = tables(node)[0][0];
      const files = { create: [], modify: [], delete: [] };
      for (const row of tables(child(node, 'Files'))[0] ?? []) files[row.Change].push(unquote(row.Path));
      const task = {
        task_id: id,
        kind,
        title,
        type: meta.Type,
        priority: meta.Priority,
        planned_agent: meta.Agent,
        dependencies: codeList(meta['Depends On']),
        files,
        markdown: sectionMarkdown(lines, node),
      };
      if (kind === 'dev') {
        task.acceptance_criteria = listItems(child(node, 'Acceptance Criteria'), { checkbox: true });
      } else {
        const location = fields(child(node, 'Test Location'));
        task.test_location = {
          directories: codeList(location.Directories),
          filename_pattern: unquote(location['Filename Pattern']),
        };
        task.scenarios = (child(node, 'Test Scenarios')?.children ?? []).map((sc) => {
          const [, sid, name] = sc.text.match(/^(QA-\d{3}-S\d{2}): (.+)$/);
          return { scenario_id: sid, name, type: fields(sc).Type };
        });
      }
      tasks.push(task);
    }
  }
  const deployment = child(h1, '4. Deployment');
  const migrations = fields(child(deployment, '4.2 Migrations'));
  const phases = (tables(child(h1, '5. Execution Order'))[0] ?? []).map((row) => ({
    phase: Number(row.Phase),
    name: row.Name,
    parallel_execution: row.Parallel === 'Yes',
    tasks: codeList(row.Tasks),
  }));
  const summaryNode = child(h1, '6. Summary');
  const summary = fields(summaryNode);
  const blockers = listItems(summaryNode, { checkbox: false });
  return {
    title: h1.text.replace(/^Plan: /, ''),
    slug: header.Slug,
    created_at: header.Created,
    tasks,
    phases,
    migrations: {
      scripts: codeList(migrations.Scripts),
      rollback_scripts: codeList(migrations['Rollback Scripts']),
    },
    summary: {
      total_dev_tasks: Number(summary['Total Dev Tasks']),
      total_qa_tasks: Number(summary['Total QA Tasks']),
      critical_path: codeList(summary['Critical Path']),
      estimated_total_effort: summary['Estimated Total Effort'],
      blockers,
    },
  };
}

function extractEvidence(markdown) {
  const { root, lines } = parseDocument(markdown);
  const h1 = root.children[0];
  const overview = child(h1, '1. Review Overview');
  const capabilities = (tables(child(overview, '1.3 Evidence Capabilities'))[0] ?? []).map((row) => ({
    capability: row.Capability,
    command_or_path: unquote(row['Command or Path']),
    source: unquote(row.Source),
  }));
  const items = (child(h1, '2. Evidence Items')?.children ?? []).map((node) => {
    const [, id, question] = node.text.match(/^(EVID-\d{3}): (.+)$/);
    const f = fields(node);
    return {
      evidence_id: id,
      question,
      change_types: codeList(f['Change Types']),
      source_refs: codeList(f['Source Refs']),
      artifacts: (tables(child(node, 'Artifacts'))[0] ?? []).map((row) => unquote(row.Path)),
      acceptance: listItems(child(node, 'Acceptance'), { checkbox: false }),
      markdown: sectionMarkdown(lines, node),
    };
  });
  return { title: h1.text.replace(/^Evidence: /, ''), capabilities, items };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function readInput(file, label) {
  try {
    return readFileSync(file);
  } catch (error) {
    const wrapped = new Error(`cannot read ${label} ${file}: ${error.message}`);
    wrapped.code = 'EREAD';
    throw wrapped;
  }
}

/**
 * Validate the plan, evidence, and optional PRD bytes and return the manifest.
 * Throws InputValidationError with { path, message } diagnostics.
 */
export function buildManifest({ planBytes, evidenceBytes, prdBytes = null, planPath, evidencePath, prdPath = null, issue = null, repoRoot = null }) {
  const errors = [];
  const warnings = [];
  const err = (where, message) => errors.push({ path: where, message });
  const planText = Buffer.from(planBytes).toString('utf8');
  const featureId = path.basename(path.dirname(planPath));

  const planResult = validatePlanMd(planText);
  for (const e of planResult.errors) err(`plan.md:${e.line}`, e.message);
  for (const w of planResult.warnings) warnings.push({ code: 'plan-validator', path: `plan.md:${w.line}`, message: w.message });
  if (!planResult.valid) {
    err('plan.md', 'the plan is invalid; fix it with /create-tech-plan before executing');
    throw new InputValidationError(errors);
  }
  const meta = planResult.meta;
  if (meta.status !== 'Ready') err('plan.md', `plan Status is ${meta.status}; only a Ready plan (Ready for Implementation: Yes) can be executed`);
  if (meta.feature !== featureId) err('plan.md', `plan Feature ${meta.feature} does not match its folder thoughts/${featureId}/`);

  const wantedIssue = issue === null ? null : normalizeIssueRef(issue);
  if (issue !== null && wantedIssue === null) err('issue', `"${issue}" is not a GitHub issue URL or owner/repo#n reference`);
  if (wantedIssue && meta.issue_url !== wantedIssue) {
    err('plan.md', meta.issue_url
      ? `plan is linked to ${meta.issue_url}, not ${wantedIssue}`
      : `plan has no GitHub Issue row, so it is not linked to ${wantedIssue}`);
  }

  const plan = extractPlan(planText);
  if (plan.summary.blockers.length > 0) {
    warnings.push({ code: 'plan-blockers', path: 'plan.md#6. Summary', message: `plan lists blockers: ${plan.summary.blockers.join('; ')}` });
  }

  // Execution order: every task exactly once, after every dependency.
  const byId = new Map(plan.tasks.map((t) => [t.task_id, t]));
  const order = [];
  for (const phase of plan.phases) {
    if (phase.parallel_execution) {
      warnings.push({
        code: 'parallel-execution-ignored',
        path: `plan.md#5. Execution Order phase ${phase.phase}`,
        message: 'Parallel is Yes, but the exec-implement stage executes this phase sequentially',
      });
    }
    for (const id of phase.tasks) order.push({ id, phase });
  }
  const position = new Map(order.map((o, k) => [o.id, k]));
  for (const id of byId.keys()) {
    if (!position.has(id)) err('plan.md#5. Execution Order', `does not schedule ${id}; every task must be scheduled before execution`);
  }
  for (const [id, task] of byId) {
    for (const dep of task.dependencies) {
      if (position.has(id) && position.has(dep) && position.get(dep) >= position.get(id)) {
        err('plan.md#5. Execution Order', `${id} is scheduled before its dependency ${dep}`);
      }
    }
  }

  // Evidence plan.
  let evidence = null;
  if (evidenceBytes === null) {
    err('evidence.md', `missing thoughts/${featureId}/evidence.md; run /create-evidence-plan before executing`);
  } else {
    const result = validateEvidenceMd(Buffer.from(evidenceBytes).toString('utf8'), {
      planMarkdown: planText,
      prdMarkdown: prdBytes === null ? null : Buffer.from(prdBytes).toString('utf8'),
    });
    for (const e of result.errors) err(`evidence.md:${e.line}`, e.message);
    for (const w of result.warnings) warnings.push({ code: 'evidence-validator', path: `evidence.md:${w.line}`, message: w.message });
    if (!result.valid) {
      err('evidence.md', 'the evidence plan is invalid or stale; fix it with /create-evidence-plan before executing');
    } else {
      if (result.meta.status !== 'Ready') err('evidence.md', `evidence Status is ${result.meta.status}; resolve its Blockers with /create-evidence-plan first`);
      evidence = { meta: result.meta, ...extractEvidence(Buffer.from(evidenceBytes).toString('utf8')) };
    }
  }

  // AGENTS.md chains, read from disk on every run (never from plan text).
  const root = path.resolve(repoRoot ?? defaultRepoRoot(planPath));
  let agentsMdRoot = false;
  const agentsMd = new Map();
  if (!isDirectory(root)) {
    err('repo-root', `repository root ${root} is not a directory`);
  } else {
    agentsMdRoot = hasRootAgentsMd(root);
    for (const t of plan.tasks) {
      const paths = [...t.files.create, ...t.files.modify, ...t.files.delete, ...(t.kind === 'qa' ? t.test_location.directories : [])];
      try {
        agentsMd.set(t.task_id, agentsMdChain(root, paths));
      } catch (error) {
        err(`plan.md#${t.task_id}`, error.message);
      }
    }
  }
  const newFolders = new Map(indexPlanMd(planText).tasks.dev.map((t) => [t.id, t.new_folders]));

  if (errors.length > 0) throw new InputValidationError(errors);

  let sequence = 0;
  const orderedTasks = order.map(({ id, phase }) => {
    const t = byId.get(id);
    const declaredFiles = t.kind === 'dev'
      ? { ...t.files }
      : { ...t.files, test_directories: [...t.test_location.directories], filename_pattern: t.test_location.filename_pattern };
    return {
      sequence_index: sequence++,
      phase: phase.phase,
      phase_name: phase.name,
      task_id: id,
      kind: t.kind,
      title: t.title,
      planned_agent: t.planned_agent,
      dependencies: [...t.dependencies],
      declared_files: declaredFiles,
      agents_md: agentsMdRoot ? [...agentsMd.get(id)] : [],
      new_folders: t.kind === 'dev' ? [...(newFolders.get(id) ?? [])] : [],
      task: t,
    };
  });
  const devTasks = plan.tasks.filter((t) => t.kind === 'dev');
  const qaTasks = plan.tasks.filter((t) => t.kind === 'qa');

  return {
    schema_version: MANIFEST_SCHEMA_VERSION,
    feature_id: featureId,
    issue_url: meta.issue_url,
    agents_md_root: agentsMdRoot,
    plan: {
      path: planPath,
      plan_id: meta.plan_id,
      title: plan.title,
      slug: plan.slug,
      version: meta.version,
      created_at: plan.created_at,
      fingerprint: sha256(planBytes),
    },
    evidence: {
      path: evidencePath,
      title: evidence.title,
      version: evidence.meta.version,
      plan_version: evidence.meta.plan_version,
      fingerprint: sha256(evidenceBytes),
      capabilities: evidence.capabilities,
      items: evidence.items,
    },
    prd: prdBytes === null ? null : { path: prdPath, fingerprint: sha256(prdBytes) },
    phases: plan.phases,
    ordered_tasks: orderedTasks,
    declared_file_scope: {
      create: plan.tasks.flatMap((t) => t.files.create),
      modify: plan.tasks.flatMap((t) => t.files.modify),
      delete: plan.tasks.flatMap((t) => t.files.delete),
      qa_test_directories: qaTasks.flatMap((t) => t.test_location.directories),
      migration_scripts: plan.migrations.scripts,
      rollback_scripts: plan.migrations.rollback_scripts,
    },
    warnings,
    summary: { ...plan.summary, total_dev_tasks: devTasks.length, total_qa_tasks: qaTasks.length },
  };
}

/** Load thoughts/{feature_id}/plan.md plus its sibling evidence.md and prd.md, and validate them. */
export function loadAndValidateInputs(inputPath, { issue = null, repoRoot = null } = {}) {
  if (path.basename(inputPath) !== 'plan.md') throw new Error('input must be a thoughts/{feature_id}/plan.md path');
  const planPath = realpathSync(path.resolve(inputPath));
  const dir = path.dirname(planPath);
  const root = path.resolve(repoRoot ?? defaultRepoRoot(planPath));
  if (!isDirectory(root)) {
    throw Object.assign(new Error(`repository root ${root} is not a directory`), { code: 'EUSAGE' });
  }
  const evidencePath = path.join(dir, 'evidence.md');
  const prdPath = path.join(dir, 'prd.md');
  return buildManifest({
    planBytes: readInput(planPath, 'plan'),
    evidenceBytes: existsSync(evidencePath) ? readInput(evidencePath, 'evidence plan') : null,
    prdBytes: existsSync(prdPath) ? readInput(prdPath, 'PRD') : null,
    planPath,
    evidencePath,
    prdPath: existsSync(prdPath) ? prdPath : null,
    issue,
    repoRoot: root,
  });
}

function runCli(argv) {
  const json = argv.includes('--json');
  const rest = argv.filter((a) => a !== '--json');
  let issue = null;
  const i = rest.indexOf('--issue');
  if (i !== -1) {
    issue = rest[i + 1] ?? null;
    if (issue === null) throw Object.assign(new Error('--issue requires a value'), { code: 'EUSAGE' });
    rest.splice(i, 2);
  }
  let repoRoot = null;
  const r = rest.indexOf('--repo-root');
  if (r !== -1) {
    repoRoot = rest[r + 1] ?? null;
    if (repoRoot === null) throw Object.assign(new Error('--repo-root requires a value'), { code: 'EUSAGE' });
    rest.splice(r, 2);
  }
  if (rest.length !== 1 || rest[0].startsWith('-')) {
    throw Object.assign(new Error('usage: validate_inputs.mjs <thoughts/{feature_id}/plan.md> [--issue <url|owner/repo#n>] [--repo-root <dir>] [--json]'), { code: 'EUSAGE' });
  }
  const manifest = loadAndValidateInputs(rest[0], { issue, repoRoot });
  if (json) {
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
    return;
  }
  const w = manifest.warnings.length;
  process.stdout.write(
    `valid: ${manifest.plan.plan_id} v${manifest.plan.version}; ${manifest.ordered_tasks.length} sequential tasks; `
    + `${manifest.evidence.items.length} evidence items${w ? `; ${w} warning${w === 1 ? '' : 's'}` : ''}`
    + `${manifest.agents_md_root ? '' : '; AGENTS.md integration off (no root AGENTS.md)'}\n`,
  );
  for (const warning of manifest.warnings) process.stdout.write(`warning: ${warning.path}: ${warning.message}\n`);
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
    if (error instanceof InputValidationError) {
      process.stderr.write(`${error.diagnostics.map((d) => `error: ${d.path}: ${d.message}`).join('\n')}\n`);
      process.exitCode = 1;
    } else {
      process.stderr.write(`error: ${error.message}\n`);
      process.exitCode = error.code === 'EREAD' || error.code === 'EUSAGE' ? 2 : 1;
    }
  }
}
