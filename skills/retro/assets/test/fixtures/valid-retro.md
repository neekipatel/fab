# Retro: MCP bearer-token authorization plan — create-tech-plan over-layered a one-middleware feature

| Field | Value |
|---|---|
| **Feature** | mcp-authorization |
| **Date** | 2026-11-29 |
| **Session Source** | transcript |
| **Skills Ran** | `create-feature@1.6.0`, `create-tech-plan@1.6.0`, `github-issue-artifacts@1.6.0` |
| **Fab Repository** | `neekipatel/fab` |
| **Target Repository** | `acme/api` |
| **Source Artifacts** | `claude-transcript:72bead57-1af3-4728-be18-ccd50830c3eb.jsonl`, `thoughts/mcp-authorization/prd.md`, `thoughts/mcp-authorization/plan.md`, `apps/api/src/AGENTS.md`, `https://github.com/acme/api/issues/10` |
| **GitHub Issue** | [acme/api#10](https://github.com/acme/api/issues/10) |

---

## 1. Summary

`/create-tech-plan` (fab 1.6.0) planned a small feature: protect the `/mcp` endpoint of a Hono/Bun API with one static bearer token checked against SHA-256 hashes from env config. It proposed a new `src/mcp-auth/` folder with separate parser, decision, and middleware files, and asked the user only which new folder to use. The user had to push back twice to get the right design: one middleware file in the existing `src/middleware/` folder, with settings parsed in the existing `src/config/env.ts`. The main root cause is that the skill's architecture guide made three-layer separation mandatory with no rule of proportion; the PRD from `create-feature` had also widened the scope to multiple labelled tokens, and the correction was then saved only to one user's agent-local memory.

## 2. Timeline

| Step | Skill | What Happened |
|---|---|---|
| `T1` | `create-feature@1.6.0` | Wrote the PRD for issue #10; logged multiple labelled `label:sha256hex` tokens and rotation as Assumptions and named `src/config/env.ts` in FR-2 |
| `T2` | `create-tech-plan@1.6.0` | Invoked with `/create-tech-plan https://github.com/acme/api/issues/10`; downloaded the PRD (Version 0.2) and read the `apps/api/src` AGENTS.md chain |
| `T3` | `create-tech-plan@1.6.0` | Asked where the auth code should go; both options created a new folder (`src/mcp-auth/` or `src/mcp/`) holding three files |
| `T4` | _None_ | The user rejected the question to clarify it |
| `T5` | `create-tech-plan@1.6.0` | The user moved the middleware to `src/middleware/`; the agent kept a new `src/mcp-auth/` folder for parsing and the decision |
| `T6` | `create-tech-plan@1.6.0` | The user questioned every file beyond one middleware; the agent agreed and replanned to `src/config/env.ts` plus `src/middleware/mcp-auth.ts` |
| `T7` | `github-issue-artifacts@1.6.0` | Validated and uploaded `plan.md` (3 dev, 4 QA tasks, complexity low) to issue #10; saved the layout correction to agent-local memory |
| `T8` | _None_ | The user asked for a retrospective and said memory-only feedback will not reach other developers |

## 3. Human Corrections

| ID | Step | Quote | Agent Response |
|---|---|---|---|
| `C1` | `T5` | "I liked the domain approch, but the middelware should have went into the middelware folder as it's a root level thing." | Moved only the middleware file to `src/middleware/mcp-auth.ts` and kept the new `src/mcp-auth/` folder for the parser and decision files |
| `C2` | `T6` | "why do I need anything more than a middleware for this auth? the middleware could have checked the for a static token configured via context / env. Why do I even need a mcp-auth folder" | Agreed the split came from the skill's layering rules, dropped the folder, and replanned to one middleware file plus the existing env config |
| `C3` | `T8` | "if you keep importing feedback only in my Memory then the other devs will run into this issue. I need the software factory to consistenlty produced the desired results no matter which agent or human is running it." | Wrote a prompt for skill changes in the plugin repository |

## 4. Root Causes

### RC-1: The architecture guide mandates layering with no rule of proportion

| Field | Value |
|---|---|
| **Category** | skill-instructions |
| **Corrections** | `C2` |
| **Evidence** | `skills/create-tech-plan/references/architecture-principles.md:3`, `skills/create-tech-plan/references/architecture-principles.md:17-19`, `skills/create-tech-plan/references/architecture-principles.md:206-282`, `skills/create-tech-plan/SKILL.md:18`, `skills/create-tech-plan/SKILL.md:267`, `skills/create-tech-plan/SKILL.md:308` |

#### Explanation

The guide calls itself "the layering doctrine every task must respect" (line 3) and says "When breaking down features, **always** enforce proper separation of concerns" under "Layer Separation (CRITICAL)" (lines 17–19). SKILL.md opens with "**Core Principle:** Design features with **clean separation of concerns** - thin infrastructure clients, business logic in services, thin API layers" (line 18) and repeats it as "**Layer-correct**: Every task respects the layer separation doctrine" (line 267) and "**Enforce layering**" (line 308). The five anti-patterns (lines 206–282) all warn against too few layers ("Smart Clients", "Fat Resolvers"); none warns against too many, and the only worked example splits a feature into client, service, and API tasks. Followed literally, a 60-line auth check becomes a parser, a "service", and a middleware.

#### General Rule

Layer separation applies only when code wraps a real external system or holds domain logic with more than one caller. Cross-cutting request concerns (auth, headers, logging, rate limits, CORS) go in the framework's middleware mechanism as one file that exports a pure decision function for tests. Over-layering — new folders, single-caller services, a parser file for one setting — is an anti-pattern, with a worked example. For example: a bearer-token check is one middleware file, not three layers.

#### Current Coverage

_None_

### RC-2: The existing middleware folder was ignored although the skill said to follow existing patterns

| Field | Value |
|---|---|
| **Category** | skill-compliance |
| **Corrections** | `C1` |
| **Evidence** | `skills/create-tech-plan/SKILL.md:234-239` |

#### Explanation

Phase 1 already says "**Analyze existing patterns** by examining: How similar features are implemented; Code organization and naming conventions" (lines 234–239). The agent read `apps/api/src/AGENTS.md`, which lists `middleware/no-index.ts` built with `createMiddleware`, yet proposed a new folder. The rule existed; the "CRITICAL" layering doctrine (RC-1) outranked it, and nothing checked the result.

#### General Rule

Make reuse of existing structure checkable instead of restating it: before decomposing tasks, write down the minimal design in the repository's existing folders, and have the validator warn when a `low` complexity plan creates a new source folder or more than a handful of source files. State that repository conventions win over the generic doctrine. For example: a sibling `src/middleware/no-index.ts` means new middleware goes beside it.

#### Current Coverage

_None_

### RC-3: The placement question offered only new structure

| Field | Value |
|---|---|
| **Category** | skill-instructions |
| **Corrections** | `C1`, `C2` |
| **Evidence** | `skills/create-tech-plan/SKILL.md:190-197`, `skills/create-tech-plan/SKILL.md:304` |

#### Explanation

The skill tells the agent to ask when unsure — "**Ask clarifying questions** - If requirements are ambiguous, ask before proceeding" (line 304) — and gives a detailed rule for framing agent-choice questions (lines 190–197), but says nothing about how to frame a structure or placement question. The agent asked "Where should the new auth code go in apps/api/src?" with two options, `src/mcp-auth/` and `src/mcp/`, both new folders with three files. The simple answer was not on the table, so the user had to step outside the question.

#### General Rule

Any question about code placement or structure must include "no new structure — extend the existing file or folder", naming the concrete file or folder, and list it first when it is viable. For example: "add one file to the existing `src/middleware/` folder".

#### Current Coverage

_None_

### RC-4: create-feature turned scope additions into Assumptions and named files in the PRD

| Field | Value |
|---|---|
| **Category** | skill-instructions |
| **Corrections** | `C2` |
| **Evidence** | `skills/create-feature/SKILL.md:32`, `skills/create-feature/SKILL.md:101` |

#### Explanation

The skill says "For all minor gaps, do NOT ask: choose a sensible default and log it as an Assumption" (line 32) and "Any gap in the input that you fill with a guess MUST be logged … with type \"Assumption\"" (line 101), with no line between filling a gap and adding a capability. The issue asked for "a single static bearer token"; the PRD logged "`MCP_TOKEN_HASHES` accepts multiple `label:digest` entries" with rotation as an Assumption, added label validation rules (FR-3), and named `src/config/env.ts` in FR-2. That extra machinery made the plan's separate parser file look justified.

#### General Rule

A capability the issue does not state is an Open Question for the owner, never an Assumption, and is listed in a visible "Added Beyond the Issue" section. Ambiguous wording takes the narrower reading, with the wider one as an Open Question. The PRD names no files, modules, or frameworks. For example: "multiple labelled tokens" becomes a question when the issue says "a single static bearer token".

#### Current Coverage

_None_

### RC-5: The issue's wording supported a wider reading

| Field | Value |
|---|---|
| **Category** | input-quality |
| **Corrections** | `C2` |
| **Evidence** | `https://github.com/acme/api/issues/10` |

#### Explanation

The issue says "a single static bearer token" but also "The API stores only SHA-256 hashe of the token" and "the token's label or fingerprint". "hashe" reads as either one hash or several, and "label" implies tokens have names, which implies more than one. The feature-request template asks for a problem and a solution but not for what is explicitly out of scope or how many of a thing there are.

#### General Rule

When an issue states a quantity or a constraint ("single", "one"), every other phrase should agree with it; the feature-request template should ask for explicit non-goals so a planner does not have to guess. For example: "Out of scope: multiple tokens, rotation, labels".

#### Current Coverage

_None_

### RC-6: Corrections were saved only to agent-local memory

| Field | Value |
|---|---|
| **Category** | skill-instructions |
| **Corrections** | `C3` |
| **Evidence** | `skills/create-tech-plan/SKILL.md:301-317` |

#### Explanation

After the correction the agent said "saving your layout feedback to memory" and wrote a memory note on one machine. The skill's Response Behavior list (lines 301–317) says nothing about where a user's correction should be recorded, so the agent used the only durable place it had. Other developers, other agents, and CI runs never see that note, so the next run repeats the mistake.

#### General Rule

Every skill that converses with a user proposes recording a correction where every future run will see it: repository-specific rules in the target repository's `AGENTS.md`, general rules as a follow-up change to the skill. It never relies on agent-local memory alone, and it makes the edit only after the user approves.

#### Current Coverage

_None_

### RC-7: The target repository's AGENTS.md does not say where new middleware goes

| Field | Value |
|---|---|
| **Category** | repo-conventions |
| **Corrections** | `C1` |
| **Evidence** | `apps/api/src/AGENTS.md:18` |

#### Explanation

`apps/api/src/AGENTS.md` describes what `middleware/` holds today ("`middleware/no-index.ts` exports `noIndex`, built with `createMiddleware`", line 18) but not that new cross-cutting request middleware belongs there, or that domain folders are only for business domains. The user's rule — "the middelware should have went into the middelware folder as it's a root level thing" — exists only in one memory file.

#### General Rule

A repository's folder AGENTS.md states which kinds of new code belong in each folder, not only what is there today, so a planner can place new files without a human correcting it.

#### Current Coverage

_None_

### RC-8: A memory note about domain folders was read as a reason to add one

| Field | Value |
|---|---|
| **Category** | model-judgment |
| **Corrections** | `C1` |
| **Evidence** | _None_ |

#### Explanation

In its own retrospective the agent said it "over-read your memory note about domain folders": the note says that when a folder is added it should be named after a business area, and the agent treated it as a reason to add a folder. No instruction asked for that reading.

#### General Rule

_None_

#### Current Coverage

_None_

## 5. Questions

### 5.1 Why the Agent Did What It Did

It followed the planning skill as written. The architecture guide called three-layer separation "CRITICAL" and "always", had no rule of proportion, and showed only a layered example, so the agent split a 60-line check into three files and a folder. The PRD's multiple labelled tokens made a separate parser look reasonable, and the agent over-read a memory note about domain folders as a reason to create one.

### 5.2 What the Human Could Have Done Differently

Little. The issue was mostly clear and the user corrected the plan quickly. Two things would have helped: stating non-goals in the issue ("one token only; no labels or rotation"), and reviewing the PRD's Decision Log before planning, where the multiple-token Assumption was visible. The first reply ("I liked the domain approch") also accepted part of the over-built design, which kept the extra folder alive for one more round.

### 5.3 Input Clarity

Mostly clear, with two ambiguous phrases: "stores only SHA-256 hashe of the token" (one hash or several) and "the token's label or fingerprint" (labels imply named, multiple tokens). Saying "exactly one token; log a fingerprint, not a label" and listing non-goals would have removed both readings.

## 6. Recommended Changes

### 6.1 Fab Repository

| Change | File | Root Causes |
|---|---|---|
| Add a Proportionality section, Anti-pattern 6 (ceremony layering), a one-middleware worked example, and checklist items for justified files and reused folders | `skills/create-tech-plan/references/architecture-principles.md` | `RC-1` |
| Add a Minimal design first step, prefer repository conventions over the doctrine, offer "extend the existing file or folder" first in placement questions, and add a Durable Feedback section | `skills/create-tech-plan/SKILL.md` | `RC-1`, `RC-2`, `RC-3`, `RC-6` |
| Warn when a `low` complexity plan creates more than five source files or a new source folder, with tests | `skills/create-tech-plan/assets/validate_plan_md.mjs` | `RC-2` |
| Make scope additions Open Questions, take the narrower reading, add Added Beyond the Issue, keep file names out of the PRD, and add a Durable feedback section | `skills/create-feature/SKILL.md` | `RC-4`, `RC-6` |

### 6.2 Target Repository AGENTS.md

```diff
--- a/apps/api/src/AGENTS.md
+++ b/apps/api/src/AGENTS.md
@@ -17,3 +17,3 @@
   - `config/` — `config/env.ts` parses `process.env` with a zod schema (`NODE_ENV`, `PORT`, `TIMEOUT_MS`, `LOG_LEVEL`, `APP_NAME`, `APP_VERSION`), freezes it, and exports `env` plus the `Env` type. Add new variables to this schema; nothing else reads `process.env`.
-  - `middleware/` — `middleware/no-index.ts` exports `noIndex`, built with `createMiddleware`, which sets `x-robots-tag: noindex, nofollow` after `next()`.
+  - `middleware/` — `middleware/no-index.ts` exports `noIndex`, built with `createMiddleware`, which sets `x-robots-tag: noindex, nofollow` after `next()`. New cross-cutting request concerns (auth, headers, request logging, rate limits) go here as one file per concern, exporting a pure decision function for tests.
   - `routes/` — `index.ts` serves `GET /` returning `{ message: 'Hello World from <NODE_ENV> environment!' }`.
@@ -24,2 +24,3 @@
 ## Boundaries & Gotchas
+- Add a domain folder (like `notes/`) only for a business domain with several modules; never for a single cross-cutting concern.
 - Middleware order in `app.ts` is load-bearing: the logger middleware reads `c.var.requestId`, so it must stay after `requestId()`, and anything logging must run after the logger middleware.
```

### 6.3 Issue Templates

Add a required "Out of Scope" textarea to `.github/ISSUE_TEMPLATE/feature_request.yml` after "Proposed Solution", described as "What this feature must not do. Name quantities explicitly (for example, one token, not several)." This gives `create-feature` an explicit boundary instead of an inferred one.

### 6.4 Follow-up Issues

| Repository | Purpose | Body | Issue |
|---|---|---|---|
| `neekipatel/fab` | fab-fix | `~/.agents/fab/retro/retro-1795930200000-fab-prompt.md` | [neekipatel/fab#35](https://github.com/neekipatel/fab/issues/35) |
| `acme/api` | repo-fix | `~/.agents/fab/retro/retro-1795930200000-repo-issue.md` | Proposed |

## 7. Not Fixable

- `RC-8`: reading a memory note too broadly is a judgment error; moving the rule from memory into `AGENTS.md` (RC-7) narrows the room for it, but no instruction can rule it out.
