// @vitest-environment node
//
// mw-svhwiaj.48: `npm run gate:shots` builds and takes the pictures only when a file changed since the
// merge-base with origin/main can change one (scripts/gate-shots.mjs). git, the working tree and the
// commands are handed in; the last tests use a real repository in a temporary directory.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { onlyEntriesAdded, runGateShots } from '../../scripts/gate-shots.mjs';

const BASE = 'abc1234def5678';
const json = (doc: unknown) => `${JSON.stringify(doc, null, 2)}\n`;
const pkg = (version: string, extra: Record<string, unknown> = {}) => json({ name: 'postern', version, ...extra });
const lock = (version: string) => json({ name: 'postern', version, packages: { '': { name: 'postern', version } } });
const entry = (version: string, story: string, text = 'Something.') => ({ version, date: '2026-12-27', story, kind: 'fixed', text });
const OLD_LOG = json([entry('0.8.1', 'mw-a')]);
const LANDED_LOG = json([entry('0.8.2', 'mw-b'), entry('0.8.1', 'mw-a')]);

const BEFORE: Record<string, string> = {
  'package.json': pkg('0.8.1'),
  'package-lock.json': lock('0.8.1'),
  'public/changelog.json': OLD_LOG,
};
const LANDING = ['package.json', 'package-lock.json', 'public/changelog.json', 'CHANGELOG.md'];

type Change = { committed?: string[]; untracked?: string[]; after?: Record<string, string>; noOrigin?: boolean; unlisted?: boolean };

function harness({ committed = [], untracked = [], after = {}, noOrigin = false, unlisted = false }: Change, statuses: Record<string, number> = {}) {
  const calls: string[] = [];
  const envs: (Record<string, string> | undefined)[] = [];
  const lines: string[] = [];
  const now: Record<string, string> = { 'package.json': pkg('0.8.2'), 'package-lock.json': lock('0.8.2'), 'public/changelog.json': LANDED_LOG, ...after };
  const list = (files: string[]) => files.map((f) => `${f}\0`).join('');
  const code = runGateShots({
    git: (...args) => {
      const key = args.join(' ');
      if (key === 'merge-base HEAD origin/main') {
        if (noOrigin) throw new Error('fatal: Not a valid object name origin/main');
        return `${BASE}\n`;
      }
      if (key === `diff --no-renames --name-only -z ${BASE}`) {
        if (unlisted) throw new Error('git diff failed');
        return list(committed);
      }
      if (key === 'ls-files --others --exclude-standard -z') return list(untracked);
      const shown = args[0] === 'show' ? BEFORE[args[1].slice(BASE.length + 1)] : undefined;
      if (shown !== undefined) return shown;
      throw new Error(`unexpected git ${key}`);
    },
    read: (path) => now[path],
    run: (command, args, env) => {
      const call = [command, ...args].join(' ');
      calls.push(call);
      envs.push(env);
      return statuses[call] ?? 0;
    },
    log: (line) => lines.push(line),
  });
  return { code, calls, envs, lines };
}

const RUN_ALL = ['npm run build', 'npx playwright test --project=shots', 'node scripts/gate-shots-sizes.mjs'];

describe('gate:shots skips when nothing changed can change a picture', () => {
  const alone = [
    ['a server/ file', 'server/internal/api/register.go'],
    ['a docs/ file', 'docs/api.md'],
    ['a tests/unit/ file', 'tests/unit/a.test.ts'],
    ['a features/ file', 'features/push.feature'],
    ['a features/steps/ file', 'features/steps/push.steps.tsx'],
    ['a *.md file', 'CLAUDE.md'],
  ] as const;

  describe.each([
    ['alone', [] as string[]],
    ["with a landing's version files", LANDING],
  ])('%s', (_how, landing) => {
    it.each(alone)('%s', (_name, file) => {
      const { code, calls, lines } = harness({ committed: [file, ...landing] });
      expect(code).toBe(0);
      expect(calls).toEqual([]);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('skipped');
      expect(lines[0]).toContain(BASE.slice(0, 8));
    });
  });

  it("a landing's version files by themselves", () => {
    expect(harness({ committed: LANDING }).calls).toEqual([]);
  });

  it('a new, untracked docs file', () => {
    const { calls, lines } = harness({ untracked: ['docs/new.md'] });
    expect(calls).toEqual([]);
    expect(lines[0]).toContain('1 file ');
  });
});

