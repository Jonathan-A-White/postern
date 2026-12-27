# The tests a change can reach

`npm run test:reached -- <changed files>` runs them. `--list` prints each test file and why it is picked, and runs nothing.
Every changed file of a branch: `npm run test:reached -- $(git diff --name-only --no-renames origin/main...)`.

The rule and the run are pwa-kit's (`pwa-kit/test-reached`; its README says what each setting means). This repo holds only
what is Postern's own: the settings in `scripts/test-reached.ts` and two lists in `scripts/tests/`. No landing uses the
command yet.

**What it runs**, a stage at a time. A red stage runs to its end, stops the next and fails the command:

1. smoke: `scripts/tests/smoke.txt`, whatever changed. Under 2 minutes in all.
2. the changed test files, and the reached ones that turned a landing or a check red before (`scripts/tests/failed-before.txt`).
3. the other reached ones.

A test is reached when it, or a module it loads, imports a changed file at run time, or names the file or a folder it is in
in a string. A path worked out from data is not seen. A changed file no test reaches is printed as `no test reaches: ...`.

**When it runs everything**, and prints why:

- `vitest.config.ts`, `vite.config.ts`, `tests/setup.ts`, `tests/global-setup.ts` or a `tsconfig*.json` changed;
- a file one of them imports changed, through other modules too. `tests/setup.ts` imports `src/cockpit/lastKnown.ts`, and with
  it the data layer (`src/data/`): most tests load those anyway;
- a dependency changed in `package.json` or the lockfile. A new version number alone does not count.

**What it leaves out**: the server's Go tests and the pictures (`npm run gate:shots`), which are commands of their own; and,
unless a file they name changed, the tests that run a real `vite build` (the `builds` project of `vitest.config.ts`). They still
run one at a time, after the other files of their stage.

**The settings are held to `vitest.config.ts`** by `tests/unit/test-reached.test.ts`: it fails when the test globs of either
project, or the set-up files, are not what the script says, and when a line of a list names a test that is not there.

**How a test joins a list**: one that turns a landing red goes in `failed-before.txt`. One a night's whole run finds red goes at
the end of `smoke.txt`, with `# <date> <what it caught>`, while the list stays under 2 minutes.

**To check the rule on old red runs**: `npm run test:reached -- --replay tests/fixtures/reached/landings.json`. The file holds the
red checks and landings of Postern, to 2026-12-27, whose log names a vitest file (mw-06ggew.90's is left out: its commits are gone).
`base` and `tip` are the story's own commits as they were at the red run, or as they landed where a rebase replaced them.
`out_of_reach` names a failing test the change could not have reached, and `why` says what failed it. Nearly all were waits that
ran out on a busy host, or a fault main already had; a night's whole run finds those, not a landing's short one.
