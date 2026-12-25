---
name: exec-implement
description: Use when the factory's implement stage must run, or the user asks to implement, resume, or continue the build of an approved feature plan from a GitHub issue link or a feature ID. Runs one factory stage, the first of the four execution stages - downloads the issue's prd.md, plan.md, and evidence.md artifacts (the source of truth) into thoughts/{feature_id}/, starts the execution, and implements every DEV and QA task of the approved plan sequentially in fresh task-defined subagents, with one local checkpoint commit per task. Never runs the final AGENTS.md sync, the whole-plan review, or evidence capture, and never pushes or opens a pull request.
metadata:
  argument-hint: '<GitHub issue URL | owner/repo#n> | <feature_id> | resume <feature_id>'
---

# Implement a Feature Plan

Implement a validated `create-tech-plan` plan in the current checkout, against its `create-evidence-plan` evidence plan. Act as the controller: preserve the inputs, start and own the execution state and git boundaries, dispatch one fresh agent at a time, independently verify its work, commit each passed task locally, keep the AGENTS.md files of newly created folders in sync for later tasks, and stop safely when proof is insufficient.

Pipeline position:

```text
create-feature        → prd.md       (issue artifact)
create-tech-plan      → plan.md      (issue artifact)
create-evidence-plan  → evidence.md  (issue artifact)
exec-implement        → task commits + execution-state.yml   ← this skill
exec-agents-md        → final docs: sync AGENTS.md commit
exec-review           → whole-plan review + fix commits
exec-evidence         → thoughts/{feature_id}/evidence/ bundle; execution completed
create-github-pr      → pushed branch + evidence prerelease + pull request
```

The factory command `/fab` runs these stages in order. This skill is one stage: it does the build job and nothing after it.

**Read `references/shared.md` in full first.** It holds the rules every execution stage follows: the non-negotiable invariants, input resolution, the input sync from the GitHub issue, the controller commands, harness and agent resolution, the stage model for `auto` dispatches, and resume and reconciliation. Here `<skill-dir>` is this skill's folder, resolved to an absolute path before you run any `node` command from the repository root, so the controller scripts are `<skill-dir>/assets/validate_inputs.mjs` and `<skill-dir>/assets/execution_state.mjs`.

## What this stage does, and where it ends

- This stage is the only one that starts an execution: it is the only one that runs `execution_state.mjs init`.
- It runs every planned DEV and QA task, in the plan's **5. Execution Order**, each to a passing gate and one local checkpoint commit, plus any `mid_run` AGENTS.md sync after a task that creates folders.
- It ends when every task has passed and `status --json` reports `progress.implement` as `done`.
- It never runs the `final` AGENTS.md sync, the whole-plan review, or evidence capture. Those are the `exec-agents-md`, `exec-review`, and `exec-evidence` stages. The next stage is `exec-agents-md`.

## Preflight

Complete every step before the first dispatch.

1. Resolve the input and sync it from the GitHub issue (see **Resolve the input exactly** and **Sync the inputs from the GitHub issue** in `references/shared.md`), then run `validate_inputs.mjs --json`, passing `--issue` when the plan is linked and `--repo-root` explicitly.
2. Record the canonical plan path, plan ID, slug, Version, issue link, and the plan, evidence, and PRD fingerprints.
3. Confirm repository facts with git:
   - root: `git rev-parse --show-toplevel`
   - branch: `git branch --show-current`
   - HEAD/base commit: `git rev-parse HEAD`
   - worktree identity: canonical path from `git rev-parse --git-dir`
   - status: `git status --porcelain=v1 -z --untracked-files=all`
