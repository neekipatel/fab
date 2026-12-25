#!/usr/bin/env node
/**
 * fab: run a software factory defined in factory.yaml.
 *
 *   node fab.mjs validate [--factory <path>] [--json]
 *   node fab.mjs status <issue | owner/repo#n | id> [--factory <path>] [--json] [--local]
 *   node fab.mjs status --new [--description <text>] [--start <stage>] [--factory <path>] [--json]
 *   node fab.mjs record gate <issue | id> <gate> <answer> [--feedback <text>] [--by <name>] [--local] [--json]
 *   node fab.mjs record route <issue | id> <from-stage | start> <to-stage> [--reason <text>] [--by <name>] [--local] [--json]
 *   node fab.mjs trust [--factory <path>]
 *   node fab.mjs graph [--factory <path>]
 *   node fab.mjs list [--factory <path>] [--json]
 *
 * The factory is --factory, else <repo>/.agents/factory.yaml, else
 * ~/.agents/fab/factory.yaml, else the factory.yaml bundled with this skill. `status` is read-only. `record` writes
 * {dir}/factory-run.md and, when the work item is linked to a GitHub issue,
 * the factory-run.md issue artifact.
 *
 * Exit codes: 0 success (a record whose issue sync failed still exits 0 and
 * says so), 1 error (invalid factory, refused record), 2 usage.
 * GH_BIN selects the gh executable; FAB_TRUST_FILE the trust store.
 * Zero dependencies; requires Node.js 18+ (and gh for issue-linked work items).
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_FACTORY,
  factoryGraph,
  findFactory,
  loadFactory,
  renderTemplate,
  resolveSkillPath,
  runCommands,
  sha256,
} from './factory.mjs';
import {
  computeStatus,
  emptyLedger,
  eventScope,
  fingerprint,
  issueLabel,
  issueUrl,
  kebab,
  LEDGER_NAME,
  mergeLedgers,
  normalizeBody,
  parseIssueRef,
  parseLedger,
  readField,
  extractUrl,
  renderLedger,
  renderStatus,
} from './state.mjs';

export const EXIT = { OK: 0, ERROR: 1, USAGE: 2 };
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const RUN_TIMEOUT_MS = 60_000;

export class CliError extends Error {
  constructor(message, code = EXIT.ERROR, details = undefined) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

// ---------------------------------------------------------------------------
// Arguments and environment
// ---------------------------------------------------------------------------

const VALUE_FLAGS = ['--factory', '--description', '--feedback', '--by', '--reason', '--repo-root', '--start'];
const BOOLEAN_FLAGS = ['--json', '--local', '--new'];

export function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (VALUE_FLAGS.includes(arg)) {
      if (i + 1 >= argv.length) throw new CliError(`${arg} needs a value`, EXIT.USAGE);
      flags[arg.slice(2)] = argv[++i];
    } else if (BOOLEAN_FLAGS.includes(arg)) {
      flags[arg.slice(2)] = true;
    } else if (arg.startsWith('--')) {
      throw new CliError(`unknown option ${arg}`, EXIT.USAGE);
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function repoRootOf(flags) {
  if (flags['repo-root']) return path.resolve(flags['repo-root']);
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : process.cwd();
}

function defaultActor() {
  const result = spawnSync('git', ['config', 'user.name'], { encoding: 'utf8' });
  const name = result.status === 0 ? result.stdout.trim() : '';
  return name || process.env.USER || 'unknown';
}

// ---------------------------------------------------------------------------
// GitHub (read artifacts; write only the factory-run.md artifact)
// ---------------------------------------------------------------------------

function gh(issue, endpoint, { method = 'GET', body } = {}) {
  const bin = process.env.GH_BIN || 'gh';
  const args = ['api'];
  if (issue.host !== 'github.com') args.push('--hostname', issue.host);
  args.push('--method', method, '-H', 'Accept: application/vnd.github+json', endpoint);
  if (body !== undefined) args.push('--input', '-');
  const result = spawnSync(bin, args, {
    encoding: 'utf8',
    input: body === undefined ? undefined : JSON.stringify(body),
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw new CliError(`could not run ${bin}: ${result.error.message}`);
  if (result.status !== 0) {
    const status = Number((result.stderr.match(/HTTP (\d{3})/) || [])[1]) || null;
    let message = result.stderr.trim();
    try {
      message = JSON.parse(result.stdout).message || message;
    } catch {
      // keep stderr
    }
    const error = new CliError(`gh api ${method} ${endpoint} failed${status ? ` (HTTP ${status})` : ''}: ${message}`);
    error.status = status;
    throw error;
  }
  const text = result.stdout.trim();
  return text === '' ? null : JSON.parse(text);
}

function artifactsEndpoint(issue) {
  return `repos/${issue.owner}/${issue.repo}/issues/${issue.number}/artifacts`;
}

/** All artifacts on an issue, with bodies: `{ available, artifacts, error }`. Never throws. */
export function listArtifacts(issue) {
  try {
    const artifacts = [];
    for (let page = 1; page <= 50; page += 1) {
      const batch = gh(issue, `${artifactsEndpoint(issue)}?per_page=100&page=${page}`);
      if (!Array.isArray(batch)) throw new CliError('expected a list of artifacts');
      artifacts.push(...batch);
      if (batch.length < 100) break;
    }
    const names = artifacts.map((a) => a.name);
    return {
      available: true,
      artifacts: artifacts.map((a) => ({ number: a.number, name: a.name, body: a.body ?? '', url: a.html_url ?? null, updated_at: a.updated_at ?? null })),
      duplicates: [...new Set(names.filter((name, index) => names.indexOf(name) !== index))],
      error: null,
    };
  } catch (error) {
    return { available: false, artifacts: [], duplicates: [], error: error.message };
  }
}

