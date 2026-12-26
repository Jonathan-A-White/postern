import { db, storeOf, type OutboxRow } from '../db';

/** A fresh client id: 128 random bits as 32 hex characters. */
export function newClientId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** mw-jrx0s.10: the outgoing queue (src/services/outbox.ts sends it, the screens read it). */
export const outboxRepo = {
  /** Writes a new row, pending, and resolves with its id (ids rise in the order rows were written). */
  async add(row: Omit<OutboxRow, 'id' | 'attempts' | 'state' | 'created' | 'clientId'> & { created?: number }, accountId?: string): Promise<number> {
    return storeOf(accountId).outbox.add({ ...row, clientId: newClientId(), created: row.created ?? Date.now(), attempts: 0, state: 'pending' });
  },

  async get(id: number, accountId?: string): Promise<OutboxRow | undefined> {
    return storeOf(accountId).outbox.get(id);
  },

  /** Every row, oldest first. */
  async all(): Promise<OutboxRow[]> {
    return db.outbox.orderBy('id').toArray();
  },

  /** The To do board's hand edits (§13 todo_*), whatever their state, oldest first: an acked one still shows until the view agrees (src/todo/edits.ts). */
  async todoActions(): Promise<OutboxRow[]> {
    return db.outbox
      .orderBy('id')
      .filter((row) => row.kind === 'action' && String((row.payload.action as { action?: unknown } | undefined)?.action ?? '').startsWith('todo_'))
      .toArray();
  },

  /** The rows still on their way or not yet seen coming back: everything but the acked. */
  async open(): Promise<OutboxRow[]> {
    return db.outbox.orderBy('id').filter((row) => row.state !== 'acked').toArray();
  },

  /** The rows of a lane not yet taken by a backend or the chain, oldest first: Talk turns are one lane, everything else the other (mw-jrx0s.21). A failed row is not pending, so the row behind it is the first. */
  async pending(lane: 'turn' | 'main', accountId?: string): Promise<OutboxRow[]> {
    const rows = await storeOf(accountId).outbox.where('state').equals('pending').sortBy('id');
    return rows.filter((row) => (row.kind === 'turn') === (lane === 'turn'));
  },

  /** The Talk turns written before row `id`, oldest first, whatever their state but acked (an acked turn has been seen by the Mayor's side and holds nothing). */
  async turnsBefore(id: number, accountId?: string): Promise<OutboxRow[]> {
    return storeOf(accountId).outbox.where('id').below(id).filter((row) => row.kind === 'turn' && row.state !== 'acked').toArray();
  },

  async sent(accountId?: string): Promise<OutboxRow[]> {
    return storeOf(accountId).outbox.where('state').equals('sent').sortBy('id');
  },

  async update(id: number, patch: Partial<OutboxRow>, accountId?: string): Promise<void> {
    await storeOf(accountId).outbox.update(id, patch);
  },

  /** Adds a txid the row's post will have to the row's `expectTxids`, once (a write that cannot lose another try's). */
  async expectTxid(id: number, txid: string, accountId?: string): Promise<void> {
    await storeOf(accountId).outbox.where(':id').equals(id).modify((row) => {
      if (!(row.expectTxids ?? []).includes(txid)) row.expectTxids = [...(row.expectTxids ?? []), txid];
    });
  },

  /** Discard: forgets one row (a refused one he does not want sent). */
  async remove(id: number, accountId?: string): Promise<void> {
    await storeOf(accountId).outbox.delete(id);
  },

  /** Retry: puts a refused row back in the queue, in its old place, as if it had never been tried. */
  async requeue(id: number): Promise<void> {
    await db.outbox.update(id, { state: 'pending', attempts: 0, nextAt: undefined, failure: undefined, note: undefined, error: undefined, reportedAt: undefined });
  },

  /** Forgets acked rows that were acked before `before` (ms since the epoch of their creation). */
  async pruneAcked(before: number, accountId?: string): Promise<void> {
    await storeOf(accountId).outbox.where('state').equals('acked').filter((row) => row.created < before).delete();
  },
};
