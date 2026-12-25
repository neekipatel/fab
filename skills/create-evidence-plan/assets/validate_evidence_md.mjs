#!/usr/bin/env node
/**
 * Validate an evidence.md against the fixed template in ../references/template.md,
 * and cross-check it against its source plan.md (and prd.md when present).
 *
 *   node validate_evidence_md.mjs <evidence.md> [--plan <plan.md> | --no-plan] [--prd <prd.md> | --no-prd] [--json]
 *
 * Without --plan or --prd, the sibling plan.md and prd.md are used. A missing
 * plan is an error unless --no-plan is passed; a missing PRD is not.
 *
 * Exit codes: 0 valid (warnings allowed), 1 invalid, 2 usage or read error.
 * With --json, prints { file, valid, errors, warnings, meta } on stdout.
 * Zero dependencies; Node.js 18+.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  NONE,
  Report,
  checkPlaceholders,
  children,
  codeItems,
  indexPlanMd,
  leaf,
  noBody,
  oneOf,
  parseDocument,
  reader,
  splitBlocks,
} from '../../create-tech-plan/assets/validate_plan_md.mjs';

export const PRIMARY_TYPES = ['ui', 'api', 'service', 'database', 'config', 'infrastructure', 'documentation'];
export const CHANGE_TYPES = [...PRIMARY_TYPES, 'security'];
export const STATUSES = ['Ready', 'Blocked'];

const HEADER_FIELDS = ['Plan ID', 'Feature', 'Plan Version', 'Version', 'Status', 'Created', 'Source Artifacts'];
const SECTIONS = ['1. Review Overview', '2. Evidence Items', '3. Summary'];
const OVERVIEW = ['1.1 Summary', '1.2 Change Types', '1.3 Evidence Capabilities', '1.4 Classification Notes'];
const ITEM_PARTS = ['Instructions', 'Artifacts', 'Acceptance'];
const SUMMARY_FIELDS = ['Total Evidence Items', 'Primary Change Types', 'Security Overlay', 'Evidence Complete'];

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
const ISSUE_CELL = /^\[([\w.-]+\/[\w.-]+)#(\d+)\]\((https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+))\)$/;

const PLAN_REF = /^(DEV-\d{3}|QA-\d{3}(?:-S\d{2})?)$/;
const PRD_REF = /^(US|FR)-\d+$/;
const GENERIC_INSTRUCTIONS = /^(attach (the )?screenshots?|tests? pass(es)?|run (the )?tests?|see (the )?pr|n\/?a)\.?$/i;
const MANIFEST = 'evidence-manifest.json';

/** Why an artifact path is not a concrete bundle-relative file, or null when it is. */
export function artifactPathProblem(p) {
  if (/\s/.test(p)) return 'contains whitespace';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p)) return 'is a URL';
  if (p.startsWith('/') || p.startsWith('~') || /^[A-Za-z]:/.test(p)) return 'is absolute';
  if (p.includes('\\')) return 'uses backslashes';
  if (p.endsWith('/')) return 'is a directory';
  if (p.split('/').some((seg) => seg === '.' || seg === '..' || seg === '')) return 'contains ".", "..", or an empty segment';
  if (/[{}<>*?[\]]/.test(p)) return 'contains a placeholder or pattern';
  if (!/\.[A-Za-z0-9]+$/.test(path.posix.basename(p))) return 'has no file extension';
  return null;
}

