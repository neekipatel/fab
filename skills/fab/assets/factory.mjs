/**
 * Load, validate, and normalize a fab factory.yaml (schemaVersion fab/v1).
 * See ../references/authoring.md for the format.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseYaml, YamlError } from './yaml.mjs';

export const SCHEMA_VERSION = 'fab/v1';
export const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_FACTORY = path.join(SKILL_DIR, 'factory.yaml');
export const REPO_FACTORY = path.join('.agents', 'factory.yaml');
export const USER_FACTORY = path.join('.agents', 'fab', 'factory.yaml');
export const DEFAULT_ANSWERS = ['approve', 'revise'];
export const GATE_TIMES = ['after', 'before'];
export const RESERVED_STAGES = ['start', 'end'];

/** Allowed keys per object; the JSON Schema test keeps factory.schema.json in step with these. */
export const KEYS = {
  factory: ['schemaVersion', 'name', 'description', 'workItem', 'start', 'stages'],
  workItem: ['id', 'dir', 'fromIssue', 'issueField'],
  fromIssue: ['artifact', 'field'],
  stage: ['skill', 'description', 'instructions', 'args', 'model', 'outputs', 'done', 'gates', 'rework', 'to'],
  skill: ['name', 'path'],
  model: ['claude', 'opencode'],
  output: ['path', 'issueArtifact'],
  gate: ['prompt', 'at', 'answers', 'approvedWhen'],
  rework: ['stage', 'when', 'feedback'],
  transition: ['stage', 'when'],
  existsCheck: ['output', 'exists'],
  fieldCheck: ['output', 'field', 'is'],
  runCheck: ['run', 'json', 'is'],
  gateCondition: ['gate', 'answer'],
};

const STAGE_NAME = /^[a-z][a-z0-9-]*$/;
const OUTPUT_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const VAR_NAME = /^[a-z_][a-z0-9_]*$/;
const BUILTIN_VARS = ['id', 'dir', 'issue'];
const TOKEN = /\{\{|\}\}|\{([^{}\s][^{}]*)\}/g;
const TEMPLATE_TOKEN = /^(skill:[A-Za-z0-9._:-]+|[A-Za-z_][\w-]*(\.[^{}]+)?)$/;

export function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

/** Template tokens in a string: `{name}`, `{output.Field}`, `{skill:name}`. */
export function templateTokens(template) {
  const tokens = [];
  for (const match of String(template).matchAll(TOKEN)) {
    if (match[1] && TEMPLATE_TOKEN.test(match[1])) tokens.push(match[1]);
  }
  return tokens;
}

/**
 * Render a template. `resolve(token)` returns a string, or null when the value
 * is unknown; unknown tokens become `missingText`, or stay as written.
 */
export function renderTemplate(template, resolve, { missingText = null } = {}) {
  const missing = [];
  const text = String(template).replace(TOKEN, (whole, token) => {
    if (whole === '{{') return '{';
    if (whole === '}}') return '}';
    if (!TEMPLATE_TOKEN.test(token)) return whole;
    const value = resolve(token);
    if (value === null || value === undefined) {
      missing.push(token);
      return missingText ?? `{${token}}`;
    }
    return String(value);
  });
  return { text, missing };
}

/**
 * Walk a shell command template, calling `visit(token, quote)` for each
 * template token with the sh quoting it sits in (null, '"', or "'"), and
 * `literal(text)` for everything else. `{{`/`}}` come through as literals.
 */
function walkShellTemplate(template, { visit, literal }) {
  let quote = null;
  const scan = (text) => {
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (quote === "'") {
        if (ch === "'") quote = null;
      } else if (quote === '"') {
        if (ch === '\\') i += 1;
        else if (ch === '"') quote = null;
      } else if (ch === '\\') {
        i += 1;
      } else if (ch === "'" || ch === '"') {
        quote = ch;
      }
    }
    literal(text);
  };
  let last = 0;
  for (const match of String(template).matchAll(TOKEN)) {
    scan(String(template).slice(last, match.index));
    last = match.index + match[0].length;
    if (match[0] === '{{' || match[0] === '}}') literal(match[0][0]);
    else if (!TEMPLATE_TOKEN.test(match[1])) scan(match[0]);
    else visit(match[1], quote);
  }
  scan(String(template).slice(last));
}

/** Template tokens a shell command puts inside single quotes, where no value can be filled in safely. */
export function singleQuotedTokens(template) {
  const tokens = [];
  walkShellTemplate(template, { visit: (token, quote) => { if (quote === "'") tokens.push(token); }, literal: () => {} });
  return tokens;
}

