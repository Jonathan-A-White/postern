import { db, storeOf, type VaultRow } from '../db';
import { accountsRepo, type Account } from './accounts-repo';

/** The account whose vault row is meant: its store, and the row its keyRef names (account 1's is 'default', as it
 * has always been). The active one when none is named; what awaits before it writes names the account it began for
 * (mw-06ggew.158). */
type Holder = Pick<Account, 'id' | 'keyRef'>;

/** The row's id in that account's store: its keyRef. */
const vaultId = (account?: Holder): string => (account ?? accountsRepo.activeNow()).keyRef;

export const vaultRepo = {
  async get(account?: Holder): Promise<VaultRow | undefined> {
    return storeOf(account?.id).vault.get(vaultId(account));
  },

  async save(row: Omit<VaultRow, 'id'>, account?: Holder): Promise<void> {
    await storeOf(account?.id).vault.put({ id: vaultId(account), ...row });
  },

  async clear(): Promise<void> {
    await db.vault.delete(vaultId());
  },
};
