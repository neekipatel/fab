---
name: agents-md-sync
description: Use when the user wants to set up, backfill, refresh, or verify hierarchical AGENTS.md context files in a repository — "init agents md", "document the folders", "sync AGENTS.md", "update AGENTS.md for my changes", "check AGENTS.md is in sync". Creates root CLAUDE.md and AGENTS.md if missing, generates a folder-level AGENTS.md for every code folder that lacks one, and refreshes folder AGENTS.md files whose code changed since they were last updated; check mode only reports whether anything is out of date. Uses a planning script plus parallel subagents. Never modifies source code.
---

# AGENTS.md Sync

Maintain a tree of AGENTS.md files so an agent working on any file loads only the context relevant to that file: the root AGENTS.md plus the AGENTS.md in each folder on the path to it.

All `scripts/` and `assets/` paths below are relative to the directory containing this file; call that directory `<skill-dir>` and substitute its path in commands, which run from the repository root.

Two bundled scripts (Node 18+, no dependencies) do all mechanical work. **Do not re-implement their logic by hand** — no manual `find`, `ls -R`, or eyeballing which folders qualify.

- `scripts/plan.mjs` — decides which folders need an AGENTS.md created, updated, or removed and groups them into top-down waves of subagent batches.
- `scripts/check.mjs` — validates the result and lists folders to re-dispatch or files to remove.

## Modes

Pick from the user's request. If unclear: **init** when the root AGENTS.md is missing, otherwise **sync**.

- **init** — create root files, then backfill every eligible folder that has no AGENTS.md.
- **sync** — backfill missing folders AND refresh folders whose code changed substantively since their AGENTS.md was last updated.
- **update `<paths>`** — refresh only the given folders (and anything under them), regardless of change detection.
- **dry run** — any mode; run the planner in text format, show the user, stop.
- **check** — run the planner with `--check` (add `--mode sync`); exit 1 means something would change. For CI and pre-PR gates. Just report the result; do not generate anything.

## Step 1 — Plan

From the repository root:

```bash
PLAN="${TMPDIR:-/tmp}/agents-md-plan.json"
node "<skill-dir>/scripts/plan.mjs" --mode <init|sync|update> --out "$PLAN" --format text
```

Options (pass only when the user asks for something different):

| Flag | Default | Meaning |
|---|---|---|
| `--max-depth N` | 4 | Deepest folder (relative to repo root, or to a monorepo package root) that gets its own AGENTS.md. Deeper code is folded into its ancestor at depth N. |
| `--min-files N` / `--min-lines N` | 3 / 150 | Folders below **both** thresholds are folded into their nearest eligible ancestor. |
| `--paths a,b` | — | Restrict to these folders (required for `update`). |
| `--ignore "glob,glob"` | — | Extra paths to skip, on top of `.agentsignore` at the repo root. |
| `--keep a,b` | — | Un-prune folders skipped by default (e.g. `bin/`, `fixtures/`). Same as `!pattern` lines in `.agentsignore`. |
| `--include-minor` | off | Also update folders whose only changes are body-only edits. |
| `--batch-size N` | 6 | Folders per subagent. |
| `--check` | off | Print the plan, exit 1 if anything would change. |

