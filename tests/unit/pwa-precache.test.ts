// @vitest-environment node
//
// tests/unit/pwa-precache.test.ts — mw-hy6f4.2 AC3. mermaid splits into many
// lazily-loaded chunks (one per diagram type, plus the elk/cytoscape/katex
// layout engines some diagram types need); workbox's injectManifest step
// silently drops any precached file over its maximumFileSizeToCacheInBytes
// cap (default 2 MiB) rather than failing the build, so a chunk that grows
// past the cap would fail offline with no build-time signal. This runs a
// real build with the project's real vite.config.ts and proves every built
// chunk — including mermaid's own — both fits under pwa-precache.ts's raised
// cap and actually appears in the generated service worker's precache list.
import { describe, it, expect, afterAll } from 'vitest';
import { build } from 'vite';
import { HOOK_TIMEOUT_MS } from 'pwa-kit/test-preset';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { injectManifestOptions } from '../../pwa-precache';

// The limit is only there to end a build that hangs, so it is sized for the busiest host the gate runs on, not a
// quiet one: the whole app's build took 103 s on the 20-core Laptop at load 32 to 37 (mw-06ggew.51), outran 120 s
// at load 16.6 (mw-06ggew.52), and the gate has run it at load 50 to 60. Ten minutes is about six times the measure.
const PRECACHE_BUILD_TIMEOUT_MS = 600_000;

describe('the built mermaid chunks precache past workbox\'s default size cap', () => {
  const outDir = mkdtempSync(path.join(process.cwd(), 'node_modules', '.postern-precache-build-'));

  afterAll(() => {
    rmSync(outDir, { recursive: true, force: true });
  }, HOOK_TIMEOUT_MS);

  it('raises maximumFileSizeToCacheInBytes past every built chunk, and the service worker precaches all of them', async () => {
    await build({
      configFile: path.resolve(process.cwd(), 'vite.config.ts'),
      logLevel: 'silent',
      build: { outDir },
    });

    const assetsDir = path.join(outDir, 'assets');
    const jsFiles = readdirSync(assetsDir).filter((f) => f.endsWith('.js'));

    // mermaid.render's dynamic import (src/markdown/Mermaid.tsx) really did split
    // mermaid out of the main bundle into its own chunk.
    expect(jsFiles.some((f) => f.startsWith('mermaid.core-'))).toBe(true);

    const sizeOf = (file: string) => statSync(path.join(assetsDir, file)).size;
    const largest = Math.max(...jsFiles.map(sizeOf));

    const workboxDefaultCap = 2 * 1024 * 1024;
    expect(injectManifestOptions.maximumFileSizeToCacheInBytes).toBeGreaterThan(workboxDefaultCap);
    expect(injectManifestOptions.maximumFileSizeToCacheInBytes).toBeGreaterThan(largest);
    expect(injectManifestOptions.globPatterns.some((pattern) => pattern.includes('js'))).toBe(true);

    const sw = readFileSync(path.join(outDir, 'sw.js'), 'utf-8');
    for (const file of jsFiles) {
      expect(sw).toContain(`assets/${file}`);
    }
  }, PRECACHE_BUILD_TIMEOUT_MS);
});
