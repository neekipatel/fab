// QA-002: Install with npx skills for each of the four agents (PLAN-20261224-001).
// Runs the real installer against this checkout, so the first run needs network access for npx.
// Run with: node --test tests/install.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const EXPECTED_SKILLS = [
  'agents-md-sync',
  'create-dev-agent',
  'create-evidence-plan',
  'create-feature',
  'create-github-pr',
  'create-tech-plan',
  'exec-agents-md',
  'exec-evidence',
  'exec-implement',
  'exec-review',
  'fab',
  'fab-onboard',
  'github-issue-artifacts',
  'retro',
];

// Project skills folder per agent, as the installer writes it.
const AGENTS = {
  'claude-code': '.claude/skills',
  codex: '.agents/skills',
  opencode: '.agents/skills',
  pi: '.agents/skills',
};

const tempDirs = [];
const mkTemp = (prefix) => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
};

// A fresh HOME keeps the real ~/.claude, ~/.agents and friends untouched; the real npm cache avoids re-downloads.
const realCache = process.env.npm_config_cache || path.join(os.homedir(), '.npm');

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

for (const [agent, skillsFolder] of Object.entries(AGENTS)) {
  describe(`QA-002 [${agent}]`, () => {
    let project;
    let skillsDir;
    let install;

    before(() => {
      project = mkTemp(`fab-install-${agent}-`);
      const home = mkTemp(`fab-home-${agent}-`);
      spawnSync('git', ['init', '-q'], { cwd: project });
      install = spawnSync(
        'npx',
        ['-y', 'skills', 'add', ROOT, '-a', agent, '-y', '--no-telemetry'],
        {
          cwd: project,
          encoding: 'utf8',
          timeout: 300_000,
          env: { ...process.env, HOME: home, npm_config_cache: realCache },
        },
      );
      skillsDir = path.join(project, skillsFolder);
    });

    test(`QA-002-S01 [${agent}]: project install places all 14 skills in ${skillsFolder}`, () => {
      const output = `${install.stdout}\n${install.stderr}`;
      assert.equal(install.status, 0, `npx skills add exited ${install.status}:\n${output}`);
      assert.ok(existsSync(skillsDir), `${skillsFolder} missing after install:\n${output}`);
      const installed = readdirSync(skillsDir).filter((name) => existsSync(path.join(skillsDir, name, 'SKILL.md')));
      const skipped = output.split('\n').filter((line) => /SKIPPED|Skipped/.test(line)).join('\n');
      assert.deepEqual(
        [...installed].sort(),
        [...EXPECTED_SKILLS].sort(),
        `installed ${installed.length} of 14 skills in ${skillsFolder}${skipped ? `; installer said:\n${skipped}` : ''}`,
      );
    });

    test(`QA-002-S02 [${agent}]: installed skills find their helpers and the factory validates`, () => {
      const fab = path.join(skillsDir, 'fab', 'assets', 'fab.mjs');
      assert.ok(existsSync(fab), `${fab} missing`);
      const run = spawnSync(process.execPath, [fab, 'validate', '--json'], { cwd: project, encoding: 'utf8' });
      const result = JSON.parse(run.stdout);
      // Installs may be copies or symlinks into a canonical folder; either way they must resolve inside the project.
      const projectRoot = realpathSync(project);
      const missing = result.stages.filter((stage) => stage.skill_path === null).map((stage) => stage.skill);
      assert.deepEqual(missing, [], `stages with a null skill_path: ${missing.join(', ')}`);
      for (const stage of result.stages) {
        assert.ok(
          realpathSync(path.resolve(project, stage.skill_path)).startsWith(projectRoot + path.sep),
          `${stage.skill} resolved outside the temp project: ${stage.skill_path}`,
        );
      }
      assert.equal(result.valid, true, `fab validate errors: ${JSON.stringify(result.errors)}`);
      for (const helper of ['github-issue-artifacts/assets/issue_artifacts.mjs', 'agents-md-sync/scripts/plan.mjs']) {
        assert.ok(existsSync(path.join(skillsDir, helper)), `${helper} missing beside the installed skills`);
      }
    });
  });
}
