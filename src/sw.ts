/// <reference lib="webworker" />
// src/sw.ts — the service worker, built by vite-plugin-pwa's injectManifest
// strategy (vite.config.ts) so it can import the same TypeScript modules the
// app uses. Three jobs (plans/0021):
//  - a push shows a notification per docs/protocol.md's `class`
//    (src/push/classOptions.ts) with his per-class switches, using the push's
//    own title and body when the backend sends them (docs/api.md);
//  - ...unless a focused, visible window already shows that message's channel or
//    thread (it is asked, and has 3 s to say so), and a notification is closed once
//    the app has shown its message (mw-gq6.166);
//  - a tap lands at what the push is about (the bead's thread for a message or a
//    decision, the alarm itself for a watchdog alarm; src/push/tapTarget.ts), in
//    the open app if there is one;
//  - a To do card's reminder (class reminder) follows his Reminders setting, not the per-class switches (src/push/reminder.ts);
//  - the Mayor's ring (class call, docs/protocol.md §21) rings like an incoming call:
//    Answer opens the Talk line, Later leaves a missed call on it (src/push/classOptions.ts);
//  - the Mayor's talk answer (class talk, docs/protocol.md §20) is pushed with no words in it: the
//    notification says only that the Mayor answered, unless a window already shows the app, and a tap opens the Talk line;
//  - a message's notification shows without sound or buzz while the Talk line is on his screen (mw-q6n8m0.2);
//  - an emergency events record (class events, docs/protocol.md §22) is pushed too, at once and until
//    dealt with (src/push/classOptions.ts); the app's banner shows what it was;
//  - each account has its own registration (src/push/accountScope.ts: the app's own is account 1's, every other is
//    push-only), so a push is shown from the database of the account its registration belongs to (mw-9rp4hu.23);
//  - files shared from another app (the manifest's share_target) are parked in
//    IndexedDB and the app opens on the Share screen to place them.
import { addPlugins, precacheAndRoute } from 'workbox-precaching';
import { answerLimit, healPrecache, isGuardedAsset, serveAsset } from 'pwa-kit/worker-guard';
import { notificationSpecForClass, notificationSpecForEmergency, notificationSpecForRing, notificationSpecForTalkAnswer, quietedForTalk, type PushClass } from './push/classOptions';
import { notificationSpecForReminder } from './push/reminder';
import { resolveTapUrl, type TapData } from './push/tapTarget';
import { parseRoute } from './nav/route';
import { activateAccountDb, FIRST_ACCOUNT_ID } from './data/db';
import { accountForScope } from './push/accountScope';
import { settingsRepo } from './data/repositories/settings-repo';
import { sharesRepo } from './data/repositories/view-repo';

declare const self: ServiceWorkerGlobalScope;

// The account this registration belongs to: every read and write below goes to its database. The worker never runs
// loadAccounts, so without this every push would be account 1's.
const ACCOUNT_ID = accountForScope(self.registration?.scope);
activateAccountDb(ACCOUNT_ID);

// A script or stylesheet whose precached copy is not what its extension says (nginx once answered a
// missing one with the app page, mw-j0f2d.41) is never served from the precache. This listener comes
// BEFORE precacheAndRoute's own, which would otherwise answer first.
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method === 'GET' && url.origin === self.location.origin && isGuardedAsset(url.pathname)) {
    event.respondWith(serveAsset(event.request, self.caches));
  }
});

// ...and on activate, the entries already poisoned are fetched again and replaced, so a phone that
// holds one heals when this worker takes over, and it claims the open windows, so the page's
// controllerchange tells it the new build is in control (mw-yxwtth.1).
self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([healPrecache(self.caches), self.clients.claim()]));
});

