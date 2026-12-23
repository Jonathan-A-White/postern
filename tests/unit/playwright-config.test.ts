// mw-eqhpw.1: `npm run shots` needs a Playwright project whose viewport is a
// 390px phone width so every e2e spec's end-of-test screenshot is taken at
// that width. Chromium isn't installed on every Builder host, so this proves
// the project exists by reading playwright.config.ts's own source rather than
// launching a browser.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { shotSize } from '../support/shot-size';
import { SHOT_SIZES } from '../../scripts/shots-gallery.mjs';

describe('playwright.config.ts shots project', () => {
  const source = readFileSync(path.join(process.cwd(), 'playwright.config.ts'), 'utf-8');

  it('declares a project named "shots"', () => {
    expect(source).toMatch(/name:\s*['"]shots['"]/);
  });

  // mw-s6387p.1: 390x844 unless scripts/run-shots.mjs is on another of the three sizes (SHOT_SIZE).
  it('gives the shots project a 390x844 viewport unless SHOT_SIZE says another', () => {
    const projectsBlock = source.slice(source.indexOf('projects:'));
    const shotsIndex = projectsBlock.indexOf("name: 'shots'");
    expect(shotsIndex).toBeGreaterThan(-1);
    const shotsProject = projectsBlock.slice(shotsIndex, shotsIndex + 400);
    expect(shotsProject).toMatch(/viewport:\s*shotSize\(\)\s*\?\?\s*\{\s*width:\s*390,\s*height:\s*844\s*\}/);
  });

  // mw-gq6.684: the run after a landing meets a loaded host; a starved page setup outran the preset's 60 s.
  it('gives the shots project twice the preset\'s test budget', () => {
    const shotsProject = source.slice(source.indexOf("name: 'shots'"));
    expect(shotsProject).toMatch(/timeout:\s*2 \* playwrightTimeouts\.timeout/);
  });
});

// mw-06ggew.47: a loaded host stalled every page at once for about 40 s, and a good story's gate was refused because
// one expect() of a shots test waited only 20 s. The shots project (the gate, the after-landing run) waits 60 s.
const STALL_PROOF_MS = 60_000;

type Project = { name: string; expect?: { timeout?: number } };

async function loadConfig() {
  // Loading the config must not stop a preview or probe ports: reuse mode and a fixed port skip both.
  vi.stubEnv('PW_REUSE', '1');
  vi.stubEnv('PREVIEW_PORT', '4999');
  try {
    vi.resetModules();
    return (await import('../../playwright.config')).default as { expect?: { timeout?: number }; projects: Project[] };
  } finally {
    vi.unstubAllEnvs();
  }
}

describe('playwright.config.ts waits out a stalled host', () => {
  it("gives the shots project's expect() 60 s, and leaves the chromium project on the preset's 20 s", async () => {
    const config = await loadConfig();
    const project = (name: string) => config.projects.find((p) => p.name === name)!;
    expect(project('shots').expect?.timeout).toBe(STALL_PROOF_MS);
    expect(project('chromium').expect).toBeUndefined();
    expect(config.expect?.timeout).toBe(20_000);
  });

  // A spec's own timeout wins over the project's, so a shorter one puts the stall back.
  it('has no e2e spec giving a wait of its own less than that', () => {
    // needs-badge.ts reads the page's text for the message of a wait that has already failed: it waits for nothing.
    const allowed = ['needs-badge.ts: timeout: 20_000'];
    const dir = path.join(process.cwd(), 'tests', 'e2e');
    const short = readdirSync(dir)
      .filter((file) => file.endsWith('.ts'))
      .flatMap((file) =>
        [...readFileSync(path.join(dir, file), 'utf-8').matchAll(/\b(?:timeout:|SLOW_STAGE =)\s*([\d_]+)/g)]
          .filter((match) => Number(match[1].replaceAll('_', '')) < STALL_PROOF_MS)
          .map((match) => `${file}: ${match[0]}`),
      )
      .filter((found) => !allowed.includes(found));
    expect(short).toEqual([]);
  });
});

// mw-gq6.403: the preview server goes through scripts/preview-guard.mjs, which stops a leftover
// `vite preview` from this checkout first, so a stale one never fails a shots run.
describe('playwright.config.ts webServer', () => {
  const source = readFileSync(path.join(process.cwd(), 'playwright.config.ts'), 'utf-8');

  it('stops a leftover preview as the main process loads the config, not in the workers', () => {
    expect(source).toMatch(/TEST_WORKER_INDEX === undefined[^\n]*stopLeftoverPreview\(PREVIEW_PORT\)/);
  });

  it('starts the preview through the guard, on the strict port', () => {
    expect(source).toMatch(/command:\s*`node scripts\/preview-guard\.mjs \$\{PREVIEW_PORT\} -- npm run preview -- --port \$\{PREVIEW_PORT\} --strictPort`/);
  });
});

describe('shotSize', () => {
  it('reads SHOT_SIZE as <width>x<height>', () => {
    expect(shotSize({ SHOT_SIZE: '360x640' })).toEqual({ width: 360, height: 640 });
    expect(shotSize({ SHOT_SIZE: '1280x800' })).toEqual({ width: 1280, height: 800 });
  });

  it('is null when unset or not a size', () => {
    expect(shotSize({})).toBeNull();
    expect(shotSize({ SHOT_SIZE: 'big' })).toBeNull();
  });

  it('knows every size npm run shots runs', () => {
    for (const size of SHOT_SIZES) expect(shotSize({ SHOT_SIZE: size.name })).toEqual({ width: size.width, height: size.height });
  });
});
