---
name: exec-evidence
description: Use when the factory's evidence-capture stage must run, or the user asks to capture, recapture, or resume the reviewer evidence of an executed and reviewed feature plan, from a GitHub issue link or a feature ID. Runs one factory stage, the last of the four execution stages - attaches to the execution exec-implement started and, once the whole-plan review has passed, captures every reviewer evidence item declared in evidence.md from the exact completed commit into the local, uncommitted bundle thoughts/{feature_id}/evidence/, then marks the execution completed. Never runs tasks, the AGENTS.md sync, or the review repair loop, and never pushes, commits evidence, or opens a pull request.
metadata:
  argument-hint: '<GitHub issue URL | owner/repo#n> | <feature_id> | resume <feature_id>'
---

# Capture Evidence for an Executed Plan

Capture the reviewer evidence of an execution whose whole-plan review has passed. Act as the controller: attach to the existing execution, check out the exact completed commit in a temporary detached worktree, have one fresh capture child at a time produce each evidence item, verify every artifact yourself, record each attempt in state, write the evidence manifest, and mark the execution completed. Stop safely when proof is insufficient.

Pipeline position:

```text
create-feature        → prd.md       (issue artifact)
create-tech-plan      → plan.md      (issue artifact)
create-evidence-plan  → evidence.md  (issue artifact)
exec-implement        → task commits + execution-state.yml
exec-agents-md        → final docs: sync AGENTS.md commit
exec-review           → whole-plan review + fix commits
exec-evidence         → thoughts/{feature_id}/evidence/ bundle; execution completed   ← this skill
create-github-pr      → pushed branch + evidence prerelease + pull request
```

The factory command `/fab` runs these stages in order. This skill is one stage: it captures the evidence and completes the execution, and nothing else.

**Read `../exec-implement/references/shared.md` in full first.** It holds the rules every execution stage follows: the non-negotiable invariants, input resolution, the input sync from the GitHub issue, the controller commands, harness and agent resolution, the stage model for `auto` dispatches, attaching to an existing run, and resume and reconciliation. Here `<skill-dir>` is the `exec-implement` skill folder, as that file defines it: the sibling `../exec-implement` of this skill's own folder, resolved to an absolute path before you run any `node` command from the repository root. The controller scripts are `<skill-dir>/assets/validate_inputs.mjs` and `<skill-dir>/assets/execution_state.mjs`.

## What this stage does, and where it ends

- It never starts an execution. It attaches to the one `exec-implement` started.
- It requires `progress.review` to be `done`. Otherwise it stops and names the first earlier stage that is not `done`: `exec-implement`, then `exec-agents-md`, then `exec-review`.
- It runs the **Evidence capture** below: start or resume, capture each item in declaration order, any approved waivers, and finish.
- It is done when the state's `status` is `completed`, with the bundle verified by `evidence-verify`.
- It never runs a task, an AGENTS.md sync, the whole-plan review, or the review repair loop. An evidence product defect sends the execution back to `exec-review` (see **Rulings**). The next step after this stage is publication with `create-github-pr`.

## Steps

1. **Attach to the existing run**, following **Attach to an existing run** in `shared.md` step by step: resolve the input, require `execution-state.yml`, check the inputs for drift read-only, validate the inputs and the state, record the harness and resolve this stage's model, verify every passed task's commit, and read `progress` from `status --json`. When `progress.review` is not `done`, stop: name the first earlier stage that is not `done` (`exec-implement` when `progress.implement` is `pending`, otherwise `exec-agents-md` when `progress.agents_md` is `pending`, otherwise `exec-review`), and say that `/fab <issue or feature ID>` runs it. Then do **Resume and reconciliation** steps 5 onward in `shared.md`.
2. **Already done.** When the state's `status` is `completed`, do not recapture. Re-verify the bundle with `evidence-verify <state.yml>`; stop and report when it fails. Otherwise give the final report and name the next step.
3. **Resume from state**, never from conversational memory: start or resume at **Start or resume** below. Restarting on the same head keeps passed items and their attempt counts; a new head resets them. After an environment block that the user has fixed, resume with `execution <state.yml> in_progress`, then `evidence-start` on the same head.
4. **Run Evidence capture** below until the execution is `completed`, then give the final report.

