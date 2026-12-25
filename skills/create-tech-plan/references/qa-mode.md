# QA Task Mode

Read this file during Phase 1 context gathering, before detecting test automation support. QA tasks are written in one of two modes, decided **once per plan** by what the test-automation check finds in the codebase, and in either mode they stay in proportion to the risk of the change (see **QA proportionality**).

## Detecting test automation support

Determine whether the repository supports automated testing, and of which kinds. Look for concrete evidence — never assume:

- **Test runner and framework configs** — e.g. `jest.config.*`, `vitest.config.*`, `playwright.config.*`, `cypress.config.*`, `pytest.ini` or a `[tool.pytest.ini_options]` table, `phpunit.xml`, `*_test.go` files alongside `go.mod`, JUnit/Gradle/Maven test setups
- **Test scripts and commands** — `test`, `test:unit`, `test:e2e` entries in `package.json`, Makefile targets, `tox.ini`, CI workflow steps that run tests
- **Existing test files and directories** — `__tests__/`, `tests/`, `spec/`, `e2e/`, `*.test.*`, `*.spec.*`
- **Installed testing libraries** — dev dependencies such as Jest, Vitest, Mocha, Playwright, Cypress, Testing Library, pytest, RSpec

Classify the result as **unit/TDD**, **e2e**, **both**, or **none**, and note the frameworks, runner commands, test directories and naming patterns you found — the QA tasks must reuse them. Every runner command a QA task names must be runnable on the declared toolchain (see **Runnable** under Acceptance Criteria Quality in `references/architecture-principles.md`); when no runner exists yet, confirm the new command's form before naming it.

## Test implementation mode (automation supported)

When the codebase supports any kind of test automation, every QA task is a **test implementation task**, not just a specification:

- The task's scope and scenarios direct the QA agent to **implement the test cases**: every `##### QA-XXX-SXX` scenario becomes an automated test written with the detected framework(s) and runnable with the detected commands
- Match the detected conventions — test directories, filename patterns, assertion style, existing fixtures and mocks
- Choose each QA task's **Type** to match the supported automation kinds: do not emit `e2e` QA tasks when only unit tooling exists, and put e2e coverage where an e2e framework is configured
- **Declare every test file the task touches in the QA task's Files table** — new test files as `create`, edited suites, fixtures and helpers as `modify`, retired tests as `delete` — exactly like dev tasks (see **File Change Lists** in `references/template.md`)
- Keep the Files table consistent with Test Location: every listed path sits inside one of the declared **Directories** and follows the **Filename Pattern**

## Specification mode (no automation support)

When no test automation support is found, keep QA tasks as scenario specifications:

- Test Scenarios still capture given/when/then coverage for manual or future verification
- The QA task's Files section is `_None_` — never invent test files the repository cannot run
- Do not add test-infrastructure setup tasks unless the user explicitly asks for them

## QA proportionality

In either mode, the amount of QA scales with the risk of the change, not with the number of test kinds the repository supports:

- **Start in-process.** Test pure functions directly and exercise handlers or middleware through the framework's in-process request helper (for example `app.request()` in Hono, `supertest` against an Express app, `TestClient` in FastAPI). These cover most low-complexity changes.
- **Add heavier harnesses only for a named requirement.** Do not add a harness that spawns a server or other process, a container setup, or an end-to-end suite for a `low` complexity change unless a specific requirement cannot be verified in-process — for example, behavior that only appears at process startup or across a real network hop. When you add one, name that requirement (its FR ID or acceptance criterion) in the QA task's Scope **Description**.
- **Prefer one QA task per concern.** A small change usually needs one QA task with a few scenarios (happy path, each failure path, one boundary), not a suite per layer.
- **Reuse what exists.** Put tests beside the existing tests of the same kind and reuse their fixtures and helpers; do not plan new test infrastructure that the change does not require.
