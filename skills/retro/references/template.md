# Retro Templates and Formatting Rules

Read this file before Phase 5. It defines the three documents a retro writes, their exact Markdown structure, and the final checklist. `assets/validate_retro_md.mjs` checks the retro report and the fab prompt; the repository issue body is short and free-form.

| Document | Path | Validated | Filed as |
|---|---|---|---|
| Retro report | `~/.agents/fab/retro/retro-{ms}.md` | Yes | The `retro.md` artifact on every issue this retro files |
| Fab prompt | `~/.agents/fab/retro/retro-{ms}-fab-prompt.md` | Yes, cross-checked against the report | The body of a new issue in the fab repository |
| Repository issue body | `~/.agents/fab/retro/retro-{ms}-repo-issue.md` | No | The body of a new issue in the target repository |

`{ms}` is the Unix time in milliseconds that `node STORE new` returned; all three files of one retro share it. Retro files older than 7 days are deleted the next time a retro runs, so file anything worth keeping as an issue. Write the fab prompt only when §6.1 has rows, and the repository issue body only when §6.2 or §6.3 proposes a change.

## Formatting rules

The general rules match the `create-tech-plan` plan template:

1. **Fixed headings.** Use exactly the headings shown, in that order, with the same numbering and wording. The only repeated headings are `### RC-{n}: {title}` in the report and `` ### `{path}` `` in the fab prompt.
2. **Every section is present.** When a section has nothing to say, its body is the single line `_None_`. Never omit a heading.
3. **Two table shapes only.** Field tables use `| Field | Value |` with `| **{Field Name}** | {value} |` rows, exactly as listed and in order. List tables hold one row per item with exactly the listed columns; an empty list table is replaced by `_None_`.
4. **Lists inside a cell** are comma-separated, with each ID, path, or value in backticks: `` `C1`, `C2` ``.
5. **Escape pipes.** A literal `|` inside a cell is written `\|`. A cell never spans lines.
6. **No placeholders.** Every `{...}` is replaced. Nothing in curly braces survives outside code spans and code blocks.
7. **Quote, don't paraphrase.** Human corrections are quoted verbatim, typos included, inside double quotes. Trim with `…`; never reword.
8. **Cite exact lines.** Evidence for a skill root cause is `` `{path}:{line}` `` or `` `{path}:{start}-{end}` ``, relative to the fab repository root (for example `skills/create-tech-plan/SKILL.md:237`), at the version that ran.

## Retro report

### Header requirements

| Row | Value |
|---|---|
| **Feature** | The kebab-case `feature_id`, or `_None_` when no feature is known. |
| **Date** | The retro date, `YYYY-MM-DD`: the UTC day of the timestamp in the file name. |
| **Session Source** | `conversation` (the run is in this context), `transcript` (read from a transcript file), or `user-account` (the user described it). |
| **Skills Ran** | Every factory skill that ran, as `` `{skill}@{version}` ``. Use `unknown` for a version you could not determine, and say why in §1. |
| **Fab Repository** | `` `{owner}/{repo}` `` that the skills were installed from: the `source` of the installer's lock file entry, or `neekipatel/fab` when no lock file says otherwise. |
| **Target Repository** | `` `{owner}/{repo}` `` of the codebase the run worked on, or `_None_`. |
| **Source Artifacts** | Comma-separated inputs read, in backticks: repository-relative artifact paths, issue URLs, and transcripts as `{runtime}-transcript:{session file name}`. Never a home-directory path. `_None_` only when nothing was read. |
| **GitHub Issue** | Only when the run was for a GitHub issue: `[{owner}/{repo}#{n}]({issue_url})`. Omit the row otherwise. |

### Section rules

