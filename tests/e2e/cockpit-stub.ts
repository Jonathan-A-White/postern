// tests/e2e/cockpit-stub.ts — the cockpit e2e's shared setup: a seeded vault and
// a stubbed v2 backend (docs/protocol.md §9–§15) serving tests/support/cockpit-fixture.ts.
// With `voice`, the fixture's voice note is a real encrypted blob the page can play.
import { createHash } from 'node:crypto';
import { expect, type Page, type Route } from '@playwright/test';
import { PrivateKey } from '@bsv/sdk';
import { deriveMasterKey, deriveAesKeyFromPhrase, wrapKey, publicKeyHexFromMasterKey } from '../../src/services/vault';
import { sealDocument } from '../../src/services/documents';
import { encryptAttachment } from '../../src/services/messages';
import type { Need, View, ViewBead } from '../../src/model/view';
import { MAYOR, otherBackendRecords, archivedCardRecords, fixtureDetail, fixtureRecords, fixtureView, liveCardRecords, longOptionRecords, longLinkRecords, longThreadRecords, longTokenComments, longTokenRecords, manyChannelRecords } from '../support/cockpit-fixture';

export async function seedVault(page: Page, mnemonic: string): Promise<string> {
  const key = await deriveMasterKey(mnemonic);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const wrapped = await wrapKey(key, await deriveAesKeyFromPhrase(mnemonic, salt));
  const publicKeyHex = publicKeyHexFromMasterKey(key);
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Set up your key' })).toBeVisible();
  await page.evaluate(
    ({ ciphertext, iv, salt: saltBytes, publicKeyHex: pub }) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('PosternDB');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(['vault'], 'readwrite');
          tx.objectStore('vault').put({
            id: 'default',
            mode: 'phrase',
            ciphertext: new Uint8Array(ciphertext).buffer,
            iv: new Uint8Array(iv),
            salt: new Uint8Array(saltBytes),
            prfFallbackReason: 'webauthn-unavailable',
            publicKeyHex: pub,
          });
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    { ciphertext: Array.from(new Uint8Array(wrapped.ciphertext)), iv: Array.from(wrapped.iv), salt: Array.from(salt), publicKeyHex },
  );
  return publicKeyHex;
}

function withNeeds(view: View, needs: Need[] = [], beads: ViewBead[] = []): View {
  return { ...view, needs: [...view.needs, ...needs], beads: [...view.beads, ...beads] };
}

/** The routes a standby host still serves (src/services/standby.ts SERVED_IN_STANDBY): matched by prefix, as it does. */
const SERVED_IN_STANDBY = /^\/api\/(challenge|messages|me|utxos\/|broadcast)/;

/**
 * mw-ktphf8: a host that is not home, while `isDown()` is true: every route but the ones a send needs answers
 * 503 {"standby": true} as the real standby host does (docs/api.md). Answering only /api/view left the event
 * stream's reconnect (a 200 on /api/events) to end 'Home is down' ~200 ms after the probe raised it, so a loaded
 * host's poll missed the banner. Call it after stubBackend (a later route is tried first).
 */
export async function standbyWhile(page: Page, isDown: () => boolean): Promise<void> {
  await page.route(/\/api\//, (route) => {
    const { pathname } = new URL(route.request().url());
    if (!isDown() || SERVED_IN_STANDBY.test(pathname)) return route.fallback();
    return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ standby: true, home: 'desktop' }) });
  });
}

export interface StubExtras {
  /** What /api/me names as `collections`: a cockpit key's; leave unset for an app key's answer. */
  collections?: Array<{ name: string; app?: string }>;
  /** The satoshis /api/utxos/{address} lists as one coin; unset lists none. */
  utxoSatoshis?: number;
  /** Needs added to the fixture's view (mw-tbx1n.8: cards that wait on the Mayor or the factory). */
  needs?: Need[];
  /** Beads added to the fixture's view (mw-f758y.30: grillings and maps). */
  beads?: ViewBead[];
  /** The description of a bead added with `beads`, which the bead route serves as its detail (mw-ev7oyy.4: a To do card's back). */
  descriptions?: Record<string, string>;
  /** Adds the long-option decision cards of mw-gq6.172 to bead mw-2rbm.6's thread. */
  longOptions?: boolean;
  /** Adds a question card on bead mw-f758y.30.2 answered by a comment that quotes a 64-hex txid, and comments holding a bare txid, a long URL and a long code span (mw-jtzpw0.11). */
  longTokens?: boolean;
  /** Adds a General post holding a long unbroken link and a reply to it holding another (mw-gm81b4). */
  longLink?: boolean;
  /** Adds forty numbered posts to the channel 'long thread' (mw-f758y.35). */
  longThread?: boolean;
  /** Adds twenty-five channels with a post each, more than a phone's Channels list shows (mw-q6n8m0.7). */
  manyChannels?: boolean;
  /** Adds a live card, an update to it and an events record that ticks one of its items (mw-nqur1n.11). */
  liveCard?: boolean;
  /** Adds a live card sent three days ago, untouched since: archived (mw-v1uyku.1). */
  archivedCard?: boolean;
  /** The path this stand-in backend answers on, '/api' unless named: a second account's backend (mw-9rp4hu.5). */
  base?: string;
  /** Serves a second backend's own two channels in place of the fixture's messages (mw-9rp4hu.5). */
  otherChannels?: boolean;
  /** A whole view served in place of the fixture's (mw-ev7oyy.43: tests/support/live-shape-view.ts); `needs` and `beads` are added to it. */
  view?: View;
  /** The moment (ms) the view and the records are stamped from, for a spec that fixes the page's clock; the real clock's unless given (mw-06ggew.100). */
  now?: number;
}

