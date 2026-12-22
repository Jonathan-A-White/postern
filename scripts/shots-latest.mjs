#!/usr/bin/env node
// scripts/shots-latest.mjs — mw-qtu3zvz.325: `npm run shots:latest`. Does what the after-landing
// pair `npm run shots && npm run shots:publish -- latest` does, but only when something that can
// change a picture changed since the 'latest' set last published (scripts/shots-needed.mjs decides);
// otherwise it says so in one line and exits 0. When in doubt (no shots branch, no manifest, a commit
// git does not know, GitHub not reachable) it takes the pictures. `npm run shots` and
// `npm run shots:publish` are untouched. git and the commands are handed in, so a test stubs both.
import { spawnSync, execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { decideShots, skipLine } from './shots-needed.mjs';

const SHOTS_BRANCH = 'shots';
const VERSION_FILES = ['package.json', 'package-lock.json'];

// The commit the 'latest' set on the shots branch was published at, or null when it cannot be told.
export function readBaseline(git) {
  try {
    if (!git('ls-remote', '--heads', 'origin', SHOTS_BRANCH).trim()) return null;
    git('fetch', '--quiet', 'origin', `refs/heads/${SHOTS_BRANCH}`);
    const tip = git('rev-parse', 'FETCH_HEAD').trim();
    const commit = JSON.parse(git('show', `${tip}:latest/manifest.json`)).commit;
    return typeof commit === 'string' && /^[0-9a-f]{4,40}$/.test(commit) ? commit : null;
  } catch {
    return null;
  }
}

function changedSince(git, baseline) {
  try {
    git('cat-file', '-e', `${baseline}^{commit}`);
    return git('diff', '--name-only', baseline, 'HEAD').split('\n').filter(Boolean);
  } catch {
    return null;
  }
}

function packageTexts(git, baseline, files) {
  const texts = {};
  for (const file of files.filter((f) => VERSION_FILES.includes(f))) {
    try {
      texts[file] = { before: git('show', `${baseline}:${file}`), after: git('show', `HEAD:${file}`) };
    } catch {
      // no text: the decision takes the pictures
    }
  }
  return texts;
}

export function runShotsLatest({ git, run, log }) {
  const baseline = readBaseline(git);
  const files = baseline ? changedSince(git, baseline) : null;
  const texts = files ? packageTexts(git, baseline, files) : {};
  const decision = decideShots({ baseline: files ? baseline : null, files, texts });
  if (decision.action === 'skip') {
    log(skipLine(baseline, files.length));
    return 0;
  }
  log(`shots:latest: taking the pictures (${decision.reason})`);
  const shots = run('npm', ['run', 'shots']);
  if (shots !== 0) return shots || 1;
  return run('npm', ['run', 'shots:publish', '--', 'latest']) || 0;
}

function main() {
  return runShotsLatest({
    git: (...args) => execFileSync('git', args, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }),
    run: (command, args) => spawnSync(command, args, { stdio: 'inherit' }).status ?? 1,
    log: (line) => console.log(line),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
