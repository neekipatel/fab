#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RUNTIMES = ['claude', 'codex', 'copilot'];

// An installed skill: `<skills dir>/<skill>`, where the skills dir is a `.claude/skills` or
// `.agents/skills` folder, the places the skills installer writes to (project or user).
const SKILL_PATH = /((?:[A-Za-z]:)?[^\s"'`<>()|*?,;]*?[\\/]?\.(?:claude|agents)[\\/]+skills)[\\/]+([a-z0-9][a-z0-9-]*)/g;
const HARNESS_TEXT = /^<(system-reminder|task-notification|local-command|environment_context|user_instructions|permissions|ide_selection|current_datetime|workspace_info)/;

export function claudeProjectSlug(cwd) {
  return path.resolve(cwd).replace(/[^A-Za-z0-9]/g, '-');
}

export function runtimeRoots(home = os.homedir()) {
  return {
    claude: path.join(home, '.claude', 'projects'),
    codex: path.join(home, '.codex', 'sessions'),
    copilot: path.join(home, '.copilot', 'session-state'),
  };
}

function walk(dir, match, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== 'subagents') walk(full, match, out);
    } else if (match(e.name, full)) out.push(full);
  }
  return out;
}

function parseLines(text) {
  const records = [];
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      continue;
    }
  }
  return records;
}

export function detectRuntime(records) {
  for (const r of records.slice(0, 50)) {
    if (r?.type === 'session_meta' || r?.type === 'response_item') return 'codex';
    if (r?.type === 'session.start' || r?.type === 'user.message') return 'copilot';
    if ((r?.type === 'user' || r?.type === 'assistant') && r.message) return 'claude';
  }
  return 'unknown';
}

function sessionCwd(runtime, records) {
  for (const r of records.slice(0, 50)) {
    if (runtime === 'claude' && r?.cwd) return r.cwd;
    if (runtime === 'codex' && r?.type === 'session_meta') return r.payload?.cwd ?? null;
    if (runtime === 'copilot' && r?.type === 'session.start') return r.data?.context?.cwd ?? null;
  }
  return null;
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (typeof part === 'string' ? part : part?.type === 'text' || part?.type === 'input_text' ? part.text ?? '' : ''))
    .join('\n');
}

export function formatQuestions(input) {
  const questions = Array.isArray(input?.questions) ? input.questions : [];
  return questions
    .map((q) => {
      const options = Array.isArray(q?.options) ? q.options.map((o) => (typeof o === 'string' ? o : o?.label)).filter(Boolean) : [];
      return `${q?.question ?? ''}${options.length ? ` [options: ${options.join(' | ')}]` : ''}`.trim();
    })
    .filter(Boolean)
    .join('\n');
}

export function summarizeTool(name, input) {
  let args = input;
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args);
    } catch {
      return `${name}: ${args.slice(0, 200)}`;
    }
  }
  const key = ['file_path', 'path', 'command', 'cmd', 'pattern', 'url', 'description', 'prompt'].find((k) => typeof args?.[k] === 'string' || Array.isArray(args?.[k]));
  const value = key ? (Array.isArray(args[key]) ? args[key].join(' ') : args[key]) : '';
  return `${name}${value ? `: ${value.replace(/\s+/g, ' ').slice(0, 200)}` : ''}`;
}

