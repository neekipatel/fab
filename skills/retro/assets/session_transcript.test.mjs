import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { claudeProjectSlug, detectRuntime, extractTranscript, findTranscripts, formatQuestions, skillsSeen } from './session_transcript.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), 'session_transcript.mjs');
const CWD = '/work/acme.api/feature-auth';
const jsonl = (records) => `${records.map((r) => JSON.stringify(r)).join('\n')}\n`;

const CLAUDE = [
  { type: 'user', cwd: CWD, timestamp: '2026-11-29T04:44:51Z', message: { role: 'user', content: '<command-message>create-tech-plan</command-message>\n<command-name>/create-tech-plan</command-name>\n<command-args>https://github.com/acme/api/issues/10</command-args>' } },
  { type: 'user', cwd: CWD, timestamp: '2026-11-29T04:44:51Z', message: { role: 'user', content: [{ type: 'text', text: 'Base directory for this skill: /home/dev/.claude/skills/create-tech-plan\n\nYou are tasked…' }] } },
  { type: 'user', cwd: CWD, isMeta: true, timestamp: '2026-11-29T04:44:52Z', message: { role: 'user', content: 'meta noise' } },
  { type: 'assistant', cwd: CWD, timestamp: '2026-11-29T04:45:00Z', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { command: 'node /home/dev/.claude/skills/github-issue-artifacts/assets/issue_artifacts.mjs read' } }] } },
  { type: 'assistant', cwd: CWD, timestamp: '2026-11-29T04:46:21Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Two questions.' }, { type: 'tool_use', name: 'AskUserQuestion', input: { questions: [{ question: 'Where should the auth code go?', options: [{ label: 'src/mcp-auth/' }, { label: 'src/mcp/' }] }] } }] } },
  { type: 'user', cwd: CWD, timestamp: '2026-11-29T04:50:09Z', message: { role: 'user', content: [{ type: 'tool_result', content: "The user doesn't want to proceed with this tool use. To tell you how to proceed, the user said:\nThe user wants to clarify these questions." }] } },
  { type: 'user', cwd: CWD, timestamp: '2026-11-29T04:50:30Z', message: { role: 'user', content: [{ type: 'tool_result', content: [{ type: 'text', text: 'User has answered your questions: "QA agent"="auto".' }] }] } },
  { type: 'user', cwd: CWD, timestamp: '2026-11-29T04:51:00Z', message: { role: 'user', content: [{ type: 'tool_result', content: 'ok, 3 files' }] } },
  { type: 'user', cwd: CWD, timestamp: '2026-11-29T04:51:05Z', message: { role: 'user', content: '<system-reminder>ignore me</system-reminder>' } },
  { type: 'user', cwd: CWD, timestamp: '2026-11-29T04:52:51Z', message: { role: 'user', content: 'why do I need anything more than a middleware for this auth?' } },
  'not json at all',
];

