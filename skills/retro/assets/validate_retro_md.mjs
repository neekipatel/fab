#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  NONE,
  Report,
  checkPlaceholders,
  children,
  codeItems,
  leaf,
  noBody,
  oneOf,
  parseDocument,
  reader,
  splitBlocks,
} from '../../create-tech-plan/assets/validate_plan_md.mjs';

export const CATEGORIES = [
  'skill-instructions',
  'skill-template-or-validator',
  'skill-compliance',
  'repo-conventions',
  'input-quality',
  'model-judgment',
];
export const SKILL_CATEGORIES = CATEGORIES.slice(0, 3);
export const SESSION_SOURCES = ['conversation', 'transcript', 'user-account'];
export const PURPOSES = ['fab-fix', 'repo-fix'];

const REPORT_HEADER = ['Feature', 'Date', 'Session Source', 'Skills Ran', 'Fab Repository', 'Target Repository', 'Source Artifacts'];
const REPORT_SECTIONS = ['1. Summary', '2. Timeline', '3. Human Corrections', '4. Root Causes', '5. Questions', '6. Recommended Changes', '7. Not Fixable'];
const RC_PARTS = ['Explanation', 'General Rule', 'Current Coverage'];
const QUESTIONS = ['5.1 Why the Agent Did What It Did', '5.2 What the Human Could Have Done Differently', '5.3 Input Clarity'];
const CHANGES = ['6.1 Fab Repository', '6.2 Target Repository AGENTS.md', '6.3 Issue Templates', '6.4 Follow-up Issues'];