export async function stubBackend(
  page: Page,
  governor: PrivateKey,
  voice?: { bytes: Uint8Array; mime: string; name?: string },
  extras: StubExtras = {},
): Promise<{ posted: string[] }> {
  const governorPub = governor.toPublicKey().toString();
  const now = extras.now ?? Date.now();
  const view = await sealDocument(JSON.stringify(withNeeds(extras.view ?? fixtureView(now), extras.needs, extras.beads)), MAYOR.toHex(), governorPub);
  let voiceAttachment: { hash: string; size: number; mime: string; name?: string } | undefined;
  let voiceCiphertext: Uint8Array | undefined;
  if (voice) {
    voiceCiphertext = encryptAttachment({ bytes: voice.bytes, senderPrivateKeyHex: governor.toHex(), recipientPublicKeyHex: MAYOR.toPublicKey().toString() });
    voiceAttachment = { hash: createHash('sha256').update(voiceCiphertext).digest('hex'), size: voice.bytes.length, mime: voice.mime, ...(voice.name ? { name: voice.name } : {}) };
  }
  const records = extras.otherChannels ? otherBackendRecords(governor, now) : fixtureRecords(governor, now, voiceAttachment);
  const base = extras.base ?? '/api';
  if (extras.longOptions) records.push(...longOptionRecords(governor, now, records.length));
  if (extras.longTokens) records.push(...longTokenRecords(governor, now, records.length));
  if (extras.longLink) records.push(...longLinkRecords(governor, now, records.length));
  if (extras.longThread) records.push(...longThreadRecords(governor, now, records.length));
  if (extras.manyChannels) records.push(...manyChannelRecords(governor, now, records.length));
  if (extras.liveCard) records.push(...liveCardRecords(governor, now, records.length));
  if (extras.archivedCard) records.push(...archivedCardRecords(governor, now, records.length));
  const posted: string[] = [];
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

  await page.route(`**${base}/challenge`, (route) => json(route, { nonce: 'a'.repeat(64) }));
  await page.route(`**${base}/me`, (route) =>
    json(route, {
      pubkey: governorPub,
      mayor: MAYOR.toPublicKey().toString(),
      network: 'testnet',
      features: ['direct', 'events', 'view', 'beads', 'me'],
      ...(extras.collections ? { collections: extras.collections } : {}),
    }),
  );
  await page.route(`**${base}/utxos/**`, (route) =>
    json(route, { utxos: extras.utxoSatoshis ? [{ txid: 'a'.repeat(64), vout: 0, satoshis: extras.utxoSatoshis, height: 100 }] : [] }),
  );
  await page.route(new RegExp(`${base}/view(\\?|$)`), (route) => route.fulfill({ status: 200, contentType: 'text/plain', headers: { ETag: '"fixture"' }, body: view }));
  await page.route(`**${base}/events`, (route) =>
    route.fulfill({ status: 200, contentType: 'text/event-stream', body: `event: hello\ndata: {"head": ${records.length}, "view": "\\"fixture\\""}\n\n` }),
  );
  await page.route(`**${base}/messages**`, async (route) => {
    if (route.request().method() === 'POST') {
      posted.push(route.request().postData() ?? '');
      return json(route, { txid: `direct:${'e'.repeat(64)}`, seq: records.length + posted.length }, 201);
    }
    return json(route, { records, next: records.length });
  });
  await page.route(`**${base}/beads/**`, async (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop() ?? '');
    const added = extras.beads?.find((bead) => bead.id === id);
    const detail = fixtureDetail(id, now) ?? (added ? { v: 2 as const, ...added, blocks: [], children: [], description: extras.descriptions?.[id] ?? '', acceptance: '', comments: [] } : undefined);
    if (!detail) return json(route, { error: 'no such bead' }, 404);
    if (extras.longTokens) detail.comments.push(...longTokenComments(id, now));
    return route.fulfill({ status: 200, contentType: 'text/plain', body: await sealDocument(JSON.stringify(detail), MAYOR.toHex(), governorPub) });
  });
  await page.route(`**${base}/blobs/**`, (route) =>
    voiceCiphertext && route.request().url().endsWith(`${base}/blobs/${voiceAttachment?.hash}`) ? route.fulfill({ status: 200, contentType: 'application/octet-stream', body: Buffer.from(voiceCiphertext) }) : json(route, { error: 'expired' }, 404),
  );
  await page.route('**/snapshot', (route) => route.fulfill({ status: 404, body: 'not found' }));
  return { posted };
}