// A push-only registration has no page of its own to serve, so it keeps no second copy of the app.
if (ACCOUNT_ID === FIRST_ACCOUNT_ID) {
  // Workbox's own fetches (at install, and for a precached file missing from the cache) are given up when no
  // answer has begun within 30 s: an open request keeps this worker busy, and a new one waits for it
  // (mw-mr4xgrw.139). Before precacheAndRoute, so that every one has the limit.
  addPlugins([answerLimit]);
  precacheAndRoute(self.__WB_MANIFEST);
}

interface PushPayload {
  class: PushClass | 'call' | 'events' | 'talk' | 'reminder';
  txid?: string;
  ts: number;
  title?: string;
  body?: string;
}

export const SHARE_TARGET_PATH = '/share-target';

/** How long a focused window has to say whether a pushed message is already on its screen. */
const SEEN_WAIT_MS = 3000;

interface SeenMessage {
  type?: string;
  txid?: string;
  seen?: boolean;
}

/** Callers waiting for a window's answer to their 'seen?'. */
const seenWaiters = new Set<(message: SeenMessage) => void>();

function isShowingTheApp(client: Client): boolean {
  const page = client as WindowClient;
  return page.focused === true && page.visibilityState === 'visible';
}

/** True when this window is on the Talk line, where a chime or buzz would break into his talk (mw-q6n8m0.2). */
function isOnTheTalkLine(client: Client): boolean {
  try {
    return parseRoute(new URL(client.url).search).view === 'line';
  } catch {
    return false;
  }
}

/** Asks these windows whether the message `txid` is on their screen; no answer in
 * SEEN_WAIT_MS, or only 'no' answers, is false. */
function askWhetherSeen(clients: readonly Client[], txid: string): Promise<boolean> {
  return new Promise((resolve) => {
    let noes = 0;
    const finish = (seen: boolean) => {
      clearTimeout(timer);
      seenWaiters.delete(waiter);
      resolve(seen);
    };
    const waiter = (message: SeenMessage) => {
      if (message.txid !== txid) return;
      if (message.seen !== false) finish(true);
      else if (++noes >= clients.length) finish(false);
    };
    const timer = setTimeout(() => finish(false), SEEN_WAIT_MS);
    seenWaiters.add(waiter);
    for (const client of clients) client.postMessage({ type: 'seen?', txid });
  });
}

/** Closes the notifications of the message `txid`, whatever their tag. */
async function closeNotificationsFor(txid: string): Promise<void> {
  for (const notification of await self.registration.getNotifications()) {
    if ((notification.data as TapData | undefined)?.txid === txid) notification.close();
  }
}

async function onPush(payload: PushPayload): Promise<void> {
  // A ring is a call, not a message on a screen: it always rings, whatever window is open.
  if (payload.class === 'call') {
    const ring = notificationSpecForRing(payload.txid ?? '', { title: payload.title, body: payload.body });
    await self.registration.showNotification(ring.title, ring.options);
    return;
  }
  // An emergency events record (§22) shows at once: the banner in an open app comes from the record, not from this push.
  if (payload.class === 'events') {
    const emergency = notificationSpecForEmergency(payload.txid ?? '', { title: payload.title });
    await self.registration.showNotification(emergency.title, emergency.options);
    return;
  }
  // A To do card's reminder: it has its own Reminders setting (src/push/reminder.ts), read here per push, and
  // shows whatever window is open, since the board in an open app does not say a time has come.
  if (payload.class === 'reminder') {
    const reminder = notificationSpecForReminder(payload.txid ?? '', await settingsRepo.getReminderSettings(), new Date(), { title: payload.title, body: payload.body });
    await self.registration.showNotification(reminder.title, reminder.options);
    return;
  }
  // The Mayor's talk answer (§20), pushed with no words: a page the browser has frozen cannot show
  // this itself. A window he is looking at speaks the answer already, so only then is it not shown.
  if (payload.class === 'talk') {
    const showing = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter(isShowingTheApp);
    if (showing.length > 0) return;
    const answered = notificationSpecForTalkAnswer();
    await self.registration.showNotification(answered.title, answered.options);
    return;
  }
  // A message already on a window he is looking at needs no notification, whatever its class.
  const showing = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter(isShowingTheApp);
  if (payload.txid) {
    if (showing.length > 0 && (await askWhetherSeen(showing, payload.txid))) {
      for (const client of showing) client.postMessage({ type: 'sync-inbox' });
      return;
    }
  }
  const settings = await settingsRepo.getNotificationSettings();
  const spec = notificationSpecForClass(payload.class, payload.txid ?? '', settings[payload.class], { title: payload.title, body: payload.body, ts: payload.ts });
  // While the Talk line is on his screen it shows without sound or buzz: no bell in the middle of a talk (mw-q6n8m0.2).
  const shown = showing.some(isOnTheTalkLine) ? quietedForTalk(spec) : spec;
  await self.registration.showNotification(shown.title, shown.options);
}

