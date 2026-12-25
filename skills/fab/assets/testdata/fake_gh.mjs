#!/usr/bin/env node
/**
 * Minimal stand-in for gh, used by fab.test.mjs.
 *
 * State lives in the JSON file named by FAKE_GH_STATE:
 *   { artifacts: [...] | null,    // null -> artifacts API 404
 *     prs: { <branch>: { isDraft } },
 *     issueState: 'open' | 'closed',
 *     failWrites: true,            // POST/PATCH fail with HTTP 500
 *     calls: [] }                 // appended: { args, body }
 *
 * Supports `gh api [--hostname h] --method M -H h <endpoint> [--input -]` for
 * issue artifacts and `gh pr view <branch> --json isDraft --jq .isDraft`.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const stateFile = process.env.FAKE_GH_STATE;
const state = JSON.parse(readFileSync(stateFile, 'utf8'));
const args = process.argv.slice(2);

function save() {
  writeFileSync(stateFile, JSON.stringify(state, null, 2));
}
function fail(status, message) {
  save();
  process.stdout.write(JSON.stringify({ message, status: String(status) }));
  process.stderr.write(`gh: ${message} (HTTP ${status})\n`);
  process.exit(1);
}

state.calls = state.calls || [];

if (args[0] === 'pr' && args[1] === 'view') {
  state.calls.push({ args });
  const pr = (state.prs || {})[args[2]];
  if (!pr) {
    save();
    process.stderr.write(`no pull requests found for branch "${args[2]}"\n`);
    process.exit(1);
  }
  save();
  process.stdout.write(`${pr.isDraft}\n`);
  process.exit(0);
}

if (args[0] !== 'api') fail(400, `fake gh does not support ${args.join(' ')}`);
let method = 'GET';
let endpoint;
let readStdin = false;
for (let i = 1; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--method') method = args[++i];
  else if (arg === '-H' || arg === '--hostname') i += 1;
  else if (arg === '--input') readStdin = args[++i] === '-';
  else if (!arg.startsWith('-')) endpoint = arg;
}
const body = readStdin ? JSON.parse(readFileSync(0, 'utf8')) : undefined;
state.calls.push({ args, method, endpoint, ...(body ? { body } : {}) });

const [pathPart] = endpoint.split('?');
const tail = pathPart.split('/').slice(5); // repos/{o}/{r}/issues/{n}/...
if (tail.length === 0 && method === 'GET') {
  save();
  process.stdout.write(JSON.stringify({ number: 27, state: state.issueState || 'open' }));
  process.exit(0);
}
if (tail[0] !== 'artifacts') fail(404, `fake gh: unhandled ${method} ${endpoint}`);
if (state.artifacts === null) fail(404, 'Not Found');
const now = new Date().toISOString();
const page = Number(new URLSearchParams(endpoint.split('?')[1] || '').get('page') || 1);

function respond(value) {
  save();
  process.stdout.write(JSON.stringify(value));
  process.exit(0);
}

if (tail.length === 1 && method === 'GET') respond(page === 1 ? state.artifacts : []);
if (state.failWrites) fail(500, 'Server Error');
if (tail.length === 1 && method === 'POST') {
  const number = state.artifacts.reduce((max, a) => Math.max(max, a.number), 0) + 1;
  const created = { number, name: body.name, body: body.body, updated_at: now, html_url: `https://github.com/acme/api/issues/27/artifacts/${number}` };
  state.artifacts.push(created);
  respond(created);
}
const target = state.artifacts.find((a) => a.number === Number(tail[1]));
if (!target) fail(404, 'Not Found');
if (method === 'PATCH') {
  Object.assign(target, body, { updated_at: now });
  respond(target);
}
fail(404, `fake gh: unhandled ${method} ${endpoint}`);