/**
 * Render a `run` command. Values never become shell syntax: each one is passed
 * in an environment variable (FAB_1, FAB_2, …) that the command references,
 * quoted unless it already sits inside double quotes.
 */
export function renderShellCommand(template, resolve) {
  const env = {};
  const missing = [];
  let text = '';
  walkShellTemplate(template, {
    literal: (piece) => { text += piece; },
    visit: (token, quote) => {
      const value = resolve(token);
      if (value === null || value === undefined) missing.push(token);
      const name = `FAB_${Object.keys(env).length + 1}`;
      env[name] = value === null || value === undefined ? '' : String(value);
      text += quote === '"' ? `\${${name}}` : `"\${${name}}"`;
    },
  });
  return { text, env, missing };
}

// ---------------------------------------------------------------------------
// Locating a factory and its skills
// ---------------------------------------------------------------------------

/** `--factory` path, else the repository's .agents/factory.yaml, else the user's ~/.agents/fab/factory.yaml (written by /fab-onboard), else the bundled default. */
export function findFactory({ factory, repoRoot, home = os.homedir() }) {
  if (factory) return { path: path.resolve(factory), source: 'flag' };
  const repoFactory = path.join(repoRoot, REPO_FACTORY);
  if (existsSync(repoFactory)) return { path: repoFactory, source: 'repository' };
  const userFactory = path.join(home, USER_FACTORY);
  if (existsSync(userFactory)) return { path: userFactory, source: 'user' };
  return { path: DEFAULT_FACTORY, source: 'default' };
}

/**
 * Find a skill's SKILL.md. `{ path }` is relative to the factory file. A name
 * (an optional `plugin:` prefix is ignored) is looked up in the repository's
 * skill folders, then beside fab, then in the user's skill folders. Returns
 * null when no file is found: the harness may still know the skill by name.
 */
export function resolveSkillPath(skill, { factoryDir, repoRoot, home = os.homedir() }) {
  const asFile = (candidate) => {
    if (!existsSync(candidate)) return null;
    if (statSync(candidate).isDirectory()) {
      const inner = path.join(candidate, 'SKILL.md');
      return existsSync(inner) ? inner : null;
    }
    return candidate;
  };
  if (skill.path) return asFile(path.resolve(factoryDir, skill.path));
  const bare = skill.name.includes(':') ? skill.name.slice(skill.name.lastIndexOf(':') + 1) : skill.name;
  const roots = [
    path.join(repoRoot, '.agents', 'skills'),
    path.join(repoRoot, '.claude', 'skills'),
    path.join(repoRoot, '.github', 'skills'),
    path.dirname(SKILL_DIR),
    path.join(home, '.agents', 'skills'),
    path.join(home, '.claude', 'skills'),
    path.join(home, '.copilot', 'skills'),
  ];
  for (const root of roots) {
    const found = asFile(path.join(root, bare, 'SKILL.md'));
    if (found) return found;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Loading and validation
// ---------------------------------------------------------------------------

class Diagnostics {
  constructor() {
    this.errors = [];
    this.warnings = [];
  }

  error(where, message) {
    this.errors.push({ path: where, message });
  }

  warn(where, message) {
    this.warnings.push({ path: where, message });
  }
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isScalar = (value) => ['string', 'number', 'boolean'].includes(typeof value);

function checkKeys(value, allowed, where, diag) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) diag.error(`${where}.${key}`, `unknown key (allowed: ${allowed.join(', ')})`);
  }
}

function requireString(value, where, diag, { required = true } = {}) {
  if (value === undefined || value === null) {
    if (required) diag.error(where, 'is required');
    return null;
  }
  if (typeof value !== 'string' || value.trim() === '') {
    diag.error(where, 'must be a non-empty string');
    return null;
  }
  return value;
}

function normalizeIs(value, where, diag) {
  if (isScalar(value)) return [String(value)];
  if (Array.isArray(value) && value.length > 0 && value.every(isScalar)) return value.map(String);
  diag.error(where, 'must be a string, or a non-empty list of strings');
  return null;
}

