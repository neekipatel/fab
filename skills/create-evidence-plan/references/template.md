# Evidence Plan Template and Formatting Rules

Read this file before writing `evidence.md`. It defines the exact Markdown structure, the formatting rules that keep every evidence plan identical in shape, and the final artifact checklist.

The structure is fixed so reviewers can scan any evidence plan the same way and so `assets/validate_evidence_md.mjs` can check it. Do not add, remove, rename, renumber, or reorder headings.

## Formatting rules

The general rules are the same as the `create-tech-plan` plan template:

1. **Fixed headings.** The document has exactly the headings shown in the template, in that order, with the same numbering and wording. The only repeated heading is one `### EVID-XXX: {title}` per evidence item.
2. **Every section is present.** When a section has nothing to say, its body is the single line `_None_`. Never omit a heading or leave a heading with an empty body.
3. **Two table shapes only.** **Field tables** have the header `| Field | Value |` and the rows `| **{Field Name}** | {value} |`, exactly as listed and in the same order. **List tables** hold one row per item with exactly the listed columns; an empty list table is replaced by `_None_`.
4. **Labelled blocks.** Where the template shows a bold label on its own line (for example `**Blockers**`), the next block is the list for that label, or `_None_`.
5. **Lists inside a cell** are comma-separated, with each ID, path, or value wrapped in backticks: `` `DEV-001`, `QA-001-S02` ``.
6. **Booleans are `Yes` or `No`.** Enumerated values are written exactly as listed, in lowercase.
7. **Escape pipes.** A literal `|` inside a table cell is written `\|`. A cell never spans lines.
8. **Fenced code blocks** are allowed only inside Instructions.
9. **No placeholders.** Every `{...}` in the template is replaced. Nothing in curly braces survives outside code spans and code blocks.
10. **Title.** The first line reads `# Evidence: {subject} — {what the reviewer must decide}`, split by an em dash. Use the plan title's subject, and keep the decision to one short clause; details belong in §1.1.

## Header requirements

The header table directly after the title holds these rows, in this order:

| Row | Value |
|---|---|
| **Plan ID** | The source plan's **Plan ID**, copied exactly. |
| **Feature** | The source plan's **Feature**, copied exactly. |
| **Plan Version** | The source plan's **Version** this evidence plan was written against. A different plan Version means this evidence plan is stale. |
| **Version** | `0.1` for a new evidence plan. Bump the minor number on every saved revision. Never lower it. |
| **Status** | `Ready` when **Evidence Complete** in §3 is `Yes`; `Blocked` otherwise. |
| **Created** | ISO 8601 timestamp of the first version. It never changes on revision. |
| **Source Artifacts** | Comma-separated inputs in backticks: the plan path, the PRD path when one was read, and the issue URL when linked. |
| **GitHub Issue** | Only when the source plan is linked: the plan's row, copied exactly, as `[{owner}/{repo}#{n}]({issue_url})`. Omit the row otherwise. |

## Template

The fenced block below is the template. **The outer fence is not part of the saved file.** Text in `{braces}` is a placeholder to replace.

````markdown
# Evidence: {Subject} — {What the reviewer must decide}

