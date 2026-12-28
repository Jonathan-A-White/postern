// src/cockpit/hooks.ts — how screens read the cockpit's data: straight from
// Dexie through live queries, so whatever src/services/live.ts writes (a new
// message, a changed view) re-renders every screen showing it, with no screen
// fetching on its own.
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { liveQuery } from 'dexie';
import type { AnswerRow, ArchiveChoices, BeadDetailRow, CardRow, EventRow, MessageRow, OutboxRow, ViewRow } from '../data/db';
import { answersRepo, bannerMsLeft, beadDetailsRepo, cardsRepo, eventsRepo, messagesRepo, outboxRepo, settingsRepo, viewRepo } from '../data/repositories';
import { liveCard, type LiveCard } from '../model/cards';
import { splitArchive } from '../model/cardArchive';
import { useNow } from '../ui/useNow';
import { decodeBeadDetail, decodeView, type BeadComment, type BeadDetail } from '../model/view';
import { indexView, type ViewIndex } from '../model/tree';
import { getKey, onKeyChange, lockRefused } from '../services/keySession';
import { fetchBeadDetail } from '../services/beads';
import { threadKey } from '../services/threads';
import { getLiveState, useLive, type LiveState } from '../services/live';
import { useEvents } from '../services/events';
import { recallRead, rememberRead } from './lastKnown';

/** A live query over Dexie. With `remember` (a name for what is read, unique to its deps) the result is also kept
 * in memory (lastKnown.ts), and a screen that mounts, or a name that changes, shows it until its own first read arrives. */