function normalizeChecks(raw, where, diag) {
  if (raw === undefined || raw === null) return null;
  const list = Array.isArray(raw) ? raw : [raw];
  if (list.length === 0) {
    diag.error(where, 'must list at least one check');
    return null;
  }
  const checks = [];
  list.forEach((item, index) => {
    const at = Array.isArray(raw) ? `${where}[${index}]` : where;
    if (typeof item === 'string') {
      diag.error(at, 'plain-English conditions are only allowed in `to` and `start` (use a check object here)');
      return;
    }
    if (!isObject(item)) {
      diag.error(at, 'must be a check object');
      return;
    }
    if ('run' in item) {
      checkKeys(item, KEYS.runCheck, at, diag);
      const run = requireString(item.run, `${at}.run`, diag);
      const json = requireString(item.json, `${at}.json`, diag, { required: false });
      const is = item.is === undefined ? null : normalizeIs(item.is, `${at}.is`, diag);
      if (run) checks.push({ kind: 'run', run, json, is, where: at });
    } else if ('exists' in item) {
      checkKeys(item, KEYS.existsCheck, at, diag);
      const output = requireString(item.output, `${at}.output`, diag);
      if (typeof item.exists !== 'boolean') diag.error(`${at}.exists`, 'must be true or false');
      if (output) checks.push({ kind: 'exists', output, exists: item.exists === true, where: at });
    } else if ('field' in item) {
      checkKeys(item, KEYS.fieldCheck, at, diag);
      const output = requireString(item.output, `${at}.output`, diag);
      const field = requireString(item.field, `${at}.field`, diag);
      const is = normalizeIs(item.is, `${at}.is`, diag);
      if (output && field && is) checks.push({ kind: 'field', output, field, is, where: at });
    } else if ('gate' in item) {
      diag.error(at, 'gate conditions are only allowed in a stage\'s `to`');
    } else {
      diag.error(at, 'unknown check: use `{ output, field, is }`, `{ output, exists }`, or `{ run, json?, is? }`');
    }
  });
  return checks;
}

function normalizeTransition(raw, where, diag, { gates = null } = {}) {
  if (typeof raw === 'string') return { kind: 'direct', stage: raw, where };
  if (!Array.isArray(raw) || raw.length === 0) {
    diag.error(where, 'must be a stage name, `end`, or a non-empty list of `{ stage, when }`');
    return null;
  }
  const entries = [];
  raw.forEach((entry, index) => {
    const at = `${where}[${index}]`;
    if (!isObject(entry)) {
      diag.error(at, 'must be `{ stage, when }`');
      return;
    }
    checkKeys(entry, KEYS.transition, at, diag);
    const stage = requireString(entry.stage, `${at}.stage`, diag);
    if (entry.when === undefined || entry.when === null) {
      diag.error(`${at}.when`, 'is required in a conditional list (use a plain `to: <stage>` for one unconditional transition)');
      return;
    }
    let when = null;
    if (typeof entry.when === 'string') {
      when = { kind: 'prose', text: entry.when };
    } else if (isObject(entry.when) && 'gate' in entry.when) {
      checkKeys(entry.when, KEYS.gateCondition, `${at}.when`, diag);
      const gate = requireString(entry.when.gate, `${at}.when.gate`, diag);
      const answer = requireString(entry.when.answer, `${at}.when.answer`, diag);
      if (gate && gates && !gates.some((g) => g.name === gate)) {
        diag.error(`${at}.when.gate`, `"${gate}" is not a gate of this stage`);
      } else if (gate && !gates) {
        diag.error(`${at}.when`, 'gate conditions are only allowed in a stage\'s `to`');
      }
      const owner = gates?.find((g) => g.name === gate);
      if (owner && answer && !owner.answers.includes(answer)) {
        diag.error(`${at}.when.answer`, `"${answer}" is not an answer of gate ${gate} (${owner.answers.join(', ')})`);
      }
      if (gate && answer) when = { kind: 'gate', gate, answer };
    } else {
      const checks = normalizeChecks(entry.when, `${at}.when`, diag);
      if (checks) when = { kind: 'checks', checks };
    }
    if (stage && when) entries.push({ stage, when, where: at });
  });
  return { kind: 'conditional', entries, where };
}

function transitionTargets(transition) {
  if (!transition) return [];
  if (transition.kind === 'direct') return [transition.stage];
  return transition.entries.map((entry) => entry.stage);
}

