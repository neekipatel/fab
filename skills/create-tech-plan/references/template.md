# Plan Template and Formatting Rules

Read this file before writing `plan.md` (Phase 4). It defines the exact Markdown structure, the formatting rules that keep every plan identical in shape, the plain-language rules for the Analysis section, the file-change rules, and the final artifact checklist.

The structure is fixed so that people can scan any plan the same way and so `assets/validate_plan_md.mjs` can check it. Do not add, remove, rename, renumber, or reorder headings.

## Formatting rules

1. **Fixed headings.** The document has exactly the headings shown in the template, in that order, with the same numbering and wording. The only repeated headings are one `### DEV-XXX: {title}` per implementation task, one `### QA-XXX: {title}` per QA task, and one `##### QA-XXX-SXX: {name}` per test scenario.
2. **Every section is present.** When a section has nothing to say, its body is the single line `_None_`. Never omit a heading, and never leave a heading with an empty body.
3. **Two table shapes only.**
   - **Field tables** describe one record: the header is `| Field | Value |` and every row is `| **{Field Name}** | {value} |`, with the rows exactly as listed in the template, in the same order.
   - **List tables** hold one row per item, with the columns exactly as listed in the template. An empty list table is replaced by `_None_`.
4. **Labelled blocks.** Where the template shows a bold label on its own line (for example `**Details**`), the next block is the table or list for that label, or `_None_`.
5. **Lists inside a cell** are comma-separated, with each path, ID, or identifier wrapped in backticks: `` `src/a.ts`, `src/b.ts` ``. Use `_None_` for an empty cell list.
6. **Booleans are `Yes` or `No`.** Enumerated values are written exactly as listed (lowercase where the template shows lowercase).
7. **Escape pipes.** A literal `|` inside a table cell is written `\|`. A cell never spans lines; long text belongs in a prose section instead.
8. **Code identifiers are wrapped in backticks** everywhere except the plain-language Analysis fields, which do not contain code identifiers at all.
9. **Fenced code blocks** are allowed only inside Instructions, Notes, and Migrations notes, never inside tables.
10. **No placeholders.** Every `{...}` in the template is replaced. Nothing in curly braces survives outside code spans and code blocks.
11. **Title.** The first line reads `# Plan: {subject} — {what this plan does}`, split by an em dash.
12. **Every task names its executing agent** in its **Agent** cell: the exact name of an agent available in the environment, or `auto`. Never leave it empty and never invent a name — see **Agent Assignment** in `SKILL.md`.
13. **Every task has a Files table.** The Files tables of all dev and QA tasks are the plan's file manifest — see **File Change Lists** below. A QA task's Files is `_None_` only in specification mode (see `references/qa-mode.md`).
14. **Keep `Required` consistent with its payload.** In Deployment, Migrations **Required** is `Yes` if and only if **Scripts** is not `_None_`, and Feature Flags **Required** is `Yes` if and only if **Flags** is not `_None_`.
15. **Feature Flags are runtime feature flags only** — toggles that gate behaviour at run time in a flag system. Configuration inputs, module variables, environment settings and API parameters are not feature flags; document those in the task that introduces them and in Environment Variables where applicable.
16. **No reviewer-evidence section.** The plan has no pull request or evidence section. Evidence outputs (screenshots, reports, recordings, diffs, review kits, `evidence-manifest.json`) never appear in a task's Files table.
17. **No AGENTS.md in Files tables.** No task's Files table lists an AGENTS.md file, at the root or in any folder. The `exec-agents-md` stage keeps AGENTS.md files current with its own sync step.
18. **New Folders is optional and comes last.** A dev task's Context table may end with a `| **New Folders** | ... |` row listing the folders that task creates and that are expected to qualify for their own AGENTS.md. Each value is a backticked, comma-separated, repository-relative folder path with no trailing slash, glob, or leading `./` or `/`, and each listed folder holds at least one file the same task lists as `create`. When the task creates no such folder, omit the row; never write `_None_` in it. QA tasks never have this row.

