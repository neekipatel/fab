#!/usr/bin/env node
/**
 * Read and sync GitHub issue artifacts (public preview API) through `gh api`.
 *
 * Usage:
 *   node issue_artifacts.mjs read     <issue>
 *   node issue_artifacts.mjs get      <issue> [--name prd.md] [--out <file>]
 *   node issue_artifacts.mjs upsert   <issue> --file <path> [--name <name>] [--base <file> | --force]
 *   node issue_artifacts.mjs prd-meta <prd.md>
 *
 * <issue> is an issue URL (https://github.com/owner/repo/issues/27, any
 * trailing path or fragment ignored) or the shorthand owner/repo#27.
 *
 * Every command prints one JSON document on stdout.
 *
 * Exit codes:
 *   0  success
 *   1  usage, auth, network, or unexpected API error
 *   2  the issue exists but the artifacts API is unavailable (404/410)
 *   3  upsert conflict: the remote artifact changed since --base was taken
 *
 * Set GH_BIN to use a different gh executable (the tests use a fake).
 * Zero dependencies; requires Node.js 18+ and an authenticated gh CLI.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXIT = { OK: 0, ERROR: 1, UNAVAILABLE: 2, CONFLICT: 3 };
const PER_PAGE = 100;
const MAX_PAGES = 50;

export class CliError extends Error {
  constructor(message, code = EXIT.ERROR, details = undefined) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

export function parseIssueRef(ref) {
  if (typeof ref !== 'string' || ref.trim() === '') {
    throw new CliError('missing issue reference (URL or owner/repo#number)');
  }
  const value = ref.trim();
  const shorthand = value.match(/^([\w.-]+)\/([\w.-]+)#(\d+)$/);
  if (shorthand) {
    return { host: 'github.com', owner: shorthand[1], repo: shorthand[2], number: Number(shorthand[3]) };
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new CliError(`not an issue URL or owner/repo#number: ${value}`);
  }
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length < 4 || parts[2] !== 'issues' || !/^\d+$/.test(parts[3])) {
    throw new CliError(`not a GitHub issue URL: ${value}`);
  }
  return { host: url.hostname, owner: parts[0], repo: parts[1], number: Number(parts[3]) };
}

export function issueUrl(issue) {
  return `https://${issue.host}/${issue.owner}/${issue.repo}/issues/${issue.number}`;
}

/** Compare bodies ignoring line-ending style and trailing whitespace. */
export function normalizeBody(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').trimEnd();
}

export function sameBody(a, b) {
  return normalizeBody(a) === normalizeBody(b);
}

/**
 * Parse the `| Field | Value |` header table that precedes the first section
 * of a PRD. Returns lowercase field names mapped to raw cell text.
 */
export function parsePrdHeader(markdown) {
  const fields = {};
  for (const line of String(markdown).replace(/\r\n?/g, '\n').split('\n')) {
    if (/^##\s/.test(line) || /^---\s*$/.test(line)) break;
    const row = line.match(/^\|\s*\*\*(.+?)\*\*\s*\|\s*(.*?)\s*\|\s*$/);
    if (row) fields[row[1].trim().toLowerCase()] = row[2];
  }
  return fields;
}

export function extractUrl(cell) {
  if (!cell) return null;
  const link = cell.match(/\]\((https?:\/\/[^\s)]+)\)/);
  if (link) return link[1];
  const bare = cell.match(/https?:\/\/\S+/);
  return bare ? bare[0].replace(/[>)]+$/, '') : null;
}