function normalizeWorkItem(raw, diag) {
  const where = 'workItem';
  const item = { idVar: 'feature_id', dir: null, fromIssue: [], issueField: 'GitHub Issue' };
  if (raw !== undefined && raw !== null && !isObject(raw)) {
    diag.error(where, 'must be a mapping');
    raw = {};
  }
  raw = raw ?? {};
  checkKeys(raw, KEYS.workItem, where, diag);
  if (raw.id !== undefined) {
    if (typeof raw.id !== 'string' || !VAR_NAME.test(raw.id)) diag.error(`${where}.id`, 'must be a lowercase variable name such as feature_id');
    else if (BUILTIN_VARS.includes(raw.id) && raw.id !== 'id') diag.error(`${where}.id`, `"${raw.id}" is a built-in variable`);
    else item.idVar = raw.id;
  }
  item.dir = raw.dir === undefined ? `thoughts/{${item.idVar}}` : requireString(raw.dir, `${where}.dir`, diag);
  if (item.dir) {
    const segments = item.dir.split('/');
    const idSegments = segments.filter((s) => s === `{${item.idVar}}` || s === '{id}');
    if (path.isAbsolute(item.dir) || segments.includes('..')) diag.error(`${where}.dir`, 'must be a relative path inside the repository');
    if (idSegments.length !== 1) diag.error(`${where}.dir`, `must contain {${item.idVar}} exactly once, as a whole path segment`);
    for (const token of templateTokens(item.dir)) {
      if (token !== item.idVar && token !== 'id') diag.error(`${where}.dir`, `can only use {${item.idVar}}, not {${token}}`);
    }
  }
  if (raw.fromIssue !== undefined) {
    const list = Array.isArray(raw.fromIssue) ? raw.fromIssue : [raw.fromIssue];
    list.forEach((entry, index) => {
      const at = Array.isArray(raw.fromIssue) ? `${where}.fromIssue[${index}]` : `${where}.fromIssue`;
      if (!isObject(entry)) {
        diag.error(at, 'must be `{ artifact, field }`');
        return;
      }
      checkKeys(entry, KEYS.fromIssue, at, diag);
      const artifact = requireString(entry.artifact, `${at}.artifact`, diag);
      const field = requireString(entry.field, `${at}.field`, diag);
      if (artifact && field) item.fromIssue.push({ artifact, field });
    });
  }
  if (raw.issueField !== undefined) item.issueField = requireString(raw.issueField, `${where}.issueField`, diag) ?? item.issueField;
  return item;
}

function normalizeSkill(raw, where, diag) {
  if (typeof raw === 'string' && raw.trim() !== '') return { name: raw.trim(), path: null };
  if (isObject(raw)) {
    checkKeys(raw, KEYS.skill, where, diag);
    const name = requireString(raw.name, `${where}.name`, diag, { required: false });
    const file = requireString(raw.path, `${where}.path`, diag, { required: false });
    if (!name && !file) diag.error(where, 'needs a name or a path');
    if (name || file) return { name: name ?? path.basename(file.replace(/\/SKILL\.md$/, '')), path: file };
    return null;
  }
  diag.error(where, raw === undefined ? 'is required' : 'must be a skill name or `{ name?, path }`');
  return null;
}

/** `args` is a template, or a list of templates tried in order. */
function normalizeArgs(raw, where, diag) {
  if (raw === undefined || raw === null) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  if (list.length === 0 || !list.every((a) => typeof a === 'string' && a.trim() !== '')) {
    diag.error(where, 'must be a template, or a non-empty list of templates to try in order');
    return [];
  }
  return list;
}

/** `model` maps a CLI (claude, opencode) to the model its stage runs on. */
function normalizeModel(raw, where, diag) {
  if (raw === undefined || raw === null) return null;
  if (!isObject(raw) || Object.keys(raw).length === 0) {
    diag.error(where, `must be a mapping with at least one of: ${KEYS.model.join(', ')}`);
    return null;
  }
  checkKeys(raw, KEYS.model, where, diag);
  const model = {};
  for (const cli of KEYS.model) {
    const value = requireString(raw[cli], `${where}.${cli}`, diag, { required: false });
    if (value) model[cli] = value;
  }
  return Object.keys(model).length ? model : null;
}

