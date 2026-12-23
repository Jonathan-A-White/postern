import { accountDb, activeAccountDbId, db } from '../db';
import { threadKey, type ThreadRef } from '../../services/threads';

const PREFIX = 'draft:';

// What he has typed and not sent, kept on this phone only (mw-gq6.250): one settings row per
// channel, and one per reply under a post. Never a record, a push or a request.
export const draftsRepo = {
  /** The row a composer's draft lives in: its channel (the general one when none), and the post a reply answers. */
  keyFor(thread: ThreadRef | undefined, re?: string): string {
    return `${PREFIX}${threadKey(thread) ?? 'general'}${re ? `|re:${re}` : ''}`;
  },

  async get(key: string): Promise<string | undefined> {
    const row = await db.settings.get(key);
    return typeof row?.value === 'string' && row.value ? row.value : undefined;
  },

  /** An empty text removes the draft. `accountId` names the account he wrote in, though another may be on screen by now. */
  async save(key: string, text: string, accountId = activeAccountDbId()): Promise<void> {
    const { settings } = accountDb(accountId);
    if (text) await settings.put({ key, value: text });
    else await settings.delete(key);
  },

  /** Rewrites one draft from what it holds ('' when none), read and written in one step, in the store of `accountId`
   * (the account he wrote in, though another may be on screen by now). */
  async change(key: string, next: (kept: string) => string, accountId = activeAccountDbId()): Promise<void> {
    const store = accountDb(accountId);
    await store.transaction('rw', store.settings, async () => {
      const row = await store.settings.get(key);
      const text = next(typeof row?.value === 'string' ? row.value : '');
      if (text) await store.settings.put({ key, value: text });
      else await store.settings.delete(key);
    });
  },

  async clear(key: string): Promise<void> {
    await db.settings.delete(key);
  },
};