- **§2 Timeline** lists every step that matters, in order, as `T1`, `T2`, …: each skill invocation, each artifact written, each agent question, each human correction, and the final outcome. **Skill** is `` `{skill}@{version}` ``, or `_None_` for a step that ran under no skill (a human reply, a manual command).
- **§3 Human Corrections** has one row per point where the human corrected, rejected, or redirected the agent, as `C1`, `C2`, …. **Step** is the timeline step it happened at. **Quote** is the human's own words in double quotes. When the human only chose an option, quote the option and add a short note after it: `"auto" (chosen over the recommended option)`. **Agent Response** is what the agent did next.
- **§4 Root Causes** has one `### RC-{n}: {title}` per root cause, numbered from 1. Every correction is explained by at least one root cause. Its **Category** is one of:

  | Category | Means | Evidence | General Rule |
  |---|---|---|---|
  | `skill-instructions` | The skill told the agent to do this, or failed to forbid it | `path:line` citations, quoted in the Explanation | Required |
  | `skill-template-or-validator` | A template, reference, or validator allowed or encouraged the outcome | `path:line` citations | Required |
  | `skill-compliance` | The rule already existed and the agent did not follow it | `path:line` of the existing rule | Required: make the rule more prominent or checkable, never duplicate it |
  | `repo-conventions` | A repository-specific rule belongs in the target repository's `AGENTS.md` | The repository files that show the convention | Required |
  | `input-quality` | The issue or PRD was ambiguous | The issue or PRD, with the ambiguous wording quoted in the Explanation | Required: what would have made it clear |
  | `model-judgment` | No durable fix exists | `_None_` or the context | `_None_`; list it in §7 |

  **Explanation** says why it happened, with quotes. **General Rule** states the fix as a rule for any feature and any repository, with this incident as one example. **Current Coverage** says whether the skill already has the rule at its current version (it may have been fixed since the version that ran), citing the line, or `_None_` when it does not.
- **§5 Questions** answers the three questions plainly. Blameless does not mean flattering: when the human's input or a reply contributed, say so.
- **§6.1 Fab Repository** has one row per file to change, naming every `skill-*` root cause it fixes. Every `skill-*` cause whose Current Coverage is `_None_` needs a row; a cause the current skill already fixes gets none. Paths are relative to the fab repository root. A memory file is never a target.
- **§6.2 Target Repository AGENTS.md** is a single fenced `diff` block, or `_None_`. Required when any root cause is `repo-conventions`.
- **§6.3 Issue Templates** proposes changes to the target repository's issue templates for `input-quality` causes, or `_None_`.
- **§6.4 Follow-up Issues** has one row per issue this retro files or proposes. **Purpose** is `fab-fix` (filed in the Fab Repository, body is the fab prompt) or `repo-fix` (filed in the Target Repository, body is the repository issue body). **Issue** is `Proposed`, `Declined`, or the filed issue as `[{owner}/{repo}#{n}]({url})`.
- **§7 Not Fixable** lists every `model-judgment` root cause by ID with one sentence on why no durable fix exists, plus any other judgment calls, or `_None_`.

### Template

The fenced block below is the template. **The outer fence is not part of the saved file.**

````markdown
# Retro: {Subject} — {What went wrong, in one clause}