The planner already skips gitignored, dependency/build, submodule, and generated source files, and folds folders whose owned files are all data or config (for example a migration tool's JSON snapshot folder) into their parent. Never write an AGENTS.md into a folder that a tool reads as data; describe it in the parent's AGENTS.md. It also treats monorepo package roots as always eligible, folds small or too-deep folders, and classifies changes since each AGENTS.md's last update as `structural`, `interface`, or `body-only`. Config files (`.json .yml .yaml .toml`, Dockerfile, Makefile, …) count toward change detection, and toward eligibility only in a folder that also owns a source file; lockfiles don't count.

Read the JSON plan (`$PLAN`) for the details: `headSha`, `rootAgentsMd` (action, changes), `folders[]` (path, `kind`, action, `covers` = folded subfolders this file must describe, `changes`, `childAgentsMd`, `ancestorAgentsMd`, `configFiles`), `waves[]`, `folded[]`, `dataOnlyFolded[]` (data-only folders, also in `folded[]`), `removals[]`, `rootFiles`, `dirtyAgentsFiles`.

If `summary.create + summary.update` is over 25, or this is a dry run, show the user the text output and wait for confirmation before continuing. If the plan has nothing to do and root files exist, say so and stop.

Warn the user and wait if `dirtyAgentsFiles` is non-empty — don't overwrite their in-progress work.

## Step 2 — Root files

Do these yourself, before any subagents, because every subagent needs the root AGENTS.md as context.

**CLAUDE.md**
- Missing → create it containing exactly `@AGENTS.md` (the import loads AGENTS.md automatically).
- Exists without referencing AGENTS.md → add `@AGENTS.md` as the first line; change nothing else.

**AGENTS.md** — read `rootAgentsMd.action`:
- `create` → generate from a repo-wide read. Sections, in order:
  1. **Project overview** — what the repo is, main languages/frameworks, and the real install/build/test/lint commands (from package.json, Makefile, pyproject, CI config — never invented).
  2. **Repository layout** — top-level folders, one line each. Also describe any folders the plan folded into `(root AGENTS.md)`.
  3. **Global conventions** — patterns that hold across the codebase (naming, error handling, logging, testing, import rules). Only what the code shows.
  4. **Folder-level context** — insert the contents of `assets/root-context-block.md` verbatim.
- `update` → edit in place using `rootAgentsMd.changes` (new/removed top-level folders, changed manifests/CI, changes in folders folded into root). Keep accurate human-written content.
- `ok` → leave alone; still add the Folder-level context block if nothing equivalent is there.
- Hard ceiling 300 lines (aim 30–100).
- End every created or updated root AGENTS.md with the provenance marker (see Step 4), using `headSha` and today's date.

## Step 3 — Fan out subagents

Run `waves` **in order** (shallowest first, top-down). Root AGENTS.md is already done before wave 1, so every ancestor exists when a wave runs. Parents link to children using `childAgentsMd` from the plan. Within a wave, launch one subagent per batch **in a single message** so they run in parallel; cap at ~8 concurrent and queue the rest. Wait for a wave to finish before starting the next.

Give each subagent a self-contained brief:

- Its folders, and for each: `kind`, `action` (create/update), `covers` (folded subfolders it must also describe), `childAgentsMd` (for the Subfolders list), and for updates the `changes` list.
- The full text of the root AGENTS.md and every file in that folder's `ancestorAgentsMd`, so it never repeats what they say.
- `headSha` from the plan and today's date, for the provenance marker.
- Paste the full contents of `assets/folder-template.md` into every subagent brief.
- Hard limits: write only `<folder>/AGENTS.md` for its assigned folders. Do not edit code, CLAUDE.md, or any other AGENTS.md. Do not create AGENTS.md in subfolders it was not assigned.
- For **update**: edit in place — fix what the changes made inaccurate, delete what is no longer true, keep accurate human-written content. Do not rewrite from scratch. Refresh the provenance marker line. If the changes turn out not to affect the doc, leave the file untouched and say so.
- A parent marked `update` only because a child AGENTS.md was added or removed needs just its Subfolders list fixed (plus the marker).
- Return: per folder, path, action taken, line count, and anything it could not determine from the code.

**Container folders** (`kind: "container"`) own no code but sit above two or more documented folders. Their AGENTS.md is a short index (purpose, one line per child, boundaries; under ~40 lines), written from `childAgentsMd`.

## Step 4 — Folder AGENTS.md template and rules

The template, rules, and the provenance marker live in `assets/folder-template.md`. Every generated or updated AGENTS.md, root included, ends with:

```
<!-- agents-md-sync: sha=<HEAD sha> date=<YYYY-MM-DD> -->
```

The planner uses the marker sha as the baseline for later change detection.

## Step 5 — Verify

```bash
node "<skill-dir>/scripts/check.mjs" --plan "$PLAN"
```

Before checking, delete every file in `removals[]` (orphan AGENTS.md whose folder no longer qualifies); the checker errors if they still exist.

It checks: root CLAUDE.md imports AGENTS.md; root AGENTS.md contains the exact Folder-level context block (warning); every eligible folder, containers included, has an AGENTS.md; none were created below max depth, in folded folders, or inside dependency/build folders; orphan removals done; ≤300 lines (warns over 150); backticked tokens that look like real paths resolve; the title → purpose (≤2 sentences) → two-section structure; the provenance marker is present on changed files (warning); no secret-like strings; and that nothing besides AGENTS.md/CLAUDE.md changed since planning.

Exit code 1 means errors. Then:
- `Re-dispatch:` folders → send each back to a subagent with the specific errors, then re-run the check.
- `Remove (misplaced)` / `Remove (orphan):` files → delete them.
- Any non-AGENTS file changed → stop and tell the user; a subagent broke its limits.

Repeat until it passes (at most 2 retry rounds; then report what still fails). Use `--format json` if you want to parse the report.

## Step 6 — Report

Tell the user: mode and max depth used; files created, updated, and removed (orphans); folders folded into a parent and why; anything flagged (oversized, split candidates, things subagents couldn't determine, body-only changes skipped); and that nothing is committed. Do not commit or push unless asked.

## Durable feedback

When the user corrects a design, structure, or convention during a run (for example, "never document `generated/` folders"), apply the correction, then **propose recording it where every future run will see it**:

- **Repository-specific rule** → propose an edit to the target repository's `AGENTS.md` (the root, or the folder the rule is about), showing the exact text.
- **General rule** any repository would benefit from → propose it as a suggested follow-up change to this skill's `SKILL.md`, showing the exact text.

Never rely only on agent-local memory: other developers and CI runs do not see it. Propose the edit and make it only after the user approves. A correction about what a folder's AGENTS.md should say goes into that AGENTS.md through this skill's normal flow.
