// features/steps/gate-shots.steps.ts — runs features/gate-shots.feature: what `npm run gate:shots`
// does (scripts/gate-shots.mjs), with git, the working tree and the commands stubbed.
import { expect } from 'vitest';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import { runGateShots } from '../../scripts/gate-shots.mjs';

const feature = await loadFeature('features/gate-shots.feature');

const pkg = (version: string) => JSON.stringify({ name: 'postern', version });

function gate(file: string) {
  const calls: string[] = [];
  const lines: string[] = [];
  const code = runGateShots({
    git: (...args) => {
      if (args[0] === 'merge-base') return 'abc1234\n';
      if (args[0] === 'diff') return `${file}\0package.json\0`;
      if (args[0] === 'ls-files') return '';
      return pkg('0.8.1');
    },
    read: () => pkg('0.8.2'),
    run: (command, args) => (calls.push([command, ...args].join(' ')), 0),
    log: (line) => lines.push(line),
  });
  return { code, calls, lines };
}

describeFeature(feature, ({ Scenario }) => {
  Scenario('AC-1: a landing of server work takes no pictures', ({ Given, When, Then }) => {
    let file = '';
    let result: ReturnType<typeof gate>;
    Given('a branch that changed "server/internal/api/register.go" and raised the version', () => {
      file = 'server/internal/api/register.go';
    });
    When('the gate asks for its shots', () => {
      result = gate(file);
    });
    Then('nothing is built and one line says the shots were skipped', () => {
      expect(result.code).toBe(0);
      expect(result.calls).toEqual([]);
      expect(result.lines).toHaveLength(1);
      expect(result.lines[0]).toContain('gate:shots: skipped');
    });
  });

  Scenario('AC-1: a change under src/ takes them as before', ({ Given, When, Then }) => {
    let file = '';
    let result: ReturnType<typeof gate>;
    Given('a branch that changed "src/App.tsx" and raised the version', () => {
      file = 'src/App.tsx';
    });
    When('the gate asks for its shots', () => {
      result = gate(file);
    });
    Then('it builds, runs the shots project and then the changed specs at the other sizes', () => {
      expect(result.code).toBe(0);
      expect(result.calls).toEqual(['npm run build', 'npx playwright test --project=shots', 'node scripts/gate-shots-sizes.mjs']);
    });
  });
});
