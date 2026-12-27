// @vitest-environment node
//
// mw-qtu3zvz.325: `npm run shots:latest` takes and publishes the 'latest' set only when something
// that can change a picture changed since the set last published. The decision is pure.
import { describe, it, expect } from 'vitest';
import { decideShots, onlyVersionChanged, skipLine } from '../../scripts/shots-needed.mjs';

const pkg = (version: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ name: 'postern', version, dependencies: { react: '^19.0.0' }, ...extra }, null, 2);
const lock = (version: string, dep = '19.0.0') =>
  JSON.stringify({ name: 'postern', version, packages: { '': { name: 'postern', version }, 'node_modules/react': { version: dep } } }, null, 2);

const versionOnly = {
  'package.json': { before: pkg('0.8.153'), after: pkg('0.8.154') },
  'package-lock.json': { before: lock('0.8.153'), after: lock('0.8.154') },
};

describe('decideShots: SKIP', () => {
  it.each([
    ['one server test file', ['server/internal/api/register_billing_test.go']],
    ['a docs file', ['docs/api.md']],
    ['a tests/unit file', ['tests/unit/shots-needed.test.ts']],
    ['a features/ file', ['features/push.feature', 'features/steps/push.steps.tsx']],
    ['a *.md file', ['README.md']],
    ['a nested *.md file', ['src/notes/NOTES.md']],
    ['package.json with only the version changed', ['package.json']],
    ['package-lock.json with only the version changed', ['package-lock.json']],
    ['a landing: version bump in both and a server test', ['package.json', 'package-lock.json', 'server/x_test.go']],
    ['a mix of all of these', ['server/a.go', 'docs/a.md', 'tests/unit/a.test.ts', 'CLAUDE.md', 'package.json', 'package-lock.json']],
    ['no file at all (baseline is HEAD)', []],
  ])('%s', (_name, files) => {
    expect(decideShots({ baseline: 'abc1234', files, texts: versionOnly }).action).toBe('skip');
  });
});

describe('decideShots: RUN', () => {
  it.each([
    ['a file under src/', ['src/App.tsx']],
    ['a file under public/', ['public/icon.svg']],
    ['a tests/e2e file', ['tests/e2e/cockpit.spec.ts']],
    ['index.html', ['index.html']],
    ['the playwright config', ['playwright.config.ts']],
    ['the vite config', ['vite.config.ts']],
    ['scripts/run-shots.mjs', ['scripts/run-shots.mjs']],
    ['a mix of one server file and one src file', ['server/a.go', 'src/a.tsx']],
    ['a path not on the list', ['something/else.txt']],
    ['a tests/support file', ['tests/support/chain.ts']],
    ['a tests/unit-like path outside tests/unit/', ['tests/unitary/a.ts']],
  ])('%s', (_name, files) => {
    expect(decideShots({ baseline: 'abc1234', files, texts: versionOnly }).action).toBe('run');
  });

  it('package.json with a dependency changed', () => {
    const texts = { 'package.json': { before: pkg('0.8.153'), after: pkg('0.8.154', { dependencies: { react: '^19.1.0' } }) } };
    expect(decideShots({ baseline: 'abc1234', files: ['package.json'], texts }).action).toBe('run');
  });

  it('package-lock.json with a dependency changed', () => {
    const texts = { 'package-lock.json': { before: lock('0.8.153'), after: lock('0.8.154', '19.1.0') } };
    expect(decideShots({ baseline: 'abc1234', files: ['package-lock.json'], texts }).action).toBe('run');
  });

  it('package.json whose texts are missing', () => {
    expect(decideShots({ baseline: 'abc1234', files: ['package.json'] }).action).toBe('run');
  });

  it('a missing baseline commit', () => {
    expect(decideShots({ baseline: null, files: ['docs/a.md'] }).action).toBe('run');
  });

  it('an unknown baseline commit (files could not be listed)', () => {
    expect(decideShots({ baseline: 'abc1234', files: null }).action).toBe('run');
  });

  it('says why', () => {
    expect(decideShots({ baseline: 'abc1234', files: ['src/App.tsx'] }).reason).toContain('src/App.tsx');
  });
});

describe('onlyVersionChanged', () => {
  it('is true for a version bump alone', () => {
    expect(onlyVersionChanged(pkg('1.0.0'), pkg('1.0.1'))).toBe(true);
  });
  it('is true for the lock file\'s two version fields', () => {
    expect(onlyVersionChanged(lock('1.0.0'), lock('1.0.1'))).toBe(true);
  });
  it('is false for anything else, unreadable text or a missing side', () => {
    expect(onlyVersionChanged(pkg('1.0.0'), pkg('1.0.1', { scripts: {} }))).toBe(false);
    expect(onlyVersionChanged('not json', pkg('1.0.1'))).toBe(false);
    expect(onlyVersionChanged(null, pkg('1.0.1'))).toBe(false);
  });
});

describe('skipLine', () => {
  it('names the baseline commit and the number of files changed, on one line', () => {
    const line = skipLine('abc1234', 3);
    expect(line).toContain('abc1234');
    expect(line).toContain('3 files');
    expect(line).not.toContain('\n');
  });
  it('says 1 file for one', () => {
    expect(skipLine('abc1234', 1)).toContain('1 file ');
  });
});