export function useLiveQuery<T>(query: () => Promise<T>, deps: unknown[], initial: T, remember?: string): T {
  const [value, setValue] = useState<T>(initial);
  useEffect(() => {
    const subscription = liveQuery(query).subscribe({
      next: (next) => {
        if (remember !== undefined) rememberRead(remember, next);
        setValue(next);
      },
      error: () => undefined,
    });
    return () => subscription.unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  const known = remember !== undefined ? recallRead<T>(remember) : undefined;
  return known?.known ? (known.value as T) : value;
}

/** The unlocked key, re-rendering when it is set, dropped or lapses. */
export function useUnlockedKey(): Uint8Array | null {
  return useSyncExternalStore(onKeyChange, getKey, getKey);
}

/** True while the last Lock is one the phone would not write (src/services/keySession.ts). */
export function useLockRefused(): boolean {
  return useSyncExternalStore(onKeyChange, lockRefused, lockRefused);
}

export interface ViewState {
  index: ViewIndex;
  fetchedAt: number;
  source: 'live' | 'snapshot';
}

/** One live query shared by every reader of it (mw-ev7oyy.43): Needs you's cards each read the view, the
 * answers and the outbox, and 264 cards of a query each froze his phone. With `remember` the read is also kept
 * in lastKnown.ts under that name, as useLiveQuery's are. Undefined until the first read arrives. */
function sharedRead<T>(query: () => Promise<T>, remember?: string): { subscribe: (listener: () => void) => () => void; snapshot: () => T | undefined } {
  const listeners = new Set<() => void>();
  let subscription: { unsubscribe(): void } | undefined;
  let latest: T | undefined;
  return {
    subscribe(listener) {
      listeners.add(listener);
      subscription ??= liveQuery(query).subscribe({
        next: (next) => {
          if (remember !== undefined) rememberRead(remember, next);
          latest = next;
          for (const tell of [...listeners]) tell();
        },
        error: () => undefined,
      });
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        subscription?.unsubscribe();
        subscription = undefined;
        latest = undefined;
      };
    },
    snapshot() {
      const known = remember !== undefined ? recallRead<T>(remember) : undefined;
      return known?.known ? known.value : latest;
    },
  };
}

// The stored view is decoded once, whoever reads it (mw-ev7oyy.43): a decode of the live view (1252 beads, 2 MB)
// is tens of ms, and every card on Needs you read it three times or more, each its own decode.
type ViewRead = ViewRow | null | undefined;
const storedView = sharedRead<ViewRow | null>(() => viewRepo.get().then((r) => r ?? null), 'view');
let decodedText: { plaintext: string; index: ViewIndex | null } | undefined;
let viewState: { row: ViewRead; state: ViewState | null | undefined } = { row: undefined, state: undefined };

function indexOf(plaintext: string): ViewIndex | null {
  if (decodedText?.plaintext !== plaintext) {
    let index: ViewIndex | null;
    try {
      index = indexView(decodeView(plaintext));
    } catch {
      index = null;
    }
    decodedText = { plaintext, index };
  }
  return decodedText.index;
}

function viewSnapshot(): ViewState | null | undefined {
  const row = storedView.snapshot();
  if (row !== viewState.row) viewState = { row, state: row ? stateOf(row) : row };
  return viewState.state;
}

function stateOf(row: ViewRow): ViewState | null {
  const index = indexOf(row.plaintext);
  return index ? { index, fetchedAt: row.fetchedAt, source: row.source } : null;
}

/** The stored view as a walkable tree; undefined until the first one arrives. */
export function useViewIndex(): ViewState | undefined | null {
  return useSyncExternalStore(storedView.subscribe, viewSnapshot, viewSnapshot);
}

const titlesByIndex = new WeakMap<ViewIndex, ReadonlyMap<string, string>>();
const NO_TITLES: ReadonlyMap<string, string> = new Map();

/** Every bead's title by id, for the speaker to say a bead's title in place of its id (mw-gq6.224). */
export function useBeadTitles(): ReadonlyMap<string, string> {
  const index = useViewIndex()?.index;
  if (!index) return NO_TITLES;
  let titles = titlesByIndex.get(index);
  if (!titles) {
    titles = new Map([...index.byId].map(([id, bead]) => [id, bead.title]));
    titlesByIndex.set(index, titles);
  }
  return titles;
}

/** The newest emergency event (§22) he has not tapped away and that is not over; undefined when there is none.
 * An information emergency leaves by itself ten minutes after its time (mw-gq6.277), so the query runs again then. */
export function useEmergency(): EventRow | undefined {
  const [again, setAgain] = useState(0);
  const emergency = useLiveQuery(() => eventsRepo.latestEmergency(), [again], undefined, 'emergency');
  useEffect(() => {
    const left = emergency ? bannerMsLeft(emergency) : undefined;
    if (left === undefined) return;
    const timer = setTimeout(() => setAgain((n) => n + 1), Math.max(left, 0) + 100);
    return () => clearTimeout(timer);
  }, [emergency]);
  return emergency;
}

/** The emergency events held, newest first, for the Emergency screen. */
export function useRecentEmergencies(limit = 20): EventRow[] | undefined {
  return useLiveQuery(() => eventsRepo.recentEmergencies(limit), [limit], undefined as EventRow[] | undefined, `emergencies:${limit}`);
}

/** How many emergency events are still open (above the cleared mark); 0 until they have been read. */
export function useEmergencyCount(): number {
  return useLiveQuery(() => eventsRepo.emergencyCount(), [], 0);
}

/** Every stored message, oldest first. */
export function useMessages(): MessageRow[] {
  return useLiveQuery(() => messagesRepo.getAllOldestFirst(), [], [] as MessageRow[], 'messages');
}

/** Every stored message, cards and card updates included (no list shows those): what a tapped notification follows a reply's `re` chain through. */
export function useStoredMessages(): MessageRow[] {
  return useLiveQuery(() => messagesRepo.getAllStored(), [], [] as MessageRow[]);
}

/** The Talk line's turns, oldest first (class `talk`, docs/protocol.md §20); undefined until they have been read. */
export function useTalkTurns(): MessageRow[] | undefined {
  return useLiveQuery(() => messagesRepo.talkTurns(), [], undefined as MessageRow[] | undefined);
}

/** The ring he last opened the Talk line from (docs/protocol.md §21), or undefined. */
export function useAnsweredRing(): string | undefined {
  return useLiveQuery(() => settingsRepo.get('answeredRing').then((value) => (typeof value === 'string' ? value : undefined)), [], undefined as string | undefined);
}

/** The call records and Talk-line turns, oldest first (docs/protocol.md §21): what says whether a Call me has been answered. */
export function useCallLine(): MessageRow[] {
  return useLiveQuery(() => messagesRepo.callLine(), [], [] as MessageRow[]);
}

const NO_MESSAGES: MessageRow[] = [];

/** One thread's messages, oldest first; null reads none (undefined is the Factory thread). `held` are the
 * messages the screen already has in memory: until the first read of this thread arrives they are what shows,
 * so an opened channel is never painted empty while the phone holds its posts. */
export function useThreadMessages(threadKey: string | undefined | null, held?: readonly MessageRow[]): MessageRow[] {
  return useThreadRows(threadKey, held).rows;
}

/** How long a thread's failed local read waits before it is tried again (mw-gq6.901). */
export const THREAD_READ_RETRY_MS = 2000;

/** useThreadMessages with whether the phone's own read of the thread has answered: until it has, an empty list is not yet "nothing".
 * A read that failed (a Dexie error ends a live query for good) is `failed` and is tried again after THREAD_READ_RETRY_MS. */
function useThreadRows(threadKey: string | undefined | null, held?: readonly MessageRow[]): { rows: MessageRow[]; answered: boolean; failed: boolean } {
  const [read, setRead] = useState<{ threadKey: string | undefined | null; rows: MessageRow[] } | undefined>(undefined);
  const [failedKey, setFailedKey] = useState<{ threadKey: string | undefined | null } | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let retry: ReturnType<typeof setTimeout> | undefined;
    const subscription = liveQuery(() => (threadKey === null ? Promise.resolve(NO_MESSAGES) : messagesRepo.inThread(threadKey)).then((rows) => ({ threadKey, rows }))).subscribe({
      next: (next) => {
        setFailedKey(undefined);
        setRead(next);
      },
      error: () => {
        setFailedKey({ threadKey });
        retry = setTimeout(() => setAttempt((n) => n + 1), THREAD_READ_RETRY_MS);
      },
    });
    return () => {
      subscription.unsubscribe();
      if (retry !== undefined) clearTimeout(retry);
    };
  }, [threadKey, attempt]);
  const seed = useMemo(() => (held && threadKey !== null ? messagesRepo.heldInThread(held, threadKey) : NO_MESSAGES), [held, threadKey]);
  const answered = read !== undefined && read.threadKey === threadKey;
  const failed = !answered && failedKey !== undefined && failedKey.threadKey === threadKey;
  return { rows: answered ? read.rows : seed, answered, failed };
}

