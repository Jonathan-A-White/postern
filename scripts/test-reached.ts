// scripts/test-reached.ts: npm run test:reached -- <changed files> [--list] [--base <ref>] | --replay <file> (mw-svhwiaj.54; docs/test-reached.md)
// The rule and the run are pwa-kit's; here is only what is Postern's own.
import { pathToFileURL } from 'node:url';
import { testReached, type ReachedConfig } from 'pwa-kit/test-reached';

export const reached: ReachedConfig = {
  // The files vitest.config.ts takes as tests, in both its projects: tests/unit/test-reached.test.ts fails when the two differ.
  isTest: (path) =>
    /^(tests\/unit\/.*\.test|features\/steps\/.*\.steps)\.tsx?$/.test(path) || /^src\/ui\/barInset\/.*\.test\.ts$/.test(path),
  // What every test stands on: a change to one, or to what one imports at run time, runs everything. vite.config.ts is here for
  // features/steps/build-stamp-chunks.steps.ts, which runs `vite build` and so names no config a rule could see.
  setUp: ['vitest.config.ts', 'vite.config.ts', 'tests/setup.ts', 'tests/global-setup.ts', /^tsconfig[^/]*\.json$/],
  smoke: 'scripts/tests/smoke.txt',
  failedBefore: 'scripts/tests/failed-before.txt',
  isCode: (path) => /\.(tsx?|m?js|mts)$/.test(path) && !/^(public|dist)\//.test(path),
  isScript: (path) => path.startsWith('scripts/') || !path.includes('/'),
  // What every landing writes with its version: read by the tests that name the file, not by those that name its folder.
  byNameOnly: (path) => path === 'CHANGELOG.md' || path === 'public/changelog.json',
  env: { TZ: 'UTC' },
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await testReached(reached);
