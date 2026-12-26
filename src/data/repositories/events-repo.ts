import { db, storeOf, type EventRow } from '../db';

/** The last event seq projected onto the view, in the settings table. */
const CURSOR_SETTING_KEY = 'events-cursor';

/** The seqs an emergency record applied ahead of the ordinary order (mw-jrx0s.13), so the ordinary pass skips them. */
const EARLY_SETTING_KEY = 'events-early';

/** The newest emergency seq he has tapped away: the banner shows only a later one. */
const CLEARED_SETTING_KEY = 'emergency-cleared';

/** How long an information emergency (its job done) stays in the banner: ten minutes from its time. */
export const INFORMATION_EMERGENCY_MS = 10 * 60 * 1000;

/** A seat_limited event's reset time (millwright's domain/events/seatlimited.go: "<seat> in <window> until
 * <RFC 3339>", then ": " and the harness's words): ms since the epoch, or undefined when it is no such event. */
function seatLimitedUntil(event: EventRow): number | undefined {
  if (event.kind !== 'seat_limited') return undefined;
  const fields = event.detail.split(': ')[0].trim().split(/\s+/);
  if (fields.length !== 5 || fields[1] !== 'in' || fields[3] !== 'until') return undefined;
  const until = Date.parse(fields[4]);
  return Number.isNaN(until) ? undefined : until;
}

/** An emergency whose job is done tells him something and needs nothing of him, unlike a failed one; so does a
 * seat at its usage limit, which ends by itself when the limit resets (mw-gq6.712). */
export function isInformation(event: EventRow): boolean {
  return event.to === 'done' || seatLimitedUntil(event) !== undefined;
}

/** How long an information emergency still has in the banner (zero or less: it is over); undefined when
 * it has no time limit, which is a failed one or any other emergency and one whose time is unreadable.
 * A seat_limited one stays until its until time, the rest ten minutes from their own time. */
export function bannerMsLeft(event: EventRow, now: number = Date.now()): number | undefined {
  const until = seatLimitedUntil(event);
  if (until !== undefined) return until - now;
  const at = Date.parse(event.ts);
  if (!isInformation(event) || Number.isNaN(at)) return undefined;
  return at + INFORMATION_EMERGENCY_MS - now;
}

/** The held events of emergency records, by the lane index (mw-gq6.712): never a walk of the whole history. */
const emergencies = (accountId?: string) => storeOf(accountId).events.where('lane').equals('emergency');

