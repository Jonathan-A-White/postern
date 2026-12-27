# CLAUDE.md

Development guide for AI assistants (Builders) working on Postern.

VISION.md is the Governor's vision for this app: a change that would cross one of its lines stops and says so.

<!-- toc -->

- [Gate command](#gate-command)
- [Quick reference](#quick-reference)
- [Tests](#tests)
- [Layout](#layout)
- [Conventions](#conventions)
- [Deploy](#deploy)
- [Never](#never)

<!-- /toc -->

## Gate command

```bash
npm ci && TZ=UTC npm test && npm run typecheck && npm run lint
```

```bash
cd server && go build ./... && go test ./...
```

Both must pass clean before a story is done.

## Quick reference

```bash
npm run dev          # start dev server
npm run build        # tsc -b + vite build -> dist/
npm run preview      # serve dist/ locally
npm run typecheck    # tsc strict checking
npm run lint         # eslint
npm test             # vitest run (unit tests and feature specs)
npm run test:watch   # vitest watch mode
npm run test:bdd     # vitest run, features/ only
npm run test:reached -- <changed files>  # only the tests they can reach, smoke first; --list says why each
npm run test:e2e     # playwright, against `npm run preview`
```

## Tests

- Test-first: write the failing test or scenario before the code that makes it pass.
- Every behaviour gets a scenario under `features/*.feature`, with steps in
  `features/steps/*.steps.ts(x)` (@amiceli/vitest-cucumber). `npm test` runs these
  alongside the unit tests; `npm run test:bdd` runs only the features. Tags don't
  reach vitest's reported test names, so put the AC id in the Scenario title text too.
- Unit tests live in `tests/unit/`.
- Speech and the microphone in tests are voice-kit's honest fakes (`voice-kit/testing/speech` and
  `voice-kit/testing/mic`), never a hand-made one: `tests/support/honest-speech.ts` puts the synthesiser
  on a clock the test moves (`advance`, `finish`); Playwright adds `speechInitScript()`/`micInitScript()`.
  They end an utterance, open a recogniser and play a clip in time, as Android Chrome does.
- `npm run test:reached` (docs/test-reached.md; `scripts/test-reached.ts` on `pwa-kit/test-reached`) stops at the first red stage.
  A test that turns a landing red joins `scripts/tests/failed-before.txt`. It is not the gate: the gate runs everything.
- End-to-end tests live in `tests/e2e/`, outside the gate command (run by hand with
  `npm run test:e2e`).
- `npm run gate:shots` (the Laptop's gate; scripts/gate-shots.mjs) builds and runs the shots project at 390x844, then
  (scripts/gate-shots-sizes.mjs) the `tests/e2e/*.spec.ts` the branch changed at 360x640 and 1280x800 too; no changed
  spec, no extra run. When no file changed since the merge-base with origin/main can change a picture
  (scripts/shots-needed.mjs: server/, docs/, tests/unit/, features/, *.md, a landing's version files) it builds and
  runs nothing and says so in one line; with no origin/main or no changed file it runs everything.
- A context or page still not set up at 30 s puts a `page-setup-watch:` line in the run's output (`tests/support/page-setup-watch.ts`):
  the calls with no answer, the browser's processes, the host's load and memory. Read that line in the gate log first after a
  `while setting up "page"` timeout. A setup whose page target detaches (`Inspector.detached`, 'Render process gone.') is
  stopped at once with a `page setup stopped` line, and only such a test gets the config's `retries: 1`: the watch marks
  every other failure not to be retried. `npm run shots` ends with a line counting those retried tests
  (`shots: N tests retried for a detached page`; tests/support/detached-retries-reporter.ts, scripts/shots-retries.mjs).

## Layout

The app is one cockpit (vault `plans/0021-cockpit-plan.md`): one shell, six places
(Needs you, To do, Map, Talk, Search, Me), every place a `?v=` URL.

```
src/
├── App.tsx              # the door (set up / unlock once a day), then Shell + the place the route names
├── router.ts            # ?v= links as pushState; useRoute, navigate, goBack
├── nav/route.ts         # every place as a URL (old ?screen= links still land)
├── cockpit/             # the screens: Shell, NeedsScreen, MapScreen (board/graph/list), BeadScreen,
│                        #   TalkScreen, SearchScreen, MeScreen, ShareScreen, ArchiveScreen (cards untouched 48 h), Gate; Composer, Conversation;
│                        #   hooks.ts (Dexie live queries) and send.ts (what a tap delivers)
├── model/               # pure: the live view (§11/§12) and snapshot fallback, the tree and its
│                        #   columns, graph layout, filters, search, conversations, needs, threads
├── services/            # protocol and I/O: deliver (§9), live (§10 stream + polling), view (§11), events (§22, projected; useEvents), cards (§24: live cards folded from card/card-update records, ticked from held events),
│                        #   outbox (the phone's outgoing queue: written first, sent in order, acked), beads (§12), me (§15, pinned Mayor), documents (seal/open), keySession +
│                        #   session (daily unlock), blobs, recorder, messages/threads/questions (§1–§8)
├── todo/                # the To do board (his own hitl:todo lists): lists.ts (pure: the lists and cards from the view, and boardRows, the Do now / Make time / Later / Let go rows), links.ts (pure: the table of link kinds; a card's 'Open:' line as chips), calendar.ts (pure: a card's 'When:' line as Add to Google Calendar and Download .ics), due.ts (pure: a due time on a card, its date-time input, Sort by due), edits.ts (pure: the §13 todo_* actions, the optimistic board, drop places, judge), kept.ts (what the board keeps on the phone: whether Later and Let go are open, the cards tapped into Today), store.ts (TodoStore), posternStore.ts (the one adapter), useDrag.ts, TodoBoard.tsx; imported only through its index.ts
├── ui/                  # design system: Icon set, primitives (Button, Chip, Card…), tokens, toasts
├── key/                 # KeyVault: create, restore, passkey, licence mint
├── data/
│   ├── db.ts           # Dexie schema (v13): settings, vault, messages (by class too), view, beadDetails, session, shares, events (by lane too), outbox, cards…
│   └── repositories/   # Repository pattern; barrel index.ts
├── sw.ts                # push per class, tap lands in place, share_target parking
└── index.css            # Tailwind 4 + the design tokens (dark default, light by the phone's setting)
pwa-manifest.ts          # The PWA manifest object (incl. share_target), shared by vite.config.ts and its unit test
features/
├── *.feature            # Gherkin scenarios, one behaviour per scenario (cockpit.feature: plans/0021)
└── steps/                # Step definitions (@amiceli/vitest-cucumber), *.steps.ts(x)
tests/
├── setup.ts            # fake-indexeddb + jest-dom, loaded by vitest.config.ts
├── support/            # cockpit-fixture.ts (a believable factory), chain and WebAuthn doubles
├── unit/                # vitest, jsdom
└── e2e/                 # playwright, against a built + previewed dist/ (cockpit.spec.ts tours every place)
server/
├── go.mod              # module github.com/Jonathan-A-White/postern/server
├── cmd/postern/         # the backend (docs/api.md) and `postern watchdog`
└── internal/            # api, auth, licence (v2), index (+ direct records), events, view, beads, hook, push, watchdog…
```

## Conventions

- TypeScript strict mode — no `any` types without justification.
- Functional React components with hooks.
- Barrel exports via `index.ts` in each module directory.
- Data access goes through `src/data/repositories/`, never straight at Dexie tables from UI code.
- Test files live in `tests/unit/` with a `.test.ts`/`.test.tsx` suffix; tests run with `TZ=UTC`.
- Playwright's `webServer` binds a port other than 4173 — that's spell-forge's preview port and
  concurrent Builder sessions on this host may be using it. Check `ss -tlnp` before picking one.
- A `vite preview` of this checkout left on that port by an earlier run is stopped as the config loads, and
  the server goes through `scripts/preview-guard.mjs` so it dies with the run (Ctrl+C and timeout too).

## Deploy

There is **no** deploy script and **no** ssh key in this rig. `npm run build` must produce a
self-contained `dist/` (relative or root-absolute asset paths — it is served at
https://postern.allmymind.org/ by nginx). The Laptop builds `dist/` after every landing
(`npm ci && npm run build` in the rig checkout). mw's `after_landing` command for postern, the
`[after_landing]` table of the Laptop's `~/.config/mw/config.toml` (outside this repo), then keeps the
VPS's `/var/www/postern` as `postern.prev` and rsyncs `dist/` over ssh to `/var/www/postern`, so a landing
is live at once with no hand step. Do not add a `deploy` script or wire up CI deploys.

## Never

Nothing under `.github/workflows/` is touched by a Builder in this rig.
