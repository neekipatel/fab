#!/usr/bin/env node
/**
 * Validate a plan.md against the fixed template in ../references/template.md.
 *
 *   node validate_plan_md.mjs <plan.md> [--json] [--repo-root <dir>]
 *
 * Exit codes: 0 valid (warnings allowed), 1 invalid, 2 usage or read error.
 * With --json, prints { file, valid, errors, warnings, meta } on stdout.
 * With --repo-root, also warns when a declared file falls under a folder whose
 * AGENTS.md exists but which 1.3 Impacted Areas does not mention.
 * Proportionality warnings: a `low` complexity plan that creates more than
 * LOW_COMPLEXITY_MAX_SOURCE_FILES source files (test files excluded), or that
 * creates a new source folder (a New Folders row, or with --repo-root a created
 * source file whose folder does not exist yet).
 * Zero dependencies; Node.js 18+.
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { agentsMdChain, isAgentsMdPath } from './agents_md_chain.mjs';

export const NONE = '_None_';

export const ENUMS = {
  complexity: ['low', 'medium', 'high', 'critical'],
  effort: ['XS', 'S', 'M', 'L', 'XL'],
  taskEffort: ['XS', 'S', 'M', 'L'],
  area: ['database', 'api', 'service', 'ui', 'config', 'infrastructure', 'documentation'],
  dependencyKind: ['Internal', 'External'],
  severity: ['low', 'medium', 'high'],
  yesNo: ['Yes', 'No'],
  devType: ['schema', 'migration', 'model', 'service', 'controller', 'api', 'ui', 'config', 'infra', 'documentation'],
  qaType: ['unit', 'integration', 'e2e', 'api', 'performance', 'security'],
  priority: ['1', '2', '3', '4', '5'],
  scenarioType: ['happy_path', 'edge_case', 'error_case', 'boundary'],
  fileChange: ['create', 'modify', 'delete'],
  envChange: ['add', 'modify', 'remove'],
  migrationType: ['database', 'config', 'data', 'none'],
  flagState: ['enabled', 'disabled'],
  status: ['Draft', 'Ready'],
};

const HEADER_FIELDS = ['Plan ID', 'Slug', 'Feature', 'Version', 'Status', 'Created', 'Source Artifacts'];
const SECTIONS = ['1. Analysis', '2. Implementation Tasks', '3. QA Tasks', '4. Deployment', '5. Execution Order', '6. Summary'];
const ANALYSIS = ['1.1 Summary', '1.2 Complexity', '1.3 Impacted Areas', '1.4 Dependencies', '1.5 Risks', '1.6 Breaking Changes'];
const DEV_PARTS = ['Context', 'Instructions', 'Files', 'Acceptance Criteria', 'Notes'];
const QA_PARTS = ['Scope', 'Test Location', 'Files', 'Test Scenarios', 'Coverage Requirements'];
const DEPLOYMENT = ['4.1 Environment Variables', '4.2 Migrations', '4.3 Feature Flags'];

/** A `low` complexity plan that creates more source files than this gets a warning. */
export const LOW_COMPLEXITY_MAX_SOURCE_FILES = 5;

const TEST_DIR = /(^|\/)(__tests__|__mocks__|tests?|specs?|e2e|fixtures)\//;
const TEST_FILE = /(\.(test|spec)\.[^/]+|_test\.[^/]+|(^|\/)test_[^/]+\.py)$/;
const DOC_FILE = /\.(md|mdx|markdown|txt|rst|adoc)$/i;

/** True for test files and test-only folders' contents, by common naming conventions. */
export const isTestPath = (p) => TEST_DIR.test(p) || TEST_FILE.test(p);

