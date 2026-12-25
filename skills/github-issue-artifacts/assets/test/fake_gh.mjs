#!/usr/bin/env node
/**
 * Minimal stand-in for `gh api` used by issue_artifacts.test.mjs.
 *
 * State lives in the JSON file named by FAKE_GH_STATE:
 *   { issue: {...} | null,           // null -> issue 404
 *     comments: [...],
 *     artifacts: [...] | null,       // null -> artifacts API 404
 *     calls: [] }                    // appended: { method, endpoint, body }
 * Errors mimic gh: JSON message on stdout, "gh: ... (HTTP nnn)" on stderr, exit 1.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const stateFile = process.env.FAKE_GH_STATE;
const state = JSON.parse(readFileSync(stateFile, 'utf8'));
const args = process.argv.slice(2);

if (args[0] !== 'api') fail(400, `fake gh only supports "api", got ${args[0]}`);
let method = 'GET';
let endpoint;
let readStdin = false;
for (let i = 1; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--method') method = args[++i];
  else if (arg === '-H' || arg === '--hostname') i += 1;
  else if (arg === '--input') { readStdin = args[++i] === '-'; }
  else if (!arg.startsWith('-')) endpoint = arg;
}
const body = readStdin ? JSON.parse(readFileSync(0, 'utf8')) : undefined;
state.calls = state.calls || [];
state.calls.push({ method, endpoint, ...(body ? { body } : {}) });

const [pathPart, query = ''] = endpoint.split('?');
const params = new URLSearchParams(query);
const perPage = Number(params.get('per_page') || 30);
const page = Number(params.get('page') || 1);
const segments = pathPart.split('/');
// repos/{owner}/{repo}/issues/{n}[/comments|/artifacts[/{number}]]
const tail = segments.slice(5);

function save() {
  writeFileSync(stateFile, JSON.stringify(state, null, 2));
}
function ok(value) {
  save();
  process.stdout.write(JSON.stringify(value));
  process.exit(0);
}
function fail(status, message) {
  if (state) save();
  process.stdout.write(JSON.stringify({ message, status: String(status) }));
  process.stderr.write(`gh: ${message} (HTTP ${status})\n`);
  process.exit(1);
}
function pageOf(list) {
  return list.slice((page - 1) * perPage, page * perPage);
}

if (!state.issue) fail(404, 'Not Found');

if (tail.length === 0 && method === 'GET') ok(state.issue);
if (tail[0] === 'comments' && method === 'GET') ok(pageOf(state.comments || []));
if (tail[0] === 'artifacts') {
  if (state.artifacts === null) fail(404, 'Not Found');
  const now = new Date().toISOString();
  if (tail.length === 1 && method === 'GET') ok(pageOf(state.artifacts));
  if (tail.length === 1 && method === 'POST') {
    const number = state.artifacts.reduce((max, a) => Math.max(max, a.number), 0) + 1;
    const created = {
      id: 1000 + number, number, type: 'generic', name: body.name, body: body.body,
      created_at: now, updated_at: now,
      html_url: `${state.issue.html_url}/artifacts/${number}`,
      creator: { login: 'tester' }, updated_by_actor: { login: 'tester' },
    };
    state.artifacts.push(created);
    ok(created);
  }
  const target = state.artifacts.find((a) => a.number === Number(tail[1]));
  if (!target) fail(404, 'Not Found');
  if (method === 'GET') ok(target);
  if (method === 'PATCH') {
    Object.assign(target, body, { updated_at: now });
    ok(target);
  }
}
fail(404, `fake gh: unhandled ${method} ${endpoint}`);
