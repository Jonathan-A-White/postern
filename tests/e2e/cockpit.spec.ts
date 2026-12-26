// tests/e2e/cockpit.spec.ts — plans/0021: the cockpit end to end in a real
// browser against a stubbed v2 backend (docs/protocol.md §9–§15), from unlock to
// every place, with one screenshot per place at each size `npm run shots` runs
// (see tests/e2e/shot.ts). The fixture is tests/support/cockpit-fixture.ts.
import { test, expect, type Page } from '@playwright/test';
import { PrivateKey } from '@bsv/sdk';
import { createMnemonic, deriveMasterKey } from '../../src/services/vault';
import { seedVault, stubBackend } from './cockpit-stub';
import { shot } from './shot';
import { fixtureRecords } from '../support/cockpit-fixture';
import { notificationSpecForClass } from '../../src/push/classOptions';

test.use({ serviceWorkers: 'block' });

// mw-tbx1n.12: on a phone the bottom menu stays on a bead and a thread, under the composer.
async function expectBarUnderComposer(page: Page): Promise<void> {
  if ((page.viewportSize()?.width ?? 0) >= 1024) return;
  const bar = page.getByRole('navigation', { name: 'Places' });
  await expect(bar.getByRole('link')).toHaveText([/Needs you$/, /To do$/, /Map$/, /Channels$/, /Search$/, /Me$/]);
  const composer = await page.getByTestId('composer').boundingBox();
  const menu = await bar.boundingBox();
  expect(composer && menu && composer.y + composer.height <= menu.y + 1).toBe(true);
}

// mw-q6n8m0.7: on a phone the 'Talk to the Mayor' bar sits at the foot of Channels, just above the bottom menu.
async function expectTalkBarAtFoot(page: Page): Promise<void> {
  if ((page.viewportSize()?.width ?? 0) >= 1024) return;
  const talk = await page.getByRole('button', { name: 'Talk to the Mayor' }).boundingBox();
  const menu = await page.getByRole('navigation', { name: 'Places' }).boundingBox();
  // The last row the scrolling list shows (rows clipped below its edge are not visible).
  const lastVisibleTop = await page.getByTestId('thread-list').evaluate((ul) => {
    const scroller = ul.parentElement?.getBoundingClientRect();
    const tops = [...ul.querySelectorAll('li')].map((li) => li.getBoundingClientRect()).filter((r) => scroller && r.top < scroller.bottom).map((r) => r.top);
    return Math.max(...tops);
  });
  expect(talk && menu && talk.y + talk.height <= menu.y + 1).toBe(true);
  expect(talk && talk.y > lastVisibleTop).toBe(true);
}

// mw-06ggew.113: a page load is about 2 s on a calm host and ten times that on a loaded one. The tour is shared out over three
// tests, none of more than seven loads, so no one 120 s limit holds all of it.

/** A phone with the key set up, unlocked and showing Needs you; `atDoor` runs before the phrase is typed. */
async function unlocked(page: Page, atDoor?: () => Promise<void>): Promise<{ posted: string[]; governor: PrivateKey }> {
  const mnemonic = createMnemonic();
  const governorKeyBytes = await deriveMasterKey(mnemonic);
  const governor = PrivateKey.fromHex(Buffer.from(governorKeyBytes).toString('hex'));
  const stub = await stubBackend(page, governor);
  await seedVault(page, mnemonic);

  await page.goto('/');
  await atDoor?.();
  await page.getByLabel('Recovery phrase').fill(mnemonic);
  await page.getByRole('button', { name: 'Unlock' }).click();

  await expect(page.getByRole('heading', { name: 'Needs you' })).toBeVisible();
  return { ...stub, governor };
}

test('the cockpit: unlock and needs', async ({ page }) => {
  const { posted } = await unlocked(page, () => shot(page, 'cockpit-unlock'));
  await expect(page.getByTestId('need-card').first()).toContainText('Where should the BSV library live?');
  await expect(page.getByText('Unread from the Mayor')).toBeVisible();
  await shot(page, 'cockpit-needs');

  const hands = page.locator('article[aria-label^="Your hands:"]');
  await hands.getByRole('listitem', { name: 'Step linger' }).getByRole('button', { name: 'Approve and run' }).click();
  await hands.scrollIntoViewIfNeeded();
  await shot(page, 'cockpit-hands', hands);
  await hands.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'New repo bsv-kit (recommended)' }).click();
  await expect.poll(() => posted.length).toBe(1);
});

test("the cockpit: map, landed today, an epic's board and graph", async ({ page }) => {
  await unlocked(page);
  await page.goto('/?v=map');
  await expect(page.getByTestId('epic-card').first()).toBeVisible();
  await shot(page, 'cockpit-map');

  // mw-gq6.155: the 'Landed today' tile opens the beads its count counted.
  await page.getByRole('link', { name: /^Landed today/ }).click();
  await expect(page.getByRole('region', { name: 'Matching work' }).getByText(/^Landed today · \d+$/)).toBeVisible();
  await shot(page, 'cockpit-map-landed-today');

  await page.goto('/?v=map&focus=mw-f758y.30&lens=board');
  await expect(page.getByTestId('board')).toBeVisible();
  await shot(page, 'cockpit-epic-board');

  await page.goto('/?v=map&focus=mw-f758y.30&lens=graph');
  await expect(page.getByTestId('graph')).toBeVisible();
  await shot(page, 'cockpit-epic-graph');
});