const CODEX = [
  { timestamp: '2026-11-28T02:01:50Z', type: 'session_meta', payload: { cwd: CWD, cli_version: '0.171.0' } },
  { timestamp: '2026-11-28T02:01:51Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>\n<cwd>/work</cwd>\n</environment_context>' }] } },
  { timestamp: '2026-11-28T02:01:52Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'run create-feature' }] } },
  { timestamp: '2026-11-28T02:01:53Z', type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{"cmd":"cat ~/.agents/skills/create-feature/SKILL.md"}' } },
  { timestamp: '2026-11-28T02:01:54Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] } },
];

const COPILOT = [
  { type: 'session.start', timestamp: '2026-11-28T04:52:39Z', data: { context: { cwd: CWD, repository: 'acme/api' } } },
  { type: 'user.message', timestamp: '2026-11-28T04:53:09Z', data: { content: 'plan this feature', transformedContent: '<ide_selection>…</ide_selection> plan this feature' } },
  { type: 'assistant.message', timestamp: '2026-11-28T04:53:20Z', data: { content: 'Reading /work/acme.api/.agents/skills/create-tech-plan/SKILL.md' } },
];

test('claudeProjectSlug matches the Claude Code projects folder naming', () => {
  assert.equal(claudeProjectSlug('/Users/dev/work/acme.api/feature-auth'), '-Users-dev-work-acme-api-feature-auth');
});

test('detectRuntime recognizes each transcript format', () => {
  assert.equal(detectRuntime(CLAUDE.filter((r) => typeof r === 'object')), 'claude');
  assert.equal(detectRuntime(CODEX), 'codex');
  assert.equal(detectRuntime(COPILOT), 'copilot');
  assert.equal(detectRuntime([{ hello: 1 }]), 'unknown');
});

test('a Claude Code transcript yields commands, questions, answers, rejections, and messages', () => {
  const result = extractTranscript(jsonl(CLAUDE));
  assert.equal(result.runtime, 'claude');
  assert.equal(result.cwd, CWD);
  assert.deepEqual(result.turns.map((t) => t.kind), ['command', 'question', 'rejection', 'answer', 'message']);
  assert.equal(result.turns[0].text, '/create-tech-plan https://github.com/acme/api/issues/10');
  assert.equal(result.turns[1].text, 'Where should the auth code go? [options: src/mcp-auth/ | src/mcp/]');
  assert.equal(result.turns[2].text, 'The user wants to clarify these questions.');
  assert.equal(result.turns[4].text, 'why do I need anything more than a middleware for this auth?');
  assert.deepEqual(result.skills.map((s) => `${s.skills_dir}/${s.skill}`), ['/home/dev/.claude/skills/create-tech-plan', '/home/dev/.claude/skills/github-issue-artifacts']);
  assert.equal(result.skills[0].first_seen, '2026-11-29T04:44:51Z');
});

test('a Codex transcript yields user messages without harness context', () => {
  const result = extractTranscript(jsonl(CODEX));
  assert.equal(result.runtime, 'codex');
  assert.equal(result.cwd, CWD);
  assert.deepEqual(result.turns.map((t) => t.text), ['run create-feature']);
  assert.deepEqual(result.skills.map((s) => `${s.skills_dir}/${s.skill}`), ['~/.agents/skills/create-feature']);
});

test('a Copilot CLI transcript yields the untransformed user message', () => {
  const result = extractTranscript(jsonl(COPILOT));
  assert.equal(result.runtime, 'copilot');
  assert.equal(result.cwd, CWD);
  assert.deepEqual(result.turns.map((t) => t.text), ['plan this feature']);
  assert.deepEqual(result.skills.map((s) => `${s.skills_dir}/${s.skill}`), ['/work/acme.api/.agents/skills/create-tech-plan']);
});

test('agent mode adds agent replies and tool calls for every runtime', () => {
  const claude = extractTranscript(jsonl(CLAUDE), { agent: true });
  assert.deepEqual(
    claude.turns.filter((t) => t.kind === 'agent' || t.kind === 'tool').map((t) => t.text),
    ['Bash: node /home/dev/.claude/skills/github-issue-artifacts/assets/issue_artifacts.mjs read', 'Two questions.'],
  );
  const codex = extractTranscript(jsonl(CODEX), { agent: true });
  assert.deepEqual(codex.turns.map((t) => t.kind), ['message', 'tool', 'agent']);
  assert.equal(codex.turns[1].text, 'shell: cat ~/.agents/skills/create-feature/SKILL.md');
  const copilot = extractTranscript(jsonl([...COPILOT, { type: 'tool.execution_start', data: { toolName: 'edit', arguments: { path: 'src/a.ts' } } }]), { agent: true });
  assert.deepEqual(copilot.turns.map((t) => `${t.kind}:${t.text}`).slice(1), ['agent:Reading /work/acme.api/.agents/skills/create-tech-plan/SKILL.md', 'tool:edit: src/a.ts']);
  assert.equal(extractTranscript(jsonl(CODEX)).turns.length, 1);
});

test('long turns are truncated and flagged', () => {
  const long = [{ type: 'user', cwd: CWD, message: { role: 'user', content: 'x'.repeat(50) } }];
  const [turn] = extractTranscript(jsonl(long), { maxChars: 10 }).turns;
  assert.equal(turn.text, `${'x'.repeat(10)}…`);
  assert.equal(turn.truncated, true);
});

test('skillsSeen deduplicates and formatQuestions tolerates odd input', () => {
  const records = [{ a: '/p/.claude/skills/fab/x' }, { b: ['see /p/.claude/skills/fab/y'] }, { c: 'C:\\p\\.agents\\skills\\exec-review\\SKILL.md' }, { d: '/p/skills/fab/SKILL.md' }];
  assert.deepEqual(skillsSeen(records).map((s) => `${s.skills_dir}|${s.skill}`), ['/p/.claude/skills|fab', 'C:\\p\\.agents\\skills|exec-review']);
  assert.equal(formatQuestions(null), '');
  assert.equal(formatQuestions({ questions: [{ question: 'Pick', options: ['a', 'b'] }] }), 'Pick [options: a | b]');
});

function fakeHome() {
  const home = mkdtempSync(path.join(os.tmpdir(), 'retro-home-'));
  const claudeDir = path.join(home, '.claude', 'projects', claudeProjectSlug(CWD));
  mkdirSync(path.join(claudeDir, 'subagents'), { recursive: true });
  writeFileSync(path.join(claudeDir, 'old.jsonl'), jsonl(CLAUDE));
  writeFileSync(path.join(claudeDir, 'new.jsonl'), jsonl(CLAUDE.slice(0, 1)));
  writeFileSync(path.join(claudeDir, 'subagents', 'agent.jsonl'), jsonl(CLAUDE));
  utimesSync(path.join(claudeDir, 'old.jsonl'), new Date('2026-11-01'), new Date('2026-11-01'));
  const codexDir = path.join(home, '.codex', 'sessions', '2026', '11', '28');
  mkdirSync(codexDir, { recursive: true });
  writeFileSync(path.join(codexDir, 'rollout-a.jsonl'), jsonl(CODEX));
  writeFileSync(path.join(codexDir, 'rollout-b.jsonl'), jsonl([{ ...CODEX[0], payload: { cwd: '/elsewhere' } }, CODEX[2]]));
  const copilotDir = path.join(home, '.copilot', 'session-state', 'abc');
  mkdirSync(copilotDir, { recursive: true });
  writeFileSync(path.join(copilotDir, 'events.jsonl'), jsonl(COPILOT));
  return home;
}

test('findTranscripts lists matching sessions across runtimes, newest first', () => {
  const home = fakeHome();
  try {
    const all = findTranscripts({ cwd: CWD, home });
    assert.deepEqual(all.map((t) => t.runtime).sort(), ['claude', 'claude', 'codex', 'copilot']);
    assert.ok(all.every((t) => !t.file.includes('subagents')));
    assert.ok(all.every((t) => !t.file.endsWith('rollout-b.jsonl')));
    const claude = findTranscripts({ cwd: CWD, home, runtime: 'claude' });
    assert.deepEqual(claude.map((t) => path.basename(t.file)), ['new.jsonl', 'old.jsonl']);
    assert.equal(claude[1].human_turns, 5);
    assert.match(claude[1].first_message, /^\/create-tech-plan/);
    assert.equal(findTranscripts({ cwd: CWD, home, limit: 1 }).length, 1);
    assert.deepEqual(findTranscripts({ cwd: '/nowhere', home }), []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('CLI find and extract', () => {
  const home = fakeHome();
  try {
    let run = spawnSync(process.execPath, [CLI, 'find', '--cwd', CWD, '--home', home, '--runtime', 'copilot'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const found = JSON.parse(run.stdout).transcripts;
    assert.equal(found.length, 1);
    run = spawnSync(process.execPath, [CLI, 'extract', found[0].file], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(JSON.parse(run.stdout).turns[0].text, 'plan this feature');
    run = spawnSync(process.execPath, [CLI, 'find', '--cwd', '/nowhere', '--home', home], { encoding: 'utf8' });
    assert.equal(run.status, 1);
    const unknown = path.join(home, 'unknown.jsonl');
    writeFileSync(unknown, '{"hello":1}\n');
    run = spawnSync(process.execPath, [CLI, 'extract', unknown], { encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.equal(JSON.parse(run.stdout).runtime, 'unknown');
    for (const args of [[], ['extract'], ['find', '--runtime', 'vim'], ['find', '--limit', '0'], ['nope']]) {
      run = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
      assert.equal(run.status, 2, `expected usage error for ${args.join(' ')}`);
    }
    run = spawnSync(process.execPath, [CLI, 'extract', path.join(home, 'missing.jsonl')], { encoding: 'utf8' });
    assert.equal(run.status, 2);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
