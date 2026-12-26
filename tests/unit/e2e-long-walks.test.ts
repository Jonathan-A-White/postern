// @vitest-environment node
// tests/unit/e2e-long-walks.test.ts — mw-06ggew.113: a shots test that walks many screens, each a full page load, inside one
// 120 s limit fails on a loaded host at whatever screen it had reached. The three specs' own test bodies are run here against
// a page that does nothing but count, so what is asserted is what each test really loads, loops and all: no test loads more
// than PAGE_LOADS_IN_ONE_LIMIT pages without a limit of its own, and the bottom bar's walk, shared out, still loads every
// screen of SCREENS at every inset.
import { describe, expect, it, vi } from 'vitest';

/** The vault's page, the unlock's page and five screens. */
const PAGE_LOADS_IN_ONE_LIMIT = 7;

interface Run {
  title: string;
  loads: string[];
  /** The bottom inset the page was told of (px); 0 when it was told none. */
  inset: number;
  /** What the test set with test.setTimeout, if it did. */
  limit?: number;
}

const registry = vi.hoisted(() => ({ tests: [] as Array<{ title: string; body: (fixtures: { page: unknown }) => Promise<void> }>, limit: undefined as number | undefined }));

/** Stands for any locator, matcher or result: every property and call gives another one; as a number it is 0. */
const anything = vi.hoisted(() => {
  const make = (own: Record<string, unknown> = {}): unknown =>
    new Proxy(function () {}, {
      get: (_target, key) => {
        if (typeof key === 'string' && key in own) return own[key];
        if (key === 'then') return undefined;
        if (key === Symbol.toPrimitive) return () => 0;
        return make();
      },
      apply: () => make(),
    });
  return make;
});

vi.mock('@playwright/test', () => {
  const test = (title: string, body: (fixtures: { page: unknown }) => Promise<void>) => void registry.tests.push({ title, body });
  test.use = () => undefined;
  test.describe = (_title: string, body: () => void) => body();
  test.setTimeout = (ms: number) => void (registry.limit = ms);
  return { test, expect: anything() };
});
vi.mock('../e2e/cockpit-stub', () => ({
  seedVault: (page: { goto: (url: string) => Promise<void> }) => page.goto('/'),
  stubBackend: async () => ({ posted: [] }),
}));
vi.mock('../e2e/shot', () => ({ shot: async () => undefined, sized: <T>(viewport: T) => viewport }));

async function run({ title, body }: (typeof registry.tests)[number]): Promise<Run> {
  const seen: Run = { title, loads: [], inset: 0 };
  const session = {
    send: async (_method: string, params: { insets: { bottom: number } }) => void (seen.inset = params.insets.bottom),
  };
  const page = anything({
    goto: async (url: string) => void seen.loads.push(url),
    reload: async () => void seen.loads.push('reload'),
    url: () => 'http://localhost/',
    viewportSize: () => ({ width: 390, height: 844 }),
    context: () => ({ newCDPSession: async () => session }),
  });
  registry.limit = undefined;
  await body({ page });
  seen.limit = registry.limit;
  return seen;
}

async function runsOf(load: () => Promise<unknown>): Promise<Run[]> {
  registry.tests.length = 0;
  await load();
  const runs: Run[] = [];
  for (const test of [...registry.tests]) runs.push(await run(test));
  return runs;
}

const overTheLimit = (runs: Run[]) =>
  runs.filter((r) => r.loads.length > PAGE_LOADS_IN_ONE_LIMIT && r.limit === undefined).map((r) => `${r.title}: ${r.loads.length} page loads`);

describe('the long browser walks (mw-06ggew.113)', () => {
  it('bottom-bar: no test holds the walk in one limit, and every screen is still loaded at every inset', async () => {
    let screens: string[] = [];
    const runs = await runsOf(async () => {
      const spec = await import('../e2e/bottom-bar.spec');
      screens = spec.SCREENS.map(([, url]) => url);
    });
    expect(overTheLimit(runs)).toEqual([]);
    expect(screens.length).toBeGreaterThanOrEqual(15);
    const walks = [
      ...[0, 34, 48].map((inset) => ({ name: `${inset} px reported`, tests: runs.filter((r) => r.title.includes('of bottom inset reported') && r.inset === inset) })),
      { name: 'the bar below the window', tests: runs.filter((r) => r.title.includes('ends at the window foot')) },
    ];
    for (const { name, tests } of walks) {
      expect(tests.length, `${name}: tests that share the walk`).toBeGreaterThanOrEqual(3);
      // the first two loads of a test are the vault's and the unlock's own '/'
      expect(tests.flatMap((r) => r.loads.slice(2)).sort(), `${name}: the screens loaded`).toEqual([...screens].sort());
    }
  });

  it('cockpit and accounts: a test that loads many pages has a limit of its own', async () => {
    const runs = await runsOf(async () => {
      await import('../e2e/cockpit.spec');
      await import('../e2e/accounts.spec');
    });
    expect(runs.length).toBeGreaterThanOrEqual(4);
    expect(overTheLimit(runs)).toEqual([]);
  });
});
