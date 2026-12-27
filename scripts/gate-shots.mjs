#!/usr/bin/env node
// scripts/gate-shots.mjs — mw-svhwiaj.48: `npm run gate:shots`. Builds the app and takes the pictures
// (the shots project, then scripts/gate-shots-sizes.mjs) only when a file changed since the merge-base
// with origin/main (committed, uncommitted or new) can change one, by the rule `npm run shots:latest`
// lives by (scripts/shots-needed.mjs). It never skips on a doubt: no origin/main, a list that cannot be
// read or no changed file at all (main itself) runs everything. git, the working tree and the commands
// are handed in, so a test stubs them.
import { spawnSync, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { decideShots } from './shots-needed.mjs';

const VERSION_FILES = ['package.json', 'package-lock.json'];
// Here only, not in the shared rule: shots:latest goes on counting it.
const CHANGELOG = 'public/changelog.json';

const nulList = (text) => text.split('\0').filter(Boolean);

// The merge-base with origin/main and the files changed since it, or null when either cannot be told.
function changedSinceMain(git) {
  try {
    const base = git('merge-base', 'HEAD', 'origin/main').trim();
    if (!base) return null;
    // --no-renames: a file moved out of src/ into docs/ is still a change under src/.
    const tracked = nulList(git('diff', '--no-renames', '--name-only', '-z', base));
    const untracked = nulList(git('ls-files', '--others', '--exclude-standard', '-z'));
    return { base, files: [...new Set([...tracked, ...untracked])] };
  } catch {
    return null;
  }
}

function texts(git, read, base, file) {
  try {
    return { before: git('show', `${base}:${file}`), after: read(file) };
  } catch {
    return { before: null, after: null }; // no text: the pictures are taken
  }
}

// Whether a changelog differs only by entries added at its top: what a landing writes with its version.
export function onlyEntriesAdded(before, after) {
  if (typeof before !== 'string' || typeof after !== 'string') return false;
  try {
    const old = JSON.parse(before);
    const now = JSON.parse(after);
    if (!Array.isArray(old) || !Array.isArray(now) || now.length < old.length) return false;
    const added = now.length - old.length;
    const isEntry = (e) => typeof e?.version === 'string' && typeof e?.story === 'string';
    return now.slice(0, added).every(isEntry) && JSON.stringify(now.slice(added)) === JSON.stringify(old);
  } catch {
    return false;
  }
}

function decide(git, read) {
  const changed = changedSinceMain(git);
  if (!changed) return { action: 'run', reason: 'the files changed since origin/main could not be listed' };
  const { base, files } = changed;
  if (files.length === 0) return { action: 'run', reason: 'no file changed since origin/main' };
  let asked = files;
  if (files.includes(CHANGELOG)) {
    const { before, after } = texts(git, read, base, CHANGELOG);
    if (onlyEntriesAdded(before, after)) asked = files.filter((f) => f !== CHANGELOG);
  }
  const versions = Object.fromEntries(asked.filter((f) => VERSION_FILES.includes(f)).map((f) => [f, texts(git, read, base, f)]));
  return { ...decideShots({ baseline: base, files: asked, texts: versions }), base, count: files.length };
}

export function runGateShots({ git, read, run, log }) {
  const decision = decide(git, read);
  if (decision.action === 'skip') {
    const noun = decision.count === 1 ? 'file' : 'files';
    log(`gate:shots: skipped; ${decision.count} ${noun} changed since origin/main (${decision.base.slice(0, 8)}), none that can change a picture`);
    return 0;
  }
  log(`gate:shots: taking the pictures (${decision.reason})`);
  const steps = [
    ['npm', ['run', 'build']],
    ['npx', ['playwright', 'test', '--project=shots'], { TZ: 'UTC' }],
    ['node', ['scripts/gate-shots-sizes.mjs'], { TZ: 'UTC' }],
  ];
  for (const [command, args, env] of steps) {
    const status = run(command, args, env);
    if (status !== 0) return status;
  }
  return 0;
}

function main() {
  return runGateShots({
    // 64 MB: package-lock.json is near the default 1 MB, past which git's answer is lost.
    git: (...args) => execFileSync('git', args, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }),
    read: (path) => readFileSync(path, 'utf-8'),
    run: (command, args, env) => spawnSync(command, args, { stdio: 'inherit', env: { ...process.env, ...env } }).status ?? 1,
    log: (line) => console.log(line),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
