# Factory Fix: Right-size designs in create-tech-plan and create-feature

| Field | Value |
|---|---|
| **Fab Repository** | `neekipatel/fab` |
| **Version That Ran** | 1.6.0 |
| **Retro** | `~/.agents/fab/retro/retro-1795930200000.md` |
| **Source Issue** | [acme/api#10](https://github.com/acme/api/issues/10) |

---

## 1. Background

`/create-tech-plan` (fab 1.6.0) was run on a small feature: protect one HTTP endpoint (the MCP endpoint in a Hono/Bun API) with a static bearer token checked against SHA-256 hashes from env config, returning 401 on failure and logging every decision. The right design was one middleware file in the repository's existing `src/middleware/` folder, exporting a pure decision function for tests, with the setting parsed in the existing `src/config/env.ts`. The skill instead proposed a new `src/mcp-auth/` folder with separate parser, "service", and middleware files, and asked only which new folder to use. The user had to push back: "why do I need anything more than a middleware for this auth? … Why do I even need a mcp-auth folder". Earlier, `create-feature` had widened "a single static bearer token" into multiple labelled tokens with rotation, logged as Assumptions. The correction was then saved only to one user's agent-local memory, which other developers and CI runs never see.

## 2. Root Causes

| ID | Category | Evidence | Summary |
|---|---|---|---|
| `RC-1` | skill-instructions | `skills/create-tech-plan/references/architecture-principles.md:3`, `skills/create-tech-plan/references/architecture-principles.md:17-19`, `skills/create-tech-plan/references/architecture-principles.md:206-282`, `skills/create-tech-plan/SKILL.md:18`, `skills/create-tech-plan/SKILL.md:267`, `skills/create-tech-plan/SKILL.md:308` | Layering is "CRITICAL" and "always", with no rule of proportion and no over-layering anti-pattern |
| `RC-2` | skill-compliance | `skills/create-tech-plan/SKILL.md:234-239` | "Analyze existing patterns" existed but lost to the doctrine, and nothing checked it |
| `RC-3` | skill-instructions | `skills/create-tech-plan/SKILL.md:190-197`, `skills/create-tech-plan/SKILL.md:304` | Placement questions are unguided, so every option invented new structure |
| `RC-4` | skill-instructions | `skills/create-feature/SKILL.md:32`, `skills/create-feature/SKILL.md:101` | Scope additions are logged as Assumptions, and the PRD may name files |
| `RC-6` | skill-instructions | `skills/create-tech-plan/SKILL.md:301-317` | No skill says where a user's correction should be recorded, so it went to local memory |

## 3. Changes

### `skills/create-tech-plan/references/architecture-principles.md`

- Add a **Proportionality** section near the top: layer separation applies only when code wraps a real external system (SDK, database, third-party API) or holds domain logic with more than one caller.
- Under it, cover cross-cutting request concerns (auth, headers, request logging, rate limits, CORS): they go in the framework's middleware or interceptor mechanism, as one file exporting a pure decision function for tests.
- Add **Anti-pattern 6: Ceremony layering / speculative structure**, with examples: new folders, a service with one caller, a parser file for one env var, a client wrapper around a built-in library.
- Add a second short worked example — the bearer-token middleware — showing the one-file design as correct.
- Add checklist items "every file and folder beyond the minimal design is justified" and "existing folders were reused before new ones were created".

### `skills/create-tech-plan/SKILL.md`

- Add a **Minimal design first** step before task decomposition: write down the smallest design that meets the PRD (fewest files, existing folders, existing config, logging, and test mechanisms); every extra file, folder, or layer gets a one-line justification tied to a requirement in the task Notes.
- State that the repository's conventions (folder AGENTS.md files, sibling files of the same kind) win over the generic doctrine.
- Any question about code placement or structure includes "no new structure — extend the existing file or folder", naming the concrete file or folder, listed first when viable.
- Add a **Durable Feedback** section: when the user corrects a design, structure, or convention, propose the edit to the target repository's `AGENTS.md` (repository rule) or to this skill (general rule); never rely on agent-local memory alone; edit only after approval.

### `skills/create-tech-plan/assets/validate_plan_md.mjs`

- Add warnings, not errors, when complexity is `low` and the plan creates more than five source files (test files excluded), or creates a new source folder.
- Add matching cases to `validate_plan_md.test.mjs` and keep every existing test passing.

### `skills/create-feature/SKILL.md`

- Any capability the issue does not state (multiple tokens, rotation, labels, extra validation, extra endpoints) becomes an Open Question, never an Assumption.
- When wording is ambiguous ("hashes" vs one hash, "label or fingerprint"), take the narrower reading and record the wider one as an Open Question.
- Add an **Added Beyond the Issue** list (or `_None_`) so reviewers can see scope growth.
- Keep the PRD at the product level: no repository file paths, module names, or framework choices.
- Add the same **Durable feedback** section as create-tech-plan.

## 4. Constraints

- Read each skill's `SKILL.md` and its `references/` files in full before editing.
- Keep the skills generic; mention this incident only as a clearly labelled example, with no repository-specific rules.
- Do not change the plan or PRD template headings, tables, or IDs; create-evidence-plan and exec-implement parse them.
- Bump the fab version (minor) in `package.json` with `npm version minor --no-git-tag-version`, and update the README.
- Run every test in the repository, including `validate_plan_md.test.mjs` and the issue_artifacts tests, and report the results.
- Work on a branch and open a pull request; do not merge.

## 5. Done When

- Re-run `/create-tech-plan https://github.com/acme/api/issues/10` without any pushback: the plan creates one middleware file in the existing `src/middleware/` folder, parses the setting in the existing `src/config/env.ts`, creates no new source folder, and sizes QA tasks to a low-complexity change.
- Re-run `/create-feature` on the same issue: multiple tokens, labels, and rotation appear as Open Questions and under Added Beyond the Issue, not as Assumptions.
