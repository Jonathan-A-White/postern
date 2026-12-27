// @vitest-environment node
// npm run test:reached (scripts/test-reached.ts, docs/test-reached.md; mw-svhwiaj.54): what is Postern's own of it, asked of this checkout.
// The rule itself is pwa-kit's and is tested there.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { disagreements, folderTree, pick, readList, testReached, type Ask, type Picked, type Texts } from 'pwa-kit/test-reached';
import { reached } from '../../scripts/test-reached';
import config from '../../vitest.config';

const tree = folderTree('.');
const parsed: NonNullable<Ask['parsed']> = new Map();
const readOnce = { ...tree, key: (path: string) => path };
const unchanged: Texts = { before: () => null, after: () => null };

/** What the short run picks for these changed files, without the smoke list, which runs whatever changed. */
const picked = (changed: string[], texts = unchanged): Picked =>
  pick(reached, { tree: readOnce, changed, named: [], smoke: [], failedBefore: [], texts, parsed });
const files = (p: Picked): string[] => p.stages.flatMap((stage) => stage.files.map((f) => f.file));

type Package = { version: string; dependencies: Record<string, string> };
const packageNow = readFileSync('package.json', 'utf8');
/** package.json as it is now, and as it was before `change`. */
const packageBefore = (change: (was: Package) => void): Texts => {
  const was = JSON.parse(packageNow) as Package;
  change(was);
  return { before: () => JSON.stringify(was), after: () => packageNow };
};

describe('what a change picks', () => {
  it('a component picks its own tests, and not the whole suite', () => {
    const p = picked(['src/cockpit/NeedsScreen.tsx']);
    expect(p.whole).toEqual([]);
    expect(files(p)).toEqual(expect.arrayContaining(['features/steps/needs-at-size.steps.tsx', 'features/steps/cockpit.steps.tsx']));
    expect(files(p)).not.toContain('tests/unit/todo-calendar.test.ts');
    expect(files(p).length).toBeLessThan(p.of / 4);
  });

  it('a feature picks its steps, and a changed test itself', () => {
    expect(files(picked(['features/cockpit.feature']))).toContain('features/steps/cockpit.steps.tsx');
    expect(files(picked(['tests/unit/todo-calendar.test.ts']))).toContain('tests/unit/todo-calendar.test.ts');
  });

  it.each([
    'vitest.config.ts',
    'vite.config.ts',
    'build-version.ts',
    'tests/setup.ts',
    'tests/global-setup.ts',
    'tests/support/shift-clock.ts',
    'src/cockpit/lastKnown.ts',
    'tsconfig.app.json',
  ])('%s picks everything, and is the reason', (file) => {
    const p = picked([file]);
    expect(p.whole).toEqual([`${file}: every test stands on it`]);
    expect(files(p)).toHaveLength(p.of);
  });

  it('a dependency picks everything', () => {
    const p = picked(['package.json'], packageBefore((was) => (was.dependencies.dexie = '^4.0.0')));
    expect(p.whole).toEqual(['package.json: dependencies changed']);
    expect(files(p)).toHaveLength(p.of);
  });

  it('a new version number in package.json picks nothing', () => {
    const p = picked(['package.json'], packageBefore((was) => (was.version = '0.0.1')));
    expect(p.whole).toEqual([]);
    expect(files(p)).toEqual([]);
  });

  it("the changelog a landing writes picks the tests that name it, not those that name public/", () => {
    const p = picked(['public/changelog.json']);
    expect(files(p)).toContain('tests/unit/whats-new.test.tsx');
    expect(p.stages.flatMap((s) => s.files).filter((f) => !/reads public\/changelog\.json|imports public\/changelog\.json/.test(f.reason))).toEqual([]);
  });
});

describe('the settings are true', () => {
  it('isTest and setUp say what vitest.config.ts says, for both its projects', () => {
    expect(config.test?.projects).toHaveLength(2);
    expect(disagreements(reached, config as Parameters<typeof disagreements>[1])).toEqual([]);
  });

  it('vitest.config.ts has no alias, which the short run would have to know', () => {
    expect(config.resolve?.alias).toBeUndefined();
  });

  it.each([reached.smoke, reached.failedBefore])('every line of %s is a test file that is there', (list) => {
    const lines = readList(readFileSync(list, 'utf8'));
    expect(lines.length).toBeGreaterThan(0);
    expect(new Set(lines).size).toBe(lines.length);
    expect(lines.filter((file) => !existsSync(file) || !reached.isTest(file))).toEqual([]);
  });
});

describe('the stages', () => {
  const stages = async (red: number): Promise<{ code: number; ran: string[][]; said: string[] }> => {
    const ran: string[][] = [];
    const said: string[] = [];
    const code = await testReached(reached, ['src/cockpit/NeedsScreen.tsx', 'tests/unit/todo-calendar.test.ts'], {
      say: (line) => said.push(line),
      run: (some) => (ran.push(some), ran.length === red ? 1 : 0),
    });
    return { code, ran, said };
  };

  it('are the smoke list, then the changed tests and the reached ones that failed before, then the rest', async () => {
    const { code, ran } = await stages(0);
    expect(code).toBe(0);
    expect(ran).toHaveLength(3);
    expect(ran[0]).toEqual(readList(readFileSync(reached.smoke, 'utf8')));
    expect(ran[1][0]).toBe('tests/unit/todo-calendar.test.ts');
    expect(ran[1]).toContain('features/steps/cockpit.steps.tsx');
    expect(ran[2]).toContain('features/steps/card-archive.steps.tsx');
  });

  it.each([1, 2])('a red test in stage %i stops the later ones, and the command fails', async (stage) => {
    const { code, ran, said } = await stages(stage);
    expect(code).toBe(1);
    expect(ran).toHaveLength(stage);
    expect(said.join('\n')).toMatch(/\d+ test files of the later stages were not run/);
  });
});

// Every red check or landing of Postern that named a test file (tests/fixtures/reached/landings.json; docs/test-reached.md says how it was made).
describe('the red checks and landings of the past', () => {
  const REPLAY = 'tests/fixtures/reached/landings.json';
  const landings = JSON.parse(readFileSync(REPLAY, 'utf8')) as { batch: string; base: string; tip: string; failed: string[]; out_of_reach: string[]; why?: string }[];

  it('each failing test the rule may miss is named with why', () => {
    expect(landings.length).toBeGreaterThan(30);
    expect(landings.filter((l) => l.out_of_reach.length > 0 && !l.why).map((l) => l.batch)).toEqual([]);
    expect(landings.filter((l) => l.failed.length === 0 || l.out_of_reach.some((file) => !l.failed.includes(file))).map((l) => l.batch)).toEqual([]);
  });

  const there = (commit: string): boolean => {
    try {
      execFileSync('git', ['cat-file', '-e', `${commit}^{commit}`], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };

  // A shallow clone has no old commits to ask about.
  it.skipIf(!landings.every((l) => there(l.base) && there(l.tip)))('the rule picks every other one', async () => {
    const said: string[] = [];
    const code = await testReached(reached, ['--replay', REPLAY], { say: (line) => said.push(line) });
    expect(said.join('\n').split('\n').filter((line) => /MISSED {2}|commits gone|selected now/.test(line))).toEqual([]);
    expect(code).toBe(0);
  }, 120_000);
});
