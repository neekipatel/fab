---
name: exec-agents-md
description: 'Use when the factory''s agents-md stage must run, or the user asks to run the final AGENTS.md sync of an executed feature plan, from a GitHub issue link or a feature ID. Runs one factory stage, the second of the four execution stages - attaches to the execution exec-implement started and, once every task has passed, brings the AGENTS.md files of the folders the run changed in sync, in one local docs: sync AGENTS.md commit, and records the final sync gate. Also owns the AGENTS.md sync step procedure that exec-implement and exec-review follow. Never runs tasks, the whole-plan review, or evidence capture, and never pushes or opens a pull request.'
metadata:
  argument-hint: '<GitHub issue URL | owner/repo#n> | <feature_id> | resume <feature_id>'
---

# Sync AGENTS.md for an Executed Plan

Run the `final` AGENTS.md sync of an execution whose tasks have all passed. Act as the controller: attach to the existing execution, work out the folders the run changed, have fresh writer children update their AGENTS.md files one batch at a time, commit only those files locally, run the sync gate check, and record it in state. Stop safely when the sync cannot be trusted.

Pipeline position:

```text
create-feature        → prd.md       (issue artifact)
create-tech-plan      → plan.md      (issue artifact)
create-evidence-plan  → evidence.md  (issue artifact)
exec-implement        → task commits + execution-state.yml
exec-agents-md        → final docs: sync AGENTS.md commit         ← this skill
exec-review           → whole-plan review + fix commits
exec-evidence         → thoughts/{feature_id}/evidence/ bundle; execution completed
create-github-pr      → pushed branch + evidence prerelease + pull request
```

The factory command `/fab` runs these stages in order. This skill is one stage: it does the final AGENTS.md sync and nothing else.

**Read `../exec-implement/references/shared.md` in full first.** It holds the rules every execution stage follows: the non-negotiable invariants, input resolution, the input sync from the GitHub issue, the controller commands, harness and agent resolution, the stage model for `auto` dispatches, attaching to an existing run, and resume and reconciliation. Here `<skill-dir>` is the `exec-implement` skill folder, as that file defines it: the sibling `../exec-implement` of this skill's own folder, resolved to an absolute path before you run any `node` command from the repository root. The controller scripts are `<skill-dir>/assets/validate_inputs.mjs` and `<skill-dir>/assets/execution_state.mjs`.

## What this stage does, and where it ends

- It never starts an execution. It attaches to the one `exec-implement` started.
- It requires `progress.implement` to be `done`. Otherwise it stops and names `exec-implement` as the stage that must run first.
- It runs the **AGENTS.md sync step** below once, with phase `final`, on the changed folders.
- It is done when `status --json` reports `progress.agents_md` as `done`: a `final` sync record with `check_exit` 0. When the repository has no root AGENTS.md, `progress.agents_md` is already `done` once implement is done, and the stage only reports the skip (see **Steps**).
- It never runs a task, the whole-plan review, or evidence capture. The next stage is `exec-review`.

## Steps