## Evidence capture

Produce every reviewer evidence item declared in `evidence.md`, from the exact completed commit, into the local bundle `thoughts/{feature_id}/evidence/`. The bundle is generated output: it is excluded locally, never staged, never committed, and never uploaded by this skill. `/create-github-pr` later verifies it with `evidence-verify` and publishes it unchanged.

### Start or resume

1. Derive the completed head: the last commit in the final review's commit list (final-review fix commits and `final` or `post_review` sync commits), otherwise the last task commit. Require `git rev-parse HEAD` to equal it. When the AGENTS.md integration is on, `evidence-start` also refuses unless the latest `final` or `post_review` sync record passed (`check_exit` 0) at that head; a refusal means `exec-review` must run again, so stop and name it.
2. Confirm every capability in **1.3 Evidence Capabilities**, and every command, fixture, role, target, and reset procedure named by each item, exists in the repository at that head or in its documentation. Stop on an invented or unavailable capability. Report the item ID and its source refs, and direct the user to `/create-evidence-plan` (or `/create-tech-plan` when a planned harness task is missing). Never substitute a safer-looking runner.
3. Before dispatching, classify every call an item makes to a non-local target. A call that the evidence plan's **Instructions** name explicitly, with its target and what is sent, is approved by that plan: the brief tells the child to run it exactly as written. Any other non-local, shared, or production target, any use of real credentials or personal data, and any cost stops for the user's approval. Otherwise, evidence runs only against local, preview, sandbox, or disposable targets with synthetic data. For example, an item whose Instructions render Markdown with `gh api markdown` runs that call as written; the brief must not swap in a local renderer.
4. Create a fresh `mktemp -d` outside the repository. Add the capture checkout with `git worktree add --detach <tmp>/capture <head>`, and confirm its HEAD and clean tree. Run dependency setup only when the repository documents it, and only inside this checkout. Do not copy ignored dependencies, `.env` files, or configuration from the user's worktree.
5. Create the bundle directory if needed, then record the start:

```sh
node <skill-dir>/assets/execution_state.mjs evidence-start <state.yml> \
  --capture-json '{"head_sha":"<sha>","bundle_path":"<abs bundle>","capture_worktree":"<abs tmp worktree>"}'
```

   The script refuses a head other than the completed head. Restarting on the same head keeps passed items and attempt counts; a new head resets them.

### Capture each item, in declaration order

For each item that has not passed:

1. Dispatch one fresh `auto` child per attempt: a `general-purpose` child on this stage's model (see **Stage model for `auto` dispatches** in `shared.md`: the stage model when one was given, otherwise no model override, recorded as `model: null`). Never pick a model yourself. Give it only:
   - the item's exact Markdown section from the manifest
   - the capabilities table
   - the exact Markdown of every task and scenario it cites in **Source Refs**
   - the PRD requirement text for cited `US-`/`FR-` IDs
   - the capture checkout path and the absolute bundle path
   - the head SHA
   - the safety rules below
   - exact diagnostics from the previous attempt, when retrying

   Never add a restriction to the brief that contradicts the item's literal **Instructions**. A conflict between them and a safety rule is a stop for the user, not a brief edit.

   Give capture children no AGENTS.md by default. Include a folder's AGENTS.md, read from the capture checkout, only when the item's **Source Refs** point into that folder and that AGENTS.md documents how to run something there (a command, server, fixture, or reset).
2. The child follows the instructions literally, including the named target, fixture, role, viewport, command, action sequence, and cleanup, using browser or computer-control tools when the item requires them. It writes each artifact to its exact bundle-relative path. When an artifact holds command output, the child writes the command line and its exit status (`exit=<n>`) into the artifact after the output, even when the instructions do not say so, so a correct empty result such as "no matches" still leaves a non-empty file. It returns:
   - sanitized commands with exit statuses
   - started processes, with PIDs and readiness checks
   - cleanup results
   - a per-condition observation

   It must not edit source files, the inputs, or state; commit or push; or spawn subagents. It must stop any process it starts and run the documented reset for any synthetic records or disposable infrastructure it creates.