export function prdMeta(markdown) {
  const fields = parsePrdHeader(markdown);
  const titleMatch = String(markdown).match(/^#\s+PRD:\s*(.+?)\s*$/m);
  const issueCell = fields['github issue'] ?? null;
  return {
    title: titleMatch ? titleMatch[1] : null,
    feature: fields.feature ?? null,
    version: fields.version ?? null,
    status: fields.status ?? null,
    date: fields.date ?? null,
    issue_url: extractUrl(issueCell),
  };
}

/**
 * Decide what an upsert should do. Pure so the conflict rules are testable.
 *   remote: matching artifact or null; local: new body; base: body seen
 *   before editing (or undefined); force: overwrite regardless.
 */
export function planUpsert({ remote, local, base, force }) {
  if (!remote) {
    return { action: base === undefined ? 'created' : 'recreated', write: 'POST' };
  }
  if (sameBody(remote.body, local)) return { action: 'unchanged', write: null };
  if (force) return { action: 'updated', write: 'PATCH' };
  if (base === undefined) {
    return {
      action: 'conflict',
      reason: 'a remote artifact with this name already exists; pass --base <file> with the body you started from, or --force to overwrite it',
    };
  }
  if (!sameBody(remote.body, base)) {
    return { action: 'conflict', reason: 'the remote artifact changed since --base was taken' };
  }
  return { action: 'updated', write: 'PATCH' };
}

// ---------------------------------------------------------------------------
// gh transport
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
  if (result.error) {
    throw new CliError(`could not run ${bin}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const status = Number((result.stderr.match(/HTTP (\d{3})/) || [])[1]) || null;
    let message = result.stderr.trim();
    try {
      message = JSON.parse(result.stdout).message || message;
    } catch {
      /* keep stderr */
    }
    const error = new CliError(`gh api ${method} ${endpoint} failed${status ? ` (HTTP ${status})` : ''}: ${message}`);
    error.status = status;
    throw error;
  }
  const text = result.stdout.trim();
  return text === '' ? null : JSON.parse(text);
}

function paginate(issue, endpoint) {
  const items = [];
  let previousFirst;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const sep = endpoint.includes('?') ? '&' : '?';
    const batch = gh(issue, `${endpoint}${sep}per_page=${PER_PAGE}&page=${page}`);
    if (!Array.isArray(batch)) throw new CliError(`expected a list from ${endpoint}`);
    if (batch.length === 0) break;
    const first = JSON.stringify(batch[0]);
    if (first === previousFirst) break; // endpoint ignores pagination
    previousFirst = first;
    items.push(...batch);
    if (batch.length < PER_PAGE) break;
  }
  return items;
}

function repoPath(issue) {
  return `repos/${issue.owner}/${issue.repo}`;
}

function fetchIssue(issue) {
  const raw = gh(issue, `${repoPath(issue)}/issues/${issue.number}`);
  return {
    repo: `${issue.owner}/${issue.repo}`,
    number: raw.number,
    url: raw.html_url,
    title: raw.title,
    body: raw.body ?? '',
    state: raw.state,
    author: raw.user?.login ?? null,
    labels: (raw.labels || []).map((label) => (typeof label === 'string' ? label : label.name)),
    is_pull_request: Boolean(raw.pull_request),
    created_at: raw.created_at,
    updated_at: raw.updated_at,
  };
}

function fetchComments(issue) {
  return paginate(issue, `${repoPath(issue)}/issues/${issue.number}/comments`).map((c) => ({
    id: c.id,
    author: c.user?.login ?? null,
    author_association: c.author_association ?? null,
    created_at: c.created_at,
    updated_at: c.updated_at,
    url: c.html_url,
    body: c.body ?? '',
  }));
}

function shapeArtifact(a) {
  return {
    number: a.number,
    name: a.name,
    type: a.type ?? null,
    created_at: a.created_at,
    updated_at: a.updated_at,
    updated_by: a.updated_by_actor?.login ?? a.creator?.login ?? null,
    url: a.html_url,
    body: a.body ?? '',
  };
}

function fetchArtifacts(issue) {
  try {
    return paginate(issue, `${repoPath(issue)}/issues/${issue.number}/artifacts`).map(shapeArtifact);
  } catch (error) {
    if (error.status === 404 || error.status === 410) {
      // Distinguish "no such issue" from "artifacts API not available here".
      fetchIssue(issue);
      throw new CliError(
        `the issue exists but the issue artifacts API returned HTTP ${error.status}; it may be unavailable for this repository or account`,
        EXIT.UNAVAILABLE,
      );
    }
    throw error;
  }
}

function findByName(artifacts, name) {
  const matches = artifacts.filter((a) => a.name === name);
  if (matches.length > 1) {
    throw new CliError(
      `found ${matches.length} artifacts named ${name} (numbers ${matches.map((m) => m.number).join(', ')}); resolve the duplicate on GitHub first`,
    );
  }
  return matches[0] ?? null;
}

function withoutBody(artifact) {
  if (!artifact) return null;
  const { body, ...rest } = artifact;
  return rest;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

function parseFlags(argv, allowed) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (!(name in allowed)) throw new CliError(`unknown option --${name}`);
    if (allowed[name] === 'boolean') {
      flags[name] = true;
    } else {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new CliError(`--${name} needs a value`);
      flags[name] = value;
      i += 1;
    }
  }
  return { positional, flags };
}

function readText(file, label) {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    throw new CliError(`cannot read ${label} ${file}: ${error.message}`);
  }
}

export function run(argv) {
  const [command, ...rest] = argv;
  switch (command) {
    case 'read': {
      const { positional } = parseFlags(rest, {});
      const issue = parseIssueRef(positional[0]);
      return {
        issue: fetchIssue(issue),
        comments: fetchComments(issue),
        artifacts: fetchArtifacts(issue),
      };
    }
    case 'get': {
      const { positional, flags } = parseFlags(rest, { name: 'string', out: 'string' });
      const issue = parseIssueRef(positional[0]);
      const name = flags.name || 'prd.md';
      const artifact = findByName(fetchArtifacts(issue), name);
      if (artifact && flags.out) writeFileSync(flags.out, artifact.body);
      return {
        issue_url: issueUrl(issue),
        name,
        found: Boolean(artifact),
        artifact: flags.out ? withoutBody(artifact) : artifact,
        ...(flags.out && artifact ? { written_to: flags.out } : {}),
      };
    }
    case 'upsert': {
      const { positional, flags } = parseFlags(rest, {
        file: 'string', name: 'string', base: 'string', force: 'boolean',
      });
      const issue = parseIssueRef(positional[0]);
      if (!flags.file) throw new CliError('upsert needs --file <path>');
      if (flags.force && flags.base) throw new CliError('use --base or --force, not both');
      const name = flags.name || path.basename(flags.file);
      const local = readText(flags.file, 'file');
      if (normalizeBody(local) === '') throw new CliError(`${flags.file} is empty; refusing to upload`);
      const base = flags.base ? readText(flags.base, 'base') : undefined;

      const remote = findByName(fetchArtifacts(issue), name);
      const plan = planUpsert({ remote, local, base, force: Boolean(flags.force) });
      const endpoint = `${repoPath(issue)}/issues/${issue.number}/artifacts`;

      if (plan.action === 'conflict') {
        throw new CliError(plan.reason, EXIT.CONFLICT, {
          action: 'conflict',
          issue_url: issueUrl(issue),
          name,
          remote: withoutBody(remote),
        });
      }
      let artifact = remote;
      if (plan.write === 'POST') {
        artifact = shapeArtifact(gh(issue, endpoint, { method: 'POST', body: { name, body: local } }));
      } else if (plan.write === 'PATCH') {
        artifact = shapeArtifact(
          gh(issue, `${endpoint}/${remote.number}`, { method: 'PATCH', body: { body: local } }),
        );
      }
      return { action: plan.action, issue_url: issueUrl(issue), name, artifact: withoutBody(artifact) };
    }
    case 'prd-meta': {
      const { positional } = parseFlags(rest, {});
      if (!positional[0]) throw new CliError('prd-meta needs a path to prd.md');
      return { file: positional[0], ...prdMeta(readText(positional[0], 'PRD')) };
    }
    default:
      throw new CliError(
        'usage: issue_artifacts.mjs <read|get|upsert|prd-meta> ... (see the header of this file)',
      );
  }
}

function main() {
  try {
    process.stdout.write(`${JSON.stringify(run(process.argv.slice(2)), null, 2)}\n`);
    process.exitCode = EXIT.OK;
  } catch (error) {
    const code = error instanceof CliError ? error.code : EXIT.ERROR;
    const payload = { error: error.message, exit_code: code, ...(error.details || {}) };
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    process.stderr.write(`error: ${error.message}\n`);
    process.exitCode = code;
  }
}

function isEntryPoint() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isEntryPoint()) main();
