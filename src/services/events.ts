// src/services/events.ts — the factory's events (docs/protocol.md §22) on this phone
// (mw-jrx0s.7). The message sync hands back each `events` record's batch; this keeps
// every event once by seq, applies the ones past the cursor in seq order to the stored
// view (so Needs you and the Map re-render through their live queries), fetches the view
// again at once only on a gap or a batch it cannot apply, and within a quarter of an hour
// when an event names something only the home builds (mw-7dige5.5), or at the home's next `view` event when that something is a card (mw-ev7oyy.39), adds a new bead from its own detail (mw-ev7oyy.37), and tells each
// useEvents subscriber of the events it asked for.
import { useMemo, useSyncExternalStore } from 'react';
import { activeAccountDbId, type AnswerRow } from '../data/db';
import { answersRepo, eventsRepo, messagesRepo, viewRepo } from '../data/repositories';
import { addBead, applyBeadDetail, projectEvents, type AddedBead, type EventBatch, type FactoryEvent, type Projection } from '../model/events';
import { decodeView } from '../model/view';
import { activeBackendUrl } from './accounts';
import { fetchBeadDetail } from './beads';
import { syncMessages } from './inbox';
import { decodeQuestion, decodeReply, type QuestionBody } from './questions';
import { expectHomeView, refreshView, VIEW_BEHIND_INTERVAL_MS } from './view';

export interface ProjectedBatches {
  /** The events applied, in seq order: those past the cursor, each once. */
  applied: FactoryEvent[];
  /** A gap in the seqs, no view to project onto, or an event the copy cannot follow: fetch the view now. */
  refetch: boolean;
  /** Whether that is a gap in the seqs. */
  gap: boolean;
  /** An event named something only the home builds (a hold, a landing, a story closed): the view is fetched
   * once VIEW_BEHIND_INTERVAL_MS has passed since the last full fetch, not now. */
  behind: boolean;
  /** Part of `behind`: a card the home is about to build (a hold, a landing, a story closed, a reopening): the view is
   * asked for when the home next publishes it, through the one-a-minute throttle (mw-ev7oyy.39). */
  cards: boolean;
  /** Beads whose detail (§12) holds what an event named but did not carry. */
  details: string[];
  /** Beads the copy does not hold that an event named as new: their detail brings them in (mw-ev7oyy.37). */
  fresh: string[];
}

async function questionsAndAnswers(events: FactoryEvent[], accountId: string): Promise<{ questions: Map<string, QuestionBody>; answers: Map<string, string> }> {
  const questions = new Map<string, QuestionBody>();
  const answers = new Map<string, string>();
  // The answers he sent, by txid (the first of any txid wins): one look per answered-card event, not a walk of every answer sent (mw-gq6.719).
  const sent = new Map<string, AnswerRow>();
  if (events.some((e) => e.kind === 'card_answered')) for (const row of await answersRepo.getAll(accountId)) if (!sent.has(row.txid)) sent.set(row.txid, row);
  for (const event of events) {
    if (!event.detail) continue;
    if (event.kind === 'card_asked') {
      const row = await messagesRepo.getByTxid(event.detail, accountId);
      const body = row?.plaintext ? decodeQuestion(row.plaintext) : undefined;
      if (body) questions.set(event.detail, body);
    } else if (event.kind === 'card_answered') {
      const mine = sent.get(event.detail);
      const row = mine ? undefined : await messagesRepo.getByTxid(event.detail, accountId);
      const answer = mine?.answer ?? (row?.plaintext ? decodeReply(row.plaintext)?.answer : undefined);
      if (answer !== undefined) answers.set(event.detail, answer);
    }
  }
  return { questions, answers };
}

/** Applies `events` (in the order given) to the stored view; `refetch` and `details` as projectEvents says. */
async function applyToView(events: FactoryEvent[], accountId: string): Promise<{ held: boolean; projection: Projection | undefined }> {
  const { questions, answers } = await questionsAndAnswers(events, accountId);
  let projection: Projection | undefined;
  const held = await viewRepo.update((plaintext) => {
    try {
      projection = projectEvents(decodeView(plaintext), events, { question: (txid) => questions.get(txid), answer: (txid) => answers.get(txid) });
    } catch {
      return undefined;
    }
    return JSON.stringify(projection.view);
  }, accountId);
  return { held: Boolean(held), projection: projection as Projection | undefined };
}

