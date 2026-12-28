```
   ♥     ♥
  ╭┴─────┴╮          ███████╗ █████╗ ██████╗
○─┤ ●   ● ├─○        ██╔════╝██╔══██╗██╔══██╗
  │ ' ◡ ' │          █████╗  ███████║██████╔╝
  ╰─┬───┬─╯          ██╔══╝  ██╔══██║██╔══██╗
    ╰╥─╥╯            ██║     ██║  ██║██████╔╝
  '  ▀ ▀  '          ╚═╝     ╚═╝  ╚═╝╚═════╝
   ╶─────╴       PRD → plan → code → verify → PR
```

A software factory for coding agents: give it a GitHub issue or an idea, approve two documents, get a pull request.

## What fab does

fab turns a GitHub issue or an idea into a pull request. It writes a PRD (product requirements document), a technical plan, and an evidence plan that says how a reviewer will check the work. You approve the PRD and the plan. fab then implements every task in the plan with one local commit each, brings the changed folders' AGENTS.md files in sync, reviews the whole change and fixes what the review finds, captures the reviewer evidence, pushes the branch, and opens a pull request. Reviewing and merging that pull request is your step.

## Install

You need:

- Node.js 22.20 or newer, for the installer
- the GitHub command-line tool, `gh`, signed in with `gh auth login`
- git