const PROMPT_HEADER = ['Fab Repository', 'Version That Ran', 'Retro'];
const PROMPT_SECTIONS = ['1. Background', '2. Root Causes', '3. Changes', '4. Constraints', '5. Done When'];
const REQUIRED_CONSTRAINTS = [
  { name: 'keep the skills generic', test: /generic/i },
  { name: 'do not break template headings downstream skills parse', test: /heading/i },
  { name: 'bump the fab version', test: /version/i },
  { name: 'run every test', test: /\btests?\b/i },
];

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SEMVER = /^\d+\.\d+\.\d+$/;
const REPO = /^[\w.-]+\/[\w.-]+$/;
const SKILL_RUN = /^[a-z0-9][a-z0-9-]*@(\d+\.\d+\.\d+|unknown)$/;
const LINE_REF = /^[^\s:]+:\d+(-\d+)?$/;
const ISSUE_CELL = /^\[([\w.-]+\/[\w.-]+)#(\d+)\]\((https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+))\)$/;
const QUOTED = /^("[^"]+"|“[^”]+”)(\s.*)?$/;
const MEMORY_PATH = /(^|\/)(memory\/|MEMORY\.md$|\.claude\/projects\/)/;

export function detectKind(markdown) {
  const first = String(markdown).replace(/\r\n?/g, '\n').split('\n').find((l) => l.trim() !== '');
  if (/^# Retro: /.test(first ?? '')) return 'report';
  if (/^# Factory Fix: /.test(first ?? '')) return 'prompt';
  return null;
}

function issueLink(value) {
  const m = value.match(ISSUE_CELL);
  return m && m[1] === m[4] && m[2] === m[5] ? m[3] : null;
}

function oneCode(report, value, no, label) {
  const m = value.match(/^`([^`]+)`$/);
  if (!m) report.error(no, `${label} must be one value in backticks`);
  return m ? m[1] : null;
}

function idCell(report, value, no, label, pattern) {
  const items = codeItems(report, value, no, label);
  for (const item of items) if (!pattern.test(item)) report.error(no, `${label}: "${item}" is not a valid ID`);
  return items;
}

function sequential(report, rows, prefix, where) {
  rows.forEach((row, k) => {
    const expected = `${prefix}${k + 1}`;
    if (row.id !== expected) report.error(row.no, `${where}: expected ID ${expected}, found ${row.id ?? 'none'}`);
  });
}

function titleAndHeader(report, root, { prefix, needsDash, fields, optional }) {
  const stray = splitBlocks(root.body);
  if (stray.length) report.error(stray[0].no, `nothing may come before the "# ${prefix}" title`);
  const h1 = root.children[0];
  if (!h1 || h1.level !== 1) {
    report.error(1, `the first heading must be "# ${prefix}{title}"`);
    return null;
  }
  for (const extra of root.children.slice(1)) report.error(extra.no, `unexpected heading "${'#'.repeat(extra.level)} ${extra.text}"; there is only one title`);
  let title = null;
  if (!h1.text.startsWith(prefix)) report.error(h1.no, `title must start with "# ${prefix}"`);
  else {
    title = h1.text.slice(prefix.length);
    if (needsDash && !/\S — \S/.test(title)) report.error(h1.no, `title must read "# ${prefix}{subject} — {what went wrong}" with an em dash`);
  }
  const blocks = splitBlocks(h1.body);
  const ruleIndex = blocks.findIndex((b) => b.kind === 'paragraph' && b.lines.length === 1 && b.lines[0].text.trim() === '---');
  if (ruleIndex === -1) report.error(h1.no, 'add a --- rule after the header table');
  else if (ruleIndex !== blocks.length - 1) report.error(blocks[ruleIndex + 1].no, 'nothing may sit between the --- rule and the first section');
  const r = reader({ ...h1, body: h1.body.filter((l) => l.text.trim() !== '---') }, report, 'Header');
  const f = r.fields(fields, { optional });
  r.end();
  return { h1, title, f: f ?? {} };
}

function sectionsOf(report, h1, names, where) {
  const s = children(report, h1, names, where);
  for (const child of h1.children) {
    if (child.level !== 2) report.error(child.no, `"${'#'.repeat(child.level)} ${child.text}" must be a level-2 section heading`);
  }
  return s;
}

function prose(report, node, where, { allowNone = false } = {}) {
  leaf(report, node, where);
  const r = reader(node, report, where);
  const kind = r.prose({ allowNone });
  r.end();
  return kind;
}

function validateReportHeader(report, f, meta) {
  const v = (n) => f[n]?.value;
  const at = (n) => f[n]?.no;
  if (f.Feature && v('Feature') !== NONE && !KEBAB.test(v('Feature'))) report.error(at('Feature'), 'Feature must be the kebab-case feature_id or _None_');
  if (f.Date && !DATE.test(v('Date'))) report.error(at('Date'), 'Date must look like 2026-11-29');
  if (f['Session Source']) oneOf(report, v('Session Source'), SESSION_SOURCES, at('Session Source'), 'Session Source');
  if (f['Skills Ran']) {
    if (v('Skills Ran') === NONE) report.error(at('Skills Ran'), 'Skills Ran must list at least one skill as `{skill}@{version}`');
    for (const s of codeItems(report, v('Skills Ran'), at('Skills Ran'), 'Skills Ran')) {
      if (!SKILL_RUN.test(s)) report.error(at('Skills Ran'), `Skills Ran: "${s}" must look like create-tech-plan@1.6.0 or create-tech-plan@unknown`);
      else meta.skills.push(s);
    }
  }
  if (f['Fab Repository']) {
    const repo = oneCode(report, v('Fab Repository'), at('Fab Repository'), 'Fab Repository');
    if (repo && !REPO.test(repo)) report.error(at('Fab Repository'), 'Fab Repository must be `{owner}/{repo}`');
    meta.fab_repository = repo;
  }
  if (f['Target Repository'] && v('Target Repository') !== NONE) {
    const repo = oneCode(report, v('Target Repository'), at('Target Repository'), 'Target Repository');
    if (repo && !REPO.test(repo)) report.error(at('Target Repository'), 'Target Repository must be `{owner}/{repo}` or _None_');
    meta.target_repository = repo;
  }
  if (f['Source Artifacts']) codeItems(report, v('Source Artifacts'), at('Source Artifacts'), 'Source Artifacts');
  if (f['GitHub Issue']) {
    meta.issue_url = issueLink(v('GitHub Issue'));
    if (!meta.issue_url) report.error(at('GitHub Issue'), 'GitHub Issue must be [{owner}/{repo}#{n}](https://github.com/{owner}/{repo}/issues/{n})');
  }
  meta.feature = f.Feature && v('Feature') !== NONE ? v('Feature') : null;
  meta.date = v('Date') ?? null;
}

function validateTimeline(report, node, doc) {
  leaf(report, node, '2. Timeline');
  const r = reader(node, report, '2. Timeline');
  const rows = r.table(['Step', 'Skill', 'What Happened']) ?? [];
  r.end();
  const steps = rows.map((row) => ({ id: row.Step.match(/^`(T\d+)`$/)?.[1] ?? null, no: row.no, skill: row.Skill }));
  sequential(report, steps, 'T', '2. Timeline');
  for (const step of steps) if (step.id) doc.steps.add(step.id);
  for (const row of rows) {
    if (row.Skill === NONE) continue;
    const skill = oneCode(report, row.Skill, row.no, '2. Timeline Skill');
    if (skill && !SKILL_RUN.test(skill)) report.error(row.no, `2. Timeline Skill "${skill}" must look like create-tech-plan@1.6.0`);
    if (skill && doc.skillsRan.length && !doc.skillsRan.includes(skill)) report.error(row.no, `2. Timeline Skill ${skill} is not listed in the header's Skills Ran`);
  }
}

function validateCorrections(report, node, doc) {
  leaf(report, node, '3. Human Corrections');
  const r = reader(node, report, '3. Human Corrections');
  const rows = r.table(['ID', 'Step', 'Quote', 'Agent Response'], { allowNone: true }) ?? [];
  r.end();
  const ids = rows.map((row) => ({ id: row.ID.match(/^`(C\d+)`$/)?.[1] ?? null, no: row.no }));
  sequential(report, ids, 'C', '3. Human Corrections');
  rows.forEach((row, k) => {
    if (ids[k].id) doc.corrections.set(ids[k].id, row.no);
    const step = row.Step.match(/^`(T\d+)`$/)?.[1];
    if (!step) report.error(row.no, '3. Human Corrections Step must be one timeline step in backticks, like `T3`');
    else if (!doc.steps.has(step)) report.error(row.no, `3. Human Corrections Step ${step} does not exist in 2. Timeline`);
    if (!QUOTED.test(row.Quote)) report.error(row.no, '3. Human Corrections Quote must start with the human\'s exact words, or the option they chose, in double quotes');
  });
}

function validateRootCause(report, node, rc, doc) {
  const where = rc.id;
  const r = reader(node, report, where);
  const f = r.fields(['Category', 'Corrections', 'Evidence']);
  r.end();
  if (f?.Category && oneOf(report, f.Category.value, CATEGORIES, f.Category.no, `${where} Category`)) rc.category = f.Category.value;
  if (f?.Corrections) {
    for (const c of idCell(report, f.Corrections.value, f.Corrections.no, `${where} Corrections`, /^C\d+$/)) {
      if (!doc.corrections.has(c)) report.error(f.Corrections.no, `${where} Corrections references ${c}, which does not exist in 3. Human Corrections`);
      doc.explained.add(c);
    }
  }
  if (f?.Evidence) {
    const items = codeItems(report, f.Evidence.value, f.Evidence.no, `${where} Evidence`);
    rc.evidence = items;
    if (SKILL_CATEGORIES.includes(rc.category)) {
      if (!items.length) report.error(f.Evidence.no, `${where}: a ${rc.category} root cause must cite at least one \`path:line\``);
      for (const e of items) if (!LINE_REF.test(e)) report.error(f.Evidence.no, `${where} Evidence "${e}" must be \`path:line\` or \`path:start-end\``);
    } else if (['repo-conventions', 'input-quality'].includes(rc.category) && !items.length) {
      report.error(f.Evidence.no, `${where}: a ${rc.category} root cause must cite the file or issue that shows it`);
    }
  }
  const p = children(report, node, RC_PARTS, where);
  for (const child of node.children) {
    if (child.level !== 4) report.error(child.no, `${where}: "${child.text}" must be a level-4 heading`);
  }
  if (p.Explanation) prose(report, p.Explanation, `${where} Explanation`);
  if (p['General Rule']) {
    const kind = prose(report, p['General Rule'], `${where} General Rule`, { allowNone: true });
    if (rc.category === 'model-judgment' && kind === 'content') report.error(p['General Rule'].no, `${where}: a model-judgment root cause has no durable fix, so its General Rule is ${NONE}`);
    if (rc.category && rc.category !== 'model-judgment' && kind === 'none') report.error(p['General Rule'].no, `${where}: state the ${rc.category} fix as a General Rule`);
  }
  if (p['Current Coverage']) rc.covered = prose(report, p['Current Coverage'], `${where} Current Coverage`, { allowNone: true }) === 'content';
}

function validateRootCauses(report, node, doc) {
  noBody(report, node, '4. Root Causes');
  if (!node.children.length) {
    report.error(node.no, '4. Root Causes: add at least one ### RC-1 root cause');
    return;
  }
  node.children.forEach((child, k) => {
    const id = `RC-${k + 1}`;
    const m = child.text.match(/^(RC-\d+): \S/);
    if (child.level !== 3 || !m || m[1] !== id) report.error(child.no, `4. Root Causes: expected "### ${id}: {title}", found "${'#'.repeat(child.level)} ${child.text}"`);
    const rc = { id, no: child.no, category: null, evidence: [], covered: false };
    validateRootCause(report, child, rc, doc);
    doc.rootCauses.set(id, rc);
  });
  for (const [c, no] of doc.corrections) {
    if (!doc.explained.has(c)) report.error(no, `correction ${c} is not explained by any root cause; add it to a root cause's Corrections`);
  }
}

function validateQuestions(report, node) {
  noBody(report, node, '5. Questions');
  const s = children(report, node, QUESTIONS, '5. Questions');
  for (const name of QUESTIONS) if (s[name]) prose(report, s[name], name);
}

function validateChanges(report, node, doc, meta) {
  noBody(report, node, '6. Recommended Changes');
  const s = children(report, node, CHANGES, '6. Recommended Changes');
  const rcs = [...doc.rootCauses.values()];

  if (s['6.1 Fab Repository']) {
    const where = '6.1 Fab Repository';
    leaf(report, s[where], where);
    const r = reader(s[where], report, where);
    const rows = r.table(['Change', 'File', 'Root Causes'], { allowNone: true }) ?? [];
    r.end();
    const fixed = new Set();
    for (const row of rows) {
      const file = oneCode(report, row.File, row.no, `${where} File`);
      if (file) {
        if (MEMORY_PATH.test(file)) report.error(row.no, `${where}: "${file}" is agent-local memory; durable fixes go in the fab repository or the target repository's AGENTS.md`);
        if (!doc.fabFiles.includes(file)) doc.fabFiles.push(file);
      }
      for (const id of idCell(report, row['Root Causes'], row.no, `${where} Root Causes`, /^RC-\d+$/)) {
        const rc = doc.rootCauses.get(id);
        if (!rc) report.error(row.no, `${where} references ${id}, which does not exist in 4. Root Causes`);
        else if (rc.category && !SKILL_CATEGORIES.includes(rc.category)) report.error(row.no, `${where}: ${id} is ${rc.category}, not a skill root cause; it does not belong in the fab repository`);
        else if (rc.covered) report.warn(row.no, `${where}: ${id} is already fixed in the current skill (Current Coverage); proposing it again duplicates the fix`);
        fixed.add(id);
      }
    }
    for (const rc of rcs) {
      if (SKILL_CATEGORIES.includes(rc.category) && !rc.covered && !fixed.has(rc.id)) report.error(s[where].no, `${where}: ${rc.id} is ${rc.category}, is not fixed in the current skill, and no fab change fixes it`);
    }
  }

  let hasDiff = false;
  if (s['6.2 Target Repository AGENTS.md']) {
    const where = '6.2 Target Repository AGENTS.md';
    leaf(report, s[where], where);
    const blocks = splitBlocks(s[where].body);
    const [block, extra] = blocks;
    if (!block) report.error(s[where].no, `${where}: add a fenced diff block or ${NONE}`);
    else if (block.kind === 'code') {
      hasDiff = true;
      if (!/^\s*(`{3,}|~{3,})diff\s*$/.test(block.lines[0].text)) report.error(block.no, `${where}: the fenced block must be marked \`\`\`diff`);
      if (block.lines.length < 3) report.error(block.no, `${where}: the diff is empty`);
    } else if (block.kind !== 'none') report.error(block.no, `${where}: expected one fenced diff block or ${NONE}`);
    if (extra) report.error(extra.no, `${where}: unexpected ${extra.kind} block; put explanations in the root cause, not here`);
    if (!hasDiff && rcs.some((rc) => rc.category === 'repo-conventions')) {
      report.error(s[where].no, `${where}: a repo-conventions root cause needs a proposed AGENTS.md diff`);
    }
  }

  let hasTemplates = false;
  if (s['6.3 Issue Templates']) {
    hasTemplates = prose(report, s['6.3 Issue Templates'], '6.3 Issue Templates', { allowNone: true }) === 'content';
    if (!hasTemplates && rcs.some((rc) => rc.category === 'input-quality')) {
      report.warn(s['6.3 Issue Templates'].no, '6.3 Issue Templates: an input-quality root cause usually deserves an issue-template change; say why not in its General Rule');
    }
  }

  if (s['6.4 Follow-up Issues']) {
    const where = '6.4 Follow-up Issues';
    leaf(report, s[where], where);
    const r = reader(s[where], report, where);
    const rows = r.table(['Repository', 'Purpose', 'Body', 'Issue'], { allowNone: true }) ?? [];
    r.end();
    const purposes = new Set();
    for (const row of rows) {
      const repo = oneCode(report, row.Repository, row.no, `${where} Repository`);
      if (oneOf(report, row.Purpose, PURPOSES, row.no, `${where} Purpose`)) {
        purposes.add(row.Purpose);
        const expected = row.Purpose === 'fab-fix' ? meta.fab_repository : meta.target_repository;
        if (repo && expected && repo !== expected) report.error(row.no, `${where}: a ${row.Purpose} issue is filed in ${expected}, the header's ${row.Purpose === 'fab-fix' ? 'Fab' : 'Target'} Repository`);
        if (row.Purpose === 'repo-fix' && !meta.target_repository) report.error(row.no, `${where}: a repo-fix issue needs a Target Repository in the header`);
      }
      const body = oneCode(report, row.Body, row.no, `${where} Body`);
      if (body && !body.endsWith('.md')) report.error(row.no, `${where} Body must be the Markdown file used as the issue body`);
      const filed = issueLink(row.Issue);
      if (!['Proposed', 'Declined'].includes(row.Issue) && !filed) report.error(row.no, `${where} Issue must be Proposed, Declined, or [{owner}/{repo}#{n}]({url})`);
      if (filed) meta.filed_issues.push(filed);
      if (body && row.Purpose === 'fab-fix') meta.fab_prompt = body;
    }
    if (doc.fabFiles.length && !purposes.has('fab-fix')) report.error(s[where].no, `${where}: 6.1 proposes fab changes, so add a fab-fix row`);
    if ((hasDiff || hasTemplates) && !purposes.has('repo-fix')) report.error(s[where].no, `${where}: 6.2 or 6.3 proposes repository changes, so add a repo-fix row`);
  }
}

function validateNotFixable(report, node, doc) {
  leaf(report, node, '7. Not Fixable');
  const r = reader(node, report, '7. Not Fixable');
  const list = r.list({ allowNone: true });
  r.end();
  const text = list && list !== 'none' ? list.lines.map((l) => l.text).join('\n') : '';
  for (const rc of doc.rootCauses.values()) {
    if (rc.category === 'model-judgment' && !new RegExp(`\\b${rc.id}\\b`).test(text)) {
      report.error(node.no, `7. Not Fixable: list ${rc.id}, a model-judgment root cause, and say why no durable fix exists`);
    }
  }
}

function finish(report, meta) {
  report.errors.sort((a, b) => a.line - b.line);
  report.warnings.sort((a, b) => a.line - b.line);
  return { valid: report.errors.length === 0, errors: report.errors, warnings: report.warnings, meta };
}

export function validateRetroMd(markdown) {
  const report = new Report();
  const meta = {
    kind: 'report',
    title: null,
    feature: null,
    date: null,
    skills: [],
    fab_repository: null,
    target_repository: null,
    issue_url: null,
    root_causes: [],
    fab_files: [],
    fab_prompt: null,
    filed_issues: [],
  };
  const doc = { steps: new Set(), corrections: new Map(), explained: new Set(), rootCauses: new Map(), fabFiles: [], skillsRan: meta.skills };
  const { root, lines, unclosedFence } = parseDocument(markdown);
  if (unclosedFence) report.error(unclosedFence, 'code fence is never closed');
  checkPlaceholders(report, lines);

  const head = titleAndHeader(report, root, { prefix: 'Retro: ', needsDash: true, fields: REPORT_HEADER, optional: ['GitHub Issue'] });
  if (!head) return finish(report, meta);
  meta.title = head.title;
  validateReportHeader(report, head.f, meta);

  const s = sectionsOf(report, head.h1, REPORT_SECTIONS, 'Retro');
  if (s['1. Summary']) prose(report, s['1. Summary'], '1. Summary');
  if (s['2. Timeline']) validateTimeline(report, s['2. Timeline'], doc);
  if (s['3. Human Corrections']) validateCorrections(report, s['3. Human Corrections'], doc);
  if (s['4. Root Causes']) validateRootCauses(report, s['4. Root Causes'], doc);
  if (s['5. Questions']) validateQuestions(report, s['5. Questions']);
  if (s['6. Recommended Changes']) validateChanges(report, s['6. Recommended Changes'], doc, meta);
  if (s['7. Not Fixable']) validateNotFixable(report, s['7. Not Fixable'], doc);

  meta.root_causes = [...doc.rootCauses.values()].map((rc) => ({ id: rc.id, category: rc.category, evidence: rc.evidence, covered: rc.covered }));
  meta.fab_files = doc.fabFiles;
  return finish(report, meta);
}

function crossCheckReport(report, prompt, retro, at) {
  if (!retro.valid) report.error(at('Retro'), `the retro report is invalid (${retro.errors.length} errors); fix it first`);
  const byId = new Map(retro.meta.root_causes.map((rc) => [rc.id, rc]));
  for (const row of prompt.rootCauses) {
    const rc = byId.get(row.id);
    if (!rc) report.error(row.no, `2. Root Causes: ${row.id} does not exist in the retro report`);
    else {
      if (rc.category !== row.category) report.error(row.no, `2. Root Causes: ${row.id} is ${rc.category} in the retro report, not ${row.category}`);
      for (const e of rc.evidence) if (!row.evidence.includes(e)) report.error(row.no, `2. Root Causes: ${row.id} must cite the report's evidence ${e}`);
    }
  }
  const listed = new Set(prompt.rootCauses.map((r) => r.id));
  for (const rc of retro.meta.root_causes) {
    if (SKILL_CATEGORIES.includes(rc.category) && !rc.covered && !listed.has(rc.id)) report.error(prompt.rootCausesLine, `2. Root Causes: add ${rc.id}, a ${rc.category} root cause in the retro report`);
  }
  const files = prompt.files.map((f) => f.path);
  for (const file of retro.meta.fab_files) {
    if (!files.includes(file)) report.error(prompt.changesLine, `3. Changes: add a section for ${file}, listed in the report's 6.1 Fab Repository`);
  }
  for (const f of prompt.files) {
    if (!retro.meta.fab_files.includes(f.path)) report.error(f.no, `3. Changes: ${f.path} is not listed in the report's 6.1 Fab Repository`);
  }
  if (retro.meta.fab_repository && prompt.fab_repository && prompt.fab_repository !== retro.meta.fab_repository) {
    report.error(at('Fab Repository'), `Fab Repository must be ${retro.meta.fab_repository}, the report's Fab Repository`);
  }
  if (retro.meta.issue_url && prompt.issue_url !== retro.meta.issue_url) {
    report.error(at('Retro'), `add a **Source Issue** row linking ${retro.meta.issue_url}, the report's GitHub Issue`);
  }
}

export function validateFabPrompt(markdown, { reportMarkdown = null } = {}) {
  const report = new Report();
  const meta = { kind: 'prompt', title: null, fab_repository: null, version_that_ran: null, retro: null, issue_url: null, root_causes: [], files: [], report_checked: false };
  const prompt = { rootCauses: [], files: [], rootCausesLine: 1, changesLine: 1, issue_url: null, fab_repository: null };
  const { root, lines, unclosedFence } = parseDocument(markdown);
  if (unclosedFence) report.error(unclosedFence, 'code fence is never closed');
  checkPlaceholders(report, lines);

  const head = titleAndHeader(report, root, { prefix: 'Factory Fix: ', needsDash: false, fields: PROMPT_HEADER, optional: ['Source Issue'] });
  if (!head) return finish(report, meta);
  meta.title = head.title;
  const { f } = head;
  const at = (n) => f[n]?.no ?? head.h1.no;
  if (f['Fab Repository']) {
    const at = f['Fab Repository'].no;
    prompt.fab_repository = meta.fab_repository = oneCode(report, f['Fab Repository'].value, at, 'Fab Repository');
    if (meta.fab_repository && !REPO.test(meta.fab_repository)) report.error(at, 'Fab Repository must be `{owner}/{repo}`');
  }
  if (f['Version That Ran']) {
    meta.version_that_ran = f['Version That Ran'].value;
    if (!SEMVER.test(meta.version_that_ran)) report.error(f['Version That Ran'].no, 'Version That Ran must look like 1.6.0');
  }
  if (f.Retro) meta.retro = oneCode(report, f.Retro.value, f.Retro.no, 'Retro');
  if (f['Source Issue']) {
    prompt.issue_url = meta.issue_url = issueLink(f['Source Issue'].value);
    if (!meta.issue_url) report.error(f['Source Issue'].no, 'Source Issue must be [{owner}/{repo}#{n}](https://github.com/{owner}/{repo}/issues/{n})');
  }

  const s = sectionsOf(report, head.h1, PROMPT_SECTIONS, 'Factory Fix');
  if (s['1. Background']) prose(report, s['1. Background'], '1. Background');
  if (s['2. Root Causes']) {
    const node = s['2. Root Causes'];
    prompt.rootCausesLine = node.no;
    leaf(report, node, '2. Root Causes');
    const r = reader(node, report, '2. Root Causes');
    const rows = r.table(['ID', 'Category', 'Evidence', 'Summary']) ?? [];
    r.end();
    for (const row of rows) {
      const id = row.ID.match(/^`(RC-\d+)`$/)?.[1];
      if (!id) report.error(row.no, '2. Root Causes ID must be one root cause ID in backticks, like `RC-1`');
      if (oneOf(report, row.Category, SKILL_CATEGORIES, row.no, '2. Root Causes Category') === false) continue;
      const evidence = codeItems(report, row.Evidence, row.no, '2. Root Causes Evidence');
      if (!evidence.length) report.error(row.no, '2. Root Causes Evidence must cite at least one `path:line`');
      for (const e of evidence) if (!LINE_REF.test(e)) report.error(row.no, `2. Root Causes Evidence "${e}" must be \`path:line\` or \`path:start-end\``);
      if (id) prompt.rootCauses.push({ id, category: row.Category, evidence, no: row.no });
    }
  }
  if (s['3. Changes']) {
    const node = s['3. Changes'];
    prompt.changesLine = node.no;
    noBody(report, node, '3. Changes');
    if (!node.children.length) report.error(node.no, '3. Changes: add one ### `{path}` section per file');
    for (const child of node.children) {
      const m = child.text.match(/^`([^`]+)`$/);
      if (child.level !== 3 || !m) {
        report.error(child.no, `3. Changes: expected "### \`{path}\`", found "${'#'.repeat(child.level)} ${child.text}"`);
        continue;
      }
      if (prompt.files.some((x) => x.path === m[1])) report.error(child.no, `3. Changes: ${m[1]} has more than one section`);
      prompt.files.push({ path: m[1], no: child.no });
      leaf(report, child, `3. Changes ${m[1]}`);
      const r = reader(child, report, `3. Changes ${m[1]}`);
      r.list({ allowNone: false });
      r.end();
    }
  }
  if (s['4. Constraints']) {
    const node = s['4. Constraints'];
    leaf(report, node, '4. Constraints');
    const r = reader(node, report, '4. Constraints');
    const list = r.list({ allowNone: false });
    r.end();
    const text = list && list !== 'none' ? list.lines.map((l) => l.text).join('\n') : '';
    for (const c of REQUIRED_CONSTRAINTS) if (!c.test.test(text)) report.error(node.no, `4. Constraints must include: ${c.name}`);
  }
  if (s['5. Done When']) {
    const node = s['5. Done When'];
    leaf(report, node, '5. Done When');
    const r = reader(node, report, '5. Done When');
    const list = r.list({ allowNone: false });
    r.end();
    const text = list && list !== 'none' ? list.lines.map((l) => l.text).join('\n') : '';
    if (text && !/re-?run/i.test(text)) report.error(node.no, '5. Done When must include re-running the failed scenario');
  }

  meta.root_causes = prompt.rootCauses.map(({ id, category }) => ({ id, category }));
  meta.files = prompt.files.map((x) => x.path);
  if (reportMarkdown !== null) {
    crossCheckReport(report, prompt, validateRetroMd(reportMarkdown), at);
    meta.report_checked = true;
  }
  return finish(report, meta);
}

export function validate(markdown, opts = {}) {
  const kind = detectKind(markdown);
  if (kind === 'report') return validateRetroMd(markdown);
  if (kind === 'prompt') return validateFabPrompt(markdown, opts);
  const report = new Report();
  report.error(1, 'the first line must be "# Retro: …" (a retro report) or "# Factory Fix: …" (a fab prompt)');
  return finish(report, { kind: null });
}

export function siblingReport(file) {
  const m = path.basename(file).match(/^(retro-\d+)-fab-prompt\.md$/);
  return m ? path.join(path.dirname(file), `${m[1]}.md`) : null;
}

function parseArgs(argv) {
  const opts = { file: null, report: null, noReport: false, json: false };
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k];
    if (a === '--json') opts.json = true;
    else if (a === '--no-report') opts.noReport = true;
    else if (a === '--report') {
      const value = argv[++k];
      if (!value || value.startsWith('-')) return null;
      opts.report = value;
    } else if (a.startsWith('-') || opts.file) return null;
    else opts.file = a;
  }
  if (!opts.file || (opts.report && opts.noReport)) return null;
  return opts;
}

function main(argv) {
  const opts = parseArgs(argv);
  if (!opts) {
    process.stderr.write('usage: validate_retro_md.mjs <retro.md | retro-fab-prompt.md> [--report <retro.md> | --no-report] [--json]\n');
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
  let reportMarkdown = null;
  if (detectKind(markdown) === 'prompt' && !opts.noReport) {
    const reportPath = opts.report ?? siblingReport(opts.file);
    if (!reportPath || (!opts.report && !existsSync(reportPath))) {
      process.stderr.write(`cannot find the retro report for ${opts.file}; pass --report <retro.md> or --no-report\n`);
      return 2;
    }
    reportMarkdown = read(reportPath);
    if (reportMarkdown === null) return 2;
  }
  const result = validate(markdown, { reportMarkdown });
  if (opts.json) {
    process.stdout.write(`${JSON.stringify({ file: opts.file, ...result }, null, 2)}\n`);
  } else {
    for (const e of result.errors) process.stdout.write(`${opts.file}:${e.line}: error: ${e.message}\n`);
    for (const w of result.warnings) process.stdout.write(`${opts.file}:${w.line}: warning: ${w.message}\n`);
    const what = result.meta.kind === 'prompt'
      ? `fab prompt; ${result.meta.files.length} files${result.meta.report_checked ? '; cross-checked the report' : ''}`
      : `retro report; ${result.meta.root_causes?.length ?? 0} root causes`;
    process.stdout.write(
      result.valid
        ? `${opts.file}: valid (${what}${result.warnings.length ? `; ${result.warnings.length} warnings` : ''})\n`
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
