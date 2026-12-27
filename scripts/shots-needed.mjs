// scripts/shots-needed.mjs — mw-qtu3zvz.325: the decision behind `npm run shots:latest`. Taking and
// publishing all the screenshots takes 11 to 38 minutes, so after a landing it is done only when
// something that can change a picture changed since the 'latest' set last published. Pure: no git,
// no network; scripts/shots-latest.mjs asks git and hands the answers here.
//
// SKIP only when every changed path is on a short list that cannot change a picture: server/**,
// docs/**, tests/unit/**, features/**, any *.md, and package.json or package-lock.json when the only
// change in it is the version (every landing raises it). Anything else, or anything not known, is RUN.
// `npm run gate:shots` asks the same rule about a branch's changes (scripts/gate-shots.mjs).

const NEVER_PICTURES = [/^server\//, /^docs\//, /^tests\/unit\//, /^features\//, /\.md$/];
const VERSION_FILES = ['package.json', 'package-lock.json'];

// A path that cannot change a picture whatever the change in it.
export function isUnpicturedPath(file) {
  return NEVER_PICTURES.some((pattern) => pattern.test(file));
}

// Whether two texts of package.json or package-lock.json differ in their version fields only: the
// top-level "version" and, in a lock file, packages[""].version.
export function onlyVersionChanged(before, after) {
  if (typeof before !== 'string' || typeof after !== 'string') return false;
  let a;
  let b;
  try {
    a = JSON.parse(before);
    b = JSON.parse(after);
  } catch {
    return false;
  }
  const strip = (doc) => {
    if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return null;
    const copy = { ...doc };
    delete copy.version;
    if (copy.packages && typeof copy.packages === 'object' && copy.packages['']) {
      copy.packages = { ...copy.packages, '': { ...copy.packages[''] } };
      delete copy.packages[''].version;
    }
    return JSON.stringify(copy);
  };
  const left = strip(a);
  return left !== null && left === strip(b);
}

// baseline: the commit the published set was taken at, or null when not known.
// files: the paths changed from the baseline to HEAD, or null when they could not be listed.
// texts: for package.json and package-lock.json, their text at the baseline and at HEAD.
export function decideShots({ baseline, files, texts = {} }) {
  if (!baseline) return { action: 'run', reason: 'no published set to compare with' };
  if (!Array.isArray(files)) return { action: 'run', reason: `the files changed since ${baseline} could not be listed` };
  for (const file of files) {
    if (isUnpicturedPath(file)) continue;
    if (VERSION_FILES.includes(file) && texts[file] && onlyVersionChanged(texts[file].before, texts[file].after)) continue;
    return { action: 'run', reason: `${file} can change a picture` };
  }
  return { action: 'skip', reason: 'nothing that can change a picture changed' };
}

export function skipLine(baseline, fileCount) {
  const noun = fileCount === 1 ? 'file' : 'files';
  return `shots:latest: skipped; ${fileCount} ${noun} changed since the published set (${baseline}), none that can change a picture`;
}
