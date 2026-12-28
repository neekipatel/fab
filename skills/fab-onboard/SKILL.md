---
name: fab-onboard
description: Use when the user is new to the software factory or wants to onboard, configure, or reconfigure it, or says "setup", "fab-onboard", "onboard me", or "choose models for the factory". Explains the factory in a few lines, copies the bundled factory.yaml to ~/.agents/factory.yaml so the user can edit it, scans the harness for available models, asks which model each stage should use (recommending one), writes the choices into that file, and says what else the user should set up. Never edits a repository's own .agents/factory.yaml.
---

# Set Up the Software Factory

Onboard the user in five steps. Keep every message short and plain.

## 1. Intro

Print this banner first, exactly as written, in a code block:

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

Then say, in at most six lines: the factory turns a GitHub issue or an idea into a pull request. It writes a PRD, a tech plan, and an evidence plan, then implements, syncs AGENTS.md, reviews, captures evidence, and opens the PR. The user approves the PRD and the plan; everything after runs on its own. Run it with `/fab <issue link>`.

## 2. User factory file

The user factory is `~/.agents/fab/factory.yaml`; `~/.agents/fab/` is fab's user folder, so keep other fab files there too (run records, and retro reports in `~/.agents/fab/retro/`). fab uses it when a repository has no `.agents/factory.yaml`.

- Missing: copy the bundled `factory.yaml` (the one in the `fab` skill folder beside this skill) there, creating `~/.agents/fab/`.
- Present: tell the user, and edit it in place. Never overwrite it; ask before replacing anything but `model` entries.

## 3. Find the models

Find which models this harness offers, using only what is actually available:

- Claude Code: the aliases `opus`, `sonnet`, `haiku`, plus any model named in the environment or `~/.claude/settings.json` (`model`, `availableModels`).
- OpenCode: run `opencode models` when it exists, else read `~/.config/opencode/opencode.json`; entries are `provider/model`.

Detect the CLI by the tools you have (Claude Code has `Agent`; OpenCode has `subagent`). If you cannot list models, say so and offer the defaults above.

## 4. Choose a model per stage

Read the stage names from the user's `factory.yaml`. Ask one question with a choice per stage, recommending a default and the reason in a few words:

- Judgment-heavy stages (`feature`, `plan`, `evidence`, `review`): the most capable model.
- Mechanical or high-volume stages (`implement`, `agents-md`, `evidence-capture`, `pull-request`): a mid or fast model.

Offer "use the session model" as an option; for it, write no `model` entry. Write each choice as `model: { <cli>: <value> }` on the stage, using the alias for Claude Code and `provider/model` for OpenCode. Keep the other CLI's entry if one exists. Then run `node <fab>/assets/fab.mjs validate --factory ~/.agents/fab/factory.yaml` (`<fab>` is the fab skill folder) and fix any error.

The copy is no longer the bundled file, so fab will not run its `run` checks until it is trusted. Show the user the commands `validate` lists under `runs:`, then run `node <fab>/assets/fab.mjs trust --factory ~/.agents/fab/factory.yaml`. Changing a command later withdraws the trust; fab says so.

## 5. What else

Check and report, as a short checklist with the fix for each miss:

- `gh auth status` works, and the issue artifacts API is reachable (`github-issue-artifacts`).
- `node` is installed (the stage scripts need it).
- The repository has an AGENTS.md (`/agents-md-sync` creates it).
- Optional: a repository `.agents/factory.yaml` overrides the user file for that team.

End with the file path, the chosen models, and `/fab <issue link>` as the next step.