/** A source file: not a test file and not a documentation file. */
const isSourcePath = (p) => !isTestPath(p) && !DOC_FILE.test(p);

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
const ISSUE_CELL = /^\[([\w.-]+\/[\w.-]+)#(\d+)\]\((https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+))\)$/;

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/**
 * Split a Markdown document into a heading tree. Each node holds the body
 * lines that sit between its heading and its first child heading. Lines
 * inside fenced code blocks are marked `fenced` and never start headings.
 */
export function parseDocument(markdown) {
  const lines = String(markdown)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((text, i) => ({ text, no: i + 1, fenced: false }));

  let fence = null;
  let fenceLine = 0;
  for (const line of lines) {
    const marker = line.text.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      line.fenced = true;
      const close = line.text.match(/^\s*(`{3,}|~{3,})\s*$/);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
    } else if (marker) {
      fence = marker[1];
      fenceLine = line.no;
      line.fenced = true;
    }
  }

  const root = { level: 0, text: '', no: 1, body: [], children: [] };
  const stack = [root];
  for (const line of lines) {
    const heading = !line.fenced && line.text.match(/^(#{1,6})\s+(.+?)\s*$/);
    if (heading) {
      const node = { level: heading[1].length, text: heading[2], no: line.no, body: [], children: [] };
      while (stack.at(-1).level >= node.level) stack.pop();
      stack.at(-1).children.push(node);
      stack.push(node);
    } else {
      stack.at(-1).body.push(line);
    }
  }
  return { root, lines, unclosedFence: fence ? fenceLine : null };
}

const isListItem = (text) => /^([-*+]|\d+[.)])\s/.test(text.trim());

/** Group body lines into blocks: table, list, label, none, code, paragraph. */
export function splitBlocks(bodyLines) {
  const blocks = [];
  let i = 0;
  const blank = (k) => bodyLines[k].text.trim() === '' && !bodyLines[k].fenced;
  while (i < bodyLines.length) {
    const line = bodyLines[i];
    const text = line.text.trim();
    if (blank(i)) {
      i++;
      continue;
    }
    const start = i;
    let kind;
    if (line.fenced) {
      kind = 'code';
      while (i < bodyLines.length && bodyLines[i].fenced) i++;
    } else if (text.startsWith('|')) {
      kind = 'table';
      while (i < bodyLines.length && !bodyLines[i].fenced && bodyLines[i].text.trim().startsWith('|')) i++;
    } else if (isListItem(text)) {
      kind = 'list';
      while (i < bodyLines.length) {
        if (!blank(i)) {
          i++;
          continue;
        }
        let next = i;
        while (next < bodyLines.length && blank(next)) next++;
        const follow = bodyLines[next];
        if (follow && (follow.fenced || isListItem(follow.text) || /^\s/.test(follow.text))) i = next;
        else break;
      }
    } else {
      kind = text === NONE ? 'none' : /^\*\*[^*]+\*\*$/.test(text) ? 'label' : 'paragraph';
      i++;
      if (kind === 'paragraph') while (i < bodyLines.length && !blank(i) && !bodyLines[i].fenced) i++;
    }
    const blockLines = bodyLines.slice(start, i);
    const block = { kind, no: line.no, lines: blockLines };
    if (kind === 'label') block.name = text.slice(2, -2);
    blocks.push(block);
  }
  return blocks;
}

/** Split one table row into trimmed cells, honouring `\|` escapes. */
export function splitRow(text) {
  let s = text.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cell = '';
  for (let k = 0; k < s.length; k++) {
    if (s[k] === '\\' && s[k + 1] === '|') {
      cell += '|';
      k++;
    } else if (s[k] === '|') {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += s[k];
    }
  }
  cells.push(cell.trim());
  return cells;
}

const SEPARATOR = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/;

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

export class Report {
  constructor() {
    this.errors = [];
    this.warnings = [];
  }
  error(line, message) {
    this.errors.push({ line, message });
  }
  warn(line, message) {
    this.warnings.push({ line, message });
  }
}

export const sameList = (a, b) => a.length === b.length && a.every((x, k) => x === b[k]);

/** Sequential reader over a node's body blocks. `where` names the section in messages. */
export function reader(node, report, where) {
  const blocks = splitBlocks(node.body);
  let i = 0;

  function take(expected) {
    const block = blocks[i];
    if (!block) {
      report.error(node.no, `${where}: missing ${expected}`);
      return null;
    }
    i++;
    return block;
  }

  function parseTable(block, columns) {
    const [head, separator, ...rest] = block.lines;
    const header = splitRow(head.text);
    if (!separator || !SEPARATOR.test(separator.text.trim())) {
      report.error(block.no, `${where}: table is missing its |---| separator row`);
      return null;
    }
    if (!sameList(header, columns)) {
      report.error(block.no, `${where}: table header must be | ${columns.join(' | ')} |, found | ${header.join(' | ')} |`);
      return null;
    }
    const rows = [];
    for (const line of rest) {
      const cells = splitRow(line.text);
      if (cells.length !== columns.length) {
        report.error(line.no, `${where}: row has ${cells.length} cells, expected ${columns.length}`);
        continue;
      }
      const row = { no: line.no };
      columns.forEach((c, k) => {
        row[c] = cells[k];
        if (cells[k] === '') report.error(line.no, `${where}: empty "${c}" cell; use ${NONE} when there is nothing to record`);
      });
      rows.push(row);
    }
    if (rows.length === 0) report.error(block.no, `${where}: table has no rows; use ${NONE} instead of an empty table`);
    return rows;
  }

  return {
    /** A list table. With allowNone, `_None_` yields []. Returns rows or null. */
    table(columns, { allowNone = false, single = false } = {}) {
      const block = take(`a table | ${columns.join(' | ')} |`);
      if (!block) return null;
      if (allowNone && block.kind === 'none') return [];
      if (block.kind !== 'table') {
        report.error(block.no, `${where}: expected a table | ${columns.join(' | ')} |${allowNone ? ` or ${NONE}` : ''}`);
        return null;
      }
      const rows = parseTable(block, columns);
      if (rows && single && rows.length !== 1) report.error(block.no, `${where}: table must have exactly one row`);
      return rows;
    },

    /** A | Field | Value | table with exactly these field rows, in order. */
    fields(names, { optional = [] } = {}) {
      const block = take('a | Field | Value | table');
      if (!block) return null;
      if (block.kind !== 'table') {
        report.error(block.no, `${where}: expected a | Field | Value | table`);
        return null;
      }
      const rows = parseTable(block, ['Field', 'Value']);
      if (!rows) return null;
      const found = [];
      const values = {};
      for (const row of rows) {
        const name = row.Field.match(/^\*\*(.+)\*\*$/);
        if (!name) {
          report.error(row.no, `${where}: field name "${row.Field}" must be bold, like **Name**`);
          continue;
        }
        found.push(name[1]);
        values[name[1]] = { value: row.Value, no: row.no };
      }
      const allowed = [...names, ...optional];
      const expected = allowed.filter((n) => names.includes(n) || found.includes(n));
      if (!sameList(found, expected)) {
        report.error(block.no, `${where}: fields must be ${expected.map((n) => `**${n}**`).join(', ')} in that order; found ${found.map((n) => `**${n}**`).join(', ') || 'none'}`);
      }
      return values;
    },

    label(name) {
      const block = take(`the **${name}** label`);
      if (block && !(block.kind === 'label' && block.name === name)) {
        report.error(block.no, `${where}: expected the **${name}** label on its own line`);
      }
    },

    /** Free prose: paragraphs, lists, code. Returns 'none', 'content', or null. */
    prose({ allowNone = true } = {}) {
      const block = take('content');
      if (!block) return null;
      if (block.kind === 'none') {
        if (!allowNone) report.error(block.no, `${where}: cannot be ${NONE}`);
        return 'none';
      }
      if (block.kind === 'table' || block.kind === 'label') {
        report.error(block.no, `${where}: expected prose${allowNone ? ` or ${NONE}` : ''}, found a ${block.kind}`);
        return null;
      }
      while (blocks[i] && ['paragraph', 'list', 'code'].includes(blocks[i].kind)) i++;
      return 'content';
    },

    /** A bullet list or `_None_`. Returns the list block, 'none', or null. */
    list({ allowNone = true } = {}) {
      const block = take('a list');
      if (!block) return null;
      if (block.kind === 'none' && allowNone) return 'none';
      if (block.kind !== 'list') {
        report.error(block.no, `${where}: expected a list${allowNone ? ` or ${NONE}` : ''}`);
        return null;
      }
      return block;
    },

    end() {
      if (blocks[i]) report.error(blocks[i].no, `${where}: unexpected ${blocks[i].kind} block; follow the template exactly`);
    },
  };
}

export function oneOf(report, value, allowed, no, label) {
  if (!allowed.includes(value)) report.error(no, `${label} must be one of ${allowed.join(', ')}; found "${value}"`);
  return allowed.includes(value);
}

/** Extract backticked items from a cell; `_None_` yields []. */
export function codeItems(report, value, no, label) {
  if (value === NONE) return [];
  const items = [...value.matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
  const rest = value.replace(/`[^`]+`/g, '').replace(/[,\s→]/g, '');
  if (rest !== '' || items.length === 0) {
    report.error(no, `${label}: wrap each item in backticks and separate items with commas, or use ${NONE}`);
  }
  return items;
}

export function checkPath(report, p, no, label) {
  if (/[*?[\]{}]/.test(p)) report.error(no, `${label}: "${p}" is a pattern; list concrete file paths only`);
  else if (p.endsWith('/')) report.error(no, `${label}: "${p}" is a directory; list concrete file paths only`);
  else if (p.startsWith('./') || p.startsWith('/') || p.includes('\\')) {
    report.error(no, `${label}: "${p}" must be repository-relative with forward slashes and no leading ./ or /`);
  }
}

export function children(report, node, names, where) {
  const found = node.children.map((c) => c.text);
  if (!sameList(found, names)) {
    report.error(node.no, `${where}: subsections must be ${names.map((n) => `"${n}"`).join(', ')} in that order; found ${found.map((n) => `"${n}"`).join(', ') || 'none'}`);
  }
  const map = {};
  for (const child of node.children) map[child.text] = child;
  return map;
}

export function noBody(report, node, where) {
  const blocks = splitBlocks(node.body);
  if (blocks.length) report.error(blocks[0].no, `${where}: put content inside its subsections, not directly under the heading`);
}

export function leaf(report, node, where) {
  if (node.children.length) report.error(node.children[0].no, `${where}: unexpected heading "${node.children[0].text}"`);
}

// ---------------------------------------------------------------------------
// Section validators
// ---------------------------------------------------------------------------

function validateHeader(report, h1, meta) {
  const r = reader(h1, report, 'Header');
  const f = r.fields(HEADER_FIELDS, { optional: ['GitHub Issue'] });
  r.end();
  if (!f) return;
  const v = (n) => f[n]?.value;
  const at = (n) => f[n]?.no ?? h1.no;

  if (f['Plan ID'] && !/^PLAN-\d{8}-\d{3}$/.test(v('Plan ID'))) report.error(at('Plan ID'), 'Plan ID must look like PLAN-YYYYMMDD-XXX');
  if (f.Slug) {
    const prefix = `${v('Plan ID')}-`;
    if (!v('Slug').startsWith(prefix) || !KEBAB.test(v('Slug').slice(prefix.length))) {
      report.error(at('Slug'), 'Slug must be the Plan ID followed by a kebab-case feature slug');
    }
  }
  if (f.Feature && !KEBAB.test(v('Feature'))) report.error(at('Feature'), 'Feature must be the kebab-case feature_id');
  if (f.Version && !/^\d+\.\d+$/.test(v('Version'))) report.error(at('Version'), 'Version must look like 0.1');
  if (f.Status) oneOf(report, v('Status'), ENUMS.status, at('Status'), 'Status');
  if (f.Created && !ISO_8601.test(v('Created'))) report.error(at('Created'), 'Created must be an ISO 8601 timestamp, e.g. 2026-11-13T15:04:00Z');
  if (f['Source Artifacts']) codeItems(report, v('Source Artifacts'), at('Source Artifacts'), 'Source Artifacts');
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
  meta.version = v('Version') ?? null;
  meta.status = v('Status') ?? null;
}

function validateAnalysis(report, node, plan) {
  noBody(report, node, '1. Analysis');
  const s = children(report, node, ANALYSIS, '1. Analysis');
  for (const child of node.children) leaf(report, child, child.text);

  if (s['1.1 Summary']) {
    const r = reader(s['1.1 Summary'], report, '1.1 Summary');
    r.prose({ allowNone: false });
    r.end();
  }
  if (s['1.2 Complexity']) {
    const r = reader(s['1.2 Complexity'], report, '1.2 Complexity');
    const rows = r.table(['Complexity', 'Estimated Effort'], { single: true });
    for (const row of rows ?? []) {
      if (oneOf(report, row.Complexity, ENUMS.complexity, row.no, 'Complexity')) plan.complexity = { value: row.Complexity, no: row.no };
      oneOf(report, row['Estimated Effort'], ENUMS.effort, row.no, 'Estimated Effort');
    }
    r.end();
  }
  if (s['1.3 Impacted Areas']) {
    const r = reader(s['1.3 Impacted Areas'], report, '1.3 Impacted Areas');
    for (const row of r.table(['Area', 'Description', 'Files'], { allowNone: true }) ?? []) {
      oneOf(report, row.Area, ENUMS.area, row.no, 'Impacted area');
      if (row.Files !== NONE && !row.Files.includes('`')) report.error(row.no, 'Impacted area Files: wrap each path or pattern in backticks');
      for (const m of row.Files.matchAll(/`([^`]+)`/g)) plan.impacted.push(m[1].trim());
    }
    r.end();
  }
  if (s['1.4 Dependencies']) {
    const r = reader(s['1.4 Dependencies'], report, '1.4 Dependencies');
    for (const row of r.table(['Kind', 'Dependency'], { allowNone: true }) ?? []) {
      oneOf(report, row.Kind, ENUMS.dependencyKind, row.no, 'Dependency kind');
    }
    r.end();
  }
  if (s['1.5 Risks']) {
    const r = reader(s['1.5 Risks'], report, '1.5 Risks');
    for (const row of r.table(['Risk', 'Severity', 'Mitigation'], { allowNone: true }) ?? []) {
      oneOf(report, row.Severity, ENUMS.severity, row.no, 'Risk severity');
    }
    r.end();
  }
  if (s['1.6 Breaking Changes']) {
    const node16 = s['1.6 Breaking Changes'];
    const r = reader(node16, report, '1.6 Breaking Changes');
    const rows = r.table(['Has Breaking Changes', 'Migration Required'], { single: true });
    r.label('Details');
    const details = r.list();
    r.end();
    const row = rows?.[0];
    if (row) {
      const has = oneOf(report, row['Has Breaking Changes'], ENUMS.yesNo, row.no, 'Has Breaking Changes') && row['Has Breaking Changes'] === 'Yes';
      oneOf(report, row['Migration Required'], ENUMS.yesNo, row.no, 'Migration Required');
      if (details && has !== (details !== 'none')) {
        report.error(row.no, `1.6 Breaking Changes: Details must list the changes when Has Breaking Changes is Yes, and be ${NONE} when it is No`);
      }
    }
  }
}

function validateFiles(report, node, where, task, { qa }) {
  const r = reader(node, report, where);
  const rows = r.table(['Change', 'Path'], { allowNone: true });
  r.end();
  if (rows && rows.length === 0 && !qa) report.warn(node.no, `${where}: a dev task with no file changes is probably not concrete enough`);
  const seen = new Set();
  for (const row of rows ?? []) {
    oneOf(report, row.Change, ENUMS.fileChange, row.no, `${where} change`);
    const m = row.Path.match(/^`([^`]+)`$/);
    if (!m) {
      report.error(row.no, `${where}: Path must be one file path in backticks`);
      continue;
    }
    const p = m[1].trim();
    checkPath(report, p, row.no, where);
    if (isAgentsMdPath(p)) {
      report.error(row.no, `${where}: "${p}" is an AGENTS.md file; the exec-agents-md stage owns AGENTS.md upkeep, so leave it out of task Files`);
    }
    if (seen.has(p)) report.error(row.no, `${where}: "${p}" is listed more than once for this task`);
    seen.add(p);
    task.files.push({ change: row.Change, path: p, no: row.no });
  }
}

/** Parse a dev task's optional **New Folders** row into [{ path, no }]; reports format errors. */
function readNewFolders(report, field, label) {
  const { value, no } = field;
  if (value === NONE) {
    report.error(no, `${label}: cannot be ${NONE}; omit the **New Folders** row when the task creates no folder`);
    return [];
  }
  const folders = [];
  for (const p of codeItems(report, value, no, label)) {
    if (/[*?[\]{}]/.test(p)) report.error(no, `${label}: "${p}" is a pattern; list concrete folder paths only`);
    else if (p.endsWith('/')) report.error(no, `${label}: "${p}" must not end with a slash`);
    else if (p.startsWith('./') || p.startsWith('/') || p.includes('\\')) {
      report.error(no, `${label}: "${p}" must be repository-relative with forward slashes and no leading ./ or /`);
    } else folders.push({ path: p, no });
  }
  return folders;
}

function validateDevTask(report, node, task) {
  const where = task.id;
  const r = reader(node, report, where);
  const rows = r.table(['Type', 'Priority', 'Effort', 'Agent', 'Depends On', 'Must Complete First'], { single: true });
  r.end();
  const row = rows?.[0];
  if (row) {
    oneOf(report, row.Type, ENUMS.devType, row.no, `${where} Type`);
    oneOf(report, row.Priority, ENUMS.priority, row.no, `${where} Priority`);
    oneOf(report, row.Effort, ENUMS.taskEffort, row.no, `${where} Effort`);
    if (row.Agent === NONE) report.error(row.no, `${where} Agent: name an available agent or use auto`);
    task.dependsOn = codeItems(report, row['Depends On'], row.no, `${where} Depends On`);
    task.dependsOnLine = row.no;
    oneOf(report, row['Must Complete First'], ENUMS.yesNo, row.no, `${where} Must Complete First`);
  }

  const p = children(report, node, DEV_PARTS, where);
  for (const child of node.children) leaf(report, child, `${where} ${child.text}`);
  let newFolders = [];
  if (p.Context) {
    const c = reader(p.Context, report, `${where} Context`);
    const f = c.fields(['Relevant Files', 'Patterns to Follow', 'Related Docs'], { optional: ['New Folders'] });
    c.end();
    if (f?.['Relevant Files']) codeItems(report, f['Relevant Files'].value, f['Relevant Files'].no, `${where} Relevant Files`);
    if (f?.['Related Docs']) codeItems(report, f['Related Docs'].value, f['Related Docs'].no, `${where} Related Docs`);
    if (f?.['New Folders']) newFolders = readNewFolders(report, f['New Folders'], `${where} New Folders`);
  }
  if (p.Instructions) {
    const c = reader(p.Instructions, report, `${where} Instructions`);
    c.prose({ allowNone: false });
    c.end();
  }
  if (p.Files) validateFiles(report, p.Files, `${where} Files`, task, { qa: false });
  for (const folder of newFolders) {
    const created = task.files.some((file) => file.change === 'create' && file.path.startsWith(`${folder.path}/`));
    if (!created) report.error(folder.no, `"${folder.path}" is not created by ${task.id}; New Folders lists only folders this task creates`);
  }
  task.newFolders = newFolders.map((folder) => folder.path);
  if (p['Acceptance Criteria']) {
    const c = reader(p['Acceptance Criteria'], report, `${where} Acceptance Criteria`);
    const list = c.list({ allowNone: false });
    c.end();
    if (list && list !== 'none') {
      for (const line of list.lines) {
        if (line.fenced || line.text.trim() === '' || /^\s/.test(line.text)) continue;
        if (!/^- \[[ x]\] \S/.test(line.text)) report.error(line.no, `${where} Acceptance Criteria: every item must be a "- [ ] " checkbox`);
      }
    }
  }
  if (p.Notes) {
    const c = reader(p.Notes, report, `${where} Notes`);
    c.prose();
    c.end();
  }
}

function validateQaTask(report, node, task) {
  const where = task.id;
  const r = reader(node, report, where);
  const rows = r.table(['Type', 'Priority', 'Agent', 'Depends On'], { single: true });
  r.end();
  const row = rows?.[0];
  if (row) {
    oneOf(report, row.Type, ENUMS.qaType, row.no, `${where} Type`);
    oneOf(report, row.Priority, ENUMS.priority, row.no, `${where} Priority`);
    if (row.Agent === NONE) report.error(row.no, `${where} Agent: name an available agent or use auto`);
    task.dependsOn = codeItems(report, row['Depends On'], row.no, `${where} Depends On`);
    task.dependsOnLine = row.no;
  }

  const p = children(report, node, QA_PARTS, where);
  for (const child of node.children) if (child.text !== 'Test Scenarios') leaf(report, child, `${where} ${child.text}`);
  if (p.Scope) {
    const c = reader(p.Scope, report, `${where} Scope`);
    const f = c.fields(['Description', 'Components Under Test']);
    c.end();
    if (f?.['Components Under Test']) codeItems(report, f['Components Under Test'].value, f['Components Under Test'].no, `${where} Components Under Test`);
  }
  if (p['Test Location']) {
    const c = reader(p['Test Location'], report, `${where} Test Location`);
    const f = c.fields(['Directories', 'Filename Pattern']);
    c.end();
    if (f?.Directories) {
      for (const dir of codeItems(report, f.Directories.value, f.Directories.no, `${where} Directories`)) {
        task.testDirs.push({ path: dir, no: f.Directories.no });
      }
    }
  }
  if (p.Files) validateFiles(report, p.Files, `${where} Files`, task, { qa: true });
  if (p['Test Scenarios']) {
    const ts = p['Test Scenarios'];
    noBody(report, ts, `${where} Test Scenarios`);
    if (ts.children.length === 0) report.error(ts.no, `${where} Test Scenarios: add at least one ##### ${task.id}-S01 scenario`);
    ts.children.forEach((sc, k) => {
      const m = sc.text.match(/^(QA-\d{3})-S(\d{2}): \S/);
      const expected = `${task.id}-S${String(k + 1).padStart(2, '0')}`;
      if (sc.level !== 5 || !m || `${m[1]}-S${m[2]}` !== expected) {
        report.error(sc.no, `${where} Test Scenarios: expected "##### ${expected}: {name}", found "${'#'.repeat(sc.level)} ${sc.text}"`);
      }
      leaf(report, sc, expected);
      const c = reader(sc, report, expected);
      const f = c.fields(['Type', 'Given', 'When', 'Then', 'Inputs', 'Expected Outputs']);
      c.end();
      if (f?.Type) oneOf(report, f.Type.value, ENUMS.scenarioType, f.Type.no, `${expected} Type`);
      task.scenarios.push(expected);
    });
  }
  if (p['Coverage Requirements']) {
    const c = reader(p['Coverage Requirements'], report, `${where} Coverage Requirements`);
    c.fields(['Minimum Coverage', 'Critical Paths']);
    c.end();
  }
}

function validateTasks(report, node, prefix, validateOne, { allowNone }) {
  const tasks = [];
  const blocks = splitBlocks(node.body);
  if (node.children.length === 0) {
    if (allowNone && blocks.length === 1 && blocks[0].kind === 'none') return tasks;
    report.error(node.no, `${node.text}: ${allowNone ? `add ### ${prefix}-001 tasks or write ${NONE}` : `add at least one ### ${prefix}-001 task`}`);
    return tasks;
  }
  noBody(report, node, node.text);
  node.children.forEach((child, k) => {
    const id = `${prefix}-${String(k + 1).padStart(3, '0')}`;
    const m = child.text.match(new RegExp(`^(${prefix}-\\d{3}): (.+)$`));
    if (child.level !== 3 || !m || m[1] !== id) {
      report.error(child.no, `${node.text}: expected "### ${id}: {title}", found "${'#'.repeat(child.level)} ${child.text}"`);
    }
    const task = { id, no: child.no, dependsOn: [], files: [], scenarios: [], newFolders: [], testDirs: [] };
    validateOne(report, child, task);
    tasks.push(task);
  });
  return tasks;
}

function validateDeployment(report, node, plan) {
  noBody(report, node, '4. Deployment');
  const s = children(report, node, DEPLOYMENT, '4. Deployment');
  for (const child of node.children) leaf(report, child, child.text);

  if (s['4.1 Environment Variables']) {
    const r = reader(s['4.1 Environment Variables'], report, '4.1 Environment Variables');
    for (const row of r.table(['Change', 'Name', 'Description', 'Required', 'Default'], { allowNone: true }) ?? []) {
      oneOf(report, row.Change, ENUMS.envChange, row.no, 'Environment variable change');
      oneOf(report, row.Required, ENUMS.yesNo, row.no, 'Environment variable Required');
      if (!/^`[^`]+`$/.test(row.Name)) report.error(row.no, 'Environment variable Name must be one name in backticks');
    }
    r.end();
  }
  if (s['4.2 Migrations']) {
    const node42 = s['4.2 Migrations'];
    const r = reader(node42, report, '4.2 Migrations');
    const f = r.fields(['Required', 'Type', 'Scripts', 'Rollback Scripts']);
    r.label('Notes');
    r.prose();
    r.end();
    if (f?.Required && f.Type && f.Scripts && f['Rollback Scripts']) {
      oneOf(report, f.Required.value, ENUMS.yesNo, f.Required.no, 'Migrations Required');
      oneOf(report, f.Type.value, ENUMS.migrationType, f.Type.no, 'Migrations Type');
      const scripts = codeItems(report, f.Scripts.value, f.Scripts.no, 'Migrations Scripts');
      const rollbacks = codeItems(report, f['Rollback Scripts'].value, f['Rollback Scripts'].no, 'Migrations Rollback Scripts');
      if ((f.Required.value === 'Yes') !== scripts.length > 0) {
        report.error(f.Required.no, 'Migrations Required must be Yes exactly when Scripts lists migration files');
      }
      for (const [list, no] of [[scripts, f.Scripts.no], [rollbacks, f['Rollback Scripts'].no]]) {
        for (const p of list) if (!plan.allPaths.has(p)) report.error(no, `Migration script "${p}" must also appear in the Files table of the task that writes it`);
      }
    }
  }
  if (s['4.3 Feature Flags']) {
    const node43 = s['4.3 Feature Flags'];
    const r = reader(node43, report, '4.3 Feature Flags');
    const f = r.fields(['Required']);
    r.label('Flags');
    const flags = r.table(['Name', 'Description', 'Default State'], { allowNone: true });
    r.end();
    for (const row of flags ?? []) oneOf(report, row['Default State'], ENUMS.flagState, row.no, 'Feature flag Default State');
    if (f?.Required && flags) {
      oneOf(report, f.Required.value, ENUMS.yesNo, f.Required.no, 'Feature Flags Required');
      if ((f.Required.value === 'Yes') !== flags.length > 0) {
        report.error(f.Required.no, 'Feature Flags Required must be Yes exactly when Flags lists runtime flags');
      }
    }
  }
}

function validateExecutionOrder(report, node, plan) {
  leaf(report, node, '5. Execution Order');
  const r = reader(node, report, '5. Execution Order');
  const rows = r.table(['Phase', 'Name', 'Tasks', 'Parallel']);
  r.end();
  const placed = new Map();
  (rows ?? []).forEach((row, k) => {
    if (row.Phase !== String(k + 1)) report.error(row.no, `Execution Order: phases must be numbered 1, 2, 3, …; expected ${k + 1}, found "${row.Phase}"`);
    oneOf(report, row.Parallel, ENUMS.yesNo, row.no, 'Execution Order Parallel');
    for (const id of codeItems(report, row.Tasks, row.no, `Execution Order phase ${row.Phase} Tasks`)) {
      if (!plan.ids.has(id)) report.error(row.no, `Execution Order references unknown task ${id}`);
      else if (placed.has(id)) report.error(row.no, `Execution Order lists ${id} in more than one phase`);
      placed.set(id, row.no);
    }
  });
  if (rows) {
    for (const id of plan.ids) if (!placed.has(id)) report.warn(node.no, `Execution Order does not schedule ${id}`);
  }
}

function validateSummary(report, node, plan, meta) {
  leaf(report, node, '6. Summary');
  const r = reader(node, report, '6. Summary');
  const f = r.fields(['Total Dev Tasks', 'Total QA Tasks', 'Critical Path', 'Estimated Total Effort', 'Ready for Implementation']);
  r.label('Blockers');
  r.list();
  r.end();
  if (!f) return;
  const check = (name, actual) => {
    if (f[name] && f[name].value !== String(actual)) report.error(f[name].no, `${name} is ${f[name].value} but the plan has ${actual}`);
  };
  check('Total Dev Tasks', plan.dev.length);
  check('Total QA Tasks', plan.qa.length);
  if (f['Critical Path']) {
    for (const id of codeItems(report, f['Critical Path'].value, f['Critical Path'].no, 'Critical Path')) {
      if (!plan.ids.has(id)) report.error(f['Critical Path'].no, `Critical Path references unknown task ${id}`);
    }
  }
  if (f['Estimated Total Effort']) oneOf(report, f['Estimated Total Effort'].value, ENUMS.effort, f['Estimated Total Effort'].no, 'Estimated Total Effort');
  if (f['Ready for Implementation']) {
    const ready = f['Ready for Implementation'];
    if (oneOf(report, ready.value, ENUMS.yesNo, ready.no, 'Ready for Implementation') && meta.status) {
      const expected = ready.value === 'Yes' ? 'Ready' : 'Draft';
      if (meta.status !== expected) report.error(ready.no, `Header Status must be ${expected} when Ready for Implementation is ${ready.value}`);
    }
  }
}

export function checkPlaceholders(report, lines) {
  for (const line of lines) {
    if (line.fenced) continue;
    const text = line.text.replace(/`[^`]*`/g, '');
    const m = text.match(/\{[^{}\n]+\}/);
    if (m) report.error(line.no, `template placeholder ${m[0]} was not replaced`);
  }
}

/**
 * FR-7 lint: warn once per non-root folder whose AGENTS.md applies to a declared
 * file (task Files and QA Test Location directories) but which 1.3 Impacted Areas
 * does not mention. Warnings only; chain errors become warnings too.
 */
function lintAgentsMd(report, repoRoot, tasks, impacted) {
  const declared = [];
  for (const task of tasks) {
    for (const file of task.files) declared.push({ path: file.path, chainPath: file.path, no: file.no });
    for (const dir of task.testDirs) {
      declared.push({ path: dir.path, chainPath: dir.path.endsWith('/') ? dir.path : `${dir.path}/`, no: dir.no });
    }
  }
  declared.sort((a, b) => a.no - b.no);
  const mentioned = (folder) => impacted.some((item) => item === folder || item.startsWith(`${folder}/`));
  const warned = new Set();
  for (const entry of declared) {
    let chain;
    try {
      chain = agentsMdChain(repoRoot, [entry.chainPath]);
    } catch (err) {
      report.warn(entry.no, `cannot resolve the AGENTS.md chain for "${entry.path}": ${err.message}`);
      continue;
    }
    for (const doc of chain) {
      if (doc === 'AGENTS.md') continue;
      const folder = doc.slice(0, -'/AGENTS.md'.length);
      if (warned.has(folder) || mentioned(folder)) continue;
      warned.add(folder);
      report.warn(entry.no, `"${folder}/AGENTS.md" applies to ${entry.path}, but ${folder} does not appear in 1.3 Impacted Areas`);
    }
  }
}

/**
 * Proportionality lint (warnings only) for `low` complexity plans: too many new
 * source files, or a new source folder. Test files (every QA task file, plus
 * dev task files named like tests) and documentation files are not counted.
 */
function lintProportionality(report, complexity, dev, repoRoot) {
  if (complexity?.value !== 'low') return;
  const created = [];
  for (const task of dev) {
    for (const file of task.files) {
      if (file.change === 'create' && isSourcePath(file.path)) created.push({ ...file, task: task.id });
    }
  }
  if (created.length > LOW_COMPLEXITY_MAX_SOURCE_FILES) {
    report.warn(
      complexity.no,
      `Complexity is low but the plan creates ${created.length} source files (test files excluded), more than ${LOW_COMPLEXITY_MAX_SOURCE_FILES}; return to the minimal design, justify each extra file in its task Notes, or raise the complexity`,
    );
  }

  const warned = new Set();
  const warnFolder = (folder, taskId, no) => {
    if (warned.has(folder)) return;
    warned.add(folder);
    report.warn(no, `Complexity is low but ${taskId} creates the new source folder "${folder}"; reuse an existing folder, justify the new one in the task Notes, or raise the complexity`);
  };
  for (const task of dev) {
    for (const folder of task.newFolders) if (!isTestPath(`${folder}/`)) warnFolder(folder, task.id, task.no);
  }
  if (!repoRoot) return;
  for (const file of created) {
    const segs = file.path.split('/');
    if (segs.length < 2 || segs.some((s) => s === '' || s === '.' || s === '..')) continue;
    // The topmost ancestor folder that does not exist yet is the new folder.
    for (let depth = 1; depth < segs.length; depth++) {
      const folder = segs.slice(0, depth).join('/');
      if (!existsSync(path.join(repoRoot, ...segs.slice(0, depth)))) {
        warnFolder(folder, file.task, file.no);
        break;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

/**
 * Validate plan Markdown. Returns { valid, errors, warnings, meta }.
 * With `repoRoot`, also runs the AGENTS.md lint against that checkout (warnings only).
 */
export function validatePlanMd(markdown, { repoRoot } = {}) {
  return analyzePlanMd(markdown, { repoRoot }).result;
}

/**
 * Validate plan Markdown and also return what other skills need to
 * cross-reference it: every task with its files and scenario IDs.
 * Returns { valid, errors, warnings, meta, tasks: { dev, qa } }.
 */
export function indexPlanMd(markdown) {
  const { result, dev, qa } = analyzePlanMd(markdown);
  const pick = (t) => ({ id: t.id, files: t.files.map((f) => ({ change: f.change, path: f.path })), scenarios: [...t.scenarios] });
  const pickDev = (t) => ({ ...pick(t), new_folders: [...t.newFolders] });
  return { ...result, tasks: { dev: dev.map(pickDev), qa: qa.map(pick) } };
}

function analyzePlanMd(markdown, { repoRoot } = {}) {
  const report = new Report();
  const meta = { title: null, plan_id: null, feature: null, version: null, status: null, issue_url: null, dev_tasks: 0, qa_tasks: 0 };
  const { root, lines, unclosedFence } = parseDocument(markdown);
  const finish = () => {
    report.errors.sort((a, b) => a.line - b.line);
    report.warnings.sort((a, b) => a.line - b.line);
    return { valid: report.errors.length === 0, errors: report.errors, warnings: report.warnings, meta };
  };
  let dev = [];
  let qa = [];
  const analysis = { impacted: [], complexity: null };

  if (unclosedFence) report.error(unclosedFence, 'code fence is never closed');
  checkPlaceholders(report, lines);

  const stray = splitBlocks(root.body);
  if (stray.length) report.error(stray[0].no, 'nothing may come before the "# Plan:" title');
  const h1 = root.children[0];
  if (!h1 || h1.level !== 1) {
    report.error(1, 'the first heading must be "# Plan: {subject} — {what this plan does}"');
    return { result: finish(), dev, qa };
  }
  for (const extra of root.children.slice(1)) report.error(extra.no, `unexpected heading "${'#'.repeat(extra.level)} ${extra.text}"; there is only one title`);
  const title = h1.text.match(/^Plan: (.+)$/);
  if (!title) report.error(h1.no, 'title must start with "# Plan: "');
  else {
    meta.title = title[1];
    if (!/\S — \S/.test(title[1])) report.error(h1.no, 'title must read "# Plan: {subject} — {what this plan does}" with an em dash');
  }

  // Header: field table, then a --- rule, nothing else.
  const headerBlocks = splitBlocks(h1.body);
  const ruleIndex = headerBlocks.findIndex((b) => b.kind === 'paragraph' && b.lines.length === 1 && b.lines[0].text.trim() === '---');
  if (ruleIndex === -1) report.error(h1.no, 'add a --- rule after the header table');
  validateHeader(report, { ...h1, body: h1.body.filter((l) => l.text.trim() !== '---') }, meta);
  if (ruleIndex !== -1 && ruleIndex !== headerBlocks.length - 1) report.error(headerBlocks[ruleIndex + 1].no, 'nothing may sit between the --- rule and "## 1. Analysis"');

  const sections = children(report, h1, SECTIONS, 'Plan');
  for (const child of h1.children) {
    if (child.level !== 2) report.error(child.no, `"${'#'.repeat(child.level)} ${child.text}" must be a level-2 section heading`);
  }

  if (sections['1. Analysis']) validateAnalysis(report, sections['1. Analysis'], analysis);
  dev = sections['2. Implementation Tasks']
    ? validateTasks(report, sections['2. Implementation Tasks'], 'DEV', validateDevTask, { allowNone: false })
    : [];
  qa = sections['3. QA Tasks'] ? validateTasks(report, sections['3. QA Tasks'], 'QA', validateQaTask, { allowNone: true }) : [];
  meta.dev_tasks = dev.length;
  meta.qa_tasks = qa.length;

  const ids = new Set([...dev, ...qa].map((t) => t.id));
  const devIds = new Set(dev.map((t) => t.id));
  for (const task of [...dev, ...qa]) {
    for (const dep of task.dependsOn) {
      if (!devIds.has(dep)) report.error(task.dependsOnLine, `${task.id} Depends On references ${dep}, which is not an implementation task`);
      else if (dep === task.id) report.error(task.dependsOnLine, `${task.id} cannot depend on itself`);
    }
  }

  const created = new Map();
  const allPaths = new Set();
  for (const task of [...dev, ...qa]) {
    for (const file of task.files) {
      allPaths.add(file.path);
      if (file.change !== 'create') continue;
      if (created.has(file.path)) report.error(file.no, `"${file.path}" is already created by ${created.get(file.path)}; later tasks list it as modify`);
      else created.set(file.path, task.id);
    }
  }

  const plan = { dev, qa, ids, allPaths };
  if (sections['4. Deployment']) validateDeployment(report, sections['4. Deployment'], plan);
  if (sections['5. Execution Order']) validateExecutionOrder(report, sections['5. Execution Order'], plan);
  if (sections['6. Summary']) validateSummary(report, sections['6. Summary'], plan, meta);
  if (repoRoot) lintAgentsMd(report, repoRoot, [...dev, ...qa], analysis.impacted);
  lintProportionality(report, analysis.complexity, dev, repoRoot);
  return { result: finish(), dev, qa };
}

function main(argv) {
  const usage = () => {
    process.stderr.write('usage: validate_plan_md.mjs <plan.md> [--json] [--repo-root <dir>]\n');
    return 2;
  };
  const args = [];
  let json = false;
  let repoRoot;
  for (let k = 0; k < argv.length; k++) {
    if (argv[k] === '--json') json = true;
    else if (argv[k] === '--repo-root') {
      if (repoRoot !== undefined || k + 1 >= argv.length) return usage();
      repoRoot = argv[++k];
    } else args.push(argv[k]);
  }
  if (args.length !== 1 || args[0].startsWith('-')) return usage();
  if (repoRoot !== undefined) {
    let isDir = false;
    try {
      isDir = statSync(repoRoot).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) {
      process.stderr.write(`cannot read repo root ${repoRoot}: not a directory\n`);
      return 2;
    }
  }
  let markdown;
  try {
    markdown = readFileSync(args[0], 'utf8');
  } catch (err) {
    process.stderr.write(`cannot read ${args[0]}: ${err.message}\n`);
    return 2;
  }
  const result = validatePlanMd(markdown, { repoRoot });
  if (json) {
    process.stdout.write(`${JSON.stringify({ file: args[0], ...result }, null, 2)}\n`);
  } else {
    for (const e of result.errors) process.stdout.write(`${args[0]}:${e.line}: error: ${e.message}\n`);
    for (const w of result.warnings) process.stdout.write(`${args[0]}:${w.line}: warning: ${w.message}\n`);
    const { dev_tasks: d, qa_tasks: q } = result.meta;
    process.stdout.write(
      result.valid
        ? `${args[0]}: valid (${d} dev tasks, ${q} QA tasks${result.warnings.length ? `, ${result.warnings.length} warnings` : ''})\n`
        : `${args[0]}: invalid (${result.errors.length} errors)\n`,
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