/** US-X and FR-X identifiers defined in a create-feature PRD. */
export function prdIds(markdown) {
  const text = String(markdown).replace(/\r\n?/g, '\n');
  const ids = new Set();
  for (const m of text.matchAll(/^#{2,4}\s+(US-\d+)\s*:/gm)) ids.add(m[1]);
  for (const m of text.matchAll(/^\|\s*(FR-\d+)\s*\|/gm)) ids.add(m[1]);
  return ids;
}

function validateHeader(report, h1, meta) {
  const r = reader(h1, report, 'Header');
  const f = r.fields(HEADER_FIELDS, { optional: ['GitHub Issue'] });
  r.end();
  if (!f) return;
  const v = (n) => f[n]?.value;
  const at = (n) => f[n]?.no ?? h1.no;

  if (f['Plan ID'] && !/^PLAN-\d{8}-\d{3}$/.test(v('Plan ID'))) report.error(at('Plan ID'), 'Plan ID must look like PLAN-YYYYMMDD-XXX');
  if (f.Feature && !KEBAB.test(v('Feature'))) report.error(at('Feature'), 'Feature must be the kebab-case feature_id');
  if (f['Plan Version'] && !/^\d+\.\d+$/.test(v('Plan Version'))) report.error(at('Plan Version'), 'Plan Version must look like 0.1');
  if (f.Version && !/^\d+\.\d+$/.test(v('Version'))) report.error(at('Version'), 'Version must look like 0.1');
  if (f.Status) oneOf(report, v('Status'), STATUSES, at('Status'), 'Status');
  if (f.Created && !ISO_8601.test(v('Created'))) report.error(at('Created'), 'Created must be an ISO 8601 timestamp, e.g. 2026-11-13T15:04:00Z');
  if (f['Source Artifacts']) {
    if (v('Source Artifacts') === NONE) report.error(at('Source Artifacts'), 'Source Artifacts must list at least the source plan.md');
    else codeItems(report, v('Source Artifacts'), at('Source Artifacts'), 'Source Artifacts');
  }
  if (f['GitHub Issue']) {
    const m = v('GitHub Issue').match(ISSUE_CELL);
    if (!m || m[1] !== m[4] || m[2] !== m[5]) {
      report.error(at('GitHub Issue'), 'GitHub Issue must be [{owner}/{repo}#{n}](https://github.com/{owner}/{repo}/issues/{n})');
    } else {
      meta.issue_url = m[3];
    }
  }
  meta.plan_id = v('Plan ID') ?? null;
  meta.feature = v('Feature') ?? null;
  meta.plan_version = v('Plan Version') ?? null;
  meta.version = v('Version') ?? null;
  meta.status = v('Status') ?? null;
  return { headerLine: h1.no, at };
}

/** Collect a backticked, non-empty, duplicate-free ID list from a cell. */
function idList(report, value, no, label) {
  if (value === NONE) {
    report.error(no, `${label} cannot be ${NONE}`);
    return [];
  }
  const items = codeItems(report, value, no, label);
  const seen = new Set();
  for (const item of items) {
    if (seen.has(item)) report.error(no, `${label} lists ${item} more than once`);
    seen.add(item);
  }
  return items;
}

function validateOverview(report, node, doc) {
  noBody(report, node, '1. Review Overview');
  const s = children(report, node, OVERVIEW, '1. Review Overview');
  for (const child of node.children) leaf(report, child, child.text);

  if (s['1.1 Summary']) {
    const r = reader(s['1.1 Summary'], report, '1.1 Summary');
    r.prose({ allowNone: false });
    r.end();
  }
  if (s['1.2 Change Types']) {
    const r = reader(s['1.2 Change Types'], report, '1.2 Change Types');
    const rows = r.table(['Change Type', 'Signals', 'Source Refs']) ?? [];
    r.end();
    for (const row of rows) {
      if (oneOf(report, row['Change Type'], CHANGE_TYPES, row.no, 'Change Type')) {
        if (doc.declaredTypes.has(row['Change Type'])) report.error(row.no, `Change Type ${row['Change Type']} is listed more than once`);
        doc.declaredTypes.set(row['Change Type'], row.no);
      }
      for (const ref of idList(report, row['Source Refs'], row.no, `Change Type ${row['Change Type']} Source Refs`)) {
        doc.refs.push({ ref, no: row.no, where: `Change Type ${row['Change Type']}` });
      }
    }
    if (doc.declaredTypes.size && [...doc.declaredTypes.keys()].every((t) => t === 'security')) {
      report.error(s['1.2 Change Types'].no, '1.2 Change Types: security is an overlay and needs at least one primary type');
    }
  }
  if (s['1.3 Evidence Capabilities']) {
    const r = reader(s['1.3 Evidence Capabilities'], report, '1.3 Evidence Capabilities');
    const rows = r.table(['Capability', 'Command or Path', 'Source'], { allowNone: true }) ?? [];
    r.end();
    for (const row of rows) {
      if (!/^`[^`]+`$/.test(row['Command or Path'])) report.error(row.no, 'Evidence capability Command or Path must be one command or path in backticks');
      const source = row.Source.match(/^`([^`]+)`$/);
      if (!source) {
        report.error(row.no, 'Evidence capability Source must be `repository` or a backticked DEV-XXX/QA-XXX task ID');
        continue;
      }
      if (source[1] === 'repository') continue;
      if (!/^(DEV|QA)-\d{3}$/.test(source[1])) {
        report.error(row.no, `Evidence capability Source must be \`repository\` or a DEV-XXX/QA-XXX task ID; found ${source[1]}`);
        continue;
      }
      doc.capabilities.push({ task: source[1], command: row['Command or Path'].slice(1, -1), no: row.no });
      doc.refs.push({ ref: source[1], no: row.no, where: 'Evidence capability Source' });
    }
  }
  if (s['1.4 Classification Notes']) {
    const r = reader(s['1.4 Classification Notes'], report, '1.4 Classification Notes');
    r.prose({ allowNone: true });
    r.end();
  }
}

function validateItem(report, node, item, doc) {
  const where = item.id;
  const r = reader(node, report, where);
  const f = r.fields(['Change Types', 'Source Refs']);
  r.end();
  if (f?.['Change Types']) {
    const types = idList(report, f['Change Types'].value, f['Change Types'].no, `${where} Change Types`);
    for (const t of types) oneOf(report, t, CHANGE_TYPES, f['Change Types'].no, `${where} change type`);
    if (types.includes('security') && !types.some((t) => PRIMARY_TYPES.includes(t))) {
      report.error(f['Change Types'].no, `${where}: security is an overlay and must be paired with a primary change type on the same item`);
    }
    item.types = types.filter((t) => CHANGE_TYPES.includes(t));
    item.typesLine = f['Change Types'].no;
  }
  if (f?.['Source Refs']) {
    for (const ref of idList(report, f['Source Refs'].value, f['Source Refs'].no, `${where} Source Refs`)) {
      doc.refs.push({ ref, no: f['Source Refs'].no, where });
    }
  }

  const p = children(report, node, ITEM_PARTS, where);
  for (const child of node.children) {
    leaf(report, child, `${where} ${child.text}`);
    if (child.level !== 4) report.error(child.no, `${where}: "${child.text}" must be a level-4 heading`);
  }
  if (p.Instructions) {
    const c = reader(p.Instructions, report, `${where} Instructions`);
    c.prose({ allowNone: false });
    c.end();
    const text = p.Instructions.body.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim();
    if (GENERIC_INSTRUCTIONS.test(text)) report.error(p.Instructions.no, `${where} Instructions are generic; name the reviewer question, command, target, fixture, action, and expected result`);
    else if (text.length < 120) report.warn(p.Instructions.no, `${where} Instructions are very short; check they name the command, target, fixture, action, and expected result`);
  }
  if (p.Artifacts) {
    const c = reader(p.Artifacts, report, `${where} Artifacts`);
    const rows = c.table(['Path']) ?? [];
    c.end();
    for (const row of rows) {
      const m = row.Path.match(/^`([^`]+)`$/);
      if (!m) {
        report.error(row.no, `${where} Artifacts: write exactly one path per row, in backticks, with no description`);
        continue;
      }
      const artifact = m[1];
      const problem = artifactPathProblem(artifact);
      if (problem) report.error(row.no, `${where} artifact "${artifact}" ${problem}; use an exact bundle-relative file path`);
      if (path.posix.basename(artifact) === MANIFEST) report.error(row.no, `${where}: ${MANIFEST} is defined once for the whole bundle and is never an evidence item artifact`);
      if (doc.artifacts.has(artifact)) report.error(row.no, `${where} artifact "${artifact}" is already declared by ${doc.artifacts.get(artifact).id}; every output path is unique`);
      else doc.artifacts.set(artifact, { id: where, no: row.no });
    }
  }
  if (p.Acceptance) {
    const c = reader(p.Acceptance, report, `${where} Acceptance`);
    const list = c.list({ allowNone: false });
    c.end();
    if (list && list !== 'none' && list.lines.some((l) => /^\s*-\s+\[[ xX]\]/.test(l.text))) {
      report.error(list.no, `${where} Acceptance: use plain "- " bullets, not checkboxes`);
    }
  }
}

function validateItems(report, node, doc) {
  if (node.children.length === 0) {
    report.error(node.no, '2. Evidence Items: add at least one ### EVID-001 item');
    return;
  }
  noBody(report, node, '2. Evidence Items');
  node.children.forEach((child, k) => {
    const id = `EVID-${String(k + 1).padStart(3, '0')}`;
    const m = child.text.match(/^(EVID-\d{3}): \S/);
    if (child.level !== 3 || !m || m[1] !== id) {
      report.error(child.no, `2. Evidence Items: expected "### ${id}: {title}", found "${'#'.repeat(child.level)} ${child.text}"`);
    }
    const item = { id, no: child.no, types: [], typesLine: child.no };
    validateItem(report, child, item, doc);
    doc.items.push(item);
  });
}

function validateSummary(report, node, doc, meta) {
  leaf(report, node, '3. Summary');
  const r = reader(node, report, '3. Summary');
  const f = r.fields(SUMMARY_FIELDS);
  r.label('Blockers');
  const blockers = r.list({ allowNone: true });
  r.end();
  if (!f) return;

  const total = f['Total Evidence Items'];
  if (total && total.value !== String(doc.items.length)) {
    report.error(total.no, `Total Evidence Items is ${total.value} but the plan has ${doc.items.length} evidence items`);
  }
  const primary = f['Primary Change Types'];
  const declaredPrimary = [...doc.declaredTypes.keys()].filter((t) => t !== 'security');
  if (primary) {
    const listed = idList(report, primary.value, primary.no, 'Primary Change Types');
    if (listed.includes('security')) report.error(primary.no, 'Primary Change Types never includes security; use Security Overlay');
    const a = [...listed].sort().join(',');
    const b = [...declaredPrimary].sort().join(',');
    if (a !== b) report.error(primary.no, `Primary Change Types must match the primary types in 1.2 Change Types (${declaredPrimary.join(', ') || 'none'})`);
  }
  const overlay = f['Security Overlay'];
  if (overlay && oneOf(report, overlay.value, ['Yes', 'No'], overlay.no, 'Security Overlay')) {
    const expected = doc.declaredTypes.has('security') ? 'Yes' : 'No';
    if (overlay.value !== expected) report.error(overlay.no, `Security Overlay must be ${expected} because 1.2 Change Types ${expected === 'Yes' ? 'includes' : 'does not include'} security`);
  }
  const complete = f['Evidence Complete'];
  if (complete && oneOf(report, complete.value, ['Yes', 'No'], complete.no, 'Evidence Complete')) {
    const hasBlockers = blockers && blockers !== 'none';
    if (complete.value === 'Yes' && hasBlockers) report.error(complete.no, 'Evidence Complete must be No while Blockers lists anything');
    if (complete.value === 'No' && !hasBlockers && blockers !== null) report.error(complete.no, 'Evidence Complete is No, so Blockers must name the missing capability');
    const expected = complete.value === 'Yes' ? 'Ready' : 'Blocked';
    if (meta.status && meta.status !== expected) report.error(complete.no, `Header Status must be ${expected} when Evidence Complete is ${complete.value}`);
  }
}

/** Check that every declared type is evidenced and every evidenced type is declared. */
function checkTypeCoverage(report, doc) {
  const used = new Map();
  for (const item of doc.items) for (const t of item.types) if (!used.has(t)) used.set(t, item);
  for (const [type, no] of doc.declaredTypes) {
    if (!used.has(type)) report.error(no, `Change Type ${type} is detected in 1.2 but no evidence item covers it`);
  }
  for (const [type, item] of used) {
    if (!doc.declaredTypes.has(type)) report.error(item.typesLine, `${item.id} uses change type ${type}, which 1.2 Change Types does not list`);
  }
}

function crossCheckPlan(report, doc, meta, header, plan) {
  const at = header?.at ?? (() => 1);
  if (!plan.valid) report.error(at('Plan ID'), `the source plan is invalid (${plan.errors.length} errors); fix it with create-tech-plan before writing evidence`);
  const pm = plan.meta;
  if (meta.plan_id && pm.plan_id && meta.plan_id !== pm.plan_id) report.error(at('Plan ID'), `Plan ID ${meta.plan_id} does not match the source plan's ${pm.plan_id}`);
  if (meta.feature && pm.feature && meta.feature !== pm.feature) report.error(at('Feature'), `Feature ${meta.feature} does not match the source plan's ${pm.feature}`);
  if (meta.plan_version && pm.version && meta.plan_version !== pm.version) {
    report.error(at('Plan Version'), `evidence was written against plan Version ${meta.plan_version}, but the plan is now Version ${pm.version}; this evidence plan is stale — rerun create-evidence-plan`);
  }
  if ((pm.issue_url ?? null) !== (meta.issue_url ?? null)) {
    report.error(at(meta.issue_url ? 'GitHub Issue' : 'Source Artifacts'), pm.issue_url
      ? `the source plan is linked to ${pm.issue_url}; copy its GitHub Issue row exactly`
      : 'the source plan has no GitHub Issue row, so the evidence plan must not have one either');
  }

  const tasks = new Map([...plan.tasks.dev, ...plan.tasks.qa].map((t) => [t.id, t]));
  const scenarios = new Set(plan.tasks.qa.flatMap((t) => t.scenarios));
  for (const { ref, no, where } of doc.refs) {
    if (!PLAN_REF.test(ref)) continue;
    if (!tasks.has(ref) && !scenarios.has(ref)) report.error(no, `${where} references ${ref}, which does not exist in the source plan`);
  }

  const planFiles = new Map();
  for (const t of tasks.values()) for (const f of t.files) planFiles.set(f.path, t.id);
  for (const [artifact, { id, no }] of doc.artifacts) {
    for (const [file, task] of planFiles) {
      if (file === artifact || file.endsWith(`/${artifact}`)) {
        report.error(no, `${id} artifact "${artifact}" is listed in ${task}'s Files table; evidence outputs are never source files — report this as a plan defect`);
      }
    }
  }
  for (const cap of doc.capabilities) {
    const task = tasks.get(cap.task);
    if (task && !task.files.some((f) => f.change !== 'delete' && cap.command.includes(f.path))) {
      report.warn(cap.no, `capability "${cap.command}" cites ${cap.task}, but none of that task's created or modified files appear in it`);
    }
  }
}

function crossCheckPrd(report, doc, ids) {
  for (const { ref, no, where } of doc.refs) {
    if (PRD_REF.test(ref) && !ids.has(ref)) report.error(no, `${where} references ${ref}, which does not exist in the PRD`);
  }
}

/**
 * Validate evidence Markdown. `planMarkdown` and `prdMarkdown` are optional;
 * when given, references and header fields are cross-checked against them.
 * Returns { valid, errors, warnings, meta }.
 */
export function validateEvidenceMd(markdown, { planMarkdown = null, prdMarkdown = null } = {}) {
  const report = new Report();
  const meta = {
    title: null,
    plan_id: null,
    feature: null,
    plan_version: null,
    version: null,
    status: null,
    issue_url: null,
    evidence_items: 0,
    change_types: [],
    plan_checked: false,
    prd_checked: false,
  };
  const doc = { declaredTypes: new Map(), refs: [], capabilities: [], artifacts: new Map(), items: [] };
  const { root, lines, unclosedFence } = parseDocument(markdown);
  const finish = () => {
    report.errors.sort((a, b) => a.line - b.line);
    report.warnings.sort((a, b) => a.line - b.line);
    return { valid: report.errors.length === 0, errors: report.errors, warnings: report.warnings, meta };
  };

  if (unclosedFence) report.error(unclosedFence, 'code fence is never closed');
  checkPlaceholders(report, lines);

  const stray = splitBlocks(root.body);
  if (stray.length) report.error(stray[0].no, 'nothing may come before the "# Evidence:" title');
  const h1 = root.children[0];
  if (!h1 || h1.level !== 1) {
    report.error(1, 'the first heading must be "# Evidence: {subject} — {what the reviewer must decide}"');
    return finish();
  }
  for (const extra of root.children.slice(1)) report.error(extra.no, `unexpected heading "${'#'.repeat(extra.level)} ${extra.text}"; there is only one title`);
  const title = h1.text.match(/^Evidence: (.+)$/);
  if (!title) report.error(h1.no, 'title must start with "# Evidence: "');
  else {
    meta.title = title[1];
    if (!/\S — \S/.test(title[1])) report.error(h1.no, 'title must read "# Evidence: {subject} — {what the reviewer must decide}" with an em dash');
  }

  const headerBlocks = splitBlocks(h1.body);
  const ruleIndex = headerBlocks.findIndex((b) => b.kind === 'paragraph' && b.lines.length === 1 && b.lines[0].text.trim() === '---');
  if (ruleIndex === -1) report.error(h1.no, 'add a --- rule after the header table');
  const header = validateHeader(report, { ...h1, body: h1.body.filter((l) => l.text.trim() !== '---') }, meta);
  if (ruleIndex !== -1 && ruleIndex !== headerBlocks.length - 1) report.error(headerBlocks[ruleIndex + 1].no, 'nothing may sit between the --- rule and "## 1. Review Overview"');

  const sections = children(report, h1, SECTIONS, 'Evidence');
  for (const child of h1.children) {
    if (child.level !== 2) report.error(child.no, `"${'#'.repeat(child.level)} ${child.text}" must be a level-2 section heading`);
  }
  if (sections['1. Review Overview']) validateOverview(report, sections['1. Review Overview'], doc);
  if (sections['2. Evidence Items']) validateItems(report, sections['2. Evidence Items'], doc);
  if (sections['3. Summary']) validateSummary(report, sections['3. Summary'], doc, meta);
  checkTypeCoverage(report, doc);

  meta.evidence_items = doc.items.length;
  meta.change_types = [...doc.declaredTypes.keys()];

  if (planMarkdown !== null) {
    crossCheckPlan(report, doc, meta, header, indexPlanMd(planMarkdown));
    meta.plan_checked = true;
  }
  if (prdMarkdown !== null) {
    crossCheckPrd(report, doc, prdIds(prdMarkdown));
    meta.prd_checked = true;
  }
  return finish();
}

function parseArgs(argv) {
  const opts = { file: null, plan: null, prd: null, noPlan: false, noPrd: false, json: false };
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k];
    if (a === '--json') opts.json = true;
    else if (a === '--no-plan') opts.noPlan = true;
    else if (a === '--no-prd') opts.noPrd = true;
    else if (a === '--plan' || a === '--prd') {
      const value = argv[++k];
      if (!value || value.startsWith('-')) return null;
      opts[a.slice(2)] = value;
    } else if (a.startsWith('-') || opts.file) return null;
    else opts.file = a;
  }
  if (!opts.file || (opts.plan && opts.noPlan) || (opts.prd && opts.noPrd)) return null;
  return opts;
}

function main(argv) {
  const opts = parseArgs(argv);
  if (!opts) {
    process.stderr.write('usage: validate_evidence_md.mjs <evidence.md> [--plan <plan.md> | --no-plan] [--prd <prd.md> | --no-prd] [--json]\n');
    return 2;
  }
  const read = (file) => {
    try {
      return readFileSync(file, 'utf8');
    } catch (err) {
      process.stderr.write(`cannot read ${file}: ${err.message}\n`);
      return null;
    }
  };
  const markdown = read(opts.file);
  if (markdown === null) return 2;

  const dir = path.dirname(opts.file);
  const planPath = opts.noPlan ? null : opts.plan ?? path.join(dir, 'plan.md');
  const prdPath = opts.noPrd ? null : opts.prd ?? path.join(dir, 'prd.md');
  let planMarkdown = null;
  let prdMarkdown = null;
  if (planPath) {
    if (!opts.plan && !existsSync(planPath)) {
      process.stderr.write(`cannot find the source plan at ${planPath}; pass --plan <plan.md> or --no-plan\n`);
      return 2;
    }
    planMarkdown = read(planPath);
    if (planMarkdown === null) return 2;
  }
  if (prdPath && (opts.prd || existsSync(prdPath))) {
    prdMarkdown = read(prdPath);
    if (prdMarkdown === null) return 2;
  }

  const result = validateEvidenceMd(markdown, { planMarkdown, prdMarkdown });
  if (opts.json) {
    process.stdout.write(`${JSON.stringify({ file: opts.file, ...result }, null, 2)}\n`);
  } else {
    for (const e of result.errors) process.stdout.write(`${opts.file}:${e.line}: error: ${e.message}\n`);
    for (const w of result.warnings) process.stdout.write(`${opts.file}:${w.line}: warning: ${w.message}\n`);
    const checked = [result.meta.plan_checked && 'plan', result.meta.prd_checked && 'PRD'].filter(Boolean).join(' and ') || 'nothing';
    process.stdout.write(
      result.valid
        ? `${opts.file}: valid (${result.meta.evidence_items} evidence items; cross-checked ${checked}${result.warnings.length ? `; ${result.warnings.length} warnings` : ''})\n`
        : `${opts.file}: invalid (${result.errors.length} errors)\n`,
    );
  }
  return result.valid ? 0 : 1;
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

const isEntryPoint = isMainModule();
if (isEntryPoint) process.exitCode = main(process.argv.slice(2));
