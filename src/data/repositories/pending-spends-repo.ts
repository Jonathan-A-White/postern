import { storeOf, type PendingSpendRow } from '../db';

export const pendingSpendsRepo = {
  async getAll(accountId?: string): Promise<PendingSpendRow[]> {
    return storeOf(accountId).pendingSpends.toArray();
  },

  async add(entry: PendingSpendRow, accountId?: string): Promise<void> {
    await storeOf(accountId).pendingSpends.put(entry);
  },

  async removeMany(txids: string[], accountId?: string): Promise<void> {
    await storeOf(accountId).pendingSpends.bulkDelete(txids);
  },
};