/** mw-jrx0s.7: the factory's events (docs/protocol.md §22), kept once each by seq. */
export const eventsRepo = {
  /** Keeps every event whose seq is not held yet; resolves with those, in seq order.
   * An event already held is dropped, whichever record, lane or txid brought it. A new event
   * that clears an emergency (`clears`, docs/events.md) clears it as his tap does, in the same
   * setting, so the banner goes by itself and stays gone after a reload. */
  async addNew(events: EventRow[], accountId?: string): Promise<EventRow[]> {
    const store = storeOf(accountId);
    return store.transaction('rw', store.events, store.settings, async () => {
      const bySeq = new Map(events.map((event) => [event.seq, event]));
      const seqs = [...bySeq.keys()];
      const held = await store.events.bulkGet(seqs);
      const fresh = seqs.filter((_, i) => held[i] === undefined).map((seq) => bySeq.get(seq) as EventRow);
      await store.events.bulkAdd(fresh);
      const clears = Math.max(0, ...fresh.map((event) => event.clears ?? 0));
      if (clears > 0) await eventsRepo.clearEmergency(clears, accountId);
      return fresh.sort((a, b) => a.seq - b.seq);
    });
  },

  /** Every held event with a seq above `seq`, in seq order. */
  async after(seq: number, accountId?: string): Promise<EventRow[]> {
    return storeOf(accountId).events.where('seq').above(seq).sortBy('seq');
  },

  /** Every held event about any of `beads`, in seq order. */
  async forBeads(beads: string[]): Promise<EventRow[]> {
    return (await db.events.where('bead').anyOf(beads).toArray()).sort((a, b) => a.seq - b.seq);
  },

  /** Whether an event naming `txid` (a card_answered's answer record, say) is held. */
  async hasDetail(txid: string, accountId?: string): Promise<boolean> {
    return (await storeOf(accountId).events.where('detail').equals(txid).first()) !== undefined;
  },

  /** The seq of the event naming `txid`, the echo of a tap applied by the host (docs/protocol.md §13); undefined while none is held. */
  async seqOfDetail(txid: string): Promise<number | undefined> {
    return (await db.events.where('detail').equals(txid).first())?.seq;
  },

  /** Drops the oldest events past the newest `keep` (mw-gq6.718). Never an emergency (few, and the banner and the
   * Emergency screen read them all), never one above the cursor (not applied to the view yet). Reads and deletes
   * by the seq index: one step past `keep` finds the cut, the keys below it come back in one call. Resolves with
   * how many it dropped. */
  async trim(keep: number, accountId?: string): Promise<number> {
    const store = storeOf(accountId);
    return store.transaction('rw', store.events, store.settings, async () => {
      const oldestKept = await store.events.orderBy('seq').reverse().offset(keep - 1).first();
      if (!oldestKept) return 0;
      const cut = Math.min(oldestKept.seq, (await eventsRepo.cursor(accountId)) + 1);
      const [old, emergency] = await Promise.all([store.events.where('seq').below(cut).primaryKeys(), emergencies(accountId).primaryKeys()]);
      const spared = new Set(emergency);
      const drop = old.filter((seq) => !spared.has(seq));
      await store.events.bulkDelete(drop);
      return drop.length;
    });
  },

  async cursor(accountId?: string): Promise<number> {
    const row = await storeOf(accountId).settings.get(CURSOR_SETTING_KEY);
    return typeof row?.value === 'number' ? row.value : 0;
  },

  async setCursor(seq: number, accountId?: string): Promise<void> {
    await storeOf(accountId).settings.put({ key: CURSOR_SETTING_KEY, value: seq });
  },

  /** The seqs applied ahead of the cursor by an emergency record and not yet passed by it. */
  async early(accountId?: string): Promise<Set<number>> {
    const row = await storeOf(accountId).settings.get(EARLY_SETTING_KEY);
    return new Set(Array.isArray(row?.value) ? row.value.filter((seq): seq is number => typeof seq === 'number') : []);
  },

  async setEarly(seqs: Iterable<number>, accountId?: string): Promise<void> {
    await storeOf(accountId).settings.put({ key: EARLY_SETTING_KEY, value: [...seqs] });
  },

  /** The newest held event of an emergency record (§22) that he has not tapped away and that is not over:
   * an information emergency (its job done) is over ten minutes after its time (mw-gq6.277), a seat_limited one at its
   * until time (mw-gq6.712). */
  async latestEmergency(now: number = Date.now()): Promise<EventRow | undefined> {
    const cleared = await eventsRepo.emergencyCleared();
    const held = await emergencies().toArray();
    return held
      .filter((event) => event.seq > cleared && (bannerMsLeft(event, now) ?? 1) > 0)
      .reduce<EventRow | undefined>((newest, event) => (newest && newest.seq > event.seq ? newest : event), undefined);
  },

  /** The held events of emergency records, newest first, tapped away or not: what the Emergency screen lists. */
  async recentEmergencies(limit: number): Promise<EventRow[]> {
    return (await emergencies().toArray()).sort((a, b) => b.seq - a.seq).slice(0, limit);
  },

  /** How many emergency events are still open: those above emergencyCleared(), the seq his tap or a clears event
   * dealt with up to. Cleared ones stay stored (recentEmergencies lists them) but are not counted: the count on
   * Needs you's Emergencies row, which is not drawn at 0 (mw-mr4xgrw.54). */
  async emergencyCount(): Promise<number> {
    const cleared = await eventsRepo.emergencyCleared();
    return (await emergencies().toArray()).filter((event) => event.seq > cleared).length;
  },

  async emergencyCleared(accountId?: string): Promise<number> {
    const row = await storeOf(accountId).settings.get(CLEARED_SETTING_KEY);
    return typeof row?.value === 'number' ? row.value : 0;
  },

  /** His tap, or an event that says the alarm is over: every emergency up to `seq` is dealt with. */
  async clearEmergency(seq: number, accountId?: string): Promise<void> {
    const store = storeOf(accountId);
    if (seq > (await eventsRepo.emergencyCleared(accountId))) await store.settings.put({ key: CLEARED_SETTING_KEY, value: seq });
  },
};