## Header requirements

The header table directly after the title holds these rows, in this order:

| Row | Value |
|---|---|
| **Plan ID** | Stable identifier in `PLAN-YYYYMMDD-XXX` format. It never changes on revision. |
| **Slug** | The Plan ID followed by the kebab-case feature slug: `PLAN-YYYYMMDD-XXX-workspace-invites`. |
| **Feature** | The `feature_id`: the kebab-case folder name under `thoughts/`. |
| **Version** | `0.1` for a new plan. Bump the minor number (`0.1` → `0.2`) on every saved revision. Never lower it. |
| **Status** | `Ready` when **Ready for Implementation** in §6 is `Yes`; `Draft` otherwise. |
| **Created** | ISO 8601 timestamp of the first version. It never changes on revision. |
| **Source Artifacts** | Comma-separated inputs in backticks (feature artifact paths, referenced documents, the issue URL), or `_None_` when the plan was generated from the prompt alone. |
| **GitHub Issue** | Only when the plan is linked to an issue: `[{owner}/{repo}#{n}]({issue_url})`. Omit the row entirely otherwise. Never add other sync metadata. |

## Template

The fenced block below is the template — **the outer fence is not part of the saved file**. Text in `{braces}` is a placeholder to replace; text in `(parentheses)` after a heading explains it and is not copied.

````markdown
# Plan: {Subject} — {What this plan does}

