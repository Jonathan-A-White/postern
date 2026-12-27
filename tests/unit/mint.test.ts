import { PrivateKey, Transaction } from '@bsv/sdk';
import { chainConfig, encodeTypedRecordScript } from 'spell-forge-bsv';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { activateAccountDb, activeAccountDbId, db } from '../../src/data/db';
import { pendingSpendsRepo, settingsRepo } from '../../src/data/repositories';
import { addressForPublicKey, getCachedLicenceStatus, getMintPending } from '../../src/services/licence';
import { COCKPIT_COLLECTION } from '../../src/services/collections';
import { fetchBalanceSatoshis, mintCostSatoshis, mintMyLicence } from '../../src/services/mint';
import { sendTextMessage } from '../../src/services/send';
import { inSpendTurn } from '../../src/services/spendable';
import { challengeResponse, isChallengeRequest } from '../support/challenge-fetch';
import { FakeChainProvider } from '../support/fake-chain-provider';
import { createFakeMintBuilder } from '../support/fake-mint-builder';

const { buildContractMintTransactionMock } = vi.hoisted(() => ({
  buildContractMintTransactionMock: vi.fn(),
}));

vi.mock('spell-forge-bsv', async (importOriginal) => {
  const actual = await importOriginal<typeof import('spell-forge-bsv')>();
  return { ...actual, buildContractMintTransaction: buildContractMintTransactionMock };
});

describe('mintCostSatoshis', () => {
  it('costs more than the Fuel plus the License output alone', () => {
    // mw-1589l.22: a balance of exactly Fuel + 1 builds a transaction @bsv/sdk refuses
    // (no room for its fee, nor the change output it keeps once funded) — see mint.ts's
    // mintMarginSatoshis comment for the arithmetic.
    expect(mintCostSatoshis(chainConfig)).toBeGreaterThan((chainConfig.mintFuelSatoshis ?? 0) + 1);
  });

  it('equals the Fuel, the License output, and the stated margin', () => {
    // Measured against a real build of buildContractMintTransaction (see mint.ts): at
    // chainConfig's feeRateSatPerKb of 1, the margin is 7 sat (6 sat fee + 1 sat minimum
    // change).
    const margin = 7;
    expect(mintCostSatoshis(chainConfig)).toBe((chainConfig.mintFuelSatoshis ?? 0) + 1 + margin);
  });
});