function normalizeStage(name, raw, diag, outputOwners) {
  const where = `stages.${name}`;
  if (!isObject(raw)) {
    diag.error(where, 'must be a mapping');
    return null;
  }
  checkKeys(raw, KEYS.stage, where, diag);
  const stage = {
    name,
    skill: normalizeSkill(raw.skill, `${where}.skill`, diag),
    description: requireString(raw.description, `${where}.description`, diag, { required: false }),
    instructions: requireString(raw.instructions, `${where}.instructions`, diag, { required: false }),
    args: normalizeArgs(raw.args, `${where}.args`, diag),
    model: normalizeModel(raw.model, `${where}.model`, diag),
    outputs: [],
    done: [],
    gates: [],
    rework: [],
    to: null,
  };
  if (raw.outputs !== undefined) {
    if (!isObject(raw.outputs)) diag.error(`${where}.outputs`, 'must map output names to `{ path, issueArtifact? }`');
    else {
      for (const [outputName, spec] of Object.entries(raw.outputs)) {
        const at = `${where}.outputs.${outputName}`;
        if (!OUTPUT_NAME.test(outputName)) diag.error(at, 'output names use letters, digits, _ and -');
        if (BUILTIN_VARS.includes(outputName)) diag.error(at, `"${outputName}" is a built-in variable`);
        if (outputOwners.has(outputName)) diag.error(at, `output name already used by stage ${outputOwners.get(outputName)} (output names are unique across the factory)`);
        outputOwners.set(outputName, name);
        const body = typeof spec === 'string' ? { path: spec } : spec;
        if (!isObject(body)) {
          diag.error(at, 'must be a path or `{ path, issueArtifact? }`');
          continue;
        }
        checkKeys(body, KEYS.output, at, diag);
        const file = requireString(body.path, `${at}.path`, diag);
        const issueArtifact = requireString(body.issueArtifact, `${at}.issueArtifact`, diag, { required: false });
        if (file) stage.outputs.push({ name: outputName, path: file, issueArtifact, stage: name, where: at });
      }
    }
  }
  if (raw.done === undefined) diag.error(`${where}.done`, 'is required: the checks that say this stage\'s work is finished');
  else stage.done = normalizeChecks(raw.done, `${where}.done`, diag) ?? [];
  if (raw.gates !== undefined) {
    if (!isObject(raw.gates)) diag.error(`${where}.gates`, 'must map gate names to gates');
    else {
      for (const [gateName, spec] of Object.entries(raw.gates)) {
        const at = `${where}.gates.${gateName}`;
        if (!STAGE_NAME.test(gateName)) diag.error(at, 'gate names use lowercase letters, digits, and -');
        if (!isObject(spec)) {
          diag.error(at, 'must be a mapping with a prompt');
          continue;
        }
        checkKeys(spec, KEYS.gate, at, diag);
        const gate = {
          name: gateName,
          stage: name,
          prompt: requireString(spec.prompt, `${at}.prompt`, diag),
          at: spec.at ?? 'after',
          // A before-gate is a go/no-go question: there is nothing to revise yet.
          answers: spec.at === 'before' ? ['approve'] : DEFAULT_ANSWERS,
          approvedWhen: null,
          where: at,
        };
        if (!GATE_TIMES.includes(gate.at)) diag.error(`${at}.at`, `must be one of: ${GATE_TIMES.join(', ')}`);
        if (spec.answers !== undefined) {
          if (!Array.isArray(spec.answers) || !spec.answers.every((a) => typeof a === 'string' && STAGE_NAME.test(a))) {
            diag.error(`${at}.answers`, 'must be a list of lowercase answer names');
          } else if (spec.answers.length === 0) {
            gate.answers = [];
          } else if (!spec.answers.includes('approve')) {
            diag.error(`${at}.answers`, 'must include approve (or be empty for a gate only `approvedWhen` can answer)');
          } else if (new Set(spec.answers).size !== spec.answers.length) {
            diag.error(`${at}.answers`, 'has duplicates');
          } else {
            gate.answers = spec.answers;
          }
        }
        if (spec.approvedWhen !== undefined) gate.approvedWhen = normalizeChecks(spec.approvedWhen, `${at}.approvedWhen`, diag);
        if (gate.answers.length === 0 && !gate.approvedWhen) diag.error(`${at}.approvedWhen`, 'is required when answers is empty');
        stage.gates.push(gate);
      }
    }
  }
  if (raw.rework !== undefined) {
    const list = Array.isArray(raw.rework) ? raw.rework : [raw.rework];
    list.forEach((entry, index) => {
      const at = Array.isArray(raw.rework) ? `${where}.rework[${index}]` : `${where}.rework`;
      if (!isObject(entry)) {
        diag.error(at, 'must be `{ stage, when, feedback? }`');
        return;
      }
      checkKeys(entry, KEYS.rework, at, diag);
      const target = requireString(entry.stage, `${at}.stage`, diag);
      if (entry.when === undefined) diag.error(`${at}.when`, 'is required');
      const when = entry.when === undefined ? null : normalizeChecks(entry.when, `${at}.when`, diag);
      const feedback = requireString(entry.feedback, `${at}.feedback`, diag, { required: false });
      if (target && when) stage.rework.push({ stage: target, when, feedback, where: at });
    });
  }
  if (raw.to === undefined) diag.error(`${where}.to`, 'is required: a stage name, `end`, or a list of `{ stage, when }`');
  else stage.to = normalizeTransition(raw.to, `${where}.to`, diag, { gates: stage.gates });
  return stage;
}

