import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  extractUrl,
  normalizeBody,
  parseIssueRef,
  planUpsert,
  prdMeta,
} from './issue_artifacts.mjs';

const ASSET_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(ASSET_DIR, 'issue_artifacts.mjs');
const FAKE_GH = path.join(ASSET_DIR, 'test', 'fake_gh.mjs');
const ISSUE_URL = 'https://github.com/acme/widgets/issues/27';

const PRD = `# PRD: Workspace Invites

| Field | Value |
|---|---|
| **Product** | Acme |
| **Feature** | Workspace Invites |
| **Version** | 0.2 |
| **Date** | 2026-11-13 |
| **Status** | Draft |
| **Owner** | TBD |
| **GitHub Issue** | [acme/widgets#27](${ISSUE_URL}) |

---

## 1. Executive Summary

| **Not** | a header row |
`;

function artifact(number, name, body) {
  return {
    id: 100 + number, number, type: 'generic', name, body,
    created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z',
    html_url: `${ISSUE_URL}/artifacts/${number}`,
    creator: { login: 'someone' }, updated_by_actor: { login: 'someone' },
  };
}

function baseState(overrides = {}) {
  return {
    issue: {
      number: 27, title: 'Workspace invites', body: 'Let admins invite people.', state: 'open',
      html_url: ISSUE_URL, user: { login: 'owner' }, labels: [{ name: 'feature' }],
      created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-02T00:00:00Z',
    },
    comments: [],
    artifacts: [],
    ...overrides,
  };
}

