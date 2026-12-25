---
name: exec-review
description: Use when the factory's review stage must run, or the user asks to review, re-review, or repair an executed feature plan, from a GitHub issue link or a feature ID. Runs one factory stage, the third of the four execution stages - attaches to the execution exec-implement started and, once the final AGENTS.md sync has passed, runs the whole-plan review with its adversarial correctness pass, repairs load-bearing findings in separate local fix commits until a fresh review passes, and rechecks AGENTS.md after any fix. Never runs tasks or evidence capture, and never pushes or opens a pull request.
metadata:
  argument-hint: '<GitHub issue URL | owner/repo#n> | <feature_id> | resume <feature_id>'
---

# Review an Executed Plan

Run the final completion gate of an execution whose tasks have all passed and whose `final` AGENTS.md sync has passed. Act as the controller: attach to the existing execution, reconcile it, run the broadest justified validation, have one fresh read-only reviewer check the whole plan, repair every load-bearing finding through the responsible task's agent in separate local fix commits, review again until the gate passes, and keep AGENTS.md in sync with any fix. Stop safely when proof is insufficient.

Pipeline position:

```text
create-feature        → prd.md       (issue artifact)
create-tech-plan      → plan.md      (issue artifact)
create-evidence-plan  → evidence.md  (issue artifact)
exec-implement        → task commits + execution-state.yml
exec-agents-md        → final docs: sync AGENTS.md commit
exec-review           → whole-plan review + fix commits          ← this skill
exec-evidence         → thoughts/{feature_id}/evidence/ bundle; execution completed
create-github-pr      → pushed branch + evidence prerelease + pull request
```

The factory command `/fab` runs these stages in order. This skill is one stage: it does the whole-plan review and its repairs, and nothing else.

**Read `../exec-implement/references/shared.md` in full first.** It holds the rules every execution stage follows: the non-negotiable invariants, input resolution, the input sync from the GitHub issue, the controller commands, harness and agent resolution, the stage model for `auto` dispatches, attaching to an existing run, and resume and reconciliation. Here `<skill-dir>` is the `exec-implement` skill folder, as that file defines it: the sibling `../exec-implement` of this skill's own folder, resolved to an absolute path before you run any `node` command from the repository root. The controller scripts are `<skill-dir>/assets/validate_inputs.mjs` and `<skill-dir>/assets/execution_state.mjs`.

## What this stage does, and where it ends

- It never starts an execution. It attaches to the one `exec-implement` started.
- It requires `progress.agents_md` to be `done`. Otherwise it stops and names the first earlier stage that is not `done`: `exec-implement`, then `exec-agents-md`.
- It runs the **Final completion gate** below: reconcile, validate, review, repair, review again, and the post-review AGENTS.md recheck.
- It is done when `status --json` reports `progress.review` as `done`: the final review is `PASS`, no final-review fix commit is pending, and, when the AGENTS.md integration is on, the latest `final` or `post_review` sync passed at the completed head.
- It never runs a task, the `final` AGENTS.md sync, or evidence capture, and never marks the execution complete. The next stage is `exec-evidence`.

## Steps

1. **Attach to the existing run**, following **Attach to an existing run** in `shared.md` step by step: resolve the input, require `execution-state.yml`, check the inputs for drift read-only, validate the inputs and the state, record the harness and resolve this stage's model, verify every passed task's commit, and read `progress` from `status --json`. When `progress.agents_md` is not `done`, stop: name the first earlier stage that is not `done` (`exec-implement` when `progress.implement` is `pending`, otherwise `exec-agents-md`), and say that `/fab <issue or feature ID>` runs it. Then do **Resume and reconciliation** steps 5 onward in `shared.md`.
2. **Already done.** When `progress.review` is `done`, the review already passed. Do nothing more; give the final report and name `exec-evidence` as the next stage.
3. **Resume an interrupted gate** from state, never from conversational memory:
   - a final-review fix commit left pending (`final_review.pending_commit` set): reconcile it with `complete-final-commit` (see **Repair loop** step 7), accepting a new HEAD only when its parent, staged tree, changed paths, and exact message match the persisted values; otherwise stop
   - a `CONCERNS` or `FAIL` gate, including one reopened by an evidence product defect: continue the **Repair loop**
   - a `PASS` gate whose required `post_review` sync has not passed: continue at **After review fixes**
   - otherwise: start the **Final completion gate** at step 1
4. **Run the Final completion gate** below until `progress.review` is `done`, then give the final report.

## Final completion gate

Every planned task is `passed` and the `final` AGENTS.md sync has passed before this gate starts.