/** What a thread with no posts may say (mw-gq6.898): 'reading' until the phone has read its own copy and the backend has
 * answered a first sync this session, 'unreached' when that first sync failed and the backend has not answered since,
 * 'failed' when the phone's own read failed (it is tried again every THREAD_READ_RETRY_MS), 'empty' once both are true. With no live line at all (idle, unlicensed) there is nothing to wait for. */
export type ThreadRead = 'reading' | 'unreached' | 'empty' | 'failed';

export function useThreadRead(threadKey: string | undefined | null, held?: readonly MessageRow[]): { rows: MessageRow[]; read: ThreadRead } {
  const { rows, answered, failed } = useThreadRows(threadKey, held);
  const live = useLive();
  return { rows, read: failed ? 'failed' : threadReadOf(answered, live) };
}

export function threadReadOf(localAnswered: boolean, live: LiveState): ThreadRead {
  if (!localAnswered) return 'reading';
  if (live.status === 'idle' || live.status === 'unlicensed' || (live.answered ?? 0) > 0) return 'empty';
  return live.error !== undefined || live.status === 'offline' ? 'unreached' : 'reading';
}

/** Every live card (§24) as it now reads, newest first. */
export function useCards(): LiveCard[] {
  const rows = useLiveQuery(() => cardsRepo.getAll(), [], [] as CardRow[], 'cards');
  return useMemo(() => rows.map(liveCard).filter((card): card is LiveCard => card !== undefined).sort((a, b) => b.sentAt - a.sentAt), [rows]);
}

