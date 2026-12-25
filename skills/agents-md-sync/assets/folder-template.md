## Folder AGENTS.md template

```
# <folder path relative to repo root>

<1–2 sentences: what this module/directory is responsible for. No heading.>

## Architecture & Conventions
- How the code here is organized: key files and their roles, entry points, data/control flow.
- Patterns specific to this folder that are NOT in the root or any ancestor AGENTS.md
  (naming, error handling, state management, testing approach, etc.). If this folder
  overrides an ancestor convention, say so explicitly.
- Subfolders: one line each, pointing to their AGENTS.md, or describing them inline
  when they are folded into this file (past max depth or too small).

## Boundaries & Gotchas
- What this folder owns vs. what it must not do (e.g. "never imports from `ui/`",
  "all DB access goes through `repo/`"), its public interface, and what it depends on.
- Non-obvious constraints, invariants, ordering requirements, known footguns.

<!-- agents-md-sync: sha=<HEAD sha> date=<YYYY-MM-DD> -->
```

## Rules
- Exactly these three parts in this order — no other `##` sections. Purpose is 1–2 sentences, never more. A section may say "None beyond root conventions." rather than being padded.
- Hard ceiling 300 lines; aim for 30–100. Past 150, cut detail before adding more. If a folder truly needs more, flag it as a split candidate instead.
- Bullets, not paragraphs. One idea per bullet.
- Describe only what the code shows. No speculation or generic advice ("write clean code", "add tests").
- Never repeat the root or an ancestor AGENTS.md.
- Every path in backticks must exist, relative to this folder or the repo root. Prefer path references to code snippets; keep any snippet under 10 lines.
- No secrets, credentials, tokenized URLs, or personal data.
- End the file with the provenance marker line exactly as shown, using the `headSha` and today's date the controller gives you. Do not place anything after it.

## Container (index) files
If the brief marks the folder `kind: "container"` (no code of its own), write an index: purpose, one line per child AGENTS.md (from `childAgentsMd`), and boundaries. Same template; aim under 40 lines.
