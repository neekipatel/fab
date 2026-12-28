# AGENTS.md

## Project overview

fab is a software factory for coding agents, shipped as a package of 14 agent skills. Given a GitHub issue or an idea, it writes a PRD, a technical plan, and an evidence plan; after a human approves the PRD and the plan, it implements every plan task (one local commit each), syncs the changed folders' AGENTS.md files, reviews and repairs the whole change, captures reviewer evidence, pushes the branch, and opens a pull request. Merging is always left to a human.

- Users install it with `npx skills add neekipatel/fab` (Claude Code, Codex, OpenCode, Pi). It installs from git, not npm.
- The `fab` skill is the foreman: it reads a `factory.yaml`, works out each stage's state from the artifacts the stage skills already wrote (PRD/plan status, `execution-state.yml`, the pull request), runs the next stage, and stops only at human gates. The stage skills do the work.
- Durable state lives in `thoughts/<feature_id>/` (gitignored) and in GitHub issue artifacts (`prd.md`, `plan.md`, `evidence.md`), which are the source of truth.

## Repository layout

```text
.
├── package.json        # version (semver, private) and `npm test`; no dependencies
├── README.md           # user docs: install, /fab-onboard, /fab, skill table, develop, release
├── skills/             # the 14 shipped skills, one folder each
│   ├── fab/                    # orchestrator: SKILL.md, bundled factory.yaml,
│   │   ├── assets/             #   fab.mjs CLI, factory.mjs, state.mjs, yaml.mjs, factory.schema.json
│   │   └── references/         #   authoring.md (factory.yaml field reference)
│   ├── fab-onboard/             # onboarding; its first fenced block is the banner the README must open with
│   ├── create-dev-agent/       # standalone: author a new *.agent.md for a role and stack
│   ├── create-feature/         # stage: PRD
│   ├── create-tech-plan/       # stage: technical plan (template, validator, architecture principles)
│   ├── create-evidence-plan/   # stage: evidence plan (template, validator)
│   ├── exec-implement/         # stage: implement tasks (execution_state.mjs, validate_inputs.mjs, agents/*.agent.md)
│   ├── exec-agents-md/         # stage: final AGENTS.md sync
│   ├── exec-review/            # stage: whole-plan review and repair
│   ├── exec-evidence/          # stage: capture reviewer evidence
│   ├── create-github-pr/       # stage: push, upload evidence, open the PR
│   ├── github-issue-artifacts/ # shared helper: issue_artifacts.mjs over `gh api`
│   ├── agents-md-sync/         # standalone: create/refresh/check AGENTS.md files
│   └── retro/                  # standalone: blameless retro of a run (validate_retro_md.mjs, session_transcript.mjs, retro_store.mjs)
├── site/               # the GitHub Pages website; see site/AGENTS.md and site/DESIGN.md
│   ├── public/                 # published as is: index.html, site.css, site.js, 404.html, images
│   └── scenes/                 # draw the isometric SVG scenes; site/build.mjs splices them into the pages
├── .github/workflows/pages.yml # tests and deploys site/public on pushes to main
└── tests/              # repository-wide contract tests (layout, frontmatter, install, symlinks, version, site)
```

Inside a skill folder: `SKILL.md` (required), `assets/` for scripts, schemas, and test fixtures, `references/` for templates and documents the skill loads on demand.

## Global conventions

### Skills
- Exactly these 14 skills ship; `tests/repo.test.mjs` pins the list. Adding, removing, or renaming one means updating that test, the README skill table, and the version (see Releases).
- Each `SKILL.md` starts with YAML frontmatter whose `name` equals its folder name and whose `description` is a non-empty string. Quote any `description` containing `: ` (single quotes, `''` to escape); the installer silently skips a skill whose frontmatter does not parse strictly.
- Cross-skill references use relative paths (`../<skill>/...`). In Markdown they resolve from the skill folder; in code, from the file's own folder. They must point inside the bundled skills; never reference an installed location such as `~/.claude/skills`.
- Skills are written as instructions to an agent: imperative, plain language, explicit about what the skill never does (push, merge, approve, etc.).
- Do not reintroduce the old `setup` skill name; a test checks for it. Never name the repository the skills were migrated from; a test checks for that too.

### Scripts
- Node.js ESM (`.mjs`), Node `>=22.20`, zero dependencies: import only `node:` built-ins and sibling files.
- Every CLI must work when run through a symlinked skills folder: compare `realpathSync(process.argv[1])` with the module's real path before calling `main()` (see `tests/symlink_cli.test.mjs`).
- CLIs print machine-readable JSON on stdout and use documented exit codes (see the header of `skills/github-issue-artifacts/assets/issue_artifacts.mjs`).
- GitHub access goes through the `gh` CLI. Make the executable overridable (`GH_BIN`) so tests can substitute a fake `gh` (`assets/test/fake_gh.mjs`, `assets/testdata/fake_gh.mjs`).
- The factory schema URL must match in `skills/fab/factory.yaml`, `skills/fab/references/authoring.md`, and `skills/fab/assets/factory.schema.json`.

### Tests
- Use `node:test` with `node:assert/strict`. Put unit tests next to the code as `<name>.test.mjs`, fixtures under `assets/test/` or `assets/testdata/`, and repository-wide checks in `tests/`.
- Run everything from the repository root with `npm test` (the same as `node --test 'skills/**/*.test.mjs' 'tests/*.test.mjs'`). The installer test needs network access on its first run.
- Test names often carry the plan task and scenario IDs that introduced them (for example `QA-001-S02`); keep that style when adding plan-driven tests.

### Docs
- Keep the README in sync with behavior changes. It must open with the same banner as the first fenced block in `skills/fab-onboard/SKILL.md`.
- When a change makes an AGENTS.md inaccurate, update it in the same change.
- The website (`site/public/index.html`) states the install command, the stages and gates of the bundled factory, and the 14 skills. Update it in the same change as any of those; `tests/site.test.mjs` fails until the page matches. `site/AGENTS.md` says how, including regenerating the scenes with `node site/build.mjs`.

### Git and releases
- Conventional commit subjects: `feat:`, `fix:`, `test:`, `docs:`, `chore:`, imperative and lowercase. Work on a branch and merge to `main` through a pull request.
- Semantic versioning in `package.json`: a breaking change to `factory.yaml`, a skill's name, or its arguments is a major bump; a new skill or stage is minor; a fix is a patch. Bump with `npm version <level> --no-git-tag-version` in the PR, then tag the merge commit `v<version>` and create a GitHub release. `tests/version.test.mjs` enforces that tags and `package.json` agree.
- Never commit `thoughts/` or evidence bundles.