function allChecks(factory) {
  const out = [];
  for (const stage of factory.stages.values()) {
    out.push(...stage.done);
    for (const gate of stage.gates) out.push(...(gate.approvedWhen ?? []));
    for (const rework of stage.rework) out.push(...rework.when);
    if (stage.to?.kind === 'conditional') {
      for (const entry of stage.to.entries) if (entry.when.kind === 'checks') out.push(...entry.when.checks);
    }
  }
  if (factory.start?.kind === 'conditional') {
    for (const entry of factory.start.entries) if (entry.when.kind === 'checks') out.push(...entry.when.checks);
  }
  return out;
}

/** Every `run` command in the factory, as written. */
export function runCommands(factory) {
  return [...new Set(allChecks(factory).filter((c) => c.kind === 'run').map((c) => c.run))].sort();
}

function validateTemplate(template, where, factory, diag) {
  if (!template) return;
  for (const token of templateTokens(template)) {
    if (token.startsWith('skill:')) continue;
    if (token === factory.workItem.idVar || BUILTIN_VARS.includes(token)) continue;
    const dot = token.indexOf('.');
    const head = dot === -1 ? token : token.slice(0, dot);
    if (dot !== -1 && factory.outputs.has(head)) continue;
    if (factory.outputs.has(head)) {
      diag.error(where, `{${token}} needs a field: {${head}.path}, {${head}.url}, or {${head}.<Field>}`);
      continue;
    }
    diag.error(where, `unknown template value {${token}} (use {{ and }} for literal braces)`);
  }
}

/** Stages reachable from `name` by following `to` transitions only. */
function forwardReach(factory, name) {
  const seen = new Set();
  const queue = [name];
  while (queue.length) {
    const next = factory.stages.get(queue.shift());
    for (const target of transitionTargets(next?.to)) {
      if (target !== 'end' && !seen.has(target)) {
        seen.add(target);
        queue.push(target);
      }
    }
  }
  return seen;
}

function reachable(factory) {
  const seen = new Set();
  const queue = transitionTargets(factory.start);
  let endReachable = false;
  while (queue.length) {
    const name = queue.shift();
    if (name === 'end') {
      endReachable = true;
      continue;
    }
    if (seen.has(name) || !factory.stages.has(name)) continue;
    seen.add(name);
    const stage = factory.stages.get(name);
    queue.push(...transitionTargets(stage.to), ...stage.rework.map((r) => r.stage));
  }
  return { seen, endReachable };
}