| Field | Value |
|---|---|
| **Plan ID** | PLAN-{YYYYMMDD}-{XXX} |
| **Slug** | PLAN-{YYYYMMDD}-{XXX}-{feature-slug} |
| **Feature** | {feature_id} |
| **Version** | 0.1 |
| **Status** | Draft |
| **Created** | {ISO 8601 timestamp} |
| **Source Artifacts** | `thoughts/{feature_id}/prd.md` |
| **GitHub Issue** | [{owner}/{repo}#{n}]({issue_url}) |

---

## 1. Analysis

### 1.1 Summary

{2–3 sentences in plain language explaining what this feature needs, written so a non-technical reader can follow it.}

### 1.2 Complexity

| Complexity | Estimated Effort |
|---|---|
| {low\|medium\|high\|critical} | {XS\|S\|M\|L\|XL} |

### 1.3 Impacted Areas

| Area | Description | Files |
|---|---|---|
| {database\|api\|service\|ui\|config\|infrastructure\|documentation} | {Plain-language explanation of what changes here and why} | `{file path or pattern}` |

### 1.4 Dependencies

| Kind | Dependency |
|---|---|
| {Internal\|External} | {Plain-language description of an existing module, outside package, or service this relies on} |

### 1.5 Risks

| Risk | Severity | Mitigation |
|---|---|---|
| {Plain-language description of what could go wrong} | {low\|medium\|high} | {Plain-language description of how to prevent or handle it} |

### 1.6 Breaking Changes

| Has Breaking Changes | Migration Required |
|---|---|
| {Yes\|No} | {Yes\|No} |

**Details**

- {Plain-language description of each thing that stops working the old way, or _None_}

## 2. Implementation Tasks

### DEV-001: {Concise task title}

| Type | Priority | Effort | Agent | Depends On | Must Complete First |
|---|---|---|---|---|---|
| {schema\|migration\|model\|service\|controller\|api\|ui\|config\|infra\|documentation} | {1–5, 1 is highest} | {XS\|S\|M\|L} | {exact agent name, or auto} | {`DEV-XXX`, … or _None_} | {Yes\|No} |

#### Context

| Field | Value |
|---|---|
| **Relevant Files** | {`existing/file.ts`, … or _None_} |
| **Patterns to Follow** | {Description of the patterns to match} |
| **Related Docs** | {`docs/file.md`, … or _None_} |
| **New Folders** | {`new/folder`, …} |

#### Instructions

1. {Step 1}
2. {Step 2}

#### Files

| Change | Path |
|---|---|
| {create\|modify\|delete} | `{repository/relative/path.ts}` |

#### Acceptance Criteria

- [ ] {Specific, testable criterion}

#### Notes

{Additional context, warnings, or considerations, or _None_}

## 3. QA Tasks

### QA-001: {Test suite or scenario title}

| Type | Priority | Agent | Depends On |
|---|---|---|---|
| {unit\|integration\|e2e\|api\|performance\|security} | {1–5} | {exact agent name, or auto} | {`DEV-XXX`, …} |

#### Scope

| Field | Value |
|---|---|
| **Description** | {What this test suite covers} |
| **Components Under Test** | {`module/service/endpoint`, …} |

#### Test Location

| Field | Value |
|---|---|
| **Directories** | {`tests/dir/`, …} |
| **Filename Pattern** | {`*.test.ts`} |

#### Files

| Change | Path |
|---|---|
| {create\|modify\|delete} | `{repository/relative/test/path.test.ts}` |

#### Test Scenarios

##### QA-001-S01: {Scenario name}

| Field | Value |
|---|---|
| **Type** | {happy_path\|edge_case\|error_case\|boundary} |
| **Given** | {Initial state or preconditions} |
| **When** | {Action being tested} |
| **Then** | {Expected outcome} |
| **Inputs** | {Inline JSON in backticks, or _None_} |
| **Expected Outputs** | {Inline JSON in backticks, or _None_} |

#### Coverage Requirements

| Field | Value |
|---|---|
| **Minimum Coverage** | {percentage, or N/A} |
| **Critical Paths** | {Paths that must be covered, comma-separated, or _None_} |

## 4. Deployment

### 4.1 Environment Variables

| Change | Name | Description | Required | Default |
|---|---|---|---|---|
| {add\|modify\|remove} | `{VAR_NAME}` | {Purpose} | {Yes\|No} | {`value`, or _None_} |

### 4.2 Migrations

| Field | Value |
|---|---|
| **Required** | {Yes\|No} |
| **Type** | {database\|config\|data\|none} |
| **Scripts** | {`migration/file/path`, … or _None_} |
| **Rollback Scripts** | {`rollback/file/path`, … or _None_} |

**Notes**

{Migration execution notes, or _None_}

### 4.3 Feature Flags

| Field | Value |
|---|---|
| **Required** | {Yes\|No} |

**Flags**

| Name | Description | Default State |
|---|---|---|
| `{runtime_flag_name}` | {Purpose} | {enabled\|disabled} |

## 5. Execution Order

| Phase | Name | Tasks | Parallel |
|---|---|---|---|
| 1 | {Phase name, e.g. Database Setup} | `DEV-001`, `DEV-002` | {Yes\|No} |

## 6. Summary

| Field | Value |
|---|---|
| **Total Dev Tasks** | {number} |
| **Total QA Tasks** | {number} |
| **Critical Path** | {`DEV-001` → `DEV-002` → `QA-001`} |
| **Estimated Total Effort** | {XS\|S\|M\|L\|XL} |
| **Ready for Implementation** | {Yes\|No} |

**Blockers**

- {Anything preventing implementation, or _None_}
````

Notes on the template:

- Repeat the `### DEV-XXX` block once per implementation task and the `### QA-XXX` block once per QA task, numbered from `001` without gaps. Repeat the `##### QA-XXX-SXX` block once per scenario, numbered from `S01` and prefixed with its task ID.
- When there are no QA tasks, the body of `## 3. QA Tasks` is `_None_`. There is always at least one implementation task.
- A `- [ ]` checkbox list is the only form for Acceptance Criteria; each task has at least one.
- The **Details**, **Notes**, **Flags**, and **Blockers** labels are always present; their body is `_None_` when empty.
- The dev task's **New Folders** row is optional: keep it only when the task creates a folder expected to qualify for its own AGENTS.md, list only folders that task creates, and otherwise delete the row (see formatting rule 18).

## Analysis section guidelines

The Analysis section is read by product owners and stakeholders, not only engineers. Write every free-text field in it using **plain, simple language**.

### Plain-language rules

Applies to §1.1 Summary, the Impacted Areas **Description** column, §1.4 Dependencies, the §1.5 **Risk** and **Mitigation** columns, and the §1.6 **Details** list:

- Use short sentences and everyday words; explain the effect, not the mechanics
- Spell out an acronym or product name the first time it appears
- Avoid internal jargon, class names, method names, and code snippets — those belong in Implementation Tasks
- Say what changes for the user or the system, and why it matters
- File paths belong in the Impacted Areas **Files** column, not in the description text

✅ **Good:**

```markdown
| Kind | Dependency |
|---|---|
| Internal | The existing sign-in service, which supplies the logged-in user's ID |
| External | Adyen, the payment provider that processes card payments |

| Risk | Severity | Mitigation |
|---|---|---|
| Payments could be charged twice if the provider retries a request | high | Give every payment a unique reference so repeat requests are ignored |
```

❌ **Bad:**

```markdown
| Kind | Dependency |
|---|---|
| Internal | `AuthService.getUserId()` |
| External | `@adyen/api-library ^14.0.0` |

| Risk | Severity | Mitigation |
|---|---|---|
| Non-idempotent POST /sessions handler | high | Add idempotency key to `PaymentSessionService.create()` |
```

### Impacted Areas **Area** is a closed list

**Area** must be exactly one of these values — never free-form text:

| Value | Use for |
|-------|---------|
| `database` | Schema, tables, migrations, stored data |
| `api` | Endpoints, resolvers, request/response contracts |
| `service` | Business logic and orchestration layers |
| `ui` | Screens, components, and user-facing behaviour |
| `config` | Configuration values, environment settings, feature flags |
| `infrastructure` | Deployment code, pipelines, infrastructure-as-code, and cloud resources |
| `documentation` | Guides, reference pages, tutorials, generated docs, diagrams, and documentation products |

An ordinary third-party client or software-development-kit wrapper is `service`, not `infrastructure`. It counts as infrastructure only when the change manages deployment, pipeline, infrastructure-as-code, or cloud-resource behavior. Classify these areas honestly — a later reviewer-evidence step infers what proof to require from task types and impacted areas.

If a change spans more than one area, add one row per area rather than inventing a combined value.

## File Change Lists

The **Files** tables of the implementation and QA tasks are the only place file changes are recorded. Treat them as the plan's manifest, not an afterthought.

| Change | Use for |
|--------|---------|
| `create` | Files that do not exist yet and this task adds |
| `modify` | Files that already exist and this task edits |
| `delete` | Files this task removes |

Rules:

- **Every task declares its files.** A dev task with no file changes is a sign the task is not concrete enough; a QA task's Files is `_None_` only in specification mode (see `references/qa-mode.md`).
- **Concrete repository-relative paths only, one per row.** `` `src/services/invite/invite.service.ts` `` ✅ — never globs, wildcards, directory names or prose such as `src/services/**` or "the invite service files". Patterns belong in the Impacted Areas **Files** column, which is descriptive; the task tables are literal.
- **Use forward slashes and no leading `./`**, so paths group correctly by folder.
- **One row per path per task.** A file this task creates is only listed as `create`, even though the task also writes to it.
- **A path is `create`d only once across the whole plan — dev and QA tasks alike.** If a later task edits a file an earlier task created, the later task lists it as `modify`.
- **Record removals.** Deleted files, retired feature-flag shims and replaced components are listed as `delete`, and the task that removes them must say so — an unrecorded removal makes the change look purely additive.
- **Include the supporting files.** Barrel/index files, registries, docs and configuration a task has to touch are real edits and are listed as `modify`.
- **Test files belong to QA tasks.** In test implementation mode each QA task lists the test files it adds, edits or removes, consistent with its **Directories** and **Filename Pattern**; in specification mode its Files is `_None_`. Do not add test paths to implementation tasks unless a dev task genuinely writes them.
- **Keep migration paths consistent.** Every path in Migrations **Scripts** or **Rollback Scripts** also appears in the Files table of the task that writes it.

Sanity-check the result: if the plan says a feature is small but the Files tables list dozens of paths, or says it is additive but tasks delete files, one of the two is wrong. The validator warns when a `low` complexity plan creates more than 5 source files (test files excluded) or, with `--repo-root`, creates a new source folder — see **Proportionality** in `references/architecture-principles.md`.

## Artifact Checklist

Run `node <skill-dir>/assets/validate_plan_md.mjs thoughts/{feature_id}/plan.md` and fix every error it reports; when the repository has a root AGENTS.md, add `--repo-root .` and run it from the repository root. The validator checks the structural items marked **(V)**; verify the rest yourself.

- [ ] Source PRD, when available, was read from `thoughts/{feature_id}/prd.md`
- [ ] Plan saved at exactly `thoughts/{feature_id}/plan.md`, and no other plan artifact was written
- [ ] An existing plan was not overwritten without the user's direction
- [ ] **(V)** Title reads `# Plan: {subject} — {what this plan does}`
- [ ] **(V)** Header rows present, in order, and well formed; **GitHub Issue** present only when linked
- [ ] **(V)** Every heading present, in order, with the exact wording and numbering; no extra headings
- [ ] **(V)** Every empty section, label, or cell list holds `_None_`; no empty bodies
- [ ] **(V)** Field tables have exactly the listed rows; list tables have exactly the listed columns
- [ ] **(V)** Every enumerated value is one of its allowed values
- [ ] **(V)** Task and scenario IDs are numbered without gaps, and every ID in Depends On, Execution Order, and Critical Path exists
- [ ] **(V)** Total Dev Tasks and Total QA Tasks match the task counts
- [ ] **(V)** Status agrees with Ready for Implementation
- [ ] **(V)** Every Files row has a valid change and a concrete path — no globs, directories, or leading `./`; no path is `create`d twice
- [ ] **(V)** No Files table lists an AGENTS.md file
- [ ] **(V)** Any **New Folders** row is the last row of a dev task's Context table, is not `_None_`, lists concrete folder paths only, and every listed folder holds a file the same task creates
- [ ] **(V)** Migrations and Feature Flags **Required** agree with their payloads; every migration script appears in a task's Files table
- [ ] **(V)** No `{...}` placeholders remain
- [ ] Every task's **Agent** is the exact name of an agent available when the plan was written, or `auto`; ambiguous choices were resolved by asking the user
- [ ] QA Files tables are populated, and consistent with Test Location, in test implementation mode, and `_None_` in specification mode
- [ ] Files the plan removes are listed as `delete`
- [ ] The plan starts from the minimal design: existing folders, config, logging, and test mechanisms are reused, and every extra file, folder, or layer has a one-line justification in its task Notes
- [ ] Every proportionality warning was resolved by removing the extra structure, justifying it in the task Notes, or raising the complexity
- [ ] Feature Flags contains only genuine runtime flags
- [ ] Analysis free-text fields are written in plain language, free of code identifiers and jargon
- [ ] No evidence output (screenshot, report, recording, diff, review kit, `evidence-manifest.json`) appears in any Files table
- [ ] With a root AGENTS.md: every `--repo-root` AGENTS.md warning was resolved by adding the folder to §1.3 Impacted Areas or confirmed as unrelated
- [ ] Ready for Implementation reflects task readiness only
- [ ] Version was bumped on revision, and Plan ID and Created were left unchanged
- [ ] If linked: the final upsert returned `created`, `recreated`, `updated`, or `unchanged`, or the sync failure was reported