Install the skills with the [`skills`](https://github.com/vercel-labs/skills) installer, which asks which agent to install them for:

```sh
npx skills add neekipatel/fab
```

To install without prompts, name your agent:

```sh
npx skills add neekipatel/fab -a claude-code -y   # Claude Code
npx skills add neekipatel/fab -a codex -y         # Codex
npx skills add neekipatel/fab -a opencode -y      # OpenCode
npx skills add neekipatel/fab -a pi -y            # Pi
```

These install the skills into the current project. Add `-g` to install them for your user instead, so every project has them:

```sh
npx skills add neekipatel/fab -g
```

The factory needs all 14 skills, so install the whole package and do not pick skills with `--skill`.

### Versions

fab's version is in [package.json](package.json), and each release is a git tag `v<version>` with a [GitHub release](https://github.com/neekipatel/fab/releases). The commands above install the latest commit on `main`. To pin a release, add its tag:

```sh
npx skills add neekipatel/fab@v1.0.0
```

`npx skills check` reports when the installed skills differ from their source, and `npx skills update` installs the newer ones. The installer tracks each skill by commit and content hash, not by version number.

## Start a skill in your agent

Each agent starts a skill its own way. Anything after the skill name is passed to the skill.

| Agent | Start a skill | Example |
|---|---|---|
| Claude Code | `/<skill>` at the start of a message | `/fab https://github.com/owner/repo/issues/27` |
| Codex | `$<skill>` in the prompt, or pick it from `/skills` | `$fab https://github.com/owner/repo/issues/27` |
| OpenCode | `@<skill>` in the prompt | `@fab https://github.com/owner/repo/issues/27` |
| Pi | `/skill:<skill>` | `/skill:fab https://github.com/owner/repo/issues/27` |

The rest of this README uses the Claude Code form. In another agent, use that agent's form from the table.

## Set up: `/fab-onboard`

Run it once, after you install:

```text
/fab-onboard
```

It walks you through five steps:

1. Prints the fab banner and explains the factory in a few lines.
2. Copies the bundled factory to `~/.agents/fab/factory.yaml`, your own copy to edit. If the file already exists, it edits it in place and never overwrites it.
3. Finds the models your agent offers.
4. Asks which model each stage should use, recommending the most capable model for the writing and review stages and a faster one for the mechanical stages. It writes your choices into `~/.agents/fab/factory.yaml`, checks the file, and asks you to trust the commands it runs.
5. Checks the rest and tells you how to fix anything missing: `gh` is signed in and can reach the GitHub issue artifacts API, Node.js is installed, and the repository has an AGENTS.md (`/agents-md-sync` creates one).

## Run: `/fab`

Run fab from the repository you want to change. Start from a GitHub issue:

```text
/fab https://github.com/owner/repo/issues/27
```

Or start from an idea. In a repository on GitHub, fab opens an issue for it:

```text
/fab add a dark mode toggle
```

fab prints where the work item is in the factory, then runs the next stage:

```text
  ○ feature              ← here
  ○ plan
  ○ evidence
  ○ implement
  ○ agents-md
  ○ review
  ○ evidence-capture
  ○ pull-request
```

fab stops twice for you:

1. **PRD review.** Read the PRD (`thoughts/<feature_id>/prd.md`, also attached to the issue). Answer `approve`, or describe what to change and fab revises it and asks again.
2. **Plan review.** Read the technical plan (`thoughts/<feature_id>/plan.md`, also on the issue) and answer the same way.

To send an approved document back, for example when a later stage finds a mistake in the PRD, ask fab to revise it: fab reruns that stage's skill with the mistake as the revision request. The new version reopens the document's review, and every later approval is asked again.

Approving the plan starts the build. fab writes the evidence plan, implements the plan, syncs AGENTS.md, reviews, captures the evidence, pushes the branch, and opens a pull request without stopping again.

fab keeps its progress in the files and issue artifacts each stage writes, so you can stop at any point. To resume, or to see where a feature is, run `/fab` with the same issue in any session:

```text
/fab https://github.com/owner/repo/issues/27
```

Run `/fab` with nothing after it to list the work items in the repository.

fab never merges. When it finishes, it gives you the pull request link; reviewing and merging the pull request is your step.

## Fix what went wrong: `/retro`

When a run needed more than a quick correction, run `/retro` in the same session:

```text
/retro the plan added folders the feature did not need
```

It reads the session (or its transcript), traces each of your corrections to the skill line, template, `AGENTS.md` rule, or issue wording that caused it, and writes a report to `~/.agents/fab/retro/retro-<unix-ms>.md`, named by the Unix time in milliseconds. Each retro first deletes the retros there that are more than a week old. With your approval, it files the fix as an issue in the fab repository or in your repository, so the next run gets it right for everyone. It never edits skills or opens a pull request itself.

## Customize the factory

`~/.agents/fab/factory.yaml` is your own factory: edit it to change the model, stages, or gates for every repository you work in. A repository's `.agents/factory.yaml`, when it has one, overrides it for everyone working in that repository. [skills/fab/references/authoring.md](skills/fab/references/authoring.md) documents every field.

## Skills

fab ships these 14 skills. You can also start any of them on its own.

| Skill | What it does |
|---|---|
| [fab](skills/fab/SKILL.md) | Runs the whole factory on a work item, resumes it, or shows where it is. |
| [fab-onboard](skills/fab-onboard/SKILL.md) | Onboards you: copies the factory to `~/.agents/fab/factory.yaml` and picks a model per stage. |
| [create-feature](skills/create-feature/SKILL.md) | Writes or revises the PRD from an issue or an idea and keeps it on the issue. |
| [create-tech-plan](skills/create-tech-plan/SKILL.md) | Writes the technical plan of developer and QA tasks from the PRD. |
| [create-dev-agent](skills/create-dev-agent/SKILL.md) | Interviews you, mines a reference repo or the docs, and writes a new developer, QA, or reviewer agent for a stack. |
| [create-evidence-plan](skills/create-evidence-plan/SKILL.md) | Writes the evidence plan a reviewer uses to check the work. |
| [exec-implement](skills/exec-implement/SKILL.md) | Implements every plan task in a fresh subagent, one local commit each. |
| [exec-agents-md](skills/exec-agents-md/SKILL.md) | Brings the AGENTS.md files of the changed folders in sync. |
| [exec-review](skills/exec-review/SKILL.md) | Reviews the whole change and fixes what the review finds. |
| [exec-evidence](skills/exec-evidence/SKILL.md) | Captures the reviewer evidence from the final commit. |
| [create-github-pr](skills/create-github-pr/SKILL.md) | Pushes the branch, uploads the evidence, and opens the pull request. |
| [github-issue-artifacts](skills/github-issue-artifacts/SKILL.md) | Reads and updates the files attached to a GitHub issue. |
| [agents-md-sync](skills/agents-md-sync/SKILL.md) | Creates, refreshes, or checks the AGENTS.md files of a repository. |
| [retro](skills/retro/SKILL.md) | Runs a blameless retrospective on a run that needed correcting and, with your approval, files the fixes as issues. |

## Develop

Run every test from the repository root. The installer test needs network access the first time it runs.

```sh
node --test 'skills/**/*.test.mjs' 'tests/*.test.mjs'
```

`npm test` runs the same command.

`tests/skill_frontmatter.test.mjs` parses each `SKILL.md` frontmatter strictly, as the installer does. Quote any `description` that contains `: `, or the installer skips the skill.

### Release

fab follows [semantic versioning](https://semver.org): a breaking change to `factory.yaml`, a skill's name, or its arguments is a major bump; a new skill or stage is a minor bump; a fix is a patch.

1. In a pull request, set `version` in `package.json` with `npm version <major|minor|patch> --no-git-tag-version`, and merge it.
2. Tag the merge commit on `main` and publish its release:

   ```sh
   git switch main && git pull
   V=v$(node -p "require('./package.json').version")
   git tag "$V" && git push origin "$V"
   gh release create "$V" --generate-notes
   ```

`tests/version.test.mjs` fails when a `v*` tag is newer than `package.json`, or when the tag on `HEAD` does not match it.

## License

MIT. See [LICENSE](LICENSE).