/** Validate a parsed factory document. Returns `{ factory, errors, warnings }`; `factory` is null when invalid. */
export function validateFactory(raw, { file = DEFAULT_FACTORY, repoRoot = process.cwd(), text = '' } = {}) {
  const diag = new Diagnostics();
  if (!isObject(raw)) {
    diag.error('(root)', 'factory.yaml must be a mapping');
    return { factory: null, ...diag };
  }
  checkKeys(raw, KEYS.factory, '(root)', diag);
  if (raw.schemaVersion !== SCHEMA_VERSION) diag.error('schemaVersion', `must be ${SCHEMA_VERSION}`);
  const factory = {
    file,
    dir: path.dirname(file),
    sha256: sha256(text),
    name: requireString(raw.name, 'name', diag),
    description: requireString(raw.description, 'description', diag, { required: false }),
    workItem: normalizeWorkItem(raw.workItem, diag),
    start: null,
    stages: new Map(),
    outputs: new Map(),
    gates: new Map(),
  };
  if (!isObject(raw.stages) || Object.keys(raw.stages).length === 0) {
    diag.error('stages', 'is required and must define at least one stage');
  } else {
    const owners = new Map();
    for (const [name, spec] of Object.entries(raw.stages)) {
      if (!STAGE_NAME.test(name)) diag.error(`stages.${name}`, 'stage names use lowercase letters, digits, and -');
      if (RESERVED_STAGES.includes(name)) diag.error(`stages.${name}`, `"${name}" is reserved`);
      const stage = normalizeStage(name, spec, diag, owners);
      if (!stage) continue;
      factory.stages.set(name, stage);
      for (const output of stage.outputs) factory.outputs.set(output.name, output);
      for (const gate of stage.gates) {
        if (factory.gates.has(gate.name)) diag.error(gate.where, `gate name already used by stage ${factory.gates.get(gate.name).stage} (gate names are unique across the factory)`);
        else factory.gates.set(gate.name, gate);
      }
    }
  }
  if (raw.start === undefined) diag.error('start', 'is required: the first stage, or a list of `{ stage, when }`');
  else factory.start = normalizeTransition(raw.start, 'start', diag);

  // Cross references.
  const known = (target) => target === 'end' || factory.stages.has(target);
  for (const target of transitionTargets(factory.start)) {
    if (target === 'end') diag.error('start', 'cannot go straight to end');
    else if (!known(target)) diag.error('start', `unknown stage "${target}"`);
  }
  for (const stage of factory.stages.values()) {
    for (const target of transitionTargets(stage.to)) {
      if (!known(target)) diag.error(`stages.${stage.name}.to`, `unknown stage "${target}"`);
    }
    if (stage.to?.kind === 'direct' && stage.to.stage === stage.name) diag.error(`stages.${stage.name}.to`, 'a stage cannot go unconditionally to itself');
    for (const rework of stage.rework) {
      if (!factory.stages.has(rework.stage)) diag.error(`${rework.where}.stage`, `unknown stage "${rework.stage}"`);
      else if (rework.stage === stage.name) diag.error(`${rework.where}.stage`, 'rework sends work to an earlier stage, not to the same one');
      else if (stage.to && !forwardReach(factory, rework.stage).has(stage.name)) {
        diag.error(`${rework.where}.stage`, `${rework.stage} does not come before ${stage.name}; rework can only send work back to an earlier stage`);
      }
      validateTemplate(rework.feedback, `${rework.where}.feedback`, factory, diag);
    }
    for (const gate of stage.gates) {
      const routed = new Set(gate.at === 'before' ? ['approve'] : ['approve', 'revise']);
      if (stage.to?.kind === 'conditional') {
        for (const entry of stage.to.entries) if (entry.when.kind === 'gate' && entry.when.gate === gate.name) routed.add(entry.when.answer);
      }
      for (const answer of gate.answers) {
        if (!routed.has(answer)) diag.error(`${gate.where}.answers`, `answer "${answer}" has no route: add \`{ stage: <target>, when: { gate: ${gate.name}, answer: ${answer} } }\` to stages.${stage.name}.to`);
      }
      if (gate.at === 'after' && gate.answers.includes('revise') && stage.outputs.length === 0) {
        diag.warn(`${gate.where}.answers`, 'revise reruns a stage with no outputs, so nothing shows the revision happened; the person answers the gate again after it');
      }
      if (gate.at === 'before' && gate.approvedWhen) diag.warn(`${gate.where}.approvedWhen`, 'is evaluated before the stage runs, so it cannot depend on this stage\'s outputs');
      validateTemplate(gate.prompt, `${gate.where}.prompt`, factory, diag);
    }
    if (stage.gates.length && stage.to?.kind === 'conditional') {
      const approve = stage.to.entries.some((e) => e.when.kind !== 'gate' || e.when.answer === 'approve');
      if (!approve) diag.error(`stages.${stage.name}.to`, 'needs a route for the approve answer');
    }
    for (const output of stage.outputs) {
      for (const token of templateTokens(output.path)) {
        if (![factory.workItem.idVar, 'id', 'dir'].includes(token)) {
          diag.error(`${output.where}.path`, `output paths can use only {${factory.workItem.idVar}} and {dir}, not {${token}}`);
        }
      }
    }
    stage.args.forEach((arg, index) => validateTemplate(arg, `stages.${stage.name}.args${stage.args.length > 1 ? `[${index}]` : ''}`, factory, diag));
    validateTemplate(stage.instructions, `stages.${stage.name}.instructions`, factory, diag);
    if (stage.skill) {
      const found = resolveSkillPath(stage.skill, { factoryDir: factory.dir, repoRoot });
      if (stage.skill.path && !found) diag.error(`stages.${stage.name}.skill.path`, `no SKILL.md at ${stage.skill.path}`);
      else if (!found) diag.warn(`stages.${stage.name}.skill`, `no SKILL.md found for "${stage.skill.name}"; the agent must find it by name`);
    }
  }
  for (const check of allChecks(factory)) {
    if ((check.kind === 'field' || check.kind === 'exists') && !factory.outputs.has(check.output)) {
      diag.error(`${check.where}.output`, `unknown output "${check.output}"`);
    }
    if (check.kind === 'field') for (const value of check.is) validateTemplate(value, `${check.where}.is`, factory, diag);
    if (check.kind === 'run') {
      validateTemplate(check.run, `${check.where}.run`, factory, diag);
      for (const token of singleQuotedTokens(check.run)) {
        diag.error(`${check.where}.run`, `{${token}} is inside single quotes, where its value cannot be passed safely; use double quotes or none`);
      }
      for (const value of check.is ?? []) validateTemplate(value, `${check.where}.is`, factory, diag);
    }
  }
  if (factory.start && factory.stages.size) {
    const { seen, endReachable } = reachable(factory);
    for (const name of factory.stages.keys()) if (!seen.has(name)) diag.error(`stages.${name}`, 'is not reachable from start');
    if (!endReachable) diag.error('stages', 'no stage leads to end');
  }
  return { factory: diag.errors.length ? null : factory, errors: diag.errors, warnings: diag.warnings };
}