/** Keeps each batch's events once by seq and applies those past the cursor to the stored
 * view, in seq order, whatever order the batches came in; moves the cursor to the last.
 * An emergency batch (§22) goes first: it is kept and applied, and heard, before any other
 * batch, out of seq order if need be; its seqs are recorded so the ordinary pass, which
 * still moves the cursor over them, does not apply them a second time. */
export async function projectBatches(batches: EventBatch[], accountId = activeAccountDbId()): Promise<ProjectedBatches> {
  // What the screens hear is the active account's: the batches of one since left are kept and applied, and told to no one.
  const publish = (events: FactoryEvent[]) => {
    if (accountId === activeAccountDbId()) publishEvents(events);
  };
  const none: ProjectedBatches = { applied: [], refetch: false, gap: false, behind: false, cards: false, details: [], fresh: [] };
  if (batches.length === 0) return none;
  const cursor = await eventsRepo.cursor(accountId);
  const result: ProjectedBatches = { applied: [], refetch: false, gap: false, behind: false, cards: false, details: [], fresh: [] };
  const merge = (applied: FactoryEvent[], held: boolean, projection: Projection | undefined) => {
    result.applied.push(...applied);
    result.refetch = result.refetch || !held || !projection || projection.refetch;
    result.behind = result.behind || Boolean(projection?.behind);
    result.cards = result.cards || Boolean(projection?.cards);
    for (const id of projection?.details ?? []) if (!result.details.includes(id)) result.details.push(id);
    for (const id of projection?.fresh ?? []) if (!result.fresh.includes(id)) result.fresh.push(id);
  };

  const emergency = batches.filter((batch) => batch.lane === 'emergency');
  const early = await eventsRepo.early(accountId);
  if (emergency.length > 0) {
    const fresh = await eventsRepo.addNew(emergency.flatMap((batch) => batch.events), accountId);
    if (fresh.length > 0) {
      const { held, projection } = await applyToView(fresh, accountId);
      for (const event of fresh) if (event.seq > cursor) early.add(event.seq);
      await eventsRepo.setEarly(early, accountId);
      publish(fresh);
      merge(fresh, held, projection);
    }
  }

  for (const batch of [...batches].filter((b) => b.lane !== 'emergency').sort((a, b) => a.from - b.from)) await eventsRepo.addNew(batch.events, accountId);
  const pending = await eventsRepo.after(cursor, accountId);
  if (pending.length === 0) return result.applied.length > 0 ? result : none;

  // A gap: the next event held is not the one after the cursor, or the seqs jump. The
  // events are applied all the same; the view fetched after them fills in what was missed.
  const gap = pending.some((event, i) => event.seq !== (i === 0 ? cursor : pending[i - 1].seq) + 1);
  const ordinary = pending.filter((event) => !early.has(event.seq));
  if (ordinary.length > 0) {
    const { held, projection } = await applyToView(ordinary, accountId);
    publish(ordinary);
    merge(ordinary, held, projection);
  }
  const last = pending[pending.length - 1].seq;
  await eventsRepo.setCursor(last, accountId);
  if (early.size > 0) await eventsRepo.setEarly([...early].filter((seq) => seq > last), accountId);
  result.refetch = result.refetch || gap;
  result.gap = gap;
  return result;
}

export interface SyncEventsOptions {
  publicKeyHex: string;
  unlockedKey: Uint8Array;
  mayorKey?: string;
  /** Whether the backend serves /api/view (§15's features). */
  live: boolean;
  apiBase?: string;
  fetchImpl?: typeof fetch;
  /** The view fetch goes through the throttle's window (a tap on a Refresh button). */
  forceView?: boolean;
  /** Aborted when the sync is cut off (src/services/live.ts): its requests stop, and it projects nothing more. */
  signal?: AbortSignal;
  /** The account the sync is for: the active one when the call is made, unless named. */
  accountId?: string;
}

/** The message sync with its events projected: pages the records past the cursor,
 * applies their events, fetches each bead's detail an event asked for, and the view
 * when the events call for it: now on a gap or a batch it cannot apply, within
 * VIEW_BEHIND_INTERVAL_MS of the last fetch when they name something only the home
 * builds, a new bead could not be placed or a detail could not be had. Resolves whether the view was fetched now. */