3. The controller verifies. Child claims are not evidence:
   - open every artifact
   - confirm it contains no secrets, tokens, cookies, credentials, real personal data, or absolute home-directory paths
   - judge each **Acceptance** condition against the actual artifact
   - confirm the capture checkout is still clean and the user's worktree is unchanged from the baseline
4. Record the attempt:

```sh
node <skill-dir>/assets/execution_state.mjs evidence-item <state.yml> <EVID-id> \
  --result-json '<evidence-result-json>'
```

   - **`PASS`**: requires `commands`, and one `acceptance_results` entry per condition, in order, with the condition's exact text, `PASS` (or a user-approved `WAIVED`), and a reason. The script checks that every declared artifact exists in the bundle, is a non-empty regular file, is not a symlink, and resolves inside the bundle. It records each file's size and SHA-256. An empty artifact is refused on purpose, since it looks the same as a capture that never ran. When a command's correct output is empty, recapture it with the command and its exit status recorded in the file; never make the file non-empty with filler.
   - **`FAIL`** with a `classification`:
     - `capture_defect`: the capture went wrong. Retry with a fresh child and the diagnostics. The fifth failed attempt blocks the item and the run.
     - `product_defect`: the implementation fails an acceptance condition. The script reopens the final review as `FAIL`, prefixing each finding with the item ID, and `progress.review` goes back to `pending`. Stop this stage here (see **Rulings**); do not run the repair loop.
     - `environment`: equivalent to `BLOCKED`.
   - **`BLOCKED`**: an unsafe, unavailable, or misconfigured environment. The run blocks; report it and stop. Never change code to hide an environment problem. After the user fixes it, a later invocation resumes with `execution in_progress` and `evidence-start` on the same head.

   Every result includes `dispatch: {"model": …}`, plus any `cleanup` and `findings`. When the child was given an AGENTS.md, add its `{path, sha256}` list as `dispatch.agents_md`.
5. Delete any stray file the child left in the bundle that is not a declared artifact.

Each item gets at most five capture attempts per head. The limit is not configurable.

### Waive one evidence condition

A person can waive one **Acceptance** condition of an item, the way a QA gate can be waived. The waiver covers only that condition on this head. Every other condition still needs its own `PASS` or its own approved waiver, and every declared artifact is still required.

1. Offer a waiver only when a condition fails for a reason the feature did not cause and cannot fix within its scope. For example, a repository-wide lint or type-check whose findings are all in files the run did not change (`git diff --name-only <base>..<head>`). Never offer one for a product defect or a capture defect; those go through their repair loops.
2. Stop and show the user the item ID, the condition's exact text, what the artifact shows, and why the feature did not cause it. Ask whether to waive that one condition. Never waive on your own, and never treat one approval as covering another condition or item.
3. If the user approves, record the attempt as `PASS`, with that condition's entry set to `WAIVED`, the observed `reason`, and a `waiver` holding the user's `approver`, `reason`, and `accepted_risk`:

```json
{"condition": "<exact condition text>", "result": "WAIVED", "reason": "<what the artifact shows>",
 "waiver": {"approver": "<who approved>", "reason": "<why they waived it>", "accepted_risk": "<what stays unproven>"}}
```

   `evidence-item` refuses a `WAIVED` entry without all three fields. The waiver is recorded in state and in `evidence-manifest.json`, so `create-github-pr` shows it to the reviewer.
4. If the user declines, record the attempt as `FAIL` with its classification, or as `BLOCKED`.

A recapture from a new head starts over, so a condition that fails again needs a new approval.

### Finish

1. Run `evidence-complete`. It re-hashes every artifact against its recorded SHA-256 and refuses undeclared files in the bundle. It then writes a deterministic `evidence-manifest.json` at the bundle root, with no absolute paths, and records its SHA-256. The manifest contains:
   - the input identities and fingerprints
   - the branch, base, and head
   - the final review result
   - every item's acceptance results, commands, and cleanup
   - every artifact's size and SHA-256

```sh
node <skill-dir>/assets/execution_state.mjs evidence-complete <state.yml>
```

