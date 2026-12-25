# Writing a fab factory

A factory is one YAML file that says which skills run, in what order, what "done" means for each, and where a person must decide. fab reads it on every run, works out where a work item is from the files the skills wrote, and runs the next skill.

This guide is for anyone writing their own factory, with their own skills.

## Contents

- [Where the factory lives](#where-the-factory-lives)
- [How fab finds where a work item is](#how-fab-finds-where-a-work-item-is)
- [Top level](#top-level)
- [Work items](#work-items)
- [Stages](#stages)
- [Outputs](#outputs)
- [Checks](#checks)
- [Templates](#templates)
- [Gates](#gates)
- [Transitions](#transitions)
- [Rework](#rework)
- [The ledger](#the-ledger)
- [Writing skills fab can track](#writing-skills-fab-can-track)
- [Examples](#examples)
- [Changing a factory while work is in flight](#changing-a-factory-while-work-is-in-flight)
- [Compared with Warp blueprints](#compared-with-warp-blueprints)

## Where the factory lives

fab uses the first of these that exists:

1. `--factory <path>`
2. `.agents/factory.yaml` at the repository root, next to any repository skills in `.agents/skills/`
3. `~/.agents/fab/factory.yaml`, the user's own factory for every repository without one (the `fab-setup` skill writes it)
4. the `factory.yaml` bundled with the fab skill

Start from the bundled one: copy it to `.agents/factory.yaml` and edit it. Then:

```bash
node <fab>/assets/fab.mjs validate   # fields, references, reachable stages, skills, templates
node <fab>/assets/fab.mjs graph      # a Mermaid diagram of the flow
node <fab>/assets/fab.mjs trust      # only when the factory has `run` checks
```

For editor completion, keep the first line of the bundled file:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/neekipatel/home.agents/main/plugins/np/skills/fab/assets/factory.schema.json
```

fab parses a subset of YAML: mappings, lists, flow collections (`{ a: b }`, `[a, b]`), quoted and plain strings, block strings (`|`, `>`), and comments. Anchors, aliases, tags, and multiple documents are rejected. Values stay strings except `true`, `false`, and `null`, so `1.10` stays `"1.10"`. Quote any value that starts with `{` or `[`, such as `"{plan.Version}"`.

## How fab finds where a work item is

fab stores no progress of its own. On every run it:

1. loads each stage's outputs: the GitHub issue's copy when the output is mirrored there and the work item is linked to an issue, otherwise the local file
2. walks from `start`, following `to`, and stops at the first stage that has not passed:
   - **drift:** a local copy differs from the issue's copy, or was never uploaded → run the stage's skill to reconcile
   - **a gate asked before the stage** has no answer → ask it
   - **the `done` checks fail** → run the stage's skill (`start` when it has no outputs yet, `continue` when it has), unless a `rework` condition sends the work back to an earlier stage
   - **a gate asked after the stage** has no answer, or its answer is out of date → ask it; `revise` reruns the stage with the person's feedback
   - otherwise the stage has **passed**: follow its `to`

So a stage's state is whatever its files say. A skill run outside fab (`/create-feature` on its own, or a teammate on another machine) counts the same as one fab started.

## Top level

| Field | Required | Meaning |
|---|---|---|
| `schemaVersion` | yes | `fab/v1` |
| `name` | yes | Shown in status. |
| `description` | no | One line. |
| `workItem` | no | How work items are named and stored; see below. |
| `start` | yes | The first stage, or a [conditional list](#transitions). |
| `stages` | yes | Stage names (lowercase letters, digits, `-`; not `start` or `end`) mapped to stages. Declaration order does not matter; transitions decide the order. |

## Work items

```yaml
workItem:
  id: feature_id                                  # default feature_id
  dir: thoughts/{feature_id}                      # default thoughts/{<id>}
  fromIssue: { artifact: prd.md, field: Feature } # optional; also a list
  issueField: GitHub Issue                        # default
```

- `id` names the template variable that holds the work item's ID. `{id}` always works too.
- `dir` is the work item's folder, relative to the repository root. The ID must be one whole path segment.
- `fromIssue` says how to derive the ID from an issue URL: read `field` from the issue's `artifact` and kebab-case it (`Workspace Invites` → `workspace-invites`). Given an issue, fab takes the ID from the first of: its own `factory-run.md` ledger on the issue, a local work-item folder whose files link to the issue, then each `fromIssue` rule in order. Put a rule first that reads an artifact recording the ID exactly (the bundled factory reads `plan.md`'s `Feature`), so a name whose kebab-case differs from the folder the skills chose still resolves.
- `issueField` is the field in a local output that links it to an issue (`| **GitHub Issue** | [acme/api#27](https://…) |`). Given only an ID, fab finds the issue from it.

A work item started from a description has no ID until its first stage creates one; after that, use its issue URL or ID.

## Stages

```yaml
stages:
  plan:
    skill: create-tech-plan        # or { path: skills/plan/SKILL.md }, relative to this file
    description: Write the technical plan
    args: "{issue}"                # default: the issue URL, else the ID, else the description
    instructions: Keep the plan to six tasks or fewer.
    model: { claude: sonnet, opencode: anthropic/claude-sonnet-5-5 }  # optional
    outputs:
      plan: { path: "{dir}/plan.md", issueArtifact: plan.md }
    done:
      - { output: plan, field: Status, is: Ready }
    gates:
      plan-review:
        prompt: Review plan.md v{plan.Version}. Approve it, or describe what to change.
    rework: []                     # optional
    to: evidence
```

| Field | Required | Meaning |
|---|---|---|
| `skill` | yes | The skill that does the work. A name is found in the repository's `.agents/skills/`, `.claude/skills/`, or `.github/skills/`, then beside fab, then in the user's skill folders; a `plugin:` prefix is allowed. If none has it, the agent uses the harness to find it by name. |
| `description` | no | Shown in status. |
| `args` | no | The arguments the skill gets: a [template](#templates), or a list of templates where fab uses the first whose values are all known (`["{issue}", "{prd.path}"]`). When none resolves, the skill gets the issue URL, else the ID, else the description. |
| `instructions` | no | Extra instructions fab gives the skill for this stage, without changing the skill itself. |
| `model` | no | The model the stage runs on, per CLI: `claude` (Claude Code, an alias such as `sonnet`, `opus`, or `haiku`) and `opencode` (OpenCode, `provider/model`, such as `anthropic/claude-sonnet-5-5`). fab uses the entry for the CLI it runs in; with no entry for that CLI, the stage runs on the session's model. |
| `outputs` | no | Files the stage produces; see below. |
| `done` | yes | [Checks](#checks) that say the stage's work is finished. All must pass. |
| `gates` | no | [Questions for a person](#gates). |
| `rework` | no | [Routes back](#rework) to an earlier stage when the work cannot finish here. |
| `to` | yes | [Where to go next](#transitions). |

A stage runs in the user's conversation, as if the user had typed `/<skill> <args>`. Its skill asks the user its own questions and follows its own rules. The exception is a stage with a `model` for the running CLI: fab runs its skill in one child agent on that model, relays the child's questions to the user, and tells the child to start its own agents on the same model. Named agents the skill starts keep the model written in their own definition. When the CLI cannot apply the model, fab warns, runs the stage on the session's model, and reports it as not applied.

## Outputs

```yaml
outputs:
  prd: { path: "{dir}/prd.md", issueArtifact: prd.md }
  notes: "{dir}/notes.md"           # shorthand for { path: ... }
```

- Output names are unique across the factory, because templates refer to them (`{prd.Version}`).
- Stages of one skill family can share one state file: declare it as an output of the first stage, and have each later stage's `done` checks read a different scalar field of it. The bundled factory's `implement`, `agents-md`, `review`, and `evidence-capture` stages all read `state` (`execution-state.yml`): `progress.implement`, `progress.agents_md`, `progress.review`, then `status`.
- `issueArtifact` names the GitHub issue artifact that holds the source-of-truth copy. When the work item is linked to an issue, fab checks that copy; a local copy that differs, or a local file that never reached the issue, sends the work item back to that stage so its skill can reconcile.
- A stage with outputs has started once any of them exists.
- A gate answer is tied to a fingerprint of the outputs it covers (see [Gates](#gates)), so outputs should change only when their content does.

## Checks

`done`, a gate's `approvedWhen`, `rework.when`, and conditional transitions use checks. Every check in a list must pass.

| Check | Passes when |
|---|---|
| `{ output: prd, field: Status, is: Ready }` | The output's field equals `is`. `is` may be a list: any value passes. `is` may be a template: `is: "{plan.Version}"`. |
| `{ output: prd, exists: true }` | The output exists (or, with `false`, does not). |
| `{ run: "<command>", json: path, is: value }` | The command exits 0 and, when `is` is given, prints that value (or, with `json`, prints JSON whose value at that dot path is `is`). |

**How fields are read:**

- A JSON file, such as `execution-state.yml` written as JSON: a dot path, `repository.branch`.
- YAML front matter: a key or dot path.
- Markdown: a two-column table row. Rows in the header table, before the first `## ` heading, match `| Name | value |` or `| **Name** | value |`. Later rows match only the bold form, so a data table further down is never mistaken for a field. Surrounding `**` and backticks are dropped; names ignore case.

**About `run` checks:** they are shell commands that fab runs from the repository root on every status check, with a 60-second limit. Keep them read-only.

- **Template values never become shell syntax.** Each value is passed in an environment variable that the command references, so content from an artifact or issue cannot run commands. Put a template outside quotes or inside double quotes (`--search "{bug} in:title"`). `validate` rejects a template inside single quotes, where no value can be passed.
- **A repository's or user's factory must be trusted** before fab runs its commands, and changing any command withdraws that trust. The bundled factory is always trusted.

## Templates

Prompts, `args`, `instructions`, `feedback`, `is` values, output paths, and `run` commands can use:

| Template | Value |
|---|---|
| `{feature_id}` (the `workItem.id` name), `{id}` | The work item ID |
| `{dir}` | The work item folder |
| `{issue}` | The linked issue's URL |
| `{plan.path}`, `{plan.url}` | An output's path, and its issue artifact URL |
| `{plan.Version}`, `{state.repository.branch}` | A field of an output, read as for checks |
| `{skill:exec-implement}` | The folder of a skill's `SKILL.md`, to call a script it ships |

Braces that are not a template stay as they are (`--jq '{a: .b}'`). Write `{{` and `}}` for literal braces around a word, such as `{{name}}`. `validate` reports every template that cannot resolve. Output paths can use only the ID and `{dir}`. In a prompt, a value that is not known yet (no issue, or an output that does not exist) reads `(unknown)`.

## Gates

```yaml
gates:
  plan-review:
    prompt: Review plan.md v{plan.Version}. Approve it, or describe what to change.
    at: after                    # default; or before
    answers: [approve, revise]   # default for after; [approve] for before
    approvedWhen:                # optional checks that answer the gate without asking
      - { output: plan, field: Approved By, is: [lead, owner] }
```

- An **after** gate opens once the stage's `done` checks pass. `approve` follows the stage's `to`. `revise` runs the same stage again, giving the person's feedback to its skill. A different answer needs its own route in `to` (see [Transitions](#transitions)).
- A **before** gate asks before the stage runs; use it for a go/no-go before something outward-facing.
- **Answers expire.** An answer is tied to fingerprints of the outputs of this stage and every stage before it. When any of those files changes (a revised plan, or a PRD edited after the plan was approved), the gate opens again and status lists what changed.
- `approvedWhen` answers `approve` when its checks pass and no person has answered for the current files; a person's answer for the current files always wins. It is not tied to fingerprints: it holds whenever its checks do.
- `answers: []` with `approvedWhen` makes a gate nobody answers in chat. For example, wait until a pull request is merged.
- A person can replace a pending `revise` with a new answer, for example when the revision turned out to need no change.
- Gate names are unique across the factory. The person answers in the conversation, and fab records it with `fab.mjs record gate`.

Gates are workflow decisions, not permissions: use branch protection and repository rules to control who can merge.

## Transitions

`to` (and `start`) is a stage name, `end`, or an ordered list. fab takes the first entry whose `when` holds:

```yaml
to:
  - { stage: end,      when: { gate: spec-review, answer: abandon } }   # a gate answer
  - { stage: docs,     when: { output: spec, field: Type, is: docs } }   # checks
  - { stage: build,    when: "The spec needs a code change." }           # plain English
```

- **Gate answers** route a stage's own gates. With a plain `to: <stage>`, `approve` goes there and `revise` reruns the stage, so most stages need nothing more.
- **Checks** are decided by fab.
- **Plain-English** conditions are decided by the agent running fab, from the request and the stage's outputs. It records its decision (`fab.mjs record route`), and the decision holds until that stage's outputs change. When the agent reaches a plain-English entry, it chooses among that entry and the ones after it. A plain-English `start` for a work item that does not exist yet is chosen with `status --new --start <stage>` and recorded once the first stage has created the work item.
- When nothing matches, fab stops and asks rather than finishing silently.
- `to` goes forward. To send work back, use a gate answer or [rework](#rework). A `to` that reaches a stage that already passed stops with an error rather than looping.

## Rework

A stage that cannot finish because an earlier stage's output is wrong can send the work back:

```yaml
evidence:
  ...
  rework:
    - stage: plan
      when:
        - { output: evidence, field: Status, is: Blocked }
        - { output: evidence, field: Plan Version, is: "{plan.Version}" }
      feedback: The evidence plan is Blocked. Add the tasks its Blockers section asks for.
```

Rework is checked only while the stage's `done` checks fail, and its target must come before the stage (`validate` checks). When it matches, fab runs the earlier stage's skill with the feedback. Once that stage's outputs change, its gates ask again.

Write the condition so it stops matching after the fix. Above, the second check makes an evidence plan written against an older plan rerun the evidence stage instead of bouncing back to the plan forever. A stage whose result describes another stage's output should record which version it looked at (like `Plan Version`) for exactly this reason.

## The ledger

`{dir}/factory-run.md` holds the gate answers and route decisions: a readable table for people, and a JSON block that fab reads. When the work item is linked to an issue, fab also keeps it as the issue's `factory-run.md` artifact, merging both copies on every write. So answers follow the work item to another machine, and teammates can see who approved what. Never edit it by hand; `fab.mjs record` writes it.

## Writing skills fab can track

Any skill works as a stage when:

1. **It writes its result to a predictable path,** usually under the work item folder, so `outputs` can name it.
2. **Its result says when it is done:** a `Status` row in the header table, a front-matter key, or a JSON field. Without one, `done` can only check that the file exists.
3. **It takes the issue URL or the work item ID as its argument**, and picks up where it left off when run again, so `continue` and `revise` work.
4. **It asks the user its own questions** and never treats being run by fab as permission to skip them.
5. **It keeps a `Version` field** when people review it. Status shows versions, and stale gates say "v0.2 → v0.3".

## Examples

The skill names in these examples (`write-spec`, `build-feature`, and so on) stand for your own skills. Each skill must write the outputs its stage declares, at those paths.

### A two-stage factory

The smallest useful factory: write a spec, then build it. There is no `workItem` block, so work items live in `thoughts/{feature_id}`.

```yaml
schemaVersion: fab/v1
name: spec-then-build
start: spec
stages:
  spec:
    skill: write-spec
    outputs:
      spec: { path: "{dir}/spec.md" }
    done:
      - { output: spec, field: Status, is: Ready }
    gates:
      spec-review:
        prompt: Approve the spec (v{spec.Version}), or describe what to change.
    to: build
  build:
    skill: build-feature
    instructions: Build what {spec.path} describes, and write the result to {dir}/build.md with a Status of Done.
    outputs:
      build: { path: "{dir}/build.md" }
    done:
      - { output: build, field: Status, is: Done }
    to: end
```

### Route documentation changes away from the code path

A plain-English `start` sends documentation-only requests to a docs skill. The spec gate has a third answer that ends the work item.

```yaml
schemaVersion: fab/v1
name: docs-or-code
workItem:
  id: slug
  dir: work/{slug}
start:
  - { stage: docs, when: "The request only changes documentation." }
  - { stage: spec, when: "The request changes behavior." }
stages:
  docs:
    skill: write-docs
    outputs:
      page: "{dir}/page.md"
    done:
      - { output: page, field: Status, is: Published }
    to: end
  spec:
    skill: write-spec
    outputs:
      spec: "{dir}/spec.md"
    done:
      - { output: spec, field: Status, is: Ready }
    gates:
      spec-review:
        prompt: Approve spec v{spec.Version}, ask for changes, or abandon it.
        answers: [approve, revise, abandon]
    to:
      - { stage: end, when: { gate: spec-review, answer: abandon } }
      - { stage: build, when: { gate: spec-review, answer: approve } }
  build:
    skill: build-feature
    outputs:
      build: "{dir}/build.md"
    done:
      - { output: build, field: Status, is: Done }
    to: end
```

### A bug-fix factory with a go/no-go before the pull request

Triage writes its findings; a person decides whether to fix. A before-gate asks once more before anything is pushed, and the last gate waits for the merge.

```yaml
schemaVersion: fab/v1
name: bug-fix
workItem:
  id: bug
  dir: bugs/{bug}
  fromIssue: { artifact: findings.md, field: Bug }
start: triage
stages:
  triage:
    skill: investigate-bug
    instructions: Find the cause and the smallest fix. Do not edit code.
    outputs:
      findings: { path: "{dir}/findings.md", issueArtifact: findings.md }
    done:
      - { output: findings, field: Status, is: [Diagnosed, Cannot Reproduce] }
    gates:
      fix-decision:
        prompt: "{findings.Summary} Fix it, ask for more investigation, or close it as won't fix?"
        answers: [approve, revise, wont-fix]
    to:
      - { stage: end, when: { gate: fix-decision, answer: wont-fix } }
      - { stage: fix, when: { gate: fix-decision, answer: approve } }
  fix:
    skill: fix-bug
    gates:
      publish:
        at: before
        prompt: Push a branch and open a pull request for {issue}?
      merged:
        prompt: Waiting for the pull request to be reviewed and merged.
        answers: []
        approvedWhen:
          - run: gh pr list --state merged --search {bug} --json number --jq length
            is: "1"
    outputs:
      fix: { path: "{dir}/fix.md" }
    done:
      - { output: fix, field: Pull Request, is: Open }
    to: end
```

### Adding a stage to the bundled factory

To add a security review between `evidence-capture` and `pull-request`, add the stage and point `evidence-capture` at it:

```yaml
  evidence-capture:
    ...
    to: security-review

  security-review:
    skill: security-review
    instructions: >-
      Review the feature branch's commits against plan.md v{plan.Version}. Write the result to
      {dir}/security.md with a header table holding Status (Passed or Failed) and Plan Version.
    outputs:
      security: "{dir}/security.md"
    done:
      - { output: security, field: Status, is: Passed }
      - { output: security, field: Plan Version, is: "{plan.Version}" }   # a review of an older plan is out of date
    rework:
      - stage: plan
        when:
          - { output: security, field: Status, is: Failed }
          - { output: security, field: Plan Version, is: "{plan.Version}" }
        feedback: The security review failed. Add tasks that fix the findings in {security.path}.
    to: pull-request
```

After the plan is revised and approved, the evidence plan and the execution are out of date too, so they run again, from `implement`, before the security review does. The execution stages stop when the plan under an existing execution changed and ask the person how to continue.

## Changing a factory while work is in flight

fab always uses the current file. Because progress comes from the artifacts, work items already under way pick up changes on their next status check:

- **A new stage** after a work item's current position simply runs when the item reaches it. A new stage *before* its position runs next, since it has not passed.
- **A removed stage** no longer runs. Its files stay where they are.
- **A new gate** on a stage that already passed asks on the next run.

When the factory has changed since a work item's last recorded answer, status warns so the person running it knows.

## Compared with Warp blueprints

fab borrows the blueprint model from [Warp Factories](https://docs.warp.dev/factories/blueprints/): stages, `to` transitions with ordered `when` conditions, `start`, and gates.

| Warp | fab |
|---|---|
| A foreman agent coordinates workers | The agent running fab is the foreman; each stage's worker is a skill |
| Run state lives in Warp's service | Progress is read from the artifacts; only gate answers and route decisions are recorded |
| `when` conditions are plain English | Plain English, plus checks fab decides on its own and gate answers |
| Gate answers are prose | Gates have named answers; answers expire when the reviewed files change |
| A run keeps the blueprint it started with | Work items follow the current file |
| Stage groups | Not yet supported |