| Field | Value |
|---|---|
| **Plan ID** | PLAN-{YYYYMMDD}-{XXX} |
| **Feature** | {feature_id} |
| **Plan Version** | {source plan Version} |
| **Version** | 0.1 |
| **Status** | Ready |
| **Created** | {ISO 8601 timestamp} |
| **Source Artifacts** | `thoughts/{feature_id}/plan.md`, `thoughts/{feature_id}/prd.md`, `{issue_url}` |
| **GitHub Issue** | [{owner}/{repo}#{n}]({issue_url}) |

---

## 1. Review Overview

### 1.1 Summary

{Reviewer-facing prose: what the completed change does, the decision the human reviewer makes, and any material review risk.}

### 1.2 Change Types

| Change Type | Signals | Source Refs |
|---|---|---|
| {ui\|api\|service\|database\|config\|infrastructure\|documentation\|security} | {Why this type applies: the files, task types, impacted areas, or risks that show it} | {`DEV-XXX`, `QA-XXX-SXX`, `FR-X`, …} |

### 1.3 Evidence Capabilities

| Capability | Command or Path | Source |
|---|---|---|
| {What it does, e.g. Unit test runner} | `{exact command or repository path}` | {`repository`, or the `DEV-XXX`/`QA-XXX` task that creates it} |

### 1.4 Classification Notes

{Contradictory classification signals, PRD-versus-plan mismatches, reasoning for excluded types, and repository-wide checks that failed or could not run at the base commit, or _None_}

## 2. Evidence Items

### EVID-001: {Concise title of the reviewer question this item answers}

| Field | Value |
|---|---|
| **Change Types** | {`service`, `security`} |
| **Source Refs** | {`FR-1`, `DEV-001`, `QA-001-S01`} |

#### Instructions

{Feature-specific prose naming the reviewer question, safe preconditions, the exact repository-supported command or entrypoint, the fixture/reset/role/target, the action, and the expected observable result.}

#### Artifacts

| Path |
|---|
| `{exact-bundle-relative-output.json}` |

#### Acceptance

- {Feature-specific pass condition}

## 3. Summary

| Field | Value |
|---|---|
| **Total Evidence Items** | {number} |
| **Primary Change Types** | {`service`, `documentation`} |
| **Security Overlay** | {Yes\|No} |
| **Evidence Complete** | {Yes\|No} |

**Blockers**

- {A missing capability, and the exact DEV or QA task a `create-tech-plan` revision should add, or _None_}
````

Notes on the template:

- Repeat the `### EVID-XXX` block once per evidence item, numbered from `001` without gaps, in evidence-generation order. There is always at least one item.
- **Change Types** (§1.2) has one row per detected type, including `security` when a security overlay applies. Every type listed there appears on at least one evidence item, and every type on an item is listed there.
- **Evidence Capabilities** (§1.3) lists only commands and paths that exist in the repository or that a plan task creates. When the Source is a task, that task's Files table lists the path.
- **Artifacts** has one row per output, each one exact path in backticks.
- **Acceptance** is a plain `-` bullet list with at least one item.
- **Primary Change Types** lists the detected primary types (not `security`); **Security Overlay** is `Yes` when `security` appears in §1.2.
- **Evidence Complete** is `Yes` exactly when **Blockers** is `_None_`.

## Artifact Checklist

Run `node <skill-dir>/assets/validate_evidence_md.mjs thoughts/{feature_id}/evidence.md` and fix every error it reports. It also cross-checks the sibling `plan.md` and `prd.md` when they exist. The validator checks the items marked **(V)**; verify the rest yourself.

- [ ] Saved at exactly `thoughts/{feature_id}/evidence.md`, and `plan.md` was not modified
- [ ] An existing evidence plan was not overwritten without the user's direction
- [ ] **(V)** Title, header rows, headings, labels, and table shapes match the template; no `{...}` placeholders remain
- [ ] **(V)** Plan ID, Feature, Plan Version, and GitHub Issue match the source plan
- [ ] **(V)** `EVID-XXX` IDs are numbered without gaps
- [ ] **(V)** Every change type is allowed; `security` never stands alone on an item; §1.2 and the items list the same types
- [ ] **(V)** Every `DEV-XXX`, `QA-XXX`, and `QA-XXX-SXX` reference exists in the plan; every `US-X` and `FR-X` reference exists in the PRD
- [ ] **(V)** Every artifact is one unique, concrete, bundle-relative path with no placeholder, absolute path, traversal, directory, URL, or whitespace, and none appears in a plan task's Files table
- [ ] **(V)** Totals, Primary Change Types, Security Overlay, Evidence Complete, Blockers, and Status agree
- [ ] Instructions name the real command, target, fixture, and role; acceptance conditions are feature-specific
- [ ] Every artifact that captures command output records the command and its exit status, so a correct "no matches" result is never an empty file
- [ ] Every command, runner, fixture, and target in §1.3 exists in the repository or is created by a plan task
- [ ] Every repository-wide check in an Acceptance condition passed at the base commit; otherwise it checks only the changed files, and §1.4 records the base result
- [ ] If linked: the final upsert returned `created`, `recreated`, `updated`, or `unchanged`, or the sync failure was reported