/** The live card a reply thread is rooted at, with the txids of its updates (a reply to an update answers the card), or undefined when `txid` names no card held. */
export function useCardRoot(txid: string | undefined): { card: LiveCard; updates: string[] } | undefined {
  const rows = useLiveQuery(() => cardsRepo.getAll(), [], [] as CardRow[], 'cards');
  return useMemo(() => {
    const row = txid === undefined ? undefined : rows.find((held) => held.id.toLowerCase() === txid.toLowerCase());
    const card = row && liveCard(row);
    return row && card ? { card, updates: row.updates.map((update) => update.txid) } : undefined;
  }, [rows, txid]);
}

/** The live cards split at 48 h untouched (mw-v1uyku.1): the fresh ones for Needs you, the archived ones newest touch first.
 * A message that names one of a card's beads counts as a touch. Nothing is deleted. `answered` is whether the phone has read
 * both its cards and its messages: until it has, the lists are empty because nothing was read, not because nothing is held
 * (mw-gq6.909), so a screen's empty line waits for it. */
export function useCardArchiveRead(): { fresh: LiveCard[]; archived: LiveCard[]; answered: boolean } {
  const rows = useLiveQuery(() => cardsRepo.getAll(), [], undefined as CardRow[] | undefined, 'cards');
  const messages = useLiveQuery(() => messagesRepo.getAllOldestFirst(), [], undefined as MessageRow[] | undefined, 'messages');
  const at = useNow(60_000);
  const cards = useMemo(() => (rows ?? []).map(liveCard).filter((card): card is LiveCard => card !== undefined).sort((a, b) => b.sentAt - a.sentAt), [rows]);
  const split = useMemo(() => splitArchive(cards, messages ?? NO_MESSAGES, at), [cards, messages, at]);
  return { ...split, answered: rows !== undefined && messages !== undefined };
}

/** useCardArchiveRead without whether it has answered: empty until the phone has read. */
export function useCardArchive(): { fresh: LiveCard[]; archived: LiveCard[] } {
  return useCardArchiveRead();
}

/** What he archived or brought back by hand in Talk, on this device. */
export function useThreadArchive(): ArchiveChoices {
  return useLiveQuery(() => settingsRepo.getThreadArchive(), [], {} as ArchiveChoices, 'threadArchive');
}

const storedAnswers = sharedRead(() => answersRepo.getAll(), 'answers');
const NO_ANSWERS: AnswerRow[] = [];

/** Every answer and action he has sent, for settling the Needs-you queue at once. */
export function useAnswers(): AnswerRow[] {
  return useSyncExternalStore(storedAnswers.subscribe, storedAnswers.snapshot, storedAnswers.snapshot) ?? NO_ANSWERS;
}

/** Everything he did that has not yet been seen coming back (mw-jrx0s.10): pending and sent rows, oldest first. */
const NO_NOTES: Record<string, string> = {};

/** The 'Recorded for after 21:00' notes of his sent messages, by txid. */
export function useRecordedNotes(): Record<string, string> {
  return useLiveQuery(() => settingsRepo.getRecordedNotes(), [], NO_NOTES);
}

const openOutbox = sharedRead(() => outboxRepo.open());
const NO_OUTBOX: OutboxRow[] = [];

export function useOutbox(): OutboxRow[] {
  return useSyncExternalStore(openOutbox.subscribe, openOutbox.snapshot, openOutbox.snapshot) ?? NO_OUTBOX;
}

/** A To do hand edit (§13 todo_*) and the seq of the event that echoed it, undefined while none has. */
export interface TodoRow {
  row: OutboxRow;
  echoSeq?: number;
}