self.addEventListener('push', (event) => {
  if (!event.data) return;
  event.waitUntil(onPush(event.data.json() as PushPayload));
});

// The app answers a 'seen?' with {type:'seen', txid, seen}, and tells the worker
// {type:'seen', txid} when it has shown a message: that one closes its notification.
// A tap on its 'Update ready' banner sends {type:'SKIP_WAITING'}: this build takes over at once.
self.addEventListener('message', (event) => {
  const data = event.data as SeenMessage | undefined;
  if (data?.type === 'SKIP_WAITING') {
    void self.skipWaiting();
    return;
  }
  if (data?.type !== 'seen' || !data.txid) return;
  for (const waiter of [...seenWaiters]) waiter(data);
  if (data.seen !== false) event.waitUntil(closeNotificationsFor(data.txid));
});

/** Focuses an open window and sends it to `url` (and the account it is about, for the window to switch to), or opens one there. */
async function openAt(url: string): Promise<WindowClient | null | undefined> {
  const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clientList) {
    if ('focus' in client) {
      client.postMessage({ type: 'sync-inbox' });
      client.postMessage({ type: 'open', url, account: ACCOUNT_ID });
      return client.focus();
    }
  }
  return self.clients.openWindow(url);
}

/** His Later tap on a ring: an open window sends the record (the key is in the app; it is told the account, and keeps the tap for that account's next open if another is on screen); with none, the tap waits in this account's IndexedDB for the next open. */
async function putRingOff(ringTxid: string): Promise<void> {
  const [open] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (open) open.postMessage({ type: 'later', ring_txid: ringTxid, account: ACCOUNT_ID });
  else await settingsRepo.addPendingLater(ringTxid);
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data as TapData | undefined;
  if (data?.class === 'call' && event.action === 'later') {
    if (data.txid) event.waitUntil(putRingOff(data.txid));
    return;
  }
  // Answer, or a tap on the ring itself, opens the Talk line with the ring named; no thread is looked up for it.
  // An emergency opens the app at its own url, where the banner waits; a reminder opens the To do board.
  const ringUrl = data?.class === 'call' || data?.class === 'events' || data?.class === 'talk' || data?.class === 'reminder' ? data.url : undefined;
  event.waitUntil(ringUrl ? openAt(ringUrl) : resolveTapUrl(data).then(openAt));
});

async function parkShare(request: Request): Promise<Response> {
  const form = await request.formData();
  const files = await Promise.all(
    form
      .getAll('files')
      .filter((entry): entry is File => typeof entry !== 'string')
      .map(async (file) => ({ name: file.name, type: file.type, bytes: await file.arrayBuffer() })),
  );
  const text = ['title', 'text', 'url']
    .map((field) => form.get(field))
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
    .join('\n');
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await sharesRepo.put({ id, createdAt: Date.now(), text: text || undefined, files });
  return Response.redirect(`/?v=share&s=${encodeURIComponent(id)}`, 303);
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method === 'POST' && url.origin === self.location.origin && url.pathname === SHARE_TARGET_PATH) {
    event.respondWith(parkShare(event.request));
  }
});
