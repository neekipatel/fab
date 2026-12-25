/**
 * Work-item state for fab: read fields from artifacts, keep the gate ledger,
 * and walk the factory to find where a work item is. Everything here is pure;
 * fab.mjs supplies the file, GitHub, and command I/O.
 */
import { describeCondition, renderShellCommand, renderTemplate, sha256 } from './factory.mjs';
import { parseYaml } from './yaml.mjs';

export const LEDGER_NAME = 'factory-run.md';
export const LEDGER_SCHEMA = 'fab/run/v1';

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

/** Compare bodies ignoring line-ending style and trailing whitespace. */
export function normalizeBody(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').trimEnd();
}

export function fingerprint(body) {
  return body === null || body === undefined ? null : sha256(normalizeBody(body));
}

/** `Workspace Invites` → `workspace-invites`. */
export function kebab(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function parseIssueRef(ref) {
  const value = String(ref ?? '').trim();
  const shorthand = value.match(/^([\w.-]+)\/([\w.-]+)#(\d+)$/);
  if (shorthand) return { host: 'github.com', owner: shorthand[1], repo: shorthand[2], number: Number(shorthand[3]) };
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const parts = url.pathname.split('/').filter(Boolean);
  if (!/^https?:$/.test(url.protocol) || parts.length < 4 || parts[2] !== 'issues' || !/^\d+$/.test(parts[3])) return null;
  return { host: url.hostname, owner: parts[0], repo: parts[1], number: Number(parts[3]) };
}

export function issueUrl(issue) {
  return `https://${issue.host}/${issue.owner}/${issue.repo}/issues/${issue.number}`;
}

export function issueLabel(issue) {
  return `${issue.owner}/${issue.repo}#${issue.number}`;
}

export function extractUrl(cell) {
  if (!cell) return null;
  const link = cell.match(/\]\((https?:\/\/[^\s)]+)\)/);
  if (link) return link[1];
  const bare = cell.match(/https?:\/\/\S+/);
  return bare ? bare[0].replace(/[>)]+$/, '') : null;
}