/** Read, parse, and validate a factory file. */
export function loadFactory(file, { repoRoot = process.cwd() } = {}) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    return { factory: null, errors: [{ path: file, message: `cannot read: ${error.message}` }], warnings: [] };
  }
  let raw;
  try {
    raw = parseYaml(text);
  } catch (error) {
    if (error instanceof YamlError) return { factory: null, errors: [{ path: file, message: error.message }], warnings: [] };
    throw error;
  }
  return validateFactory(raw, { file, repoRoot, text });
}

// ---------------------------------------------------------------------------
// Mermaid graph
// ---------------------------------------------------------------------------

function nodeId(name) {
  return `s_${name.replace(/[^A-Za-z0-9]/g, '_')}`;
}

function label(text, max = 48) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  const short = flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
  return short.replace(/"/g, "'");
}

function describeChecks(checks) {
  return checks.map((check) => {
    if (check.kind === 'field') return `${check.output}.${check.field} is ${check.is.join(' or ')}`;
    if (check.kind === 'exists') return `${check.output} ${check.exists ? 'exists' : 'is missing'}`;
    return `run ${check.run}`;
  }).join(' and ');
}

export function describeCondition(when) {
  if (when.kind === 'prose') return when.text;
  if (when.kind === 'gate') return `${when.gate}: ${when.answer}`;
  return describeChecks(when.checks);
}

/** A Mermaid flowchart of the factory. */
export function factoryGraph(factory) {
  const lines = ['flowchart TD', '  fab_start((start))', '  fab_end((end))'];
  // An edge into a stage lands on its first before-gate, if it has one.
  const entry = (name) => {
    if (name === 'end') return 'fab_end';
    const before = factory.stages.get(name)?.gates.find((g) => g.at === 'before');
    return before ? nodeId(`gate_${before.name}`) : nodeId(name);
  };
  const conditionalEdges = (from, transition) => {
    for (const item of transition.entries) {
      if (item.when.kind === 'gate') continue;
      lines.push(`  ${from} -->|"${label(describeCondition(item.when))}"| ${entry(item.stage)}`);
    }
  };
  for (const stage of factory.stages.values()) {
    lines.push(`  ${nodeId(stage.name)}["${stage.name}<br/><small>${label(stage.skill?.name ?? '?')}</small>"]`);
  }
  if (factory.start.kind === 'direct') lines.push(`  fab_start --> ${entry(factory.start.stage)}`);
  else conditionalEdges('fab_start', factory.start);
  for (const stage of factory.stages.values()) {
    const id = nodeId(stage.name);
    const before = stage.gates.filter((g) => g.at === 'before');
    before.forEach((gate, index) => {
      const next = before[index + 1] ? nodeId(`gate_${before[index + 1].name}`) : id;
      lines.push(`  ${nodeId(`gate_${gate.name}`)}{{"${gate.name}"}} -->|approve| ${next}`);
    });
    const gateRoute = (gate, answer) => (stage.to.kind === 'conditional'
      ? stage.to.entries.find((e) => e.when.kind === 'gate' && e.when.gate === gate.name && e.when.answer === answer)
      : null);
    let exit = id;
    for (const gate of stage.gates.filter((g) => g.at === 'after')) {
      const gateId = nodeId(`gate_${gate.name}`);
      lines.push(`  ${gateId}{{"${gate.name}"}}`, `  ${exit} --> ${gateId}`);
      for (const answer of gate.answers.filter((a) => a !== 'approve')) {
        const route = gateRoute(gate, answer);
        lines.push(`  ${gateId} -->|${answer}| ${route ? entry(route.stage) : id}`);
      }
      exit = gateId;
    }
    const gated = exit !== id;
    if (stage.to.kind === 'direct') {
      lines.push(`  ${exit} -->${gated ? '|approve|' : ''} ${entry(stage.to.stage)}`);
    } else {
      for (const item of stage.to.entries) {
        if (item.when.kind === 'gate') {
          if (item.when.answer === 'approve') lines.push(`  ${exit} -->|approve| ${entry(item.stage)}`);
          continue;
        }
        lines.push(`  ${exit} -->|"${label(describeCondition(item.when))}"| ${entry(item.stage)}`);
      }
    }
    for (const rework of stage.rework) {
      lines.push(`  ${id} -.->|"rework: ${label(describeChecks(rework.when))}"| ${entry(rework.stage)}`);
    }
  }
  return `${lines.join('\n')}\n`;
}