function withSandbox(state, callback) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'issue-artifacts-test-'));
  try {
    chmodSync(FAKE_GH, 0o755);
    const stateFile = path.join(dir, 'state.json');
    writeFileSync(stateFile, JSON.stringify(state));
    const cli = (...args) => {
      const result = spawnSync(process.execPath, [CLI, ...args], {
        encoding: 'utf8',
        env: { ...process.env, GH_BIN: FAKE_GH, FAKE_GH_STATE: stateFile },
      });
      return { code: result.status, json: JSON.parse(result.stdout), stderr: result.stderr };
    };
    const readState = () => JSON.parse(readFileSync(stateFile, 'utf8'));
    const file = (name, content) => {
      const target = path.join(dir, name);
      writeFileSync(target, content);
      return target;
    };
    return callback({ dir, cli, readState, file });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- pure helpers ----------------------------------------------------------

test('parseIssueRef accepts URLs with trailing parts and shorthand', () => {
  assert.deepEqual(parseIssueRef(ISSUE_URL), { host: 'github.com', owner: 'acme', repo: 'widgets', number: 27 });
  assert.deepEqual(parseIssueRef(`${ISSUE_URL}#issuecomment-1`).number, 27);
  assert.deepEqual(parseIssueRef(`${ISSUE_URL}/artifacts/1`).number, 27);
  assert.deepEqual(parseIssueRef('acme/home.lab#9'), { host: 'github.com', owner: 'acme', repo: 'home.lab', number: 9 });
  assert.equal(parseIssueRef('https://ghe.example.com/a/b/issues/3').host, 'ghe.example.com');
  assert.throws(() => parseIssueRef('https://github.com/acme/widgets/pull/27'), /not a GitHub issue URL/);
  assert.throws(() => parseIssueRef(''), /missing issue reference/);
});

test('normalizeBody ignores CRLF and trailing whitespace only', () => {
  assert.equal(normalizeBody('a\r\nb\n\n'), 'a\nb');
  assert.notEqual(normalizeBody('a b'), normalizeBody('a  b'));
});

test('prdMeta reads the header table and stops at the first section', () => {
  const meta = prdMeta(PRD);
  assert.equal(meta.title, 'Workspace Invites');
  assert.equal(meta.version, '0.2');
  assert.equal(meta.status, 'Draft');
  assert.equal(meta.issue_url, ISSUE_URL);
  assert.equal(prdMeta(PRD.replace(/\| \*\*GitHub Issue\*\*.*\n/, '')).issue_url, null);
  assert.equal(extractUrl(`<${ISSUE_URL}>`), ISSUE_URL);
});

test('planUpsert conflict rules', () => {
  const remote = { body: 'v1' };
  assert.deepEqual(planUpsert({ remote: null, local: 'x' }), { action: 'created', write: 'POST' });
  assert.equal(planUpsert({ remote: null, local: 'x', base: 'v1' }).action, 'recreated');
  assert.equal(planUpsert({ remote, local: 'v1\n' }).action, 'unchanged');
  assert.equal(planUpsert({ remote, local: 'v2' }).action, 'conflict');
  assert.equal(planUpsert({ remote, local: 'v2', base: 'v1' }).action, 'updated');
  assert.equal(planUpsert({ remote, local: 'v2', base: 'v0' }).action, 'conflict');
  assert.equal(planUpsert({ remote, local: 'v2', base: 'v0', force: true }).action, 'updated');
});

// --- CLI against the fake gh -----------------------------------------------

test('read returns issue, paginated comments, and artifacts', () => {
  const comments = Array.from({ length: 130 }, (_, i) => ({
    id: i, user: { login: `u${i}` }, author_association: 'NONE', body: `c${i}`,
    created_at: '2026-11-03T00:00:00Z', updated_at: '2026-11-03T00:00:00Z', html_url: `${ISSUE_URL}#c${i}`,
  }));
  withSandbox(baseState({ comments, artifacts: [artifact(1, 'prd.md', PRD)] }), ({ cli }) => {
    const { code, json } = cli('read', ISSUE_URL);
    assert.equal(code, 0);
    assert.equal(json.issue.title, 'Workspace invites');
    assert.deepEqual(json.issue.labels, ['feature']);
    assert.equal(json.comments.length, 130);
    assert.equal(json.comments[129].author, 'u129');
    assert.equal(json.artifacts[0].name, 'prd.md');
    assert.equal(json.artifacts[0].body, PRD);
  });
});

test('get writes the named artifact body to --out', () => {
  withSandbox(baseState({ artifacts: [artifact(1, 'notes.md', 'n'), artifact(2, 'prd.md', PRD)] }), ({ cli, dir }) => {
    const out = path.join(dir, 'base.md');
    const { code, json } = cli('get', ISSUE_URL, '--out', out);
    assert.equal(code, 0);
    assert.equal(json.found, true);
    assert.equal(json.artifact.number, 2);
    assert.equal(json.artifact.body, undefined);
    assert.equal(readFileSync(out, 'utf8'), PRD);
    assert.equal(cli('get', ISSUE_URL, '--name', 'plan.yml').json.found, false);
  });
});

test('upsert creates, then is idempotent, then updates with a matching base', () => {
  withSandbox(baseState(), ({ cli, readState, file }) => {
    const prd = file('prd.md', PRD);
    let result = cli('upsert', ISSUE_URL, '--file', prd);
    assert.equal(result.code, 0);
    assert.equal(result.json.action, 'created');
    assert.equal(result.json.artifact.number, 1);
    assert.deepEqual(readState().calls.at(-1).body, { name: 'prd.md', body: PRD });

    result = cli('upsert', ISSUE_URL, '--file', prd);
    assert.equal(result.json.action, 'unchanged');

    const base = file('base.md', PRD);
    const revised = PRD.replace('0.2', '0.3');
    writeFileSync(prd, revised);
    result = cli('upsert', ISSUE_URL, '--file', prd, '--base', base);
    assert.equal(result.code, 0);
    assert.equal(result.json.action, 'updated');
    const patch = readState().calls.at(-1);
    assert.equal(patch.method, 'PATCH');
    assert.match(patch.endpoint, /issues\/27\/artifacts\/1$/);
    assert.deepEqual(patch.body, { body: revised });
  });
});

test('upsert reports a conflict when the remote changed since base, and writes nothing', () => {
  const remoteEdited = PRD.replace('TBD', 'Edited on GitHub');
  withSandbox(baseState({ artifacts: [artifact(1, 'prd.md', remoteEdited)] }), ({ cli, readState, file }) => {
    const base = file('base.md', PRD);
    const prd = file('prd.md', PRD.replace('0.2', '0.3'));
    const result = cli('upsert', ISSUE_URL, '--file', prd, '--base', base);
    assert.equal(result.code, 3);
    assert.equal(result.json.action, 'conflict');
    assert.equal(result.json.remote.number, 1);
    assert.ok(readState().calls.every((c) => c.method === 'GET'));

    const noBase = cli('upsert', ISSUE_URL, '--file', prd);
    assert.equal(noBase.code, 3);

    const forced = cli('upsert', ISSUE_URL, '--file', prd, '--force');
    assert.equal(forced.json.action, 'updated');
  });
});

test('upsert recreates an artifact deleted on GitHub', () => {
  withSandbox(baseState(), ({ cli, file }) => {
    const result = cli('upsert', ISSUE_URL, '--file', file('prd.md', PRD), '--base', file('base.md', PRD));
    assert.equal(result.json.action, 'recreated');
  });
});

test('upsert refuses duplicate names and empty files', () => {
  withSandbox(baseState({ artifacts: [artifact(1, 'prd.md', 'a'), artifact(2, 'prd.md', 'b')] }), ({ cli, file }) => {
    const dup = cli('upsert', ISSUE_URL, '--file', file('prd.md', PRD), '--force');
    assert.equal(dup.code, 1);
    assert.match(dup.json.error, /found 2 artifacts named prd\.md/);
    const empty = cli('upsert', ISSUE_URL, '--file', file('empty.md', '\n\n'));
    assert.equal(empty.code, 1);
    assert.match(empty.json.error, /empty/);
  });
});

test('exit 2 when the issue exists but the artifacts API does not', () => {
  withSandbox(baseState({ artifacts: null }), ({ cli }) => {
    const result = cli('get', ISSUE_URL);
    assert.equal(result.code, 2);
    assert.match(result.json.error, /artifacts API/);
  });
});

test('exit 1 when the issue itself is missing', () => {
  withSandbox(baseState({ issue: null }), ({ cli }) => {
    const result = cli('read', ISSUE_URL);
    assert.equal(result.code, 1);
    assert.match(result.json.error, /HTTP 404/);
  });
});

test('prd-meta command reads a file', () => {
  withSandbox(baseState(), ({ cli, file }) => {
    const { code, json } = cli('prd-meta', file('prd.md', PRD));
    assert.equal(code, 0);
    assert.equal(json.issue_url, ISSUE_URL);
    assert.equal(json.feature, 'Workspace Invites');
  });
});
