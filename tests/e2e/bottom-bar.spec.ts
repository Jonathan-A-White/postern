// tests/e2e/bottom-bar.spec.ts — mw-6yhrp1: the bottom bar ('Places') stays above the phone's own navigation bar. His phone: Android, Chrome,
// three-button navigation, 412x915. Headless Chromium has no system bar, so the test models the one thing the page can see of it: with
// viewport-fit=cover the page's window is the whole screen and the 48 px Back/Home/Recents bar is drawn over its foot with no inset reported
// (env(safe-area-inset-bottom) is 0 on his phone); without it the window is the screen less that bar. The viewport meta is read from the
// served page, so changing it changes what the test models. The bar's box must end at or above the system bar's top edge.
// (Same model as Legend's tests/e2e/bottom-bar.spec.ts, mw-jpxyd3.) The viewport is this spec's own, so it is not shot.
import { test, expect, type Page } from '@playwright/test';
import { PrivateKey } from '@bsv/sdk';
import { createMnemonic, deriveMasterKey } from '../../src/services/vault';
import { seedVault, stubBackend } from './cockpit-stub';

test.use({ serviceWorkers: 'block' });

const SCREEN = { width: 412, height: 915 };
const SYSTEM_BAR = 48;
const VISIBLE_BOTTOM = SCREEN.height - SYSTEM_BAR;

/** The window the page gets: the whole screen when its viewport meta says cover, else the screen less the system bar. */
async function windowFor(page: Page, width = SCREEN.width): Promise<void> {
  const html = await (await page.request.get('/')).text();
  const cover = /<meta[^>]+name="viewport"[^>]+viewport-fit=cover/.test(html);
  await page.setViewportSize({ width, height: cover ? SCREEN.height : VISIBLE_BOTTOM });
}

/** The page is told about the system bar through the safe-area inset (what Chrome does when it does report it). */
async function reportInset(page: Page, bottom: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom, left: 0, right: 0 } });
}

async function unlock(page: Page): Promise<void> {
  const mnemonic = createMnemonic();
  const governor = PrivateKey.fromHex(Buffer.from(await deriveMasterKey(mnemonic)).toString('hex'));
  await stubBackend(page, governor);
  await seedVault(page, mnemonic);
  await page.goto('/');
  await page.getByLabel('Recovery phrase').fill(mnemonic);
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByRole('heading', { name: 'Needs you' })).toBeVisible();
}

export const SCREENS: Array<[string, string]> = [
  ['Needs you', '/?v=needs'],
  ['To do', '/?v=todo'],
  ['Map (board)', '/?v=map&lens=board'],
  ['Map (graph)', '/?v=map&focus=mw-f758y.30&lens=graph'],
  ['Map (list)', '/?v=map&lens=list'],
  ['a bead', '/?v=bead&id=mw-f758y.30.2'],
  ['Channels', '/?v=talk'],
  ['a channel', '/?v=talk&t=general'],
  ['the Talk line', '/?v=line'],
  ['Search', '/?v=search&q=ping'],
  ['Me', '/?v=me'],
  ['Prompts', '/?v=prompts'],
  ['About', '/?v=about'],
  ['Key and licence', '/?v=key'],
  ['Archive', '/?v=archive'],
];

// mw-06ggew.113: each screen is a full page load (about 2 s on a calm host), so the walk is shared out, five screens to a test:
// no one 120 s limit holds all of it, which on a loaded host ended at whichever screen it had reached.
const SCREENS_PER_TEST = 5;
const WALKS = Array.from({ length: Math.ceil(SCREENS.length / SCREENS_PER_TEST) }, (_, i) => SCREENS.slice(i * SCREENS_PER_TEST, (i + 1) * SCREENS_PER_TEST));
const named = (screens: Array<[string, string]>): string => `${screens[0][0]} to ${screens[screens.length - 1][0]}`;

for (const reported of [0, 34, SYSTEM_BAR]) {
  for (const screens of WALKS) {
    test(`the Places bar is wholly above the phone navigation bar on every screen that shows it, with ${reported} px of bottom inset reported: ${named(screens)}`, async ({ page }) => {
      await windowFor(page);
      if (reported > 0) await reportInset(page, reported);
      await unlock(page);
      for (const [name, url] of screens) {
        await page.goto(url);
        const bar = page.getByRole('navigation', { name: 'Places' });
        await expect(bar, `${name}: the Places bar is shown`).toBeVisible();
        const box = (await bar.boundingBox())!;
        expect(box.y + box.height, `${name}: the bar's foot (px) against the system bar's top edge`).toBeLessThanOrEqual(VISIBLE_BOTTOM);
        // and the last tap target in it, not only its padding, is above the system bar
        const last = (await bar.getByRole('link').last().boundingBox())!;
        expect(last.y + last.height, `${name}: the Me tab's foot (px)`).toBeLessThanOrEqual(VISIBLE_BOTTOM);
      }
    });
  }
}

// From 1024 px the Places bar is the sidebar: its box runs to the window's foot, so what must clear the system bar is the last thing in it,
// the live badge (mw-iablds). The same screen height, a wide window.
test('the sidebar keeps its live badge above the phone navigation bar at a wide window', async ({ page }) => {
  await windowFor(page, 1280);
  await unlock(page);
  for (const [name, url] of SCREENS.slice(0, 3)) {
    await page.goto(url);
    const bar = page.getByRole('navigation', { name: 'Places' });
    await expect(bar, `${name}: the Places sidebar is shown`).toBeVisible();
    const badge = (await bar.getByTestId('live-badge').boundingBox())!;
    expect(badge.y + badge.height, `${name}: the live badge's foot (px) against the system bar's top edge`).toBeLessThanOrEqual(VISIBLE_BOTTOM);
  }
});

// mw-6ww.191: the other way the phone draws its bar. His phone with three-button navigation today (Governor, 2026-12-17): the window
// ends ABOVE the system bar, which sits below it, over nothing of the page. The page can see that by its window being shorter than the
// screen (867 of 915), so no floor is wanted: the Places bar's foot is the window's foot, not 48 px above it with an empty gap between.
test.describe('the phone navigation bar below the window, not over it (mw-6ww.191)', () => {
  test.use({ viewport: { width: SCREEN.width, height: VISIBLE_BOTTOM }, contextOptions: { screen: SCREEN } });

  for (const screens of WALKS) {
    test(`the Places bar ends at the window foot on every screen that shows it, with no empty gap under it: ${named(screens)}`, async ({ page }) => {
      await unlock(page);
      expect(await page.evaluate(() => [window.innerHeight, window.screen.height]), 'the model: a window above the system bar').toEqual([VISIBLE_BOTTOM, SCREEN.height]);
      for (const [name, url] of screens) {
        await page.goto(url);
        const bar = page.getByRole('navigation', { name: 'Places' });
        await expect(bar, `${name}: the Places bar is shown`).toBeVisible();
        const box = (await bar.boundingBox())!;
        const gap = VISIBLE_BOTTOM - (box.y + box.height);
        expect(Math.abs(gap), `${name}: the gap (px) between the bar's foot and the window's foot`).toBeLessThanOrEqual(2);
      }
    });
  }
});
