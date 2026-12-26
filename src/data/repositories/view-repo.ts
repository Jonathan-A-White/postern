import { db, storeOf, type ViewRow, type BeadDetailRow, type SessionRow, type ShareRow } from '../db';

const CURRENT = 'current';

/** plans/0021: the last decrypted live view (docs/protocol.md §11). */
export const viewRepo = {
  async get(accountId?: string): Promise<ViewRow | undefined> {
    return storeOf(accountId).view.get(CURRENT);
  },

  async save(row: Omit<ViewRow, 'id'>, accountId?: string): Promise<void> {
    await storeOf(accountId).view.put({ id: CURRENT, ...row });
  },

  /** mw-jrx0s.7: the projector's write. Hands the stored plaintext to `change` and keeps
   * what it returns in its place, in one transaction; the row's written time, fetch time,
   * ETag and source stay as they were, since nothing was fetched. `change` returning
   * undefined, or the same text, writes nothing. Resolves whether a view was there. */
  async update(change: (plaintext: string) => string | undefined, accountId?: string): Promise<boolean> {
    const store = storeOf(accountId);
    return store.transaction('rw', store.view, async () => {
      const row = await store.view.get(CURRENT);
      if (!row) return false;
      const next = change(row.plaintext);
      if (next !== undefined && next !== row.plaintext) await store.view.put({ ...row, plaintext: next });
      return true;
    });
  },
};

/** plans/0021: decrypted bead details (docs/protocol.md §12), newest fetch wins. */
export const beadDetailsRepo = {
  async get(id: string): Promise<BeadDetailRow | undefined> {
    return db.beadDetails.get(id);
  },

  async getAll(): Promise<BeadDetailRow[]> {
    return db.beadDetails.toArray();
  },

  async save(row: BeadDetailRow, accountId?: string): Promise<void> {
    await storeOf(accountId).beadDetails.put(row);
  },
};

/** plans/0021 decision 12: files shared in from the share sheet, until placed. */
export const sharesRepo = {
  async get(id: string): Promise<ShareRow | undefined> {
    return db.shares.get(id);
  },

  async latest(): Promise<ShareRow | undefined> {
    return db.shares.orderBy('createdAt').last();
  },

  async put(row: ShareRow): Promise<void> {
    await db.shares.put(row);
  },

  async remove(id: string): Promise<void> {
    await db.shares.delete(id);
  },
};

const SESSION_ROW = 'daily';

/** plans/0021 decision 14: the one wrapped daily session of an account: the active one's, or the one named by `accountId`
 * (a write that began for an account is made to that account's store, whichever is active when it finishes, mw-9rp4hu.5). */
export const sessionRepo = {
  async get(accountId?: string): Promise<SessionRow | undefined> {
    return storeOf(accountId).session.get(SESSION_ROW);
  },

  async save(row: Omit<SessionRow, 'id'>, accountId?: string): Promise<void> {
    await storeOf(accountId).session.put({ id: SESSION_ROW, ...row });
  },

  async clear(accountId?: string): Promise<void> {
    await storeOf(accountId).session.delete(SESSION_ROW);
  },
};