/** The artifact with this name, or null when there is none, or more than one (reported as a warning). */
function findArtifact(remote, name) {
  if (!remote.available || remote.duplicates?.includes(name)) return null;
  return remote.artifacts.find((a) => a.name === name) ?? null;
}

/** The issue's state (`open` or `closed`), or null when it cannot be read. */
function issueState(issue) {
  try {
    return gh(issue, `repos/${issue.owner}/${issue.repo}/issues/${issue.number}`)?.state ?? null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Trust for run checks
// ---------------------------------------------------------------------------

function trustFile() {
  return process.env.FAB_TRUST_FILE || path.join(os.homedir(), '.config', 'fab', 'trust.json');
}

function readTrust() {
  try {
    return JSON.parse(readFileSync(trustFile(), 'utf8'));
  } catch {
    return {};
  }
}

function commandsDigest(factory) {
  return sha256(JSON.stringify(runCommands(factory)));
}

function isBundled(factory) {
  return realpathSync(factory.file) === realpathSync(DEFAULT_FACTORY);
}

export function isTrusted(factory) {
  if (isBundled(factory) || runCommands(factory).length === 0) return true;
  return readTrust()[realpathSync(factory.file)] === commandsDigest(factory);
}

// ---------------------------------------------------------------------------
// Factory, work item, outputs, ledger
// ---------------------------------------------------------------------------

function loadFactoryOrThrow(flags, repoRoot) {
  const found = findFactory({ factory: flags.factory, repoRoot });
  const result = loadFactory(found.path, { repoRoot });
  if (!result.factory) {
    throw new CliError(`invalid factory ${found.path}`, EXIT.ERROR, { errors: result.errors, warnings: result.warnings });
  }
  return { factory: result.factory, source: found.source, warnings: result.warnings };
}

function relative(repoRoot, file) {
  const rel = path.relative(repoRoot, file);
  return rel.startsWith('..') ? file : rel;
}

function renderDir(factory, id) {
  return renderTemplate(factory.workItem.dir, (token) => (token === factory.workItem.idVar || token === 'id' ? id : null)).text;
}

function renderOutputPath(factory, output, item) {
  if (!item.id) return null;
  return renderTemplate(output.path, (token) => {
    if (token === factory.workItem.idVar || token === 'id') return item.id;
    if (token === 'dir') return item.dir;
    return null;
  }).text;
}

function readLocal(repoRoot, relPath) {
  if (!relPath) return null;
  const file = path.join(repoRoot, relPath);
  try {
    return statSync(file).isFile() ? readFileSync(file, 'utf8') : null;
  } catch {
    return null;
  }
}

/** Every work-item folder that holds a declared output or a ledger. */
export function listWorkItems(factory, repoRoot) {
  const segments = factory.workItem.dir.split('/');
  const at = segments.findIndex((s) => s === `{${factory.workItem.idVar}}` || s === '{id}');
  const prefix = segments.slice(0, at).join('/');
  const items = [];
  let names = [];
  try {
    names = readdirSync(path.join(repoRoot, prefix), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return items;
  }
  for (const id of names.sort()) {
    const dir = renderDir(factory, id);
    const item = { id, dir, issue: null };
    const paths = [...factory.outputs.values()].map((o) => renderOutputPath(factory, o, item));
    paths.push(path.posix.join(dir, LEDGER_NAME));
    if (paths.some((p) => readLocal(repoRoot, p) !== null)) items.push(item);
  }
  return items;
}

function localIssueOf(factory, item, repoRoot) {
  const ledgerText = readLocal(repoRoot, path.posix.join(item.dir, LEDGER_NAME));
  if (ledgerText) {
    try {
      const ledger = parseLedger(ledgerText);
      if (ledger?.issue) return ledger.issue;
    } catch {
      // fall through to the outputs
    }
  }
  for (const output of factory.outputs.values()) {
    const body = readLocal(repoRoot, renderOutputPath(factory, output, item));
    const url = extractUrl(readField(body, factory.workItem.issueField));
    if (url && parseIssueRef(url)) return issueUrl(parseIssueRef(url));
  }
  return null;
}

function parseInput(positional, flags) {
  if (flags.new) return { kind: 'new' };
  const value = positional[0];
  if (!value) throw new CliError('give an issue URL, owner/repo#n, or a work item id (or --new)', EXIT.USAGE);
  const issue = parseIssueRef(value);
  if (issue) return { kind: 'issue', issue };
  if (ID_PATTERN.test(value)) return { kind: 'id', id: value };
  throw new CliError(`"${value}" is not an issue URL, owner/repo#n, or work item id; to start from a description use --new`, EXIT.USAGE);
}

/** Resolve the work item and fetch the issue's artifacts once. */
export function resolveWorkItem(input, factory, { repoRoot, local = false }) {
  const warnings = [];
  const fetchRemote = (issue) => {
    if (local) return { available: false, artifacts: [], duplicates: [], error: 'skipped (--local)' };
    const remote = listArtifacts(issue);
    if (!remote.available) warnings.push(`could not read the issue's artifacts, so local files were used: ${remote.error}`);
    for (const name of remote.duplicates) warnings.push(`the issue has more than one ${name} artifact, so its local copy was used; remove the duplicate on GitHub`);
    if (remote.available && issueState(issue) === 'closed') warnings.push(`${issueLabel(issue)} is closed`);
    return remote;
  };
  if (input.kind === 'new') {
    return { item: { id: null, dir: null, issue: null }, remote: { available: false, artifacts: [], duplicates: [], error: null }, resolvedFrom: 'new', warnings };
  }
  if (input.kind === 'id') {
    const item = { id: input.id, dir: renderDir(factory, input.id), issue: null };
    item.issue = localIssueOf(factory, item, repoRoot);
    const remote = item.issue ? fetchRemote(parseIssueRef(item.issue)) : { available: false, artifacts: [], duplicates: [], error: null };
    return { item, remote, resolvedFrom: 'id', warnings };
  }
  const url = issueUrl(input.issue);
  const remote = fetchRemote(input.issue);
  let id = null;
  let resolvedFrom = null;
  const ledgerArtifact = findArtifact(remote, LEDGER_NAME);
  if (ledgerArtifact) {
    try {
      id = parseLedger(ledgerArtifact.body)?.id ?? null;
      resolvedFrom = `issue artifact ${LEDGER_NAME}`;
    } catch (error) {
      warnings.push(`ignored the issue's ${LEDGER_NAME}: ${error.message}`);
    }
  }
  // A local folder already linked to this issue names the id exactly; the
  // fromIssue rules only derive it.
  if (!id) {
    for (const candidate of listWorkItems(factory, repoRoot)) {
      if (localIssueOf(factory, candidate, repoRoot) === url) {
        id = candidate.id;
        resolvedFrom = `local ${candidate.dir}`;
        break;
      }
    }
  }
  for (const rule of factory.workItem.fromIssue) {
    if (id) break;
    const artifact = findArtifact(remote, rule.artifact);
    const field = artifact ? readField(artifact.body, rule.field) : null;
    if (field && kebab(field)) {
      id = kebab(field);
      resolvedFrom = `${rule.field} of the issue's ${rule.artifact}`;
    }
  }
  const item = { id, dir: id ? renderDir(factory, id) : null, issue: url };
  return { item, remote, resolvedFrom: resolvedFrom ?? 'issue (no work item yet)', warnings };
}

/** Each declared output with its effective body: the issue's copy when linked, else the local file. */
export function loadOutputs(factory, item, remote, repoRoot) {
  const outputs = new Map();
  for (const output of factory.outputs.values()) {
    const relPath = renderOutputPath(factory, output, item);
    const localBody = readLocal(repoRoot, relPath);
    let body = localBody;
    let source = localBody === null ? null : 'local';
    let drift = null;
    let url = null;
    if (output.issueArtifact && item.issue && remote.available) {
      const artifact = findArtifact(remote, output.issueArtifact);
      if (artifact) {
        body = artifact.body;
        source = 'issue';
        url = artifact.url;
        if (localBody === null) drift = 'remote-only';
        else if (normalizeBody(localBody) !== normalizeBody(artifact.body)) drift = 'differs';
      } else if (localBody !== null) {
        drift = 'local-only';
      }
    }
    outputs.set(output.name, {
      name: output.name,
      stage: output.stage,
      path: relPath,
      label: relPath ? path.posix.basename(relPath) : (output.issueArtifact ?? output.name),
      url,
      exists: body !== null,
      body,
      source,
      drift,
      fingerprint: fingerprint(body),
      version: readField(body, 'Version'),
      status: readField(body, 'Status'),
    });
  }
  return outputs;
}

function loadLedgers(item, remote, repoRoot, { strict }) {
  const warnings = [];
  const parse = (text, where) => {
    try {
      return parseLedger(text);
    } catch (error) {
      if (strict) throw new CliError(`${where} is malformed (${error.message}); fix or remove it before recording`);
      warnings.push(`ignored ${where}: ${error.message}`);
      return null;
    }
  };
  const localPath = item.dir ? path.posix.join(item.dir, LEDGER_NAME) : null;
  const local = parse(readLocal(repoRoot, localPath), localPath);
  const artifact = item.issue ? findArtifact(remote, LEDGER_NAME) : null;
  const remoteLedger = artifact ? parse(artifact.body, `the issue's ${LEDGER_NAME}`) : null;
  return { local, remote: remoteLedger, artifact, merged: mergeLedgers(local, remoteLedger), localPath, warnings };
}

function runCommandIn(repoRoot) {
  return (text, env = {}) => {
    const result = spawnSync(text, {
      shell: true,
      cwd: repoRoot,
      env: { ...process.env, ...env },
      encoding: 'utf8',
      timeout: RUN_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    });
    return {
      status: result.status ?? 1,
      stdout: result.stdout ?? '',
      stderr: result.error ? result.error.message : (result.stderr ?? ''),
    };
  };
}

/** Everything `status` and `record` need. */
export function buildContext(input, flags, { strictLedger = false } = {}) {
  const repoRoot = repoRootOf(flags);
  const { factory, source, warnings: factoryWarnings } = loadFactoryOrThrow(flags, repoRoot);
  const { item, remote, resolvedFrom, warnings } = resolveWorkItem(input, factory, { repoRoot, local: Boolean(flags.local) });
  const outputs = loadOutputs(factory, item, remote, repoRoot);
  const ledgers = loadLedgers(item, remote, repoRoot, { strict: strictLedger });
  const trusted = isTrusted(factory);
  if (flags.start) {
    const candidates = factory.start.kind === 'conditional' ? factory.start.entries.map((e) => e.stage) : [factory.start.stage];
    if (!candidates.includes(flags.start)) throw new CliError(`--start must be one of: ${candidates.join(', ')}`, EXIT.USAGE);
  }
  const skillPaths = new Map();
  for (const stage of factory.stages.values()) {
    skillPaths.set(stage.name, resolveSkillPath(stage.skill, { factoryDir: factory.dir, repoRoot }));
  }
  const status = computeStatus({
    factory,
    item,
    description: flags.description ?? null,
    startChoice: flags.start ?? null,
    outputs,
    events: ledgers.merged?.events ?? [],
    runCommand: runCommandIn(repoRoot),
    allowRun: trusted,
    skillPath: (name) => skillPaths.get(name),
    skillDir: (name) => {
      const found = resolveSkillPath({ name, path: null }, { factoryDir: factory.dir, repoRoot });
      return found ? path.dirname(found) : null;
    },
  });
  const allWarnings = [...warnings, ...ledgers.warnings];
  if (ledgers.merged?.factory_sha256 && ledgers.merged.factory_sha256 !== factory.sha256) {
    allWarnings.push(`${relative(repoRoot, factory.file)} changed since this work item's last recorded decision; stages follow the current file`);
  }
  if (!trusted) {
    status.current = { action: 'trust', stage: null, factory: factory.file, commands: runCommands(factory) };
    status.done = false;
  }
  status.factory.source = source;
  status.factory.file = relative(repoRoot, factory.file);
  status.work_item.resolved_from = resolvedFrom;
  status.work_item.ledger = ledgers.localPath;
  status.remote = {
    linked: Boolean(item.issue),
    available: remote.available,
    error: item.issue ? remote.error : null,
  };
  status.warnings = allWarnings;
  status.factory_warnings = factoryWarnings.map((w) => `${w.path}: ${w.message}`);
  return { repoRoot, factory, source, item, remote, outputs, ledgers, trusted, status };
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

function print(flags, json, text) {
  process.stdout.write(flags.json ? `${JSON.stringify(json, null, 2)}\n` : text);
}

function commandValidate(flags) {
  const repoRoot = repoRootOf(flags);
  const found = findFactory({ factory: flags.factory, repoRoot });
  const result = loadFactory(found.path, { repoRoot });
  const file = relative(repoRoot, found.path);
  const json = {
    file,
    source: found.source,
    valid: Boolean(result.factory),
    errors: result.errors,
    warnings: result.warnings,
  };
  const lines = [];
  for (const e of result.errors) lines.push(`${file}: error: ${e.path}: ${e.message}`);
  for (const w of result.warnings) lines.push(`${file}: warning: ${w.path}: ${w.message}`);
  if (result.factory) {
    const { factory } = result;
    const stages = [...factory.stages.values()].map((stage) => {
      const skillPath = resolveSkillPath(stage.skill, { factoryDir: factory.dir, repoRoot });
      return { name: stage.name, skill: stage.skill.name, skill_path: skillPath ? relative(repoRoot, skillPath) : null, gates: stage.gates.map((g) => g.name) };
    });
    Object.assign(json, { name: factory.name, stages, run_commands: runCommands(factory), trusted: isTrusted(factory) });
    lines.push(`${file}: valid (${factory.name}, ${stages.length} stages)`);
    for (const s of stages) lines.push(`  ${s.name}: ${s.skill}${s.skill_path ? ` (${s.skill_path})` : ' (found by name)'}${s.gates.length ? ` · gates: ${s.gates.join(', ')}` : ''}`);
    if (json.run_commands.length) lines.push(`  runs: ${json.run_commands.join('; ')}${json.trusted ? '' : ' (not trusted yet: run `fab.mjs trust`)'}`);
  }
  print(flags, json, `${lines.join('\n')}\n`);
  return result.factory ? EXIT.OK : EXIT.ERROR;
}

function commandStatus(positional, flags) {
  const input = parseInput(positional, flags);
  const { status } = buildContext(input, flags);
  status.display = renderStatus(status, { source: status.factory.file });
  print(flags, status, status.display);
  return EXIT.OK;
}

function writeLedger(context, event, flags) {
  const { item, factory, remote, ledgers, repoRoot } = context;
  if (!item.dir) throw new CliError('this work item has no id yet, so there is nowhere to record; run its first stage first');
  // Re-read the issue's copy right before writing, so a concurrent answer is kept.
  let remoteNow = remote;
  let remoteLedger = ledgers.remote;
  let artifact = ledgers.artifact;
  if (item.issue && remote.available && !flags.local) {
    remoteNow = listArtifacts(parseIssueRef(item.issue));
    artifact = findArtifact(remoteNow, LEDGER_NAME);
    if (artifact) {
      try {
        remoteLedger = parseLedger(artifact.body);
      } catch (error) {
        throw new CliError(`the issue's ${LEDGER_NAME} is malformed (${error.message}); fix or remove it before recording`);
      }
    }
  }
  const base = mergeLedgers(ledgers.local, remoteLedger) ?? emptyLedger({ factory: factory.name, id: item.id, issue: item.issue });
  const data = {
    ...base,
    factory: factory.name,
    id: item.id,
    issue: item.issue ?? base.issue ?? null,
    factory_sha256: factory.sha256,
    events: [...base.events, event],
  };
  const text = renderLedger(data);
  const file = path.join(repoRoot, ledgers.localPath);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  let sync = { action: 'skipped', reason: item.issue ? null : 'the work item is not linked to an issue' };
  if (item.issue && flags.local) sync = { action: 'skipped', reason: '--local' };
  else if (item.issue && !remoteNow.available) sync = { action: 'skipped', reason: `the issue's artifacts are unavailable: ${remoteNow.error}` };
  else if (item.issue && remoteNow.duplicates.includes(LEDGER_NAME)) sync = { action: 'failed', reason: `the issue has more than one ${LEDGER_NAME}; remove the duplicate on GitHub` };
  else if (item.issue) {
    const issue = parseIssueRef(item.issue);
    try {
      if (artifact && normalizeBody(artifact.body) === normalizeBody(text)) {
        sync = { action: 'unchanged', url: artifact.url };
      } else if (artifact) {
        const updated = gh(issue, `${artifactsEndpoint(issue)}/${artifact.number}`, { method: 'PATCH', body: { body: text } });
        sync = { action: 'updated', url: updated?.html_url ?? artifact.url };
      } else {
        const created = gh(issue, artifactsEndpoint(issue), { method: 'POST', body: { name: LEDGER_NAME, body: text } });
        sync = { action: 'created', url: created?.html_url ?? null };
      }
    } catch (error) {
      sync = { action: 'failed', reason: error.message };
    }
  }
  return { ledger: ledgers.localPath, issue_artifact: sync };
}

function commandRecord(positional, flags) {
  const [kind, ...rest] = positional;
  if (kind !== 'gate' && kind !== 'route') throw new CliError('usage: record gate <work item> <gate> <answer> | record route <work item> <from> <to>', EXIT.USAGE);
  if (rest.length !== 3) throw new CliError(`record ${kind} needs 3 arguments`, EXIT.USAGE);
  const [target, first, second] = rest;
  const context = buildContext(parseInput([target], flags), flags, { strictLedger: true });
  const { status, factory, outputs } = context;
  const { current } = status;
  const by = flags.by || defaultActor();
  let event;
  if (kind === 'gate') {
    const [gateName, answer] = [first, second];
    const gate = factory.gates.get(gateName);
    if (!gate) throw new CliError(`unknown gate "${gateName}" (gates: ${[...factory.gates.keys()].join(', ') || 'none'})`);
    // A pending revise can be replaced: the reviewer changed their mind, or the revision changed nothing.
    if (!['gate', 'revise'].includes(current?.action) || current.gate !== gateName) {
      throw new CliError(`${gateName} is not waiting for an answer; fab is at: ${current ? `${current.action}${current.stage ? ` ${current.stage}` : ''}${current.gate ? ` ${current.gate}` : ''}` : 'nothing'}. To send an approved stage back, run its skill as a revision; the new output version reopens the gate.`);
    }
    if (!gate.answers.includes(answer)) throw new CliError(`"${answer}" is not an answer of ${gateName} (${gate.answers.join(', ')})`);
    if (answer !== 'approve' && !flags.feedback) throw new CliError(`answer ${answer} needs --feedback with what to change`);
    const scope = eventScope(status, factory, outputs, gate.stage, { includeStage: gate.at === 'after' });
    event = { id: randomUUID(), type: 'gate', at: new Date().toISOString(), by, stage: gate.stage, gate: gateName, answer, feedback: flags.feedback ?? null, ...scope };
  } else {
    const [from, to] = [first, second];
    if (current?.action !== 'route' || current.stage !== from) {
      throw new CliError(`no routing decision is pending at ${from}; fab is at: ${current ? `${current.action}${current.stage ? ` ${current.stage}` : ''}` : 'nothing'}`);
    }
    if (!current.candidates.some((c) => c.stage === to)) {
      throw new CliError(`"${to}" is not one of the candidates: ${current.candidates.map((c) => c.stage).join(', ')}`);
    }
    const scope = from === 'start' ? { fingerprints: {}, versions: {} } : eventScope(status, factory, outputs, from, { includeStage: true });
    event = { id: randomUUID(), type: 'route', at: new Date().toISOString(), by, stage: from, to, reason: flags.reason ?? null, ...scope };
  }
  const written = writeLedger(context, event, flags);
  const json = { recorded: event, ...written };
  const sync = written.issue_artifact;
  const syncText = sync.action === 'skipped' || sync.action === 'failed'
    ? `not synced to the issue${sync.reason ? ` (${sync.reason})` : ''}`
    : `issue artifact ${sync.action}${sync.url ? `: ${sync.url}` : ''}`;
  const what = kind === 'gate' ? `${event.gate}: ${event.answer}` : `${event.stage} → ${event.to}`;
  print(flags, json, `recorded ${what} in ${written.ledger}; ${syncText}\n`);
  return EXIT.OK;
}

function commandTrust(flags) {
  const repoRoot = repoRootOf(flags);
  const { factory } = loadFactoryOrThrow(flags, repoRoot);
  const commands = runCommands(factory);
  if (isBundled(factory) || commands.length === 0) {
    print(flags, { trusted: true, commands }, 'nothing to trust: this factory runs no repository-defined commands\n');
    return EXIT.OK;
  }
  const store = readTrust();
  store[realpathSync(factory.file)] = commandsDigest(factory);
  mkdirSync(path.dirname(trustFile()), { recursive: true });
  writeFileSync(trustFile(), `${JSON.stringify(store, null, 2)}\n`);
  print(flags, { trusted: true, file: factory.file, commands }, `trusted ${relative(repoRoot, factory.file)}:\n${commands.map((c) => `  ${c}`).join('\n')}\n`);
  return EXIT.OK;
}

function commandGraph(flags) {
  const repoRoot = repoRootOf(flags);
  const { factory } = loadFactoryOrThrow(flags, repoRoot);
  const graph = factoryGraph(factory);
  print(flags, { mermaid: graph }, graph);
  return EXIT.OK;
}

function commandList(flags) {
  const repoRoot = repoRootOf(flags);
  const { factory } = loadFactoryOrThrow(flags, repoRoot);
  const rows = listWorkItems(factory, repoRoot).map((item) => {
    // Local files only, and no commands: list is a quick, offline overview.
    item.issue = localIssueOf(factory, item, repoRoot);
    const remote = { available: false, artifacts: [], duplicates: [], error: null };
    const outputs = loadOutputs(factory, item, remote, repoRoot);
    const ledgers = loadLedgers(item, remote, repoRoot, { strict: false });
    const status = computeStatus({
      factory,
      item,
      outputs,
      events: ledgers.merged?.events ?? [],
      runCommand: () => ({ status: 1, stdout: '', stderr: 'not run' }),
      allowRun: false,
      skillPath: () => null,
    });
    const { current } = status;
    return {
      id: item.id,
      issue: item.issue,
      stage: current?.stage ?? null,
      action: current?.action ?? null,
      gate: current?.gate ?? null,
      done: status.done,
    };
  });
  const text = rows.length
    ? `${rows.map((r) => {
      const issue = r.issue ? ` (${issueLabel(parseIssueRef(r.issue))})` : '';
      const where = r.done ? 'done' : `${r.stage ?? '?'}: ${r.action}${r.gate ? ` ${r.gate}` : ''}`;
      return `${r.id}${issue} · ${where}`;
    }).join('\n')}\n(local files only; run status for a work item to include its issue)\n`
    : `no work items under ${factory.workItem.dir.split('/{')[0]}/\n`;
  print(flags, rows, text);
  return EXIT.OK;
}

export function main(argv) {
  const [command, ...rest] = argv;
  let flags = {};
  try {
    const parsed = parseArgs(rest);
    flags = parsed.flags;
    switch (command) {
      case 'validate': return commandValidate(flags);
      case 'status': return commandStatus(parsed.positional, flags);
      case 'record': return commandRecord(parsed.positional, flags);
      case 'trust': return commandTrust(flags);
      case 'graph': return commandGraph(flags);
      case 'list': return commandList(flags);
      default:
        throw new CliError('usage: fab.mjs validate | status | record | trust | graph | list (see the header of fab.mjs)', EXIT.USAGE);
    }
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    if (flags.json) {
      process.stdout.write(`${JSON.stringify({ error: error.message, ...(error.details ?? {}) }, null, 2)}\n`);
    } else {
      process.stderr.write(`fab: ${error.message}\n`);
      for (const e of error.details?.errors ?? []) process.stderr.write(`  error: ${e.path}: ${e.message}\n`);
    }
    return error.code;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