test('the cockpit: bead, talk, thread, search, me', async ({ page }) => {
  await unlocked(page);
  await page.goto('/?v=bead&id=mw-f758y.30.2');
  await expect(page.getByText('Acceptance criteria')).toBeVisible();
  await expect(page.getByText('Make the ping interval 25 seconds', { exact: false })).toBeVisible();
  await expectBarUnderComposer(page);
  await shot(page, 'cockpit-bead');

  await page.goto('/?v=talk');
  await expect(page.getByTestId('thread-list')).toBeVisible();
  await expectTalkBarAtFoot(page);
  await shot(page, 'cockpit-talk');

  await page.goto('/?v=talk&t=general');
  await expect(page.getByText('Overnight', { exact: false })).toBeVisible();
  await expectBarUnderComposer(page);
  await shot(page, 'cockpit-thread');

  await page.goto('/?v=search&q=ping');
  await expect(page.getByTestId('hits-bead').or(page.getByTestId('hits-message')).first()).toBeVisible();
  await shot(page, 'cockpit-search');

  await page.goto('/?v=me');
  await expect(page.getByRole('heading', { name: 'Me', exact: true })).toBeVisible();
  // mw-gq6.196: the built app names its version, the UTC build time and the short commit.
  // mw-yxwtth.1: Me's first line is the build, the package version smaller after it.
  await expect(page.getByLabel('Build').locator('span').first()).toHaveText(/^Build \d{4}-\d{2}-\d{2} \d{2}:\d{2}Z · ([0-9a-f]{7,}|dev)$/);
  await expect(page.getByLabel('Build').locator('span').last()).toHaveText(/^\d+\.\d+\.\d+$/);
  await shot(page, 'cockpit-me');
});

/** Waits until the phone holds this record, decrypted, in its messages. */
async function expectStored(page: Page, txid: string): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        (tx) =>
          new Promise<boolean>((resolve, reject) => {
            const open = indexedDB.open('PosternDB');
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
              const db = open.result;
              const all = db.transaction('messages').objectStore('messages').getAll();
              all.onsuccess = () => {
                db.close();
                resolve((all.result as Array<{ txid?: string }>).some((row) => row.txid === tx));
              };
              all.onerror = () => reject(all.error);
            };
          }),
        txid,
      ),
    )
    .toBe(true);
}

// mw-f758y.25: what a tap on a push notification opens. The URLs are the ones
// src/push/classOptions.ts puts in the notification's data for the fixture's
// decision-needed record and for a watchdog alarm (a push with no record).
//
// mw-06ggew.113: the tap is on a message the phone already holds. A push opened before its message has arrived gives way to
// Needs you after 5 s by design (NoticeScreen), so on a loaded host this test raced that timer; that wait and the giving way
// are tests/unit/notice-screen.test.tsx's.
test('a tapped push opens the bead thread it is about', async ({ page }) => {
  const { governor } = await unlocked(page);
  const question = fixtureRecords(governor)[2];
  const messageTap = notificationSpecForClass('decision-needed', question.txid).options.data.url;
  await expectStored(page, question.txid);

  await page.goto(messageTap);
  await expect(page).toHaveURL(/v=talk&t=bead%3Amw-2rbm\.10/);
  await expect(page.getByText('Where should the BSV library live?').first()).toBeVisible();
  await shot(page, 'tap-message-thread');
});

test("a watchdog alarm's tapped push opens the alarm", async ({ page }) => {
  await unlocked(page);
  const alarmTap = notificationSpecForClass('alarm', '', undefined, { title: 'desktop unreachable', body: 'no answer for 10 min since 09:12Z', ts: Math.floor(Date.now() / 1000) - 600 }).options.data.url;

  await page.goto(alarmTap);
  await expect(page.getByRole('heading', { name: 'desktop unreachable' })).toBeVisible();
  await expect(page.getByText('no answer for 10 min since 09:12Z')).toBeVisible();
  await shot(page, 'tap-alarm');
});

// mw-06ggew.113: one flow, so a limit of its own, from what it does: 3 page loads at 30 s each (about 2 s calm), and 150 s for the
// 25 added channels' messages to be opened and listed one by one (the whole test is 12 s calm; 120 s ended it at 18 rows).
test('Channels: with more channels than fit, the last row scrolls fully into view above the Talk to the Mayor bar', async ({ page }) => {
  test.setTimeout(3 * 30_000 + 150_000);
  const phone = (page.viewportSize()?.width ?? 0) < 1024; // the foot bar is the phone layout; the wide one is only shot
  const mnemonic = createMnemonic();
  const governorKeyBytes = await deriveMasterKey(mnemonic);
  const governor = PrivateKey.fromHex(Buffer.from(governorKeyBytes).toString('hex'));
  await stubBackend(page, governor, undefined, { manyChannels: true });
  await seedVault(page, mnemonic);

  await page.goto('/');
  await page.getByLabel('Recovery phrase').fill(mnemonic);
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByRole('heading', { name: 'Needs you' })).toBeVisible();

  await page.goto('/?v=talk');
  const rows = page.getByTestId('thread-list').locator('li');
  await expect(rows.last()).toBeAttached();
  await expect.poll(() => rows.count()).toBeGreaterThan(20);
  if (phone) {
    const talkButton = page.getByRole('button', { name: 'Talk to the Mayor' });
    await expect(talkButton).toBeVisible();
    await expectTalkBarAtFoot(page);

    // The list is still filling as the channels' messages are opened (on a loaded host, past the 20 above):
    // a row arriving after the scroll pushes the last one down, so scroll and measure again until it settles.
    await expect(async () => {
      await rows.last().scrollIntoViewIfNeeded();
      const talk = await talkButton.boundingBox();
      const last = await rows.last().boundingBox();
      expect(talk && last && last.y + last.height <= talk.y + 1).toBe(true);
    }).toPass({ timeout: 60_000 });
  }
  await shot(page, 'cockpit-talk-many');
});