describe('gate:shots runs what it ran before', () => {
  it.each([
    ['a src/ file', 'src/App.tsx'],
    ['a public/ file', 'public/icon.svg'],
    ['a tests/e2e/ file', 'tests/e2e/cockpit.spec.ts'],
    ['the playwright config', 'playwright.config.ts'],
    ['the vite config', 'vite.config.ts'],
    ['the gate script itself', 'scripts/gate-shots.mjs'],
  ])('%s', (_name, file) => {
    for (const change of [{ committed: [file] }, { committed: [file, ...LANDING] }, { committed: ['docs/a.md'], untracked: [file] }]) {
      const { code, calls, lines } = harness(change);
      expect(code).toBe(0);
      expect(calls).toEqual(RUN_ALL);
      expect(lines[0]).toContain(file);
    }
  });

  it('under TZ=UTC for the pictures, as the old script line did', () => {
    const { envs } = harness({ committed: ['src/App.tsx'] });
    expect(envs).toEqual([undefined, { TZ: 'UTC' }, { TZ: 'UTC' }]);
  });

  it.each([
    ['package.json with a dependency changed', { 'package.json': pkg('0.8.2', { dependencies: { react: '^19.1.0' } }) }, 'package.json'],
    ['an old changelog line reworded', { 'public/changelog.json': json([entry('0.8.1', 'mw-a', 'Reworded.')]) }, 'public/changelog.json'],
    ['a changelog line removed', { 'public/changelog.json': json([]) }, 'public/changelog.json'],
    ['a changelog that is not JSON', { 'public/changelog.json': '[' }, 'public/changelog.json'],
  ])('%s', (_name, after, file) => {
    expect(harness({ committed: [file], after }).calls).toEqual(RUN_ALL);
  });

  it('with no origin/main to compare with', () => {
    const { calls, lines } = harness({ noOrigin: true });
    expect(calls).toEqual(RUN_ALL);
    expect(lines[0]).toContain('origin/main');
  });

  it('when the changed files cannot be listed', () => {
    expect(harness({ unlisted: true }).calls).toEqual(RUN_ALL);
  });

  it('when no file changed at all, as on main itself', () => {
    expect(harness({}).calls).toEqual(RUN_ALL);
  });

  it.each(RUN_ALL)('a failed "%s" stops there with its status', (failing) => {
    const { code, calls } = harness({ committed: ['src/App.tsx'] }, { [failing]: 3 });
    expect(code).toBe(3);
    expect(calls).toEqual(RUN_ALL.slice(0, RUN_ALL.indexOf(failing) + 1));
  });
});

describe('onlyEntriesAdded', () => {
  it('is true for entries added at the top, and for no change', () => {
    expect(onlyEntriesAdded(OLD_LOG, LANDED_LOG)).toBe(true);
    expect(onlyEntriesAdded(OLD_LOG, OLD_LOG)).toBe(true);
  });
  it('is false for an entry added below, a missing side or something that is no entry', () => {
    expect(onlyEntriesAdded(OLD_LOG, json([entry('0.8.1', 'mw-a'), entry('0.8.0', 'mw-z')]))).toBe(false);
    expect(onlyEntriesAdded(null, LANDED_LOG)).toBe(false);
    expect(onlyEntriesAdded(OLD_LOG, json({}))).toBe(false);
    expect(onlyEntriesAdded(OLD_LOG, json(['text', entry('0.8.1', 'mw-a')]))).toBe(false);
  });
});

describe('gate:shots on a real repository', () => {
  let root = '';
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const commit = () => {
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '--no-verify', '-m', 't');
  };
  const gate = () => {
    const calls: string[] = [];
    runGateShots({
      git,
      read: (path) => readFileSync(join(root, path), 'utf-8'),
      run: (command, args) => (calls.push([command, ...args].join(' ')), 0),
      log: () => {},
    });
    return calls;
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'gate-shots-'));
    git('init', '--quiet');
    write('src/a.ts', 'export const a = 1;\n');
    write('package.json', pkg('0.8.1'));
    write('public/changelog.json', OLD_LOG);
    commit();
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('skips a committed docs change with a landing, plus an uncommitted and a new one', () => {
    write('docs/a.md', 'a\n');
    write('package.json', pkg('0.8.2'));
    write('public/changelog.json', LANDED_LOG);
    commit();
    write('docs/a.md', 'b\n');
    write('server/new.go', 'package main\n');
    expect(gate()).toEqual([]);
  });

  it('runs for an uncommitted src/ change', () => {
    write('src/a.ts', 'export const a = 2;\n');
    expect(gate()).toEqual(RUN_ALL);
  });

  it('runs for a src/ file moved into docs/', () => {
    mkdirSync(join(root, 'docs'));
    git('mv', 'src/a.ts', 'docs/a.ts');
    commit();
    expect(gate()).toEqual(RUN_ALL);
  });
});