function claudeTurns(records, agent) {
  const turns = [];
  for (const r of records) {
    const content = r?.message?.content;
    const at = r?.timestamp ?? null;
    if (r?.type === 'assistant' && Array.isArray(content)) {
      for (const part of content) {
        if (part?.type === 'tool_use' && /AskUserQuestion|request_user_input/.test(part.name ?? '')) {
          const text = formatQuestions(part.input);
          if (text) turns.push({ at, kind: 'question', text });
        } else if (agent && part?.type === 'tool_use') turns.push({ at, kind: 'tool', text: summarizeTool(part.name ?? 'tool', part.input) });
        else if (agent && part?.type === 'text' && part.text?.trim()) turns.push({ at, kind: 'agent', text: part.text.trim() });
      }
      continue;
    }
    if (r?.type !== 'user' || r.isMeta || r.isCompactSummary) continue;
    if (Array.isArray(content)) {
      for (const part of content) {
        if (part?.type !== 'tool_result') continue;
        const body = (typeof part.content === 'string' ? part.content : textOf(part.content)).trim();
        if (/^User has answered/.test(body)) turns.push({ at, kind: 'answer', text: body });
        else {
          const said = body.match(/the user said:\s*([\s\S]+)/);
          if (said) turns.push({ at, kind: 'rejection', text: said[1].trim() });
        }
      }
    }
    const text = textOf(content).trim();
    if (!text) continue;
    const command = text.match(/<command-name>([^<]+)<\/command-name>/);
    if (command) {
      const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/);
      turns.push({ at, kind: 'command', text: `${command[1].trim()} ${args ? args[1].trim() : ''}`.trim() });
      continue;
    }
    if (HARNESS_TEXT.test(text) || text.startsWith('Base directory for this skill:') || text.startsWith('[Request interrupted')) continue;
    turns.push({ at, kind: 'message', text });
  }
  return turns;
}

function codexTurns(records, agent) {
  const turns = [];
  for (const r of records) {
    const p = r?.payload;
    if (r?.type !== 'response_item') continue;
    if (agent && p?.type === 'function_call') {
      turns.push({ at: r.timestamp ?? null, kind: 'tool', text: summarizeTool(p.name ?? 'tool', p.arguments) });
      continue;
    }
    if (agent && p?.type === 'message' && p.role === 'assistant') {
      const text = (p.content ?? []).map((c) => c?.text ?? '').join('\n').trim();
      if (text) turns.push({ at: r.timestamp ?? null, kind: 'agent', text });
      continue;
    }
    if (p?.type !== 'message' || p.role !== 'user') continue;
    const text = textOf(p.content).trim();
    if (!text || HARNESS_TEXT.test(text)) continue;
    turns.push({ at: r.timestamp ?? null, kind: 'message', text });
  }
  return turns;
}

function copilotTurns(records, agent) {
  const turns = [];
  for (const r of records) {
    if (agent && r?.type === 'assistant.message' && String(r.data?.content ?? '').trim()) {
      turns.push({ at: r.timestamp ?? null, kind: 'agent', text: String(r.data.content).trim() });
      continue;
    }
    if (agent && r?.type === 'tool.execution_start') {
      turns.push({ at: r.timestamp ?? null, kind: 'tool', text: summarizeTool(r.data?.toolName ?? r.data?.name ?? 'tool', r.data?.arguments ?? r.data?.input) });
      continue;
    }
    if (r?.type !== 'user.message') continue;
    const text = String(r.data?.content ?? '').trim();
    if (text) turns.push({ at: r.timestamp ?? null, kind: 'message', text });
  }
  return turns;
}

function stringsOf(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringsOf(v, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) stringsOf(v, out);
  return out;
}

// Every installed skill the session touched, with the skills folder it was loaded from. The folder
// tells which installer lock file records the commit that ran: `~/.agents/.skill-lock.json` for a
// user install, `skills-lock.json` in the project for a project install.
export function skillsSeen(records) {
  const seen = new Map();
  for (const r of records) {
    for (const text of stringsOf(r)) {
      for (const m of text.matchAll(SKILL_PATH)) {
        const skillsDir = m[1];
        const key = `${skillsDir}/${m[2]}`;
        if (!seen.has(key)) seen.set(key, { skill: m[2], skills_dir: skillsDir, first_seen: r?.timestamp ?? null });
      }
    }
  }
  return [...seen.values()];
}

export function extractTranscript(text, { maxChars = 4000, agent = false } = {}) {
  const records = parseLines(text);
  const runtime = detectRuntime(records);
  const turns = runtime === 'claude' ? claudeTurns(records, agent) : runtime === 'codex' ? codexTurns(records, agent) : runtime === 'copilot' ? copilotTurns(records, agent) : [];
  return {
    runtime,
    cwd: sessionCwd(runtime, records),
    records: records.length,
    skills: skillsSeen(records),
    turns: turns.map((t) => (t.text.length > maxChars ? { ...t, text: `${t.text.slice(0, maxChars)}…`, truncated: true } : t)),
  };
}