1. **Attach to the existing run**, following **Attach to an existing run** in `shared.md` step by step: resolve the input, require `execution-state.yml`, check the inputs for drift read-only, validate the inputs and the state, record the harness and resolve this stage's model, verify every passed task's commit, and read `progress` from `status --json`. When `progress.implement` is not `done`, stop: say `exec-implement` must run next and that `/fab <issue or feature ID>` runs it. Then do **Resume and reconciliation** steps 5 onward in `shared.md`, including its rule for an unrecorded `docs: sync AGENTS.md` commit at HEAD.
2. **No root AGENTS.md.** When `status --json` shows `agents_md.enabled` as `false`, the AGENTS.md integration is off. Run no plan, no writers, no check, and no `agents-md-sync` record (the script refuses one), and never run `agents-md-sync` in `init` mode to create a root AGENTS.md. Report `AGENTS.md integration skipped: no root AGENTS.md` and finish: `progress.agents_md` is already `done`, so `/fab` moves on to `exec-review`.
3. **Already done.** When `progress.agents_md` is `done`, the `final` sync already passed. Do nothing more; give the final report and name `exec-review` as the next stage.
4. **Confirm the starting point.** Require HEAD to be the last task checkpoint commit, the last recorded `mid_run` sync commit after it, or, on a retry after a failed `final` gate, the last recorded `final` sync commit (named in the state's `agents_md.syncs` and `final_review.commit_shas`), and `git status` to match the user-change baseline, with no input, state, or bundle path tracked or staged. Stop on any unexplained difference. A retry from a recorded `final` sync commit re-runs the sync step on top of it, and its own check is recorded as a new `final` sync.
5. **Run the AGENTS.md sync step** below with phase `final`, `after_task` `null`, and the changed folders, adjusted for any baseline. Writer children use this stage's model.
6. **Check the gate.** Run `status --json`. When the recorded `final` check exited `0`, `progress.agents_md` is `done`; give the final report. On a non-zero exit, stop and report the failing folders: `exec-review` cannot record a review without a passing `final` sync.

## AGENTS.md sync step

This is the one procedure for every AGENTS.md sync of an execution. `exec-implement` and `exec-review` follow it from here for their phases. Run it only when the AGENTS.md integration is on (state `agents_md.enabled` is `true`). It runs at three points, each with a phase and a folder list:

- **`mid_run`**: run by `exec-implement`, right after a task's checkpoint commit, on that task's `new_folders`, when a later task remains. Pass `after_task` as the task ID. Its writer children use the `exec-implement` stage's model.
- **`final`**: run by this stage, after every task passes and before the whole-plan review, on the changed folders. Its writer children use this stage's model.
- **`post_review`**: run by `exec-review`, after a passing review that followed a final-review fix commit, on the folders the fixes touched. Its writer children use the `exec-review` stage's model.

"The stage's model" means the model the running stage resolved under **Stage model for `auto` dispatches** in `shared.md`: the stage model when one was given, or no model override, recorded as `model: null`, when none was given or the harness cannot apply it. Never pick a model yourself.

**Changed folders** come from the run's commits: `git diff --name-only <base>..HEAD`, using the state's base commit, reduced to the parent folder of each changed file, deduplicated and sorted. Leave out repository-root files. If no folder remains, use `.` as the only folder, so the gate still runs and is recorded. (`exec-implement`'s preflight step 15 reduces its planned folders the same way.)

**Baseline folders.** When state has an AGENTS.md `baseline` (recorded by `exec-implement`'s preflight step 15), adjust the `final` and `post_review` folder lists:

- **`fix`**: add the baseline folders to the `final` list.
- **`out_of_scope`**: remove every baseline folder from the list, and record them as `excluded_folders`. If no folder remains, skip the plan and the check, and record `check_exit: 0` with the removed folders as both `folders` and `excluded_folders`.

The step runs the sibling `agents-md-sync` skill's scripts, with paths relative to this skill's folder:

```text
AGENTS_PLAN  = <skill-dir>/../agents-md-sync/scripts/plan.mjs    (../agents-md-sync/scripts/plan.mjs from here)
AGENTS_CHECK = <skill-dir>/../agents-md-sync/scripts/check.mjs   (../agents-md-sync/scripts/check.mjs from here)
```

Follow the sibling `agents-md-sync` skill (read its `SKILL.md`) in `update` mode, with these executor rules:

1. Plan from the repository root into a fresh `mktemp -d` outside the repository:
   `node AGENTS_PLAN --mode update --paths <folders, comma-joined> --out <tmp>/plan.json --format text`
2. Stop and ask the user when the plan's `dirtyAgentsFiles` is non-empty. Those are the user's uncommitted AGENTS.md or CLAUDE.md edits; never overwrite, stage, or commit them.
3. Stop for the user's confirmation when `summary.create + summary.update` is over 25.
4. Do that skill's root-file step yourself, as it describes (CLAUDE.md import, root AGENTS.md per `rootAgentsMd.action`).
5. Run the plan's `waves` in order. Within a wave, run its batches **one at a time, never in parallel**: one fresh `general-purpose` child per batch, on the model of the stage running the step (see above), with that skill's subagent brief and its `assets/folder-template.md`. Wait for each child before starting the next. This replaces that skill's parallel fan-out, so the execution still has only one child active at a time. These writer children are the only children allowed to write AGENTS.md, and only for their assigned folders.
6. Delete every file in the plan's `removals[]`, then verify with `node AGENTS_CHECK --plan <tmp>/plan.json`. For its `Re-dispatch:` folders, send each back to a fresh writer child, one at a time, with its exact errors. Delete its `Remove (misplaced)` and `Remove (orphan):` files. Then rerun the checker.
7. Stop, without committing, the moment the checker reports `Files other than AGENTS.md/CLAUDE.md changed`. A writer broke its limits; report the files.
8. Stop after that skill's 2 retry rounds if the checker still fails, and report the failing folders.
9. Commit only what the step changed. List the changed paths with `git status --porcelain=v1 -z --untracked-files=all`, keep only AGENTS.md and CLAUDE.md paths not already dirty in the plan's `dirtyAtPlan`, and stage each one by exact path. Confirm `git diff --cached --name-only -z` lists exactly those paths, then `git commit -m "docs: sync AGENTS.md"`. When nothing changed, make no commit; the commit is `null`.
10. Run the gate check: `node AGENTS_PLAN --check --mode sync --paths <folders, comma-joined>`, and keep its exit code.
11. Record the step before anything else happens, adding `excluded_folders` when an `out_of_scope` baseline removed folders:

```sh
node <skill-dir>/assets/execution_state.mjs agents-md-sync <state.yml> \
  --sync-json '{"phase":"<phase>","after_task":<"<task-id>" for mid_run, else null>,"folders":[…],"commit":<"<sha>" or null>,"head_sha":"<git rev-parse HEAD>","check_exit":<exit code>}'
```

12. Delete the temp directory.

A `final` or `post_review` sync commit is appended to the final review's commit list by the script, so it becomes the completed head that evidence is captured from. A `mid_run` check that exits non-zero is recorded and reported as a warning, and `exec-implement` continues: the `final` step in this stage covers that folder again and its gate blocks. A `final` or `post_review` check that exits non-zero is a hard stop.

## Hard stops

Stop for user input or fail safely when:

- any stop from **Attach to an existing run** in `shared.md`: no state, input drift, invalid inputs or state, a state from an older execution skill, no child primitive, or a passed task's commit missing or unreachable
- `progress.implement` is not `done` (name `exec-implement`)
- HEAD or the worktree does not match the starting point of step 4 and the user-change baseline
- the plan's `dirtyAgentsFiles` is non-empty
- the plan has more than 25 creates and updates and the user has not confirmed
- the checker reports a change to a file other than AGENTS.md or CLAUDE.md
- the checker still fails after 2 retry rounds
- the `final` gate check exits non-zero
- the sync commit or its record fails

Never fix a failure by editing source code, the inputs, or state, and never skip the record to move on.

## Durable feedback

Follow **Durable feedback** in `shared.md` when the user corrects a design, structure, or convention during this stage.

## Final report

Report:

- the input source (issue link, or local-only) and the drift check result
- that this stage attached to an existing execution, the harness, and `progress.implement`
- AGENTS.md integration: either the line `AGENTS.md integration skipped: no root AGENTS.md`, or
  - the `final` sync's folders, with any baseline decision and `excluded_folders`
  - the `docs: sync AGENTS.md` commit SHA, or `none`
  - the `plan.mjs --check` exit code
  - the number of writer batches and re-dispatches
- the stage model: the value given (or none), the model the writer children ran on (`null` when no override was passed), and whether it was applied (and why not, when it was not)
- the branch name, HEAD SHA, and `progress.agents_md` from `status --json`
- a clear statement that nothing was pushed, merged, or published; no pull request was opened; nothing was written to the GitHub issue; and no input or state file was committed

The next step is the `exec-review` stage, which runs the whole-plan review: run `/fab <issue>` (or the feature ID), which continues the factory there. Do not start the review or evidence capture from this skill.