4. Refuse detached HEAD. Refuse `main` or `master` unless the user explicitly consents.
5. Capture the full pre-existing status as the immutable user-change baseline. Every later stage reconciles against it.
6. Compare that baseline with every development manifest path and QA test directory. Stop if changes overlap planned scope or make task-scoped attribution unsafe.
7. Do not stash, revert, stage, commit, absorb, or "clean up" baseline changes.
8. Discover existing repository validation commands from manifests, CI files, and documentation. Do not invent commands or install tools preemptively.
9. Run the smallest existing baseline validation covering the impacted area. Record and stop on failure; do not attribute it to the first task.
10. Detect the harness capabilities (stop if there is no child primitive), resolve every planned agent, and resolve this stage's model, all as **Resolve the harness and task agents** in `references/shared.md` describes. Pass the harness name to `init --harness`. On resume under a different harness, record a ruling, re-resolve agents that have not passed yet, and report the change.
11. Resolve the local exclude file with `git rev-parse --git-path info/exclude`. Add only the exact repository-relative state path and the exact bundle directory (`thoughts/{feature_id}/evidence/`). Do not assume `.git` is a directory, edit `.gitignore`, add a broad pattern, or untrack an existing file.
12. Stop if the state path or anything under the bundle directory is already tracked. When starting new state, stop if the bundle directory already has files, and ask the user to move them. Never delete them yourself.
13. Read `agents_md_root` from the manifest. When it is false, the AGENTS.md integration is off: skip every AGENTS.md step in this skill (baseline, chains, mid-run sync), dispatch exactly as without it, and put `AGENTS.md integration skipped: no root AGENTS.md` in the final report. Never run `agents-md-sync` in `init` mode to create one.
14. Initialize new state with `execution_state.mjs init`, or, when `execution-state.yml` already exists, validate and reconcile it (see **Resume**). Never recreate an existing state.
15. **AGENTS.md baseline.** When the AGENTS.md integration is on and new state was just initialized, check AGENTS.md at the base commit, as step 9 does for validation: `node AGENTS_PLAN --check --mode sync --paths <planned folders, comma-joined>`. The planned folders are the parent folders of every development manifest path, deduplicated and sorted, leaving out repository-root files; when none remains, use `.`. If it exits `0`, record nothing. Otherwise, stop and show the user the folders it reports, and ask whether this execution should fix them or leave them out of scope:
    - **Fix.** The `final` sync in the `exec-agents-md` stage also covers those folders, in its own `docs: sync AGENTS.md` commit.
    - **Out of scope.** The `final` and `post_review` sync checks leave those folders out, so their gates fail only on errors the execution introduced.

    Record the answer with `agents-md-baseline` (`head_sha` is the base commit, `folders` the reported folders, `decision` `fix` or `out_of_scope`, `approver` the user). Never decide for the user, and never fix those AGENTS.md files in this stage.

Keep the validator's warnings, such as sequential execution of a `Parallel: Yes` phase and plan blockers, in state and the final report. A parallel phase never authorizes fan-out.

## Resume

On every invocation under existing state, follow **Resume and reconciliation** in `references/shared.md` before any dispatch. This stage resumes at the first non-passed task that `next` selects. A state written by an older execution skill (schema 1 or 2) is a hard stop: say the execution must be restarted, and never edit, migrate, or recreate it. To restart, move or remove `thoughts/{feature_id}/execution-state.yml` (and the `thoughts/{feature_id}/evidence/` bundle folder if present, because preflight refuses a non-empty bundle folder), then run `/fab` again; the controller never deletes them itself.

When every task has already passed (`progress.implement` is `done`), skip the loop: this stage has nothing left to do. Give the final report and name `exec-agents-md` as the next stage. If execution is already `completed`, do the same, after re-verifying the bundle with `evidence-verify <state.yml>` as `references/shared.md` describes.

## Authoritative sequential loop

Repeat until all tasks pass:

