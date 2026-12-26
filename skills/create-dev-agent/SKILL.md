---
name: create-dev-agent
description: "Create a new .agent.md definition (developer, QA, reviewer, DevOps, or any other role) for a given tech stack. Interviews for role, stack, and mode; mines a reference repo in the workspace for real conventions when one exists (repo-first mode) or does version-pinned web research for greenfield stacks (research-only mode); proposes a section list for approval before any research; then drafts and reviews the agent section-by-section against a strict anti-generic quality bar so the output encodes opinionated, project-specific guidance instead of internet boilerplate."
metadata:
  argument-hint: "Create agent for: <role> using <tech stack>  (e.g. Create agent for: developer using Apollo GraphQL with TypeScript)"
---

# Create Dev Agent

This skill produces a new `*.agent.md` file of the same caliber as the agents fab ships in `../exec-implement/agents/` (`graphql-developer.agent.md`, `hono-developer.agent.md`, `laravel-rust-developer.agent.md`). Those agents are valuable because they encode **team conventions mined from real repos** — not generic best practices. This skill exists to reproduce that quality, not to generate a plausible-sounding wall of advice an LLM already knows.

**Always run the phases in order. Never skip a STOP gate.**

---

## The prime directive — what makes an agent junk

An agent section is **junk** if a competent LLM would have produced the same text with no agent loaded. Every section in the output must pass this bar:

1. **Opinionated** — it makes a decision ("Use zod for all input validation", "All services MUST be singletons"), not a survey of options ("consider using a validation library such as...").
2. **Concrete** — it contains at least one of: a real code example, a real file tree, a real command, a real config snippet. In repo-first mode these come from the reference repo, not from imagination.
3. **Specific to this team/stack** — it can name exact files, scripts, versions, and naming conventions ("run `npm run generate` after schema changes", "GraphQL fields use `snake_case`").
4. **Version-pinned when it matters** — advice that varies by major version names the version it applies to.

**Red flags that mean a draft must be cut or rewritten** (never shipped as-is):

- Hedge words: "consider", "you might want to", "it's often a good idea", "depending on your needs".
- Advice that appears in every blog post: "write clean code", "handle errors gracefully", "keep functions small" — unless it's attached to a concrete project rule or example.
- Code examples with placeholder logic that couldn't compile in the target repo.
- Sections that contradict the reference repo's actual conventions.
- Restating a library's README instead of stating how *this team* uses the library.

If a section can't pass the bar, do **not** pad it — invoke the "no opinion found" rule in Phase 3.

---

## Asking mechanics