function scalarString(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** Look up `a.b.0.c` in parsed JSON or YAML. */
export function lookupPath(data, dotted) {
  let value = data;
  for (const part of String(dotted).split('.')) {
    if (value === null || typeof value !== 'object') return null;
    value = Array.isArray(value) ? value[Number(part)] : value[part];
    if (value === undefined) return null;
  }
  return value;
}

function cleanCell(cell) {
  let value = cell.trim();
  const bold = value.match(/^\*\*(.*)\*\*$/);
  if (bold) value = bold[1].trim();
  const code = value.match(/^`(.*)`$/);
  if (code) value = code[1].trim();
  return value;
}

/**
 * Read a named field from an artifact body:
 * - a JSON document: a dot path (`repository.branch`)
 * - YAML front matter: a key or dot path
 * - Markdown: a two-column table row. Rows in the header table (before the
 *   first `## ` heading) match `| Name | value |` or `| **Name** | value |`;
 *   later rows match only the bold form.
 * Returns the value as a string, or null.
 */
export function readField(body, name) {
  if (body === null || body === undefined) return null;
  const text = normalizeBody(body);
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return scalarString(lookupPath(JSON.parse(trimmed), name));
    } catch {
      // Not JSON; read it as Markdown.
    }
  }
  if (text.startsWith('---\n')) {
    const end = text.indexOf('\n---', 4);
    if (end !== -1) {
      try {
        const value = scalarString(lookupPath(parseYaml(text.slice(4, end)), name));
        if (value !== null) return value;
      } catch {
        // Not YAML front matter.
      }
    }
  }
  const wanted = name.trim().toLowerCase();
  let inHeader = true;
  for (const line of text.split('\n')) {
    if (/^##\s/.test(line)) inHeader = false;
    const row = line.match(/^\|([^|]*)\|([^|]*)\|\s*$/);
    if (!row) continue;
    const rawName = row[1].trim();
    const isBold = /^\*\*.*\*\*$/.test(rawName);
    if (!inHeader && !isBold) continue;
    if (cleanCell(rawName).toLowerCase() === wanted) return cleanCell(row[2]);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Ledger: thoughts/{id}/factory-run.md
// ---------------------------------------------------------------------------

export function emptyLedger({ factory, id, issue }) {
  return { schema: LEDGER_SCHEMA, factory, id, issue: issue ?? null, factory_sha256: null, events: [] };
}

/** Parse a ledger document. Returns null when absent; throws when malformed. */
export function parseLedger(text) {
  if (text === null || text === undefined) return null;
  const match = normalizeBody(text).match(/^## Data\n+```json\n([\s\S]*?)\n```/m);
  if (!match) throw new Error(`${LEDGER_NAME} has no "## Data" JSON block`);
  const data = JSON.parse(match[1]);
  if (data.schema !== LEDGER_SCHEMA || !Array.isArray(data.events)) throw new Error(`${LEDGER_NAME} is not a ${LEDGER_SCHEMA} ledger`);
  return data;
}

function tableCell(text) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();
  return flat.length > 160 ? `${flat.slice(0, 159)}…` : flat || '—';
}

function reviewed(event) {
  const parts = Object.entries(event.versions ?? {})
    .filter(([name]) => event.fingerprints?.[name] !== undefined)
    .map(([name, version]) => (event.fingerprints[name] === null ? `${name} (none)` : `${name}${version ? ` v${version}` : ''}`));
  return parts.join(', ') || '—';
}

export function renderLedger(data) {
  const issue = data.issue ? parseIssueRef(data.issue) : null;
  const header = [
    `# Factory run: ${data.id}`,
    '',
    '| Field | Value |',
    '|---|---|',
    `| **Factory** | ${data.factory} |`,
    `| **Work Item** | ${data.id} |`,
  ];
  if (issue) header.push(`| **GitHub Issue** | [${issueLabel(issue)}](${data.issue}) |`);
  const rows = data.events.map((event) => {
    const when = String(event.at).replace('T', ' ').replace(/:\d\d(\.\d+)?Z$/, 'Z');
    if (event.type === 'gate') {
      const answer = event.feedback ? `${event.answer}: ${event.feedback}` : event.answer;
      return `| ${when} | ${event.stage} | gate ${event.gate} | ${tableCell(answer)} | ${tableCell(event.by)} | ${tableCell(reviewed(event))} |`;
    }
    const decision = event.reason ? `${event.to}: ${event.reason}` : event.to;
    return `| ${when} | ${event.stage} | route | ${tableCell(decision)} | ${tableCell(event.by)} | ${tableCell(reviewed(event))} |`;
  });
  return [
    ...header,
    '',
    'Written by fab. It holds the human gate answers and routing decisions for this work item; fab reads everything else from the work item\'s artifacts. Change it with `fab.mjs record`, never by hand.',
    '',
    '## Decisions',
    '',
    '| When | Stage | Decision | Answer | By | Reviewed |',
    '|---|---|---|---|---|---|',
    ...(rows.length ? rows : ['| — | — | — | — | — | — |']),
    '',
    '## Data',
    '',
    '```json',
    JSON.stringify(data, null, 2),
    '```',
    '',
  ].join('\n');
}

/** Union of two ledgers' events (by id), oldest first. `primary` wins on header fields. */
export function mergeLedgers(primary, secondary) {
  if (!primary) return secondary;
  if (!secondary) return primary;
  const byId = new Map();
  for (const event of [...secondary.events, ...primary.events]) byId.set(event.id, event);
  const events = [...byId.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1));
  return { ...secondary, ...primary, issue: primary.issue ?? secondary.issue, events };
}

// ---------------------------------------------------------------------------
// Walking the factory
// ---------------------------------------------------------------------------

/**
 * Work out where a work item is.
 *
 * ctx = {
 *   factory,                        // normalized factory
 *   item: { id, dir, issue },       // id and dir are null before the work item exists
 *   description,                    // for a new work item started from a description
 *   outputs: Map<name, Output>,     // see fab.mjs loadOutputs
 *   events: [],                     // ledger events
 *   startChoice,                    // optional: the start stage chosen before the work item has an id
 *   runCommand(text, env) → { status, stdout, stderr },
 *   allowRun: boolean,              // false: run checks are reported as not run
 *   skillPath(stageName) → path | null,
 * }
 */
export function computeStatus(ctx) {
  const { factory } = ctx;
  const runCache = new Map();
  const outputOf = (name) => ctx.outputs.get(name);

  const value = (token) => {
    if (token.startsWith('skill:')) return ctx.skillDir?.(token.slice(6)) ?? null;
    if (token === factory.workItem.idVar || token === 'id') return ctx.item.id;
    if (token === 'dir') return ctx.item.dir;
    if (token === 'issue') return ctx.item.issue;
    const dot = token.indexOf('.');
    const out = outputOf(token.slice(0, dot));
    if (!out) return null;
    const rest = token.slice(dot + 1);
    if (rest === 'path') return out.path;
    if (rest === 'url') return out.url;
    return out.exists ? readField(out.body, rest) : null;
  };
  const render = (template) => (template ? renderTemplate(template, value, { missingText: '(unknown)' }).text : null);

  const evalCheck = (check) => {
    if (check.kind === 'exists') {
      const out = outputOf(check.output);
      const ok = out.exists === check.exists;
      return { ok, detail: `${out.label} ${out.exists ? 'exists' : 'is missing'}` };
    }
    if (check.kind === 'field') {
      const out = outputOf(check.output);
      if (!out.exists) return { ok: false, detail: `${out.label} is missing` };
      const actual = readField(out.body, check.field);
      const expected = check.is.map((v) => renderTemplate(v, value));
      const missing = expected.flatMap((e) => e.missing);
      if (missing.length && expected.every((e) => e.missing.length)) {
        return { ok: false, detail: `cannot check ${out.label} ${check.field}: {${missing[0]}} is unknown` };
      }
      const wanted = expected.filter((e) => !e.missing.length).map((e) => e.text);
      const ok = actual !== null && wanted.includes(actual);
      const shown = actual === null ? 'has no value' : `is ${actual}`;
      return { ok, detail: `${out.label} ${check.field} ${shown}${ok ? '' : `, needs ${wanted.join(' or ')}`}` };
    }
    // run: values travel in environment variables; `shown` is for people.
    if (!ctx.allowRun) return { ok: false, detail: `not run: ${check.run}`, notRun: true };
    const rendered = renderShellCommand(check.run, value);
    const shown = renderTemplate(check.run, value).text;
    if (rendered.missing.length) return { ok: false, detail: `cannot run \`${check.run}\`: {${rendered.missing[0]}} is unknown` };
    const key = JSON.stringify([rendered.text, rendered.env]);
    if (!runCache.has(key)) runCache.set(key, ctx.runCommand(rendered.text, rendered.env));
    const result = runCache.get(key);
    if (result.status !== 0) {
      const reason = (result.stderr || result.stdout || '').trim().split('\n')[0];
      return { ok: false, detail: `\`${shown}\` exited ${result.status}${reason ? `: ${reason}` : ''}` };
    }
    let actual = result.stdout.trim();
    if (check.json) {
      try {
        actual = scalarString(lookupPath(JSON.parse(actual), check.json));
      } catch {
        return { ok: false, detail: `\`${shown}\` did not print JSON` };
      }
    }
    if (!check.is) return { ok: true, detail: `\`${shown}\` succeeded` };
    const wanted = check.is.map((v) => render(v));
    const ok = wanted.includes(actual);
    return { ok, detail: `\`${shown}\` printed ${JSON.stringify(actual)}${ok ? '' : `, needs ${wanted.map((w) => JSON.stringify(w)).join(' or ')}`}` };
  };
  const evalChecks = (checks) => {
    const results = checks.map(evalCheck);
    return { ok: results.every((r) => r.ok), results };
  };

  const scopeOf = (stageNames) => {
    const fingerprints = {};
    const versions = {};
    for (const name of stageNames) {
      for (const output of factory.stages.get(name).outputs) {
        const out = outputOf(output.name);
        fingerprints[output.name] = out.fingerprint;
        versions[output.name] = out.version;
      }
    }
    return { fingerprints, versions };
  };
  const changesSince = (event, scope) => {
    const changed = [];
    for (const [name, now] of Object.entries(scope.fingerprints)) {
      if (!(name in (event.fingerprints ?? {}))) continue;
      if (event.fingerprints[name] !== now) {
        changed.push({ output: name, from: event.versions?.[name] ?? null, to: scope.versions[name] ?? null });
      }
    }
    return changed;
  };
  const latest = (predicate) => {
    for (let i = ctx.events.length - 1; i >= 0; i -= 1) if (predicate(ctx.events[i])) return ctx.events[i];
    return null;
  };

  // A person's answer for the current files wins; otherwise approvedWhen may answer.
  const gateAnswer = (gate, scopeNames) => {
    const event = latest((e) => e.type === 'gate' && e.gate === gate.name);
    const changed = event ? changesSince(event, scopeOf(scopeNames)) : [];
    if (event && !changed.length) return { answer: event.answer, event };
    const stale = event ? { answer: event.answer, by: event.by, at: event.at, changed } : null;
    if (gate.approvedWhen) {
      const checks = evalChecks(gate.approvedWhen);
      if (checks.ok) return { answer: 'approve', auto: true, checks: checks.results };
      return { answer: null, stale, checks: checks.results };
    }
    return { answer: null, stale };
  };

  const resolveTransition = (transition, from, scopeNames, answers) => {
    if (transition.kind === 'direct') return { stage: transition.stage };
    if (from === 'start' && ctx.startChoice && transition.entries.some((e) => e.stage === ctx.startChoice)) {
      return { stage: ctx.startChoice };
    }
    const decision = latest((e) => e.type === 'route' && e.stage === from);
    if (decision && !changesSince(decision, scopeOf(scopeNames)).length && transition.entries.some((e) => e.stage === decision.to)) {
      return { stage: decision.to, decision };
    }
    const evaluated = [];
    for (let index = 0; index < transition.entries.length; index += 1) {
      const entry = transition.entries[index];
      const { when } = entry;
      if (when.kind === 'gate') {
        if (answers.get(when.gate) === when.answer) return { stage: entry.stage };
        evaluated.push({ stage: entry.stage, when: describeCondition(when), ok: false });
        continue;
      }
      if (when.kind === 'checks') {
        const checks = evalChecks(when.checks);
        if (checks.ok) return { stage: entry.stage };
        evaluated.push({ stage: entry.stage, when: describeCondition(when), ok: false, details: checks.results.map((r) => r.detail) });
        continue;
      }
      // A plain-English condition: the agent decides from here on, and records it.
      const candidates = transition.entries.slice(index).map((e) => ({
        stage: e.stage,
        when: describeCondition(e.when),
        kind: e.when.kind,
      }));
      return { decide: { from, candidates, evaluated } };
    }
    return { blocked: { from, evaluated } };
  };

  // Per-stage display rows, in walk order then declaration order.
  const rows = new Map();
  const outputSummary = (stage) => stage.outputs.map((o) => {
    const out = outputOf(o.name);
    return {
      name: o.name,
      path: out.path,
      url: out.url,
      exists: out.exists,
      source: out.source,
      version: out.version,
      status: out.status,
      drift: out.drift,
    };
  });
  const row = (name) => {
    if (!rows.has(name)) {
      const stage = factory.stages.get(name);
      rows.set(name, {
        name,
        description: stage.description,
        skill: stage.skill.name,
        skill_path: ctx.skillPath(name),
        reached: false,
        state: 'not_reached',
        outputs: outputSummary(stage),
        checks: [],
        gates: [],
      });
    }
    return rows.get(name);
  };

  // The first `args` alternative whose values are all known; else the issue, the id, or the description.
  const argsFor = (stage) => {
    for (const template of stage.args) {
      const rendered = renderTemplate(template, value);
      if (!rendered.missing.length) return rendered.text;
    }
    return ctx.item.issue ?? ctx.item.id ?? ctx.description ?? null;
  };
  const stageCurrent = (stage, extra) => ({
    stage: stage.name,
    skill: stage.skill.name,
    skill_path: ctx.skillPath(stage.name),
    args: argsFor(stage),
    instructions: render(stage.instructions),
    model: stage.model,
    // The person's gate asked after this stage's work: it is the stage's one sign-off question.
    review_gate: stage.gates.find((g) => g.at === 'after' && g.answers.length)?.name ?? null,
    ...extra,
  });
  const gateCurrent = (stage, gate, answer) => ({
    stage: stage.name,
    action: gate.answers.length ? 'gate' : 'wait',
    gate: gate.name,
    at: gate.at,
    prompt: render(gate.prompt),
    answers: gate.answers,
    review: stage.outputs.map((o) => ({ name: o.name, path: outputOf(o.name).path, url: outputOf(o.name).url, version: outputOf(o.name).version })),
    stale: answer.stale ?? null,
    checks: answer.checks?.map((r) => r.detail) ?? null,
  });

  const visited = [];
  const answers = new Map();
  let current = null;
  let step = resolveTransition(factory.start, 'start', [], answers);
  const limit = factory.stages.size * 4 + 4;

  walk: for (let guard = 0; !current; guard += 1) {
    if (guard > limit) {
      current = { action: 'blocked', stage: visited.at(-1) ?? null, reason: 'the transitions loop without making progress' };
      break;
    }
    if (step.decide) {
      current = { action: 'route', stage: step.decide.from, candidates: step.decide.candidates, evaluated: step.decide.evaluated };
      break;
    }
    if (step.blocked) {
      current = { action: 'blocked', stage: step.blocked.from, reason: 'no transition condition matched', evaluated: step.blocked.evaluated };
      break;
    }
    if (step.stage === 'end') {
      current = { action: 'end', stage: null };
      break;
    }
    const stage = factory.stages.get(step.stage);
    if (visited.includes(stage.name)) {
      current = {
        action: 'blocked',
        stage: visited.at(-1),
        reason: `${visited.at(-1)} routes back to ${stage.name}, which already passed; send work back with \`rework\` or a gate answer instead`,
      };
      break;
    }
    const upstream = [...visited];
    visited.push(stage.name);
    const info = row(stage.name);
    info.reached = true;

    // 1. A local copy that disagrees with the issue must be reconciled first.
    const drifted = info.outputs.filter((o) => o.drift === 'differs' || o.drift === 'local-only');
    if (drifted.length) {
      info.state = 'drift';
      current = stageCurrent(stage, { action: 'reconcile', drift: drifted.map((o) => ({ output: o.name, path: o.path, drift: o.drift })) });
      break;
    }

    // 2. Gates asked before the stage runs.
    for (const gate of stage.gates.filter((g) => g.at === 'before')) {
      const answer = gateAnswer(gate, upstream);
      info.gates.push({ name: gate.name, at: gate.at, answer: answer.answer, auto: Boolean(answer.auto), by: answer.event?.by ?? null, when: answer.event?.at ?? null, stale: Boolean(answer.stale) });
      if (answer.answer === null) {
        info.state = 'gate';
        current = { ...stageCurrent(stage, {}), ...gateCurrent(stage, gate, answer) };
        break walk;
      }
      answers.set(gate.name, answer.answer);
      if (answer.answer !== 'approve') {
        const route = stage.to.kind === 'conditional'
          ? stage.to.entries.find((e) => e.when.kind === 'gate' && e.when.gate === gate.name && e.when.answer === answer.answer)
          : null;
        if (!route) {
          current = { action: 'blocked', stage: stage.name, reason: `${gate.name} answered ${answer.answer}, which has no route` };
          break walk;
        }
        info.state = 'routed';
        step = { stage: route.stage };
        continue walk;
      }
    }

    // 3. Is the stage's own work finished?
    const done = evalChecks(stage.done);
    info.checks = done.results;
    if (!done.ok) {
      for (const rework of stage.rework) {
        const checks = evalChecks(rework.when);
        if (!checks.ok) continue;
        if (!visited.includes(rework.stage)) {
          current = { action: 'blocked', stage: stage.name, reason: `rework sends work to ${rework.stage}, which has not run yet` };
          break walk;
        }
        info.state = 'rework';
        current = stageCurrent(factory.stages.get(rework.stage), {
          action: 'revise',
          from: stage.name,
          reason: `rework from ${stage.name}`,
          feedback: render(rework.feedback) ?? `Rework requested by ${stage.name}: ${checks.results.map((r) => r.detail).join('; ')}`,
        });
        break walk;
      }
      const started = info.outputs.some((o) => o.exists);
      info.state = started ? 'in_progress' : 'pending';
      current = stageCurrent(stage, {
        action: started ? 'continue' : 'start',
        failing: done.results.filter((r) => !r.ok).map((r) => r.detail),
      });
      break;
    }

    // 4. Gates asked after the stage's work is done.
    const scope = [...upstream, stage.name];
    for (const gate of stage.gates.filter((g) => g.at === 'after')) {
      const answer = gateAnswer(gate, scope);
      info.gates.push({ name: gate.name, at: gate.at, answer: answer.answer, auto: Boolean(answer.auto), by: answer.event?.by ?? null, when: answer.event?.at ?? null, stale: Boolean(answer.stale) });
      if (answer.answer === null) {
        info.state = 'gate';
        current = { ...stageCurrent(stage, {}), ...gateCurrent(stage, gate, answer) };
        break walk;
      }
      answers.set(gate.name, answer.answer);
      if (answer.answer === 'approve') continue;
      const route = stage.to.kind === 'conditional'
        ? stage.to.entries.find((e) => e.when.kind === 'gate' && e.when.gate === gate.name && e.when.answer === answer.answer)
        : null;
      const target = route ? route.stage : stage.name;
      if (target === 'end') {
        info.state = 'passed';
        current = { action: 'end', stage: null, reason: `${gate.name} answered ${answer.answer}` };
        break walk;
      }
      if (visited.includes(target)) {
        info.state = 'revise';
        current = stageCurrent(factory.stages.get(target), {
          action: 'revise',
          from: stage.name,
          gate: gate.name,
          answer: answer.answer,
          reason: `${gate.name} answered ${answer.answer}`,
          feedback: answer.event?.feedback ?? null,
        });
        break walk;
      }
      info.state = 'routed';
      step = { stage: target };
      continue walk;
    }
    info.state = 'passed';
    step = resolveTransition(stage.to, stage.name, scope, answers);
  }

  for (const name of factory.stages.keys()) row(name);
  const order = [...visited, ...[...factory.stages.keys()].filter((n) => !visited.includes(n))];
  if (current && current.stage === undefined) current.stage = null;
  return {
    factory: { name: factory.name, file: factory.file, sha256: factory.sha256 },
    work_item: { id: ctx.item.id, dir: ctx.item.dir, issue: ctx.item.issue },
    stages: order.map((name) => rows.get(name)),
    current,
    done: current?.action === 'end',
  };
}

/** Fingerprints and versions of every output up to and including `stageName` in walk order, for a ledger event. */
export function eventScope(status, factory, outputs, stageName, { includeStage = true } = {}) {
  const names = status.stages.filter((s) => s.reached).map((s) => s.name);
  const index = names.indexOf(stageName);
  const scope = index === -1 ? names : names.slice(0, includeStage ? index + 1 : index);
  const fingerprints = {};
  const versions = {};
  for (const name of scope) {
    for (const output of factory.stages.get(name).outputs) {
      const out = outputs.get(output.name);
      fingerprints[output.name] = out.fingerprint;
      versions[output.name] = out.version;
    }
  }
  return { fingerprints, versions };
}

// ---------------------------------------------------------------------------
// Text rendering
// ---------------------------------------------------------------------------

const MARKS = {
  passed: '✓',
  in_progress: '●',
  pending: '○',
  not_reached: '○',
  gate: '◆',
  drift: '⚠',
  rework: '↺',
  revise: '↺',
  routed: '→',
};

function outputText(o) {
  if (!o.exists) return null;
  const name = o.path ? o.path.split('/').at(-1) : o.name;
  const parts = [name];
  if (o.version) parts.push(`v${o.version}`);
  if (o.status) parts.push(o.status);
  if (o.drift === 'differs') parts.push('(local copy differs from the issue)');
  if (o.drift === 'local-only') parts.push('(not on the issue)');
  return parts.join(' ');
}

function gateText(g) {
  if (g.answer === null) return g.stale ? `${g.name}: changed since the last answer` : `${g.name}: waiting for an answer`;
  if (g.auto) return `${g.name}: ${g.answer} (condition met)`;
  return `${g.name}: ${g.answer}${g.by ? ` by ${g.by}` : ''}${g.when ? ` ${String(g.when).slice(0, 10)}` : ''}`;
}

/** Human-readable status, as shown to the user. */
export function renderStatus(status, { source = null } = {}) {
  const item = status.work_item;
  const title = item.id
    ? `${item.id}${item.issue ? ` (${issueLabel(parseIssueRef(item.issue))})` : ''}`
    : (item.issue ? issueLabel(parseIssueRef(item.issue)) : 'new work item');
  const lines = [`fab · ${status.factory.name} · ${title}`];
  if (source) lines.push(`factory: ${source}`);
  lines.push('');
  const width = Math.max(...status.stages.map((s) => s.name.length));
  for (const stage of status.stages) {
    const mark = MARKS[stage.state] ?? '○';
    const notes = [...stage.outputs.map(outputText).filter(Boolean), ...stage.gates.map(gateText)];
    const here = status.current && status.current.stage === stage.name && !status.done ? '   ← here' : '';
    lines.push(`  ${mark} ${stage.name.padEnd(width)}  ${notes.join(' · ')}${here}`.trimEnd());
  }
  lines.push('', `Next: ${nextText(status.current)}`);
  for (const warning of status.warnings ?? []) lines.push(`Warning: ${warning}`);
  return `${lines.join('\n')}\n`;
}

export function nextText(current) {
  if (!current) return 'nothing';
  const run = `${current.skill} ${current.args ?? ''}`.trim();
  switch (current.action) {
    case 'end':
      return `done${current.reason ? ` (${current.reason})` : ''}.`;
    case 'start':
      return `run ${run}.`;
    case 'continue':
      return `continue ${run}: ${current.failing.join('; ')}.`;
    case 'reconcile':
      return `reconcile ${current.drift.map((d) => d.path).join(', ')} with the issue by running ${run}.`;
    case 'revise':
      return `revise with ${run} (${current.reason})${current.feedback ? `: ${current.feedback}` : ''}`;
    case 'gate':
      return `answer ${current.gate} (${current.answers.join(' / ')}): ${current.prompt.trim()}`;
    case 'wait':
      return `waiting for ${current.gate}: ${current.prompt.trim()}`;
    case 'route':
      return `decide where ${current.stage} goes next: ${current.candidates.map((c) => `${c.stage} when "${c.when}"`).join(', or ')}.`;
    case 'trust':
      return `trust the commands this factory runs: ${current.commands.join('; ')}`;
    case 'blocked':
      return `blocked at ${current.stage}: ${current.reason}.`;
    default:
      return current.action;
  }
}
