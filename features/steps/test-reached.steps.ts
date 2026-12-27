// @vitest-environment node
// features/steps/test-reached.steps.ts: runs features/test-reached.feature, `npm run test:reached` (scripts/test-reached.ts)
// on this checkout with vitest stubbed.
import { readFileSync } from 'node:fs';
import { expect } from 'vitest';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import { readList, testReached } from 'pwa-kit/test-reached';
import { reached } from '../../scripts/test-reached';

const feature = await loadFeature('features/test-reached.feature');
const SCREEN = 'src/cockpit/JobsScreen.tsx';
const smoke = readList(readFileSync(reached.smoke, 'utf8'));

async function shortRun(options: string[] = [], red = false) {
  const ran: string[][] = [];
  const said: string[] = [];
  const code = await testReached(reached, [SCREEN, ...options], {
    say: (line) => said.push(...line.split('\n')),
    run: (files) => (ran.push(files), red ? 1 : 0),
  });
  return { code, ran, said };
}

describeFeature(feature, ({ Scenario }) => {
  Scenario('AC-1: a changed screen runs the smoke list and its own tests, not the whole suite', ({ Given, When, Then, And }) => {
    let result: Awaited<ReturnType<typeof shortRun>>;
    Given('a branch that changed "src/cockpit/JobsScreen.tsx"', () => undefined);
    When('the short run is asked for', async () => {
      result = await shortRun();
    });
    Then('the smoke list runs first', () => {
      expect(result.code).toBe(0);
      expect(result.ran[0]).toEqual(smoke);
    });
    And('the steps of "features/jobs.feature" run after it', () => {
      expect(result.ran.slice(1).flat()).toContain('features/steps/jobs.steps.tsx');
    });
    And('most test files are not run', () => {
      const [, some, all] = /: (\d+) of (\d+) test files/.exec(result.said[0]) ?? [];
      expect(Number(some)).toBe(result.ran.flat().length);
      expect(Number(some)).toBeLessThan(Number(all) / 2);
    });
  });

  Scenario('AC-4: a red smoke run stops the rest', ({ Given, And, When, Then }) => {
    let red = false;
    let result: Awaited<ReturnType<typeof shortRun>>;
    Given('a branch that changed "src/cockpit/JobsScreen.tsx"', () => undefined);
    And('a smoke test that fails', () => {
      red = true;
    });
    When('the short run is asked for', async () => {
      result = await shortRun([], red);
    });
    Then('nothing runs after the smoke list and the command fails', () => {
      expect(result.ran).toEqual([smoke]);
      expect(result.code).toBe(1);
    });
  });

  Scenario('--list says why each file is picked and runs nothing', ({ Given, When, Then, And }) => {
    let result: Awaited<ReturnType<typeof shortRun>>;
    Given('a branch that changed "src/cockpit/JobsScreen.tsx"', () => undefined);
    When('the short run is asked for its list', async () => {
      result = await shortRun(['--list']);
    });
    Then('"features/steps/jobs.steps.tsx" is listed with "imports src/cockpit/JobsScreen.tsx"', () => {
      expect(result.said).toContain('   features/steps/jobs.steps.tsx  imports src/cockpit/JobsScreen.tsx');
    });
    And('no test is run', () => {
      expect(result.ran).toEqual([]);
      expect(result.code).toBe(0);
    });
  });
});