describe('mintMyLicence', () => {
  const KEY = PrivateKey.fromHex('55'.repeat(32));
  const PUBLIC_KEY_HEX = KEY.toPublicKey().toString();
  const ADDRESS = addressForPublicKey(PUBLIC_KEY_HEX);

  afterEach(() => vi.restoreAllMocks());

  beforeEach(async () => {
    await db.settings.clear();
    await db.pendingSpends.clear();
    buildContractMintTransactionMock.mockReset();
    buildContractMintTransactionMock.mockImplementation(createFakeMintBuilder(encodeTypedRecordScript));
  });

  it('marks the mint pending, and does not cache held:false, when the chain has not indexed it yet', async () => {
    const provider = new FakeChainProvider();
    provider.setUtxos(ADDRESS, [{ txid: 'a'.repeat(64), vout: 0, satoshis: 20_000 }]);
    provider.broadcastTxid = 'b'.repeat(64);
    // No addTransaction: the chain has not indexed the mint yet, mw-1589l.24's SEEN.

    const result = await mintMyLicence(new Uint8Array(KEY.toArray('be', 32)), provider);

    expect(result.txid).toBe('b'.repeat(64));
    expect(await getCachedLicenceStatus()).toBeUndefined();
    expect(await getMintPending()).toMatchObject({ txid: 'b'.repeat(64) });
  });

  it('mw-06ggew.98: resolves with the txid when the phone refuses the pending mark', async () => {
    const provider = new FakeChainProvider();
    provider.setUtxos(ADDRESS, [{ txid: 'a'.repeat(64), vout: 0, satoshis: 20_000 }]);
    provider.broadcastTxid = 'b'.repeat(64);
    vi.spyOn(settingsRepo, 'set').mockRejectedValue(new Error('the disk is full'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const result = await mintMyLicence(new Uint8Array(KEY.toArray('be', 32)), provider);

    expect(result.txid).toBe('b'.repeat(64));
    expect(warn).toHaveBeenCalledWith('Could not keep the pending mint on this phone:', expect.any(Error));
  });

  it('mw-06ggew.98: a rejected broadcast still rejects with its words, and marks nothing pending', async () => {
    const provider = new FakeChainProvider();
    provider.setUtxos(ADDRESS, [{ txid: 'a'.repeat(64), vout: 0, satoshis: 20_000 }]);
    vi.spyOn(provider, 'broadcast').mockRejectedValue(new Error('the network rejected it'));

    await expect(mintMyLicence(new Uint8Array(KEY.toArray('be', 32)), provider)).rejects.toThrow('the network rejected it');
    expect(await getMintPending()).toBeUndefined();
  });

  it("builds the mint in the cockpit collection 'postern', not the package's default", async () => {
    const provider = new FakeChainProvider();
    provider.setUtxos(ADDRESS, [{ txid: 'a'.repeat(64), vout: 0, satoshis: 20_000 }]);

    await mintMyLicence(new Uint8Array(KEY.toArray('be', 32)), provider);

    expect(COCKPIT_COLLECTION).toBe('postern');
    const params = buildContractMintTransactionMock.mock.calls[0][0] as { config: typeof chainConfig };
    expect(params.config.collectionId).toBe('postern');
    expect(params.config.network).toBe(chainConfig.network);
  });
});

describe('the self-mint takes its turn and notes the coins it spent (mw-06ggew.117)', () => {
  const KEY = PrivateKey.fromHex('66'.repeat(32));
  const ADDRESS = addressForPublicKey(KEY.toPublicKey().toString());
  const SENDER = new Uint8Array(KEY.toArray('be', 32));
  const RECIPIENT = PrivateKey.fromHex('77'.repeat(32)).toPublicKey().toString();
  const COIN = { txid: 'a'.repeat(64), vout: 0, satoshis: 100_000 };
  const OLD_COIN = `${COIN.txid}:${COIN.vout}`;

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  beforeEach(async () => {
    await db.settings.clear();
    await db.pendingSpends.clear();
    buildContractMintTransactionMock.mockReset();
    buildContractMintTransactionMock.mockImplementation(createFakeMintBuilder(encodeTypedRecordScript));
  });

  const inputsOf = (tx: Transaction) => tx.inputs.map((input) => `${input.sourceTXID}:${input.sourceOutputIndex}`);

  /** A provider that goes on listing the old coin, and keeps what was broadcast through it. */
  function staleProvider() {
    const provider = new FakeChainProvider();
    provider.setUtxos(ADDRESS, [COIN]);
    const sent: Transaction[] = [];
    vi.spyOn(provider, 'broadcast').mockImplementation(async (...args: unknown[]) => {
      const tx = Transaction.fromHex(args[0] as string);
      sent.push(tx);
      return tx.id('hex') as string;
    });
    return { provider, sent };
  }

  /** A backend that goes on listing the old coin and takes every broadcast, once `held` has ended. */
  function staleBackend(held: Promise<void> = Promise.resolve()) {
    const sent: Transaction[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (isChallengeRequest(url)) return challengeResponse();
      if (url.includes('/utxos/')) return new Response(JSON.stringify({ utxos: [COIN] }), { status: 200 });
      if (!url.endsWith('/broadcast')) throw new Error(`unexpected fetch: ${url}`);
      const tx = Transaction.fromHex((JSON.parse(String(init?.body)) as { rawtx: string }).rawtx);
      sent.push(tx);
      await held;
      return new Response(JSON.stringify({ txid: tx.id('hex') }), { status: 200 });
    });
    return { fetchImpl: fetchImpl as unknown as typeof fetch, sent };
  }

  const send = (fetchImpl: typeof fetch) =>
    sendTextMessage({ text: 'hello', class: 'message', senderKey: SENDER, recipientPublicKeyHex: RECIPIENT, fetchImpl });

  it('a message sent right after the mint spends none of its coins', async () => {
    const { provider, sent: mints } = staleProvider();
    const { fetchImpl, sent: messages } = staleBackend();

    const { txid } = await mintMyLicence(SENDER, provider);
    await send(fetchImpl);

    expect(inputsOf(mints[0])).toEqual([OLD_COIN]);
    expect(inputsOf(messages[0])).toEqual([`${txid}:3`]);
  });

  it("a mint started right after a message spends none of the message's coins", async () => {
    const { provider, sent: mints } = staleProvider();
    const { fetchImpl, sent: messages } = staleBackend();

    const txid = await send(fetchImpl);
    await mintMyLicence(SENDER, provider);

    expect(inputsOf(messages[0])).toEqual([OLD_COIN]);
    expect(inputsOf(mints[0])).toEqual([`${txid}:2`]);
  });

  it('a mint started while a message is broadcasting reads no coins until the message has ended', async () => {
    const { provider, sent: mints } = staleProvider();
    const read = vi.spyOn(provider, 'getUtxos');
    let end!: () => void;
    const { fetchImpl, sent: messages } = staleBackend(new Promise<void>((resolve) => (end = resolve)));

    const sent = send(fetchImpl);
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    const minted = mintMyLicence(SENDER, provider);
    // a real-time wait: the mint must list no coins while the message is in flight
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(read).not.toHaveBeenCalled();

    end();
    await Promise.all([sent, minted]);
    expect(inputsOf(mints[0])).not.toContain(OLD_COIN);
  });

  it('a rejected mint broadcast notes no spent coins, and the next spend starts at once', async () => {
    const { provider } = staleProvider();
    vi.spyOn(provider, 'broadcast').mockRejectedValue(new Error('the network rejected it'));
    const { fetchImpl, sent: messages } = staleBackend();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    await expect(mintMyLicence(SENDER, provider)).rejects.toThrow('the network rejected it');
    expect(await pendingSpendsRepo.getAll()).toEqual([]);
    // No timer is moved on here, so a turn still held would never be given up.
    await send(fetchImpl);
    expect(inputsOf(messages[0])).toEqual([OLD_COIN]);
  });

  it('resolves with the txid when the phone refuses the note of the spent coins', async () => {
    const { provider, sent: mints } = staleProvider();
    vi.spyOn(pendingSpendsRepo, 'add').mockRejectedValue(new Error('the disk is full'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const { txid } = await mintMyLicence(SENDER, provider);

    expect(txid).toBe(mints[0].id('hex'));
    expect(warn).toHaveBeenCalledWith('Could not keep the coins the mint spent on this phone:', expect.any(Error));
    expect(await getMintPending()).toMatchObject({ txid });
  });
});

describe("the key's balance leaves out the coins a pending spend used (mw-06ggew.140)", () => {
  const KEY = PrivateKey.fromHex('88'.repeat(32));
  const PUBLIC_KEY_HEX = KEY.toPublicKey().toString();
  const ADDRESS = addressForPublicKey(PUBLIC_KEY_HEX);
  const COIN = { txid: 'a'.repeat(64), vout: 0, satoshis: 100_000 };

  afterEach(() => vi.restoreAllMocks());

  beforeEach(async () => {
    await db.settings.clear();
    await db.pendingSpends.clear();
    buildContractMintTransactionMock.mockReset();
    buildContractMintTransactionMock.mockImplementation(createFakeMintBuilder(encodeTypedRecordScript));
  });

  /** A provider that goes on listing the old coin after a mint spent it, and never lists the change. */
  async function mintedWithStaleList() {
    const provider = new FakeChainProvider();
    provider.setUtxos(ADDRESS, [COIN]);
    let mint!: Transaction;
    vi.spyOn(provider, 'broadcast').mockImplementation(async (...args: unknown[]) => {
      mint = Transaction.fromHex(args[0] as string);
      return mint.id('hex') as string;
    });
    await mintMyLicence(new Uint8Array(KEY.toArray('be', 32)), provider);
    return { provider, change: mint.outputs[3].satoshis as number };
  }

  it("is the mint's change and nothing else while the list is still the old one", async () => {
    const { provider, change } = await mintedWithStaleList();

    expect(await fetchBalanceSatoshis(PUBLIC_KEY_HEX, provider)).toBe(change);
  });

  it('is that of the account that asked, though the app switch while the coins are listed', async () => {
    const { provider, change } = await mintedWithStaleList();
    const asked = activeAccountDbId();
    vi.spyOn(provider, 'getUtxos').mockImplementation(async () => {
      activateAccountDb('2');
      return [COIN];
    });

    try {
      expect(await fetchBalanceSatoshis(PUBLIC_KEY_HEX, provider)).toBe(change);
    } finally {
      activateAccountDb(asked);
    }
  });

  it('is the sum of the list when no spend is pending', async () => {
    const provider = new FakeChainProvider();
    provider.setUtxos(ADDRESS, [COIN, { txid: 'c'.repeat(64), vout: 1, satoshis: 2_500 }]);

    expect(await fetchBalanceSatoshis(PUBLIC_KEY_HEX, provider)).toBe(102_500);
  });

  it('is answered without waiting for a spend that holds its turn', async () => {
    const provider = new FakeChainProvider();
    provider.setUtxos(ADDRESS, [COIN]);
    let end!: () => void;
    let ended = false;
    const spend = inSpendTurn(ADDRESS, () => new Promise<void>((resolve) => (end = resolve))).then(() => (ended = true));

    expect(await fetchBalanceSatoshis(PUBLIC_KEY_HEX, provider)).toBe(COIN.satoshis);
    expect(ended).toBe(false);

    end();
    await spend;
  });
});
