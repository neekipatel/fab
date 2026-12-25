#!/usr/bin/env node
// Retro store: where retro files live, and cleanup of old ones.
//
// Retros live flat in ~/.agents/fab/retro/ (override with --dir or FAB_RETRO_DIR), named by the
// Unix time in milliseconds at which the retro started:
//   retro-{ms}.md               the retro report
//   retro-{ms}-fab-prompt.md    the fab prompt
//   retro-{ms}-repo-issue.md    the repository issue body
//
//   retro_store.mjs new   [--dir <dir>] [--now <ms>] [--max-age-days <n>]
//     Removes retros older than the max age (default 7 days), creates the folder, picks an unused
//     timestamp, and prints { dir, timestamp, files, display, removed }. Creates no retro file.
//   retro_store.mjs clean [--dir <dir>] [--now <ms>] [--max-age-days <n>]
//     Removes retros older than the max age and prints { dir, removed, kept }.
//
// Age comes from the timestamp in the file name, not the file's mtime. Only files whose name
// matches the patterns above are ever removed; anything else in the folder is left alone.
// Exit codes: 0 success, 1 file-system error, 2 usage error.
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_MAX_AGE_DAYS = 7;
export const RETRO_FILE = /^retro-(\d{13,})(-fab-prompt|-repo-issue)?\.md$/;

export function defaultDir(env = process.env, home = os.homedir()) {
  return env.FAB_RETRO_DIR || path.join(home, '.agents', 'fab', 'retro');
}

// `~/...` for a path under the home folder, so retro paths can be quoted without exposing it.
export function displayPath(file, home = os.homedir()) {
  const rel = path.relative(home, file);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? `~/${rel.split(path.sep).join('/')}` : file;
}

export function filesFor(dir, timestamp) {
  return {
    report: path.join(dir, `retro-${timestamp}.md`),
    fab_prompt: path.join(dir, `retro-${timestamp}-fab-prompt.md`),
    repo_issue: path.join(dir, `retro-${timestamp}-repo-issue.md`),
  };
}

export function cleanRetros({ dir, now = Date.now(), maxAgeDays = DEFAULT_MAX_AGE_DAYS } = {}) {
  const removed = [];
  const kept = [];
  if (!existsSync(dir)) return { dir, removed, kept };
  const cutoff = now - maxAgeDays * DAY_MS;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const m = entry.isFile() ? entry.name.match(RETRO_FILE) : null;
    if (!m) continue;
    if (Number(m[1]) < cutoff) {
      rmSync(path.join(dir, entry.name));
      removed.push(entry.name);
    } else kept.push(entry.name);
  }
  return { dir, removed: removed.sort(), kept: kept.sort() };
}

export function newRetro({ dir, now = Date.now(), maxAgeDays = DEFAULT_MAX_AGE_DAYS } = {}) {
  const { removed } = cleanRetros({ dir, now, maxAgeDays });
  mkdirSync(dir, { recursive: true });
  let timestamp = now;
  while (Object.values(filesFor(dir, timestamp)).some((f) => existsSync(f))) timestamp += 1;
  const files = filesFor(dir, timestamp);
  const display = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, displayPath(f)]));
  return { dir, timestamp, files, display, removed };
}

const USAGE = 'usage: retro_store.mjs new|clean [--dir <dir>] [--now <ms>] [--max-age-days <n>]\n';

function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (command !== 'new' && command !== 'clean') throw new Error('command must be new or clean');
  const opts = { command, dir: defaultDir(), now: Date.now(), maxAgeDays: DEFAULT_MAX_AGE_DAYS };
  for (let k = 0; k < rest.length; k++) {
    const a = rest[k];
    const value = () => {
      const v = rest[++k];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--dir') opts.dir = path.resolve(value());
    else if (a === '--now') opts.now = Number(value());
    else if (a === '--max-age-days') opts.maxAgeDays = Number(value());
    else throw new Error(`unexpected argument ${a}`);
  }
  if (!Number.isSafeInteger(opts.now) || opts.now < 0) throw new Error('--now must be a Unix time in milliseconds');
  if (!Number.isFinite(opts.maxAgeDays) || opts.maxAgeDays < 0) throw new Error('--max-age-days must be a non-negative number');
  return opts;
}

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`${err.message}\n${USAGE}`);
    return 2;
  }
  try {
    const result = opts.command === 'new' ? newRetro(opts) : cleanRetros(opts);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    return 1;
  }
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

if (isMainModule()) process.exitCode = main(process.argv.slice(2));
