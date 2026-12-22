// @vitest-environment node
//
// mw-qtu3zvz.325: scripts/shots-latest.mjs with its git and command calls stubbed: on SKIP neither
// `npm run shots` nor the publish runs, one line is printed and it exits 0; on RUN it takes the shots
// and then publishes; a failed shots run exits non-zero and does not publish.
import { describe, it, expect } from 'vitest';
import { runShotsLatest } from '../../scripts/shots-latest.mjs';

const BASE = 'abc1234';
const pkg = (version: string) => JSON.stringify({ name: 'postern', version });

// A git whose answers are given by a table keyed on the joined arguments; anything else throws.
function fakeGit(changed: string[], opts: { tip?: boolean; manifest?: string | null; known?: boolean } = {}) {
  const { tip = true, manifest = JSON.stringify({ commit: BASE }), known = true } = opts;
  return (...args: string[]): string => {
    const key = args.join(' ');
    if (key === 'ls-remote --heads origin shots') return tip ? 'deadbeef\trefs/heads/shots\n' : '';
    if (key === 'fetch --quiet origin refs/heads/shots') return '';
    if (key === 'rev-parse FETCH_HEAD') return 'deadbeef\n';
    if (key === 'show deadbeef:latest/manifest.json') {
      if (manifest === null) throw new Error('no manifest');
      return manifest;
    }
    if (key === `cat-file -e ${BASE}^{commit}`) {
      if (!known) throw new Error('unknown commit');
      return '';
    }
    if (key === `diff --name-only ${BASE} HEAD`) return changed.join('\n') + (changed.length ? '\n' : '');
    if (key === `show ${BASE}:package.json`) return pkg('0.8.153');
    if (key === 'show HEAD:package.json') return pkg('0.8.154');
    throw new Error(`unexpected git ${key}`);
  };
}

function harness(git: (...a: string[]) => string, statuses: Record<string, number> = {}) {
  const calls: string[] = [];
  const lines: string[] = [];
  const code = runShotsLatest({
    git,
    run: (command, args) => {
      const call = [command, ...args].join(' ');
      calls.push(call);
      return statuses[call] ?? 0;
    },
    log: (line) => lines.push(line),
  });
  return { code, calls, lines };
}

describe('runShotsLatest on SKIP', () => {
  it('runs neither the shots nor the publish, prints one line with the commit and file count, exits 0', () => {
    const { code, calls, lines } = harness(fakeGit(['server/internal/api/register_billing_test.go', 'package.json']));
    expect(code).toBe(0);
    expect(calls).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(BASE);
    expect(lines[0]).toContain('2 files');
  });
});

describe('runShotsLatest on RUN', () => {
  it('takes the shots and then publishes latest', () => {
    const { code, calls } = harness(fakeGit(['src/App.tsx']));
    expect(code).toBe(0);
    expect(calls).toEqual(['npm run shots', 'npm run shots:publish -- latest']);
  });

  it('a failed shots run exits non-zero and does not publish', () => {
    const { code, calls } = harness(fakeGit(['src/App.tsx']), { 'npm run shots': 1 });
    expect(code).not.toBe(0);
    expect(calls).toEqual(['npm run shots']);
  });

  it('a failed publish exits non-zero', () => {
    const { code } = harness(fakeGit(['src/App.tsx']), { 'npm run shots:publish -- latest': 2 });
    expect(code).not.toBe(0);
  });

  it.each([
    ['no shots branch', { tip: false }],
    ['no manifest on the branch', { manifest: null }],
    ['a manifest with no commit', { manifest: '{}' }],
    ['a manifest that is not JSON', { manifest: 'nope' }],
    ['a commit git does not know', { known: false }],
  ])('%s: takes the pictures even for a server-only change', (_name, opts) => {
    const { code, calls } = harness(fakeGit(['server/a.go'], opts));
    expect(code).toBe(0);
    expect(calls).toEqual(['npm run shots', 'npm run shots:publish -- latest']);
  });

  it('GitHub not reachable: takes the pictures', () => {
    const git = (...args: string[]): string => {
      if (args[0] === 'ls-remote') throw new Error('could not resolve host');
      return fakeGit(['server/a.go'])(...args);
    };
    const { calls } = harness(git);
    expect(calls).toEqual(['npm run shots', 'npm run shots:publish -- latest']);
  });
});