- **One decision per question.** Never merge orthogonal choices into one multi-select.
- Prefer single-select with a recommended option first, marked "(Recommended)".
- Ask, wait for the answer, then ask only the relevant follow-ups.
- Never ask a question the workspace can answer (e.g., don't ask which repos are loaded — look).

---

## Phase 0 — Interview: role, stack, mode, destination

Ask these one at a time.

### Q1. Agent role (single-select + free text)

> What role is this agent for?
> - Developer (implements features)
> - QA (writes/reviews tests)
> - Code Reviewer
> - DevOps / Infrastructure
> - (free text for anything else)

The role decides which skeleton is used in Phase 2.

### Q2. Tech stack (free text, then confirm)

> What tech stack is this agent for? (e.g. "Apollo GraphQL with TypeScript", "Django REST Framework", "Terraform on Azure")

Normalize the answer into: **language(s)**, **primary framework(s)**, **key libraries/tools**, and echo it back for confirmation before proceeding. If the user names only a language ("Python"), push back — an agent for a bare language will be generic; ask what framework/domain it will actually work in.

### Q3. Mode — repo-first or greenfield

First, **look before asking**: scan the workspace (sibling folders of the current repo, or folders the user has open) for repos matching the stack (check `package.json` / `pyproject.toml` / `go.mod` / `*.tf` etc. for the named frameworks). Then ask:

- If candidate repos found: single-select — "I found these repos that look like <stack>: [list]. Which should I use as the reference repo, or is this a greenfield stack with no reference codebase?"
- If none found: "I couldn't find a <stack> repo in the workspace. Is there a reference repo I should use (give me a path), or is this greenfield (research-only)?"

**Record the mode. It changes everything in Phase 3:**

| | **Repo-first** | **Greenfield (research-only)** |
|---|---|---|
| Primary source | Reference repo's actual code, configs, scripts | Official documentation of each framework/library |
| Web research role | Fill gaps, validate currency | Sole source — held to a higher citation standard |
| Version pinning | From the repo's lockfile/manifests | Latest stable versions, looked up and recorded |
| Code examples | Adapted from real repo code | Adapted from official docs, must be coherent with each other |

### Q4. Output destination (free text with default)

> Where should I write the generated agent file?

Default suggestion: the repository's agent folder for the user's harness (for example `.claude/agents/`, `.github/agents/`, or `.opencode/agent/`); ask when none exists. Use `../exec-implement/agents/` only when the user is adding the agent to fab itself. File name: kebab-case `<stack-or-domain>-<role>.agent.md` matching the existing convention (`graphql-developer.agent.md`, `hono-developer.agent.md`).

### Q5. Frontmatter (portable across harnesses)

The same agent file is loaded by Claude Code and GitHub Copilot (VS Code, Copilot CLI, github.com). Write only the frontmatter every harness understands:

```yaml
---
name: <Title Case, e.g. "Django Developer">
description: <One sentence: "Standardized coding guidelines for ... using <stack>.">
argument-hint: <optional, e.g. "Implement the following feature" / "Generate test cases for the following feature">
---
```

**Portability rules:**

- `name` and `description` are required. `name` must not contain `:` or start with `-` (Claude Code rejects it).
- **Never write `tools`.** Tool names are not shared: Claude Code fails to launch an agent whose `tools` list has no Claude tool name (e.g. Copilot's `['vscode', 'execute', ...]`). Omitted, every harness grants all of its tools.
- **Never write `model`.** No value is valid everywhere (`Claude Sonnet 4.5` is a Copilot display name; Claude Code expects `sonnet`/`opus`/a model ID). Omitted, every harness uses its default model.
- **Never write `handoffs`** or other harness-specific fields (`target`, `mcp-servers`, `permissionMode`, ...).
- `argument-hint` is the one exception: VS Code uses it and other harnesses ignore it harmlessly.

Ask one question: "Add an `argument-hint`? (suggested: <hint>)". Do not offer tool or model choices; if the user asks for them, explain the portability rules and point them to a harness-specific copy (e.g. `.claude/agents/`) instead.

---

## Phase 1 — Load the exemplars

Before proposing anything, read the agents in `../exec-implement/agents/`. They are the quality bar and the style guide:

- Heading structure: `##` for major sections, `###` for subsections.
- Every architecture section mixes prose rules with a fenced code example.
- Rules are imperative bullets ("Use X", "Never Y"), not essays.
- `Common Tasks` sections are numbered step-by-step recipes referencing real files and commands.
- Horizontal rules (`---`) between major sections.

Do not copy their *content* into a new agent for a different stack — copy their *shape and density*.

---

## Phase 2 — Propose the section list (STOP gate)

Build a proposed section list from three layers, present it with a one-line rationale per section, and **get explicit approval before doing any research**. The user may add, remove, rename, or reorder sections.

### Layer 1 — Universal core (every agent, any role)

1. **CRITICAL: Communication Requirements** — stack-specific list of things the agent must ask about instead of assuming (credentials, environments, project conventions), with example questions.
2. **Code Modification Guidelines** — reuse the boilerplate from the existing agents verbatim (file-by-file changes, no invented changes, preserve structures).
3. **Project Structure** — annotated file tree.
4. **File & Folder Naming Conventions**
5. **Security & Environment**
6. **Git Commit Guidelines** — conventional commits with stack-relevant examples.
7. **Common Tasks** — 3–6 step-by-step recipes for the tasks this agent will be asked to do most.

### Layer 2 — Role skeleton

**Developer** (modeled on the existing developer agents):

- 4–8 **stack-specific architecture sections** — this is the meat. Examples per stack: schema design / resolver architecture / codegen (GraphQL API); component design / routing / data fetching / forms / state management (frontend); models / views / serializers / migrations (Django). Derive these from the stack's own architectural seams.
- Language & framework best practices (e.g. "TypeScript & Node.js Best Practices")
- **Simplicity & Reviewability (KISS)** — the six simplicity checks (readability, file spread, navigation, least code, library, simplification), rewritten as stack-specific rules the agent follows while writing, plus a "re-read the diff against these checks before finishing" step. It replaces a generic "Code Quality & Clean Code" section. Name the stack's real anti-patterns (e.g. a repository layer over an ORM, one-file folders, re-validating what the framework already validated).
- Import Patterns
- Error Handling Patterns
- Concurrency/async idioms for the language (e.g. "Async/Await Best Practices")
- Logging Guidelines

**QA** (no QA exemplar ships with fab yet; flag the skeleton for closer review):

- Testing Philosophy
- Technology Stack (test runners, frameworks, mocking libraries)
- Runner/framework configuration (real config files)
- Test patterns & templates (per test type: unit, integration, E2E)
- Test Categories (happy path, validation, error handling, edge cases, integration)
- Test Data Management / mocking patterns
- Coverage Guidelines
- Running & Debugging Tests
- CI/CD Integration
- Checklist for Test Reviews

**Other roles** (reviewer, DevOps, etc.): no fixed skeleton exists. Derive one by asking: *what are the 6–10 recurring decisions someone in this role makes for this stack?* Each recurring decision becomes a section. Propose it and flag clearly that this skeleton is new and needs closer review.

### Layer 3 — Stack-specific additions

Sections that only exist because of the specific stack (e.g. "Core Web Vitals" for a public-facing web app, "State Locking & Backends" for Terraform). Propose them only when the stack clearly demands them.

**Present the full list and STOP.** Do not research or draft anything until the user approves the list.

---

## Phase 3 — Research (per approved section)

Work through the approved sections. Research each section *before* drafting it.

### Repo-first mode

For each section, mine the reference repo first:

1. **Manifests & lockfiles** — exact dependency versions; these pin all research and examples.
2. **Config files** — `tsconfig`/`eslint`/`codegen`/CI configs, test configs: quote real ones.
3. **Scripts** — `package.json` scripts / Makefile targets: the agent must reference commands that actually exist.
4. **Conventions by inspection** — naming casing, file layout, import ordering, error-handling shape: read 3–5 representative files and extract the *actual* pattern, including unusual ones. Unusual conventions (e.g. `snake_case` GraphQL fields) are the highest-value content — never "correct" them to internet norms.
5. **Real code examples** — every code snippet in the draft should be an adapted (simplified, anonymized) version of real repo code.

Then use web research (`web` tool) only to:

- Fill sections the repo genuinely can't answer.
- Check whether a repo pattern is deprecated/broken **in the version the repo actually uses**.

**Conflict rule:** when the repo convention contradicts documented best practice, do not silently pick either. Present both to the user with a recommendation and let them decide. Default recommendation: repo convention wins for consistency, unless it is a security issue or relies on deprecated/removed APIs.

### Greenfield mode

1. Look up **current stable versions** of every framework/library in the stack and record them — the agent must state which versions its guidance targets.
2. Research from **official documentation first**; use secondary sources only to corroborate. Prefer sources that state which version they cover.
3. Where the ecosystem has multiple legitimate options (state management, test runner, ORM…), do not present a survey — **ask the user to pick one** (single-select, with a recommendation), then write the section as if that choice were law. Opinionated-by-user-decision beats neutral-by-default.
4. Ensure examples are mutually coherent: same fictional project name, consistent file tree across all sections, imports that would resolve against the Project Structure section.

### The "no opinion found" rule

If neither the repo nor research yields an opinionated, concrete answer for a section, **stop and ask the user** — present what was found, give a recommendation (which may be "omit this section"), and let them decide. Never fill the gap with generic filler.

---

## Phase 4 — Draft & review, section-by-section (STOP gates)

Draft **one section at a time**, in the approved order:

1. Draft the section following the exemplar style (imperative bullets + fenced examples).
2. Self-check it against the prime directive red flags. Rewrite or trim before showing it.
3. Present the draft with a one-line note on its sources ("mined from `src/resolvers/` + codegen config" / "official Apollo Server 4 docs").
4. Ask: approve / edit / cut. Apply feedback before moving to the next section.

After the first 3–4 sections are approved, offer an escape hatch (single-select): "Keep reviewing section-by-section, or should I draft the remaining N sections in the same style and present the assembled file for one final review?" Respect the answer.

---

## Phase 5 — Assemble, verify, deliver

1. Assemble: frontmatter (Phase 0 Q5) → `# <Name> Agent` title → approved sections separated by `---`, in approved order.
2. **Verification pass** over the assembled file:
   - Every command mentioned exists (repo-first: check the manifest scripts; greenfield: matches official CLI).
   - File paths in `Common Tasks` recipes agree with the `Project Structure` tree.
   - No red-flag phrasing survived (grep the draft for "consider", "you might", "depending on your").
   - Versions stated match the lockfile (repo-first) or the researched versions (greenfield).
   - Frontmatter is portable: only `name`, `description`, and optional `argument-hint`; no `tools`, `model`, or `handoffs` (see Phase 0 Q5).
   - Size: the body (everything after the frontmatter) must stay under **30,000 characters**, GitHub Copilot's limit for an agent prompt — check with `tail -n +$(( $(grep -n '^---$' <file> | sed -n 2p | cut -d: -f1) + 1 )) <file> | wc -m`. Over the limit, cut the weakest sections with the user before writing. Under ~10,000 characters probably means missing meat — flag it.
3. Write the file to the destination from Phase 0 Q4.
4. If the destination folder has a README that lists its agents, offer to add a short description and usage example in the same format.
5. Report: file path, section count, mode used, versions pinned, and any sections the user chose to omit.

## Durable feedback

When the user corrects a design, structure, or convention during a run (for example, "our services never use a repository layer" or "this stack pins Zod 3"), apply the correction, then **propose recording it where every future run will see it**:

- **Repository-specific rule** → propose an edit to the target repository's `AGENTS.md` (the root, or the folder the rule is about), showing the exact text.
- **General rule** any repository would benefit from → propose it as a suggested follow-up change to this skill's `SKILL.md`, showing the exact text.

Never rely only on agent-local memory: other developers and CI runs do not see it. Propose the edit and make it only after the user approves. A correction to the agent being drafted also goes into that agent's own text, which is the durable record for every run that uses it.