2. Remove the capture checkout with `git worktree remove <tmp>/capture`, then delete the temp directory. These are the only worktree and file removals this skill performs. If capture blocked, leave both in place and report their paths.
3. Confirm that `git status` still matches the baseline, and that no input, state, or bundle path is tracked or staged.
4. Mark execution complete:

```sh
node <skill-dir>/assets/execution_state.mjs execution <state.yml> completed
```

The script refuses completion unless every task passed, the final review is `PASS`, and evidence capture passed on the completed head. Then run `evidence-verify <state.yml>` to confirm the bundle. Leave the branch, commits, and bundle in place. Do not push, open a pull request, or invoke `create-github-pr`.

## Rulings

- **Evidence product defect.** When an item is recorded as `FAIL` with `product_defect`, the script reopens the final review as `FAIL`, with each finding prefixed by the item ID, and `progress.review` goes back to `pending`. This stage stops there: it does not map the defect to a task, dispatch a repair, make a fix commit, or run a review. Remove the capture checkout and its temp directory as in **Finish** step 2, because the next capture starts from a new head in a fresh checkout; if removal fails, report their paths. Report that `/fab <issue or feature ID>` resumes at `exec-review`, which owns the repair loop and the fresh review. Once `progress.review` is `done` again, this stage captures again from the new head.
- For a non-safety ambiguity that does not alter product scope, make the narrowest reasonable ruling, persist its rationale and cost if wrong, and continue.

## Hard stops

Stop for user input or fail safely when:

- any stop from **Attach to an existing run** in `shared.md`: no state, input drift, invalid inputs or state, a state from an older execution skill, no child primitive, or a passed task's commit missing or unreachable
- `progress.review` is not `done` (name `exec-implement`, `exec-agents-md`, or `exec-review`), including after a `product_defect` reopens the review
- HEAD is not the completed head, or `evidence-start` refuses for lack of a passing `final` or `post_review` sync (name `exec-review`)
- an evidence capability is missing or invented
- a capture target is not local or disposable and the evidence plan's Instructions do not name it, or an item needs real credentials, personal data, or cost without approval
- an item's literal Instructions conflict with a safety rule
- an artifact holds sensitive data
- cleanup fails
- an evidence **Acceptance** condition fails for a reason outside the feature, and the user has not decided whether to waive it
- an evidence item's five capture attempts on this head are exhausted
- the environment is blocked (`BLOCKED`, or `FAIL` classified `environment`)
- `evidence-complete`, `execution completed`, or `evidence-verify` refuses
- a destructive, irreversible, security-sensitive, or external side effect needs approval

Never fix a failure by editing the inputs, state, or bundle, never weaken a criterion, and never skip a record to move on.

## Durable feedback

Follow **Durable feedback** in `shared.md` when the user corrects a design, structure, or convention during this stage.

## Final report

Report:

- the input source (issue link, or local-only) and the drift check result
- that this stage attached to an existing execution, the harness, and `progress.review`
- the final review result, including any review reopened by an evidence product defect
- evidence capture: the head SHA, each item's result, attempt count, and acceptance outcomes
- every waived condition with its approver, reason, and accepted risk
- the AGENTS.md files given to any capture child, or that none were given
- the bundle path and the `evidence-manifest.json` SHA-256, and the `evidence-verify` result
- the stage model: the value given (or none), the model every capture child ran on (`null` when no override was passed), and whether it was applied (and why not, when it was not)
- deviations, warnings, findings, and controller rulings
- the branch name, completed head SHA, and the execution `status`
- a clear statement that nothing was pushed, merged, or published; no pull request was opened; nothing was written to the GitHub issue; and no evidence, input, or state file was committed

Link the inputs, the state file, and the evidence bundle. Do not restate the full plan.

The next step is publication: run `/fab <issue>` (or the feature ID), which continues the factory there, or `/create-github-pr <issue>` alone. It verifies this run and bundle, pushes the branch, uploads the evidence, and opens a pull request that closes the issue. Do not invoke it from this skill. Changing the bundle after completion makes publication refuse it.

When this stage stopped on a `product_defect`, the next step is instead `/fab <issue>`, which resumes at `exec-review`.