1. Run `next` and select the first non-passed task.
2. Verify every declared dependency is `passed`.
3. Recompute the input fingerprints and compare them with state.
4. Capture HEAD and a complete task-start worktree snapshot.
5. Transition the task to `in_progress` before its first dispatch.
6. When the AGENTS.md integration is on, take the dispatched task's AGENTS.md chain (see **AGENTS.md context for each dispatch**).
7. Generate the task-specific brief in memory.
8. Record the dispatch, with its `agents_md` list, invoke exactly one fresh child through the persisted resolution, and wait.
9. Normalize the structured child response directly into state; do not save a separate raw report.
10. Inspect the actual diff. Child claims are not evidence.
11. Transition to `validating`.
12. Run the smallest applicable existing validations and evaluate every acceptance criterion or QA scenario.
13. Persist commands, outcomes, evidence, changed paths, deviations, warnings, findings, blockers, and rulings with `evidence`.
14. Recompute the input fingerprints.
15. On failure, run the appropriate bounded repair workflow.
16. On success, create the task checkpoint through the commit boundary below.
17. When the AGENTS.md integration is on, the task's `new_folders` is non-empty, and a later task remains, run the **Mid-run AGENTS.md sync** on those folders before the next dispatch, so later tasks get their AGENTS.md.
18. Continue to the next task without asking "should I continue?"

Never advance while the current task or a dependency is incomplete.

When the loop ends, run `status --json` and confirm `progress.implement` is `done` and `git status` still matches the user-change baseline, with no input, state, or bundle path tracked or staged. Then stop the stage and give the final report. Do not start the final AGENTS.md sync, the review, or evidence capture.

### AGENTS.md context for each dispatch

When the AGENTS.md integration is on, do this immediately before every initial attempt, repair, product-defect repair, and QA retest dispatch:

1. Rerun `validate_inputs.mjs --json` (with the same `--issue` and `--repo-root`). It also rechecks the input fingerprints, so a mid-run sync's new AGENTS.md is picked up.
2. Take the `agents_md` chain of the task whose agent is being dispatched: the task itself, or for a product-defect repair, the responsible DEV task.
3. Hash each file's exact bytes with SHA-256 (for example `shasum -a 256 <path>` or `sha256sum <path>`).
4. Pass the `[{"path","sha256"}]` list as `agents_md` in the `dispatch` resolution JSON, and list the same paths in the brief.

## Task brief contract

This contract covers the DEV and QA task dispatches of this stage, including repairs and retests. The later stages carry their own briefs: the final reviewer and its repairs in `exec-review`, the AGENTS.md writer children in `exec-agents-md`, and the capture children in `exec-evidence`.

Include only:

- canonical plan path, plan ID, slug, Version, and fingerprint
- the task's exact Markdown section from the manifest (`task.markdown`): its header table, context, instructions, files, and acceptance criteria or scenarios
- relevant dependency outcomes
- acceptance criteria or QA scenarios
- relevant files, patterns, and documentation, plus the PRD requirement IDs the task serves when the PRD is present
- declared file or test scope
- base commit and task-start diff baseline
- planned agent, effective agent, dispatch mode, dispatch model (for `auto`), and definition source
- discovered repository commands relevant to this task
- when the AGENTS.md integration is on, a **Read these first** list of the dispatch's AGENTS.md chain paths, root first, plus the precedence rule below on its own line. Inline the files' contents only when the dispatch mode cannot guarantee the child can read files; otherwise give paths only.
- exact diagnostics from the previous attempt, when repairing
- the safety constraints below

The precedence rule, stated verbatim in every brief that carries a chain:

task instructions > closest AGENTS.md > ancestor AGENTS.md > root AGENTS.md

Do not paste the full plan or conversation when the task does not need it.

Every child must:

- work in the shared checkout and inspect relevant files before editing
- follow the loaded named definition, when present
- preserve unrelated changes
- remain inside declared scope unless a tightly coupled file is necessary
- explain every scope deviation
- run applicable targeted validation
- return a structured report with changed files, criterion/scenario evidence, commands and outcomes, deviations, blockers, and remaining concerns

Every child must not:

- edit `prd.md`, `plan.md`, `evidence.md`, `execution-state.yml`, or the evidence bundle
- edit any AGENTS.md
- commit, push, merge, amend, rebase, reset, stash, revert, or clean
- stage unrelated paths
- spawn nested subagents
- redefine acceptance criteria, dependencies, or scope
- claim success without evidence

## Development gate

For each DEV task:

1. Compare the actual diff with the task-start and preflight baselines.
2. Reject unrelated changes and unexplained scope deviations. Any created, edited, or deleted AGENTS.md is a scope violation, even inside declared scope: fail the gate, and tell the repair dispatch to revert that AGENTS.md change.
3. Verify every acceptance criterion by inspection and the smallest relevant existing test, lint, type-check, or build command.
4. Record validation evidence; do not accept the developer's success statement alone.
5. If a gate fails, call `repair-failure`, then dispatch a fresh instance of the same effective task agent with exact diagnostics.
6. After a repair, transition from `repairing` to `validating`, rerun the gate, and record new evidence.
7. After the fifth failed repair round, state becomes `blocked`; stop and preserve diagnostics.

Do not weaken a criterion or edit the source plan to obtain a pass.

## QA gate and developer handoff

For each QA task:

1. Dispatch its effective QA agent to create or update the automation in the task's **Files** table, under its **Test Location** directories and filename pattern. A specification-only QA task (Files `_None_`) is verified by running each scenario manually against the implementation.
2. Run every applicable scenario and record command/output evidence.
3. Treat a child's AGENTS.md change exactly as the development gate does: a scope violation that fails the attempt, with the repair or retest dispatch told to revert it.
4. Require `PASS`, `CONCERNS`, `FAIL`, or explicitly approved `WAIVED`.
5. Advance only on `PASS` or an approved `WAIVED`.

Classify every `CONCERNS` or `FAIL` before repair:

- **Product implementation defect** — map the finding to exactly one task in the QA task's **Depends On** cell; dispatch that DEV task's effective agent with the QA evidence.
- **Test implementation defect** — redispatch a fresh QA task agent.
- **Environment or baseline defect** — record and stop. Never change code to hide it.

If more than one DEV task could own the defect and choosing would be guesswork, ask the user. Do not fan out a fix.

After every fix:

1. Increment the QA task's fix/retest round with `repair-failure`.
2. Dispatch the responsible repair agent in a fresh context.
3. Reset the QA gate to `PENDING`.
4. While the task remains `repairing`, dispatch a fresh QA agent and rerun the same QA task.
5. Transition back to `validating` and record the retest evidence and gate.

The total budget is five fix/retest rounds for that QA task, regardless of whether the defect was in product code or test code. On the fifth failed retest, block execution and preserve all findings.

## Local checkpoint commit boundary

Commit only after controller validation passes.

1. Determine the attributable path set from the task-start diff and preflight baseline.
2. Stage each exact path explicitly. Never use `git add -A`, `git add .`, or a broad path.
3. Verify the index contains no baseline, plan, state, controller-artifact, or AGENTS.md path. `prepare-commit` refuses a staged AGENTS.md.
4. If there is no attributable diff, leave the index empty and prepare an explicit `--allow-empty` checkpoint.
5. Capture:
   - expected parent: `git rev-parse HEAD`
   - staged paths: `git diff --cached --name-only -z`
   - staged tree: `git write-tree`
   - one-line commit message matching repository style
6. Persist those exact values with `prepare-commit`. State must say `committing` before `git commit`.
7. Create one local commit. Use `git commit --allow-empty` only for the explicit no-diff checkpoint.
8. Observe the new commit SHA, its parent, tree, changed paths, and exact subject.
9. Pass observed values to `complete-commit`; only then is the task `passed`.
10. If commit creation or reconciliation fails, block and stop. Never amend.

Execution artifacts stay excluded locally and never enter a task commit. Nothing is pushed or merged.

## Mid-run AGENTS.md sync

Run this only when the AGENTS.md integration is on, right after a task's checkpoint commit, when that task's `new_folders` is non-empty and a later task remains (loop step 17).