function firstMessage(file) {
  try {
    const { turns, cwd, runtime } = extractTranscript(readFileSync(file, 'utf8'), { maxChars: 160 });
    return { runtime, cwd, first: turns[0]?.text ?? null, human_turns: turns.length };
  } catch {
    return { runtime: 'unknown', cwd: null, first: null, human_turns: 0 };
  }
}

export function findTranscripts({ cwd = process.cwd(), runtime = null, home = os.homedir(), limit = 10 } = {}) {
  const roots = runtimeRoots(home);
  const want = path.resolve(cwd);
  const candidates = [];
  const pick = (rt, files, filterByCwd) => {
    for (const file of files) {
      let mtime;
      try {
        mtime = statSync(file).mtimeMs;
      } catch {
        continue;
      }
      candidates.push({ runtime: rt, file, mtime, filterByCwd });
    }
  };
  if (!runtime || runtime === 'claude') {
    const dir = path.join(roots.claude, claudeProjectSlug(want));
    pick('claude', existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(dir, f)) : [], false);
  }
  if (!runtime || runtime === 'codex') pick('codex', walk(roots.codex, (name) => name.endsWith('.jsonl')), true);
  if (!runtime || runtime === 'copilot') pick('copilot', walk(roots.copilot, (name) => name === 'events.jsonl'), true);

  candidates.sort((a, b) => b.mtime - a.mtime);
  const out = [];
  for (const c of candidates) {
    if (out.length >= limit) break;
    const info = firstMessage(c.file);
    if (c.filterByCwd && (!info.cwd || path.resolve(info.cwd) !== want)) continue;
    out.push({ runtime: c.runtime, file: c.file, modified: new Date(c.mtime).toISOString(), cwd: info.cwd, human_turns: info.human_turns, first_message: info.first });
  }
  return out;
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { command, file: null, cwd: process.cwd(), runtime: null, limit: 10, maxChars: 4000, home: os.homedir(), agent: false };
  for (let k = 0; k < rest.length; k++) {
    const a = rest[k];
    const value = () => {
      const v = rest[++k];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--cwd') opts.cwd = value();
    else if (a === '--runtime') opts.runtime = value();
    else if (a === '--limit') opts.limit = Number(value());
    else if (a === '--max-chars') opts.maxChars = Number(value());
    else if (a === '--home') opts.home = value();
    else if (a === '--agent') opts.agent = true;
    else if (!a.startsWith('-') && !opts.file) opts.file = a;
    else throw new Error(`unexpected argument ${a}`);
  }
  if (opts.runtime && !RUNTIMES.includes(opts.runtime)) throw new Error(`--runtime must be one of ${RUNTIMES.join(', ')}`);
  if (!Number.isInteger(opts.limit) || opts.limit < 1) throw new Error('--limit must be a positive integer');
  if (!Number.isInteger(opts.maxChars) || opts.maxChars < 1) throw new Error('--max-chars must be a positive integer');
  if (command === 'extract' && !opts.file) throw new Error('extract needs a transcript file');
  if (command !== 'extract' && command !== 'find') throw new Error('command must be find or extract');
  return opts;
}

const USAGE = 'usage: session_transcript.mjs find [--cwd <dir>] [--runtime claude|codex|copilot] [--limit <n>]\n       session_transcript.mjs extract <transcript.jsonl> [--agent] [--max-chars <n>]\n';

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`${err.message}\n${USAGE}`);
    return 2;
  }
  if (opts.command === 'find') {
    const found = findTranscripts({ cwd: opts.cwd, runtime: opts.runtime, home: opts.home, limit: opts.limit });
    process.stdout.write(`${JSON.stringify({ cwd: path.resolve(opts.cwd), transcripts: found }, null, 2)}\n`);
    return found.length ? 0 : 1;
  }
  let text;
  try {
    text = readFileSync(opts.file, 'utf8');
  } catch (err) {
    process.stderr.write(`cannot read ${opts.file}: ${err.message}\n`);
    return 2;
  }
  const result = extractTranscript(text, { maxChars: opts.maxChars, agent: opts.agent });
  process.stdout.write(`${JSON.stringify({ file: opts.file, ...result }, null, 2)}\n`);
  return result.runtime === 'unknown' ? 1 : 0;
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