/** Every To do hand edit he has queued or sent, oldest first. */
export function useTodoRows(): TodoRow[] {
  return useLiveQuery(
    async () => {
      const rows = await outboxRepo.todoActions();
      return Promise.all(rows.map(async (row) => ({ row, echoSeq: row.txid ? await eventsRepo.seqOfDetail(row.txid) : undefined })));
    },
    [],
    [] as TodoRow[],
  );
}

export type DetailStatus = 'idle' | 'loading' | 'ok' | 'missing' | 'unsupported' | 'error';

/** One bead's full detail: the stored copy at once, then a fresh fetch. */
export function useBeadDetail(id: string | undefined): { detail?: BeadDetail; status: DetailStatus; error?: string; refresh: () => void } {
  const key = useUnlockedKey();
  const stored = useLiveQuery<BeadDetailRow | null>(() => (id ? beadDetailsRepo.get(id).then((r) => r ?? null) : Promise.resolve(null)), [id], null, `beadDetail:${id ?? ''}`);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ token: string; status: DetailStatus; error?: string }>();
  const token = `${id ?? ''}|${attempt}`;
  // A comment added to this bead (§22): its text is in the bead's detail alone, so the open page fetches it again, in
  // place (the status stays as it was, so the page does not flash a spinner). A message needs no fetch: it is in the thread's records.
  const commented = useEvents({ kinds: ['bead_changed'], beads: [id ?? ''], details: ['comment'] })?.seq ?? 0;

  useEffect(() => {
    if (!key || !id) return;
    let cancelled = false;
    fetchBeadDetail(id, { key, mayorKey: getLiveState().mayorKey })
      .then((fetched) => {
        if (!cancelled) setResult({ token, status: fetched.status });
      })
      .catch((err: unknown) => {
        if (!cancelled) setResult({ token, status: 'error', error: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      cancelled = true;
    };
  }, [id, key, token, commented]);

  const detail = useMemo(() => {
    if (!stored) return undefined;
    try {
      return decodeBeadDetail(stored.plaintext);
    } catch {
      return undefined;
    }
  }, [stored]);

  const status: DetailStatus = !id || !key ? 'idle' : result?.token === token ? result.status : 'loading';
  return { detail, status, error: result?.token === token ? result.error : undefined, refresh: () => setAttempt((n) => n + 1) };
}

/** The stored comments of one bead (its detail, whenever this phone last fetched it): none until it has been. */
export function useStoredComments(id: string): BeadComment[] {
  const row = useLiveQuery<BeadDetailRow | null>(() => (id ? beadDetailsRepo.get(id).then((r) => r ?? null) : Promise.resolve(null)), [id], null, `beadDetail:${id ?? ''}`);
  return useMemo(() => {
    if (!row) return [];
    try {
      return decodeBeadDetail(row.plaintext).comments;
    } catch {
      return [];
    }
  }, [row]);
}

/** The stored comments of every bead whose detail this phone holds, by its thread key
 * ('bead:<id>'): the same comments useBeadDetail hands a thread screen. */
export function useBeadComments(): ReadonlyMap<string, BeadComment[]> {
  const rows = useLiveQuery(() => beadDetailsRepo.getAll(), [], [] as BeadDetailRow[], 'beadDetails');
  return useMemo(() => {
    const byThread = new Map<string, BeadComment[]>();
    for (const row of rows) {
      try {
        byThread.set(threadKey({ bead: row.id }) as string, decodeBeadDetail(row.plaintext).comments);
      } catch {
        // an undecodable copy shows no comments, as useBeadDetail does
      }
    }
    return byThread;
  }, [rows]);
}

/** Whether the viewport is wide enough for two panes (the `lg` breakpoint). */
export function useWide(): boolean {
  const query = '(min-width: 1024px)';
  const get = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false);
  return useSyncExternalStore(
    (listener) => {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => undefined;
      const list = window.matchMedia(query);
      list.addEventListener?.('change', listener);
      return () => list.removeEventListener?.('change', listener);
    },
    get,
    () => false,
  );
}