Follow the **AGENTS.md sync step** procedure in the `exec-agents-md` skill (read its `SKILL.md`), with phase `mid_run`, the task's `new_folders` as the folder list, and `after_task` set to the task ID. Its writer children run one at a time on **this stage's model** (see **Stage model for `auto` dispatches** in `references/shared.md`), not on the `exec-agents-md` stage's model. Record the step with `agents-md-sync` before the next dispatch.

A `mid_run` check that exits non-zero is recorded and reported as a warning, and the stage continues: the `final` sync in the `exec-agents-md` stage covers that folder again, and its gate blocks. The sync step's own stops still apply here (see **Hard stops**).

This is the only AGENTS.md sync this stage runs. It never runs the `final` or `post_review` phases.

## Hard stops and narrow rulings

Stop for user input or fail safely when:

- the issue is a pull request, lacks a `prd.md`, `plan.md`, or `evidence.md` artifact, or links a different plan
- an issue artifact and its local file differ under existing state, or the user has not chosen a copy for a new execution
- the plan or evidence plan is invalid, not ready, blocked, stale, changed, or inconsistent with state
- the state is corrupt, identity-mismatched, or written by an older execution skill
- dependency or execution-order corruption exists
- HEAD is detached, or the branch is `main`/`master` without consent
- pre-existing changes overlap planned scope
- baseline validation fails, or the AGENTS.md baseline check fails and the user has not chosen `fix` or `out_of_scope`
- a destructive, irreversible, security-sensitive, or external side effect needs approval
- selecting a QA defect owner would be guesswork
- the harness has no isolated child-agent primitive
- a task's five-round repair or fix/retest budget is exhausted
- task commit creation or reconciliation fails
- a passed task's commit is missing or unreachable
- the mid-run AGENTS.md sync finds `dirtyAgentsFiles`, plans more than 25 creates and updates without confirmation, sees a non-AGENTS file change, or still fails its checker after 2 retry rounds

For a non-safety ambiguity that does not alter product scope, make the narrowest reasonable ruling, persist its rationale and cost if wrong, and continue.

## Durable feedback

Follow **Durable feedback** in `references/shared.md` when the user corrects a design, structure, or convention during this stage.

## Final report

Report:

- the input source: issue link, or local-only; the sync action per file (written, identical, kept local by ruling, or API unavailable)
- plan, evidence plan, and PRD paths, Versions, and fingerprints; plan ID and slug
- whether this invocation started the execution or resumed it
- completed DEV and QA tasks
- the harness, its child primitive, and any harness change between invocations
- planned/effective agents, dispatch modes, definition sources, every `auto` fallback, and every native-to-emulated ruling
- the stage model: the value given (or none), the model recorded for every `auto` dispatch, whether it was applied (and why not, when it was not), and the named-agent tasks that did not follow it
- task commit SHAs, and any `mid_run` `docs: sync AGENTS.md` commit SHAs
- AGENTS.md integration: either the line `AGENTS.md integration skipped: no root AGENTS.md`, or
  - the preflight baseline result and, when one was recorded, its `fix` or `out_of_scope` decision and approver
  - per task, the AGENTS.md files each of its dispatches was given (from its dispatch records)
  - every `mid_run` sync, with its folders, commit SHA (or `none`), and `plan.mjs --check` exit code
- validation commands and outcomes
- QA gates and repair counts
- deviations, warnings, waivers, findings, and controller rulings
- the branch name and HEAD SHA, and `progress.implement` from `status --json`
- a clear statement that nothing was pushed, merged, or published; no pull request was opened; nothing was written to the GitHub issue; and no input or state file was committed

Link the inputs and the state file. Do not restate the full plan.

The next step is the `exec-agents-md` stage, which runs the final AGENTS.md sync: run `/fab <issue>` (or the feature ID), which continues the factory there. Do not start that stage, the review, or evidence capture from this skill.