1. Reconcile task order, dependencies, state, task commits, `mid_run` sync commits, the `final` sync commit, actual changed files (`git diff --name-only <base>..HEAD`), and the plan manifest. Stop on any unexplained difference.
2. Run the broadest existing repository validation justified by the changed areas, and keep its commands and outcomes as review evidence.
3. The `final` AGENTS.md sync already ran and passed in the `exec-agents-md` stage; this stage never runs it. `final-review` refuses to record a review without a passing `final` sync, so a refusal here means `exec-agents-md` must run again: stop and name it.
4. Dispatch one fresh read-only `auto` reviewer as a `general-purpose` child, on this stage's model (see **Stage model for `auto` dispatches** in `shared.md`: the stage model when one was given, otherwise no model override, recorded as `model: null`). Never pick a model yourself.
5. Ask it to check plan compliance, every acceptance criterion, regressions, extra or missed scope, and missing validation evidence, and to run an adversarial correctness pass that does not assume the plan's design is right:
   - boundary data: zero, empty, null, maximum
   - concurrent or repeated execution of startup and setup code
   - process environment assumptions: working directory, build output layout, file locations
   - least-privilege credentials
6. When the AGENTS.md integration is on, give it the **Boundaries & Gotchas** sections of the AGENTS.md files for the changed folders: for each changed folder, the closest existing AGENTS.md at or above it, plus the root AGENTS.md, read after the latest `final` or `post_review` sync. Ask it also to check for boundary violations, and for convention breaks that the plan does not explain. Hash each of those files' exact bytes with SHA-256 for the record.
7. The reviewer must not edit, stage, or commit anything, and must not rerun a broad suite without a specific reason. It returns a structured report: gate, findings (each with its evidence and whether it is load-bearing), and the commands it ran with their outcomes.
8. Record `PASS`, `CONCERNS`, or `FAIL`, with the validation commands, the findings, and those AGENTS.md files' `{path, sha256}` list as `agents_md` in the result JSON:

```sh
node <skill-dir>/assets/execution_state.mjs final-review <state.yml> \
  --result-json '<final-review-json>'
```

A finding that makes the product fail in a reachable deployment or on reachable data is load-bearing, even when the plan chose that design. Route it through the repair loop; never record it as minor. A `PASS` may carry only findings that are not load-bearing.

On `PASS`, continue at **After review fixes** when one or more final-review fix commits were made in this gate; otherwise the gate is done. On `CONCERNS` or `FAIL`, run the **Repair loop**.

### Repair loop

On a load-bearing finding:

1. Map it to one responsible passed task. If more than one task could own it and choosing would be guesswork, ask the user. Do not fan out a fix.
2. Record and dispatch that task's effective agent (resolved as in **Resolve each task's agent** in `shared.md`; an `auto` agent runs on this stage's model) in a fresh context, with the reviewer's findings as exact diagnostics:

```sh
node <skill-dir>/assets/execution_state.mjs final-repair-dispatch <state.yml> <task-id> \
  --resolution-json '<resolution-json>'
```

   When the AGENTS.md integration is on, first rerun `validate_inputs.mjs --json` (with the same `--issue` and `--repo-root`), take the responsible task's `agents_md` chain, hash each file's exact bytes with SHA-256, and pass the `[{"path","sha256"}]` list as `agents_md` in the resolution JSON. Build the brief by the **Task brief contract** in `exec-implement`'s `SKILL.md`: the responsible task's section, its AGENTS.md chain as the **Read these first** list with that contract's precedence rule, and the same child must and must-not rules.
3. Use the same five-round repair and validation discipline as `exec-implement`'s **Development gate**: compare the diff with the review-start baseline, reject unrelated changes and unexplained scope deviations, treat any created, edited, or deleted AGENTS.md as a scope violation (the next repair dispatch reverts it), and verify the fix by inspection and the smallest relevant existing test, lint, type-check, or build command. Never accept the agent's success statement alone, and never weaken a criterion or edit the plan to obtain a pass.
4. Persist the repair validation before staging:

```sh
node <skill-dir>/assets/execution_state.mjs final-repair-evidence <state.yml> \
  --evidence-json '<final-repair-evidence-json>'
```

5. Stage only the fix, each exact path explicitly, then persist the commit boundary (expected parent, staged paths, staged tree, one-line message) with `prepare-final-commit`. It refuses a staged AGENTS.md; a fix that changed one fails the scope gate, and the repair dispatch reverts it.
6. Create a separate local fix commit; never amend a task commit or an earlier fix commit.
7. Reconcile it with `complete-final-commit`, passing the observed parent, tree, changed paths, and exact subject. A mismatch, or a failed commit, is a hard stop.
8. Rerun a fresh whole-plan review: gate steps 1, 2, and 4 to 8 again, with a new reviewer child and the same AGENTS.md context as above.

After five unsuccessful final-review repair rounds, block and stop. The script blocks the execution when a review that is not `PASS` is recorded after the fifth round, and `final-repair-dispatch` refuses a sixth.

### After review fixes

When the AGENTS.md integration is on and a fresh review passes after one or more final-review fix commits, recheck AGENTS.md before this stage ends:

1. Take the folders those fixes touched: `git diff --name-only <latest sync record's head_sha>..HEAD`, reduced to folders as for changed folders in `exec-agents-md`'s **AGENTS.md sync step**.
2. Run `node AGENTS_PLAN --check --mode sync --paths <those folders>` (`AGENTS_PLAN` is `../agents-md-sync/scripts/plan.mjs` from this skill's folder), leaving out any `out_of_scope` baseline folders (see **Baseline folders** in that step), and record those as `excluded_folders`.
3. If it exits `0`, record `agents-md-sync` with phase `post_review`, `commit: null`, the current HEAD, and `check_exit: 0`.
4. Otherwise, run the **AGENTS.md sync step** in the `exec-agents-md` skill (read its `SKILL.md`) with phase `post_review` on those folders. Its writer children run one at a time on **this stage's model**, not on the `exec-agents-md` stage's model. Its new `docs: sync AGENTS.md` commit becomes the completed head, and the passing review stands. Stop on a non-zero exit.

Record the `post_review` sync either way. `evidence-start` in the next stage refuses unless the latest `final` or `post_review` sync passed at the completed head, and `progress.review` stays `pending` until it does.

When the AGENTS.md integration is off, no recheck runs and no `agents-md-sync` record is made.

### Evidence capture resets

Recording any final review, completing any final-review fix commit, and recording a `final` or `post_review` sync commit each reset evidence capture. Evidence is only valid for the head the latest passing review approved, plus any sync commit recorded after it. This stage never captures evidence and never runs `evidence-start`.

## Rulings

- **Evidence product defect.** When `exec-evidence` later reports an evidence item as a `product_defect` (the implementation fails an acceptance condition), the script reopens the final review as `FAIL`, with each finding prefixed by the item ID, and `progress.review` goes back to `pending`. `/fab` then resumes this stage, not `exec-evidence`. Treat the reopened findings as load-bearing: run the **Repair loop** (map to one responsible task, dispatch, validate, fix commit, fresh review) and **After review fixes**. Once `progress.review` is `done` again, `exec-evidence` captures again from the new head.
- For a non-safety ambiguity that does not alter product scope, make the narrowest reasonable ruling, persist its rationale and cost if wrong, and continue.

## Hard stops

Stop for user input or fail safely when:

- any stop from **Attach to an existing run** in `shared.md`: no state, input drift, invalid inputs or state, a state from an older execution skill, no child primitive, or a passed task's commit missing or unreachable
- `progress.agents_md` is not `done` (name `exec-implement` or `exec-agents-md`)
- reconciliation finds an unexplained difference in task order, dependencies, state, commits, changed files, or the plan manifest
- the repository validation fails for a reason outside the feature
- `final-review` refuses for lack of a passing `final` sync (name `exec-agents-md`)
- selecting a final-review defect owner would be guesswork
- a destructive, irreversible, security-sensitive, or external side effect needs approval
- the five-round final-review repair budget is exhausted
- final-review fix commit creation or reconciliation fails
- the `post_review` AGENTS.md sync step finds `dirtyAgentsFiles`, plans more than 25 creates and updates without confirmation, sees a non-AGENTS file change, still fails its checker after 2 retry rounds, or its check exits non-zero

Never fix a failure by editing the inputs or state, never weaken a criterion, and never skip a record to move on.

## Durable feedback

Follow **Durable feedback** in `shared.md` when the user corrects a design, structure, or convention during this stage.

## Final report

Report:

- the input source (issue link, or local-only) and the drift check result
- that this stage attached to an existing execution, the harness, and `progress.agents_md`
- the repository validation commands and outcomes
- the final review result and attempt count, including any review reopened by an evidence product defect, and its findings
- final-review repair rounds: per round, the responsible task, the effective agent, its validation, and the outcome
- final-review fix commit SHAs
- AGENTS.md integration: either the line `AGENTS.md integration skipped: no root AGENTS.md`, or
  - the AGENTS.md files given to each reviewer and to each repair dispatch
  - the `post_review` sync, when one was required: its folders, any `excluded_folders`, its `docs: sync AGENTS.md` commit SHA (or `none`), and its `plan.mjs --check` exit code
- the stage model: the value given (or none), the model the reviewer, `auto` repair agents, and any writer children ran on (`null` when no override was passed), whether it was applied (and why not, when it was not), and any named repair agent that did not follow it
- deviations, warnings, findings, and controller rulings
- the branch name, completed head SHA, and `progress.review` from `status --json`
- a clear statement that nothing was pushed, merged, or published; no pull request was opened; nothing was written to the GitHub issue; no evidence was captured; and no input or state file was committed

The next step is the `exec-evidence` stage, which captures the reviewer evidence from the completed head: run `/fab <issue>` (or the feature ID), which continues the factory there. Do not start evidence capture from this skill.