export async function syncMessagesAndEvents(options: SyncEventsOptions): Promise<{ applied: number; refetched: boolean }> {
  const { publicKeyHex, unlockedKey: key, mayorKey, live, fetchImpl, forceView, signal } = options;
  const accountId = options.accountId ?? activeAccountDbId();
  const apiBase = options.apiBase ?? activeBackendUrl();
  const { events } = await syncMessages({ publicKeyHex, unlockedKey: key, mayorKey, apiBase, fetchImpl, signal, accountId });
  signal?.throwIfAborted();
  const projected = await projectBatches(events, accountId);
  const refetch = projected.refetch;
  let behind = projected.behind;
  let cards = projected.cards;
  for (const id of projected.details) {
    try {
      const fetched = await fetchBeadDetail(id, { key, mayorKey, apiBase, fetchImpl, accountId });
      if (fetched.status === 'ok') await viewRepo.update((plaintext) => JSON.stringify(applyBeadDetail(decodeView(plaintext), fetched.detail)), accountId);
      else behind = true;
    } catch {
      behind = true;
    }
  }
  // A bead filed (or reopened from outside the copy) is added from its own small detail, so its card shows within the minute
  // rather than when the 15-minute window ends; one the copy cannot place, or cannot fetch, is left for that window.
  for (const id of projected.fresh) {
    try {
      const fetched = await fetchBeadDetail(id, { key, mayorKey, apiBase, fetchImpl, accountId });
      if (fetched.status !== 'ok') {
        behind = true;
        continue;
      }
      const result: { added?: AddedBead } = {};
      await viewRepo.update((plaintext) => {
        result.added = addBead(decodeView(plaintext), fetched.detail);
        return result.added.added ? JSON.stringify(result.added.view) : undefined;
      }, accountId);
      if (!result.added?.added || result.added.behind) behind = true;
      if (result.added?.behind) cards = true;
    } catch {
      behind = true;
    }
  }
  const view = { key, mayorKey, live, apiBase, fetchImpl, accountId };
  if (forceView) await refreshView({ ...view, why: 'refresh', force: true });
  else if (refetch) await refreshView({ ...view, why: projected.gap ? 'gap' : 'unapplied' });
  else {
    // What only the home builds is asked for when the home next publishes the view, within the minute (the card the events named);
    // the quarter-hour window stays for the rest, and for a card whose view does not arrive.
    if (behind) await refreshView({ ...view, why: 'behind', within: VIEW_BEHIND_INTERVAL_MS });
    if (cards) expectHomeView({ ...view, why: 'card' });
  }
  return { applied: projected.applied.length, refetched: refetch || Boolean(forceView) };
}

/** What a screen listens for: events of these kinds about these beads, naming these
 * details (a `bead_changed`'s `comment`, say). Any left out (or empty) matches every one. */
export interface EventFilter {
  kinds?: readonly string[];
  beads?: readonly string[];
  details?: readonly string[];
}

const subscribers = new Set<{ filter: EventFilter; listener: (event: FactoryEvent) => void }>();

function matches(filter: EventFilter, event: FactoryEvent): boolean {
  return (
    (!filter.kinds?.length || filter.kinds.includes(event.kind)) &&
    (!filter.beads?.length || filter.beads.includes(event.bead)) &&
    (!filter.details?.length || filter.details.includes(event.detail))
  );
}

/** Calls `listener` with the newest matching event of each applied batch; resolves to the unsubscribe. */
export function subscribeEvents(filter: EventFilter, listener: (event: FactoryEvent) => void): () => void {
  const entry = { filter, listener };
  subscribers.add(entry);
  return () => subscribers.delete(entry);
}

/** Tells every subscriber whose kinds and beads match: once per call, with the newest match. */
export function publishEvents(events: FactoryEvent[]): void {
  for (const { filter, listener } of [...subscribers]) {
    const match = [...events].reverse().find((event) => matches(filter, event));
    if (match) listener(match);
  }
}

interface EventStore {
  subscribe(notify: () => void): () => void;
  get(): FactoryEvent | undefined;
}

/** One screen's subscription, as useSyncExternalStore reads it: the newest match it has heard. */
function eventStore(filter: EventFilter): EventStore {
  let last: FactoryEvent | undefined;
  return {
    subscribe: (notify) =>
      subscribeEvents(filter, (event) => {
        last = event;
        notify();
      }),
    get: () => last,
  };
}

/** The newest applied event of these kinds about these beads since the screen mounted,
 * re-rendering only when one arrives: the subscription every screen reads. */
export function useEvents(filter: EventFilter): FactoryEvent | undefined {
  const kinds = JSON.stringify(filter.kinds ?? []);
  const beads = JSON.stringify(filter.beads ?? []);
  const details = JSON.stringify(filter.details ?? []);
  const store = useMemo(
    () => eventStore({ kinds: JSON.parse(kinds) as string[], beads: JSON.parse(beads) as string[], details: JSON.parse(details) as string[] }),
    [kinds, beads, details],
  );
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