| Field | Value |
|---|---|
| **Feature** | {feature_id} |
| **Date** | {YYYY-MM-DD} |
| **Session Source** | {conversation\|transcript\|user-account} |
| **Skills Ran** | `{skill}@{version}`, `{skill}@{version}` |
| **Fab Repository** | `{owner}/{repo}` |
| **Target Repository** | `{owner}/{repo}` |
| **Source Artifacts** | `{path or URL}`, `{path or URL}` |
| **GitHub Issue** | [{owner}/{repo}#{n}]({issue_url}) |

---

## 1. Summary

{Three to five sentences: what ran, what went wrong, what the human had to do, and the main root cause.}

## 2. Timeline

| Step | Skill | What Happened |
|---|---|---|
| `T1` | `{skill}@{version}` | {One line} |

## 3. Human Corrections

| ID | Step | Quote | Agent Response |
|---|---|---|---|
| `C1` | `T{n}` | "{The human's exact words}" | {What the agent did next} |

## 4. Root Causes

### RC-1: {Short title}

| Field | Value |
|---|---|
| **Category** | {skill-instructions\|skill-template-or-validator\|skill-compliance\|repo-conventions\|input-quality\|model-judgment} |
| **Corrections** | `C{n}` |
| **Evidence** | `{path}:{line}` |

#### Explanation

{Why it happened, quoting the cited text.}

#### General Rule

{The fix as a general rule, with this incident as one example.}

#### Current Coverage

{Whether the current skill version already has this rule, with a citation, or _None_.}

## 5. Questions

### 5.1 Why the Agent Did What It Did

{Plain answer.}

### 5.2 What the Human Could Have Done Differently

{Plain answer, or say that nothing would have changed the outcome and why.}

### 5.3 Input Clarity

{Was the issue or PRD unclear? Quote the ambiguous wording and say what would have made it clear.}

## 6. Recommended Changes

### 6.1 Fab Repository

| Change | File | Root Causes |
|---|---|---|
| {One-line change} | `{path relative to the fab repository root}` | `RC-{n}` |

### 6.2 Target Repository AGENTS.md

```diff
{unified diff against the target repository's AGENTS.md files}
```

### 6.3 Issue Templates

{Proposed issue-template changes, or _None_}

### 6.4 Follow-up Issues

| Repository | Purpose | Body | Issue |
|---|---|---|---|
| `{fab owner}/{repo}` | fab-fix | `~/.agents/fab/retro/retro-{ms}-fab-prompt.md` | Proposed |
| `{target owner}/{repo}` | repo-fix | `~/.agents/fab/retro/retro-{ms}-repo-issue.md` | Proposed |

## 7. Not Fixable

- {`RC-{n}`: why no durable fix exists, or _None_}
````

## Fab prompt

A ready-to-paste prompt for an agent working in the fab repository. It is filed as the body of a new fab-repository issue, so it must stand alone: a reader who never saw the session can make the change from it.

### Header requirements

| Row | Value |
|---|---|
| **Fab Repository** | The report's **Fab Repository**, `` `{owner}/{repo}` ``. |
| **Version That Ran** | The fab version the incident ran on, `x.y.z`: `version` in `package.json` at the commit that ran. |
| **Retro** | `` `~/.agents/fab/retro/retro-{ms}.md` `` |
| **Source Issue** | Only when the report has a **GitHub Issue** row: the same link. Omit the row otherwise. |

### Section rules

- **§1 Background** tells the incident in a few sentences: the feature, what the skill produced, what the human had to correct (quoted), and what the right result was.
- **§2 Root Causes** has one row per `skill-*` root cause in the report whose Current Coverage is `_None_`, with the same ID and Category. Notes and caveats (for example, an uncertain version) go in §1, never under a table. **Evidence** lists the same `path:line` citations.
- **§3 Changes** has one `` ### `{path}` `` subsection per file in report §6.1, in the same order, each a bullet list of exact changes. Say where in the file each change goes and quote the text to replace or add.
- **§4 Constraints** always includes, in your own words: keep the skills generic (incident details only as labelled examples); do not change template headings, tables, or IDs that downstream skills parse; bump the fab version in `package.json` and update the README; run every test in the repository and report the results.
- **§5 Done When** always includes re-running the failed scenario and naming the result that shows it no longer fails.

### Template

````markdown
# Factory Fix: {What the change makes the factory do}

| Field | Value |
|---|---|
| **Fab Repository** | `{owner}/{repo}` |
| **Version That Ran** | {x.y.z} |
| **Retro** | `~/.agents/fab/retro/retro-{ms}.md` |
| **Source Issue** | [{owner}/{repo}#{n}]({issue_url}) |

---

## 1. Background

{The incident, with the human's words quoted.}

## 2. Root Causes

| ID | Category | Evidence | Summary |
|---|---|---|---|
| `RC-{n}` | {skill-instructions\|skill-template-or-validator\|skill-compliance} | `{path}:{line}` | {One line} |

## 3. Changes

### `{path relative to the fab repository root}`

- {Exact change: where it goes, and the text to add or replace}

## 4. Constraints

- Keep the skills generic; mention this incident only as a clearly labelled example.
- Do not change template headings, tables, or IDs that downstream skills parse.
- Bump the fab version (minor) in `package.json` with `npm version minor --no-git-tag-version`, and update the README.
- Run every test in the repository and report the results.

## 5. Done When

- {Re-run the failed scenario and name the result that shows it no longer fails}
````

## Repository issue body

Short and free-form, for the target repository's maintainers:

1. One paragraph: what went wrong and that it was a repository convention or input problem, not only a skill problem.
2. The §6.2 diff, when there is one, in a fenced `diff` block.
3. The §6.3 issue-template proposal, when there is one.
4. A link to the fab-fix issue, when one was filed.
5. The line `The full retro is attached to this issue as the retro.md artifact.`

## Artifact checklist

- [ ] Every human correction is quoted verbatim and explained by at least one root cause
- [ ] Every skill root cause cites `path:line` at the version that ran, and quotes the cited text
- [ ] Every proposed rule was checked against the current skill (§Current Coverage), so nothing duplicates an existing rule
- [ ] General Rules are stated for any feature and any repository, not just this one
- [ ] `model-judgment` causes say plainly that no durable fix exists and appear in §7
- [ ] No fix targets agent-local memory
- [ ] The fab prompt covers every `skill-*` root cause and every §6.1 file, and includes the four constraints and a re-run check
- [ ] `node VALIDATE` exits `0` for the report and the fab prompt
