import { describe, it, expect, vi, afterEach } from 'vitest';
import { P2PKH, PrivateKey, Transaction, Utils } from '@bsv/sdk';
import { decodeRecordScript, outpointKey } from 'spell-forge-bsv';
import { sendTextMessage } from '../../src/services/send';
import { ANCHOR_ADDRESS, decryptMessage, type MessagePayload } from '../../src/services/messages';
import { challengeResponse, isChallengeRequest } from '../support/challenge-fetch';
import { db } from '../../src/data/db';
import { pendingSpendsRepo } from '../../src/data/repositories';
import { issueLicence, issueCost } from '../../src/services/issue';
import { FakeChainProvider } from '../support/fake-chain-provider';

vi.mock('spell-forge-bsv', async (importOriginal) => {
  const actual = await importOriginal<typeof import('spell-forge-bsv')>();
  const { createFakeMintBuilder } = await import('../support/fake-mint-builder');
  return { ...actual, buildContractMintTransaction: createFakeMintBuilder(actual.encodeTypedRecordScript) };
});

function utxosResponse(satoshis: number): Response {
  return new Response(
    JSON.stringify({ utxos: [{ txid: 'a'.repeat(64), vout: 0, satoshis, height: 100 }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('sendTextMessage', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await db.pendingSpends.clear();
  });

  it('builds a signed record transaction and broadcasts it, resolving the txid', async () => {
    const senderKey = PrivateKey.fromRandom();
    const senderMaster = new Uint8Array(Utils.toArray(senderKey.toHex(), 'hex'));
    const recipient = PrivateKey.fromRandom();

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (isChallengeRequest(url)) return challengeResponse();
      if (url.includes('/utxos/')) {
        return utxosResponse(10_000);
      }
      if (url.endsWith('/broadcast')) {
        const body = JSON.parse(String(init?.body)) as { rawtx: string };
        const tx = Transaction.fromHex(body.rawtx);
        return new Response(JSON.stringify({ txid: tx.id('hex') }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    const txid = await sendTextMessage({
      text: 'the gate is open',
      class: 'message',
      senderKey: senderMaster,
      recipientPublicKeyHex: recipient.toPublicKey().toString(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(txid).toMatch(/^[0-9a-f]{64}$/);

    const broadcastCall = fetchImpl.mock.calls.find(([url]) => String(url).endsWith('/broadcast'));
    expect(broadcastCall).toBeDefined();
    const rawtx = (JSON.parse(String(broadcastCall![1]?.body)) as { rawtx: string }).rawtx;
    const tx = Transaction.fromHex(rawtx);

    // Output 0 is the zero-sat record; output 1 pays the anchor 1 sat; output 2 is change.
    expect(tx.outputs[0].satoshis).toBe(0);
    expect(tx.outputs[1].satoshis).toBe(1);
    expect(tx.outputs[1].lockingScript.toHex()).toBe(new P2PKH().lock(ANCHOR_ADDRESS).toHex());

    const decoded = decodeRecordScript(tx.outputs[0].lockingScript);
    expect(decoded).not.toBeNull();
    const payloadJson = JSON.parse(Utils.toUTF8(decoded!.payloadBytes)) as MessagePayload;
    expect(payloadJson.kind).toBe('msg');
    expect(payloadJson.class).toBe('message');
    expect(decryptMessage(payloadJson, recipient.toHex())).toBe('the gate is open');
  });

  it('mw-06ggew.98: resolves with the txid, broadcast once, when the phone refuses the note of the spent coins', async () => {
    const senderMaster = new Uint8Array(Utils.toArray(PrivateKey.fromRandom().toHex(), 'hex'));
    const recipient = PrivateKey.fromRandom();
    vi.spyOn(pendingSpendsRepo, 'add').mockRejectedValue(new Error('the disk is full'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let sentTxid = '';
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (isChallengeRequest(url)) return challengeResponse();
      if (url.includes('/utxos/')) return utxosResponse(10_000);
      if (url.endsWith('/broadcast')) {
        sentTxid = Transaction.fromHex((JSON.parse(String(init?.body)) as { rawtx: string }).rawtx).id('hex');
        return new Response(JSON.stringify({ txid: sentTxid }), { status: 200 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    const txid = await sendTextMessage({
      text: 'the gate is open',
      class: 'message',
      senderKey: senderMaster,
      recipientPublicKeyHex: recipient.toPublicKey().toString(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(txid).toBe(sentTxid);
    expect(fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('/broadcast'))).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith('Could not keep the coins the message spent on this phone:', expect.any(Error));
  });

  it('signs a challenge with the sender key on every call, in a header the recipient can verify', async () => {
    const senderKey = PrivateKey.fromRandom();
    const senderMaster = new Uint8Array(Utils.toArray(senderKey.toHex(), 'hex'));
    const recipient = PrivateKey.fromRandom();
    const authHeaders: string[] = [];

    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (isChallengeRequest(url)) return challengeResponse();
      const auth = new Headers(init?.headers).get('Authorization');
      if (auth) authHeaders.push(auth);
      if (url.includes('/utxos/')) return utxosResponse(10_000);
      if (url.endsWith('/broadcast')) {
        const body = JSON.parse(String(init?.body)) as { rawtx: string };
        return new Response(JSON.stringify({ txid: Transaction.fromHex(body.rawtx).id('hex') }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    await sendTextMessage({
      text: 'the gate is open',
      class: 'message',
      senderKey: senderMaster,
      recipientPublicKeyHex: recipient.toPublicKey().toString(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(authHeaders).toHaveLength(2);
    for (const header of authHeaders) {
      const match = header.match(/^Postern2 ([0-9a-f]+):([0-9a-f]+):([0-9a-f]+)$/);
      expect(match).not.toBeNull();
      expect(match![1]).toBe(senderKey.toPublicKey().toString());
    }
  });

  it('throws "Licence required" on a 401, not the raw fetch error', async () => {
    const senderMaster = new Uint8Array(Utils.toArray(PrivateKey.fromRandom().toHex(), 'hex'));
    const recipient = PrivateKey.fromRandom();
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (isChallengeRequest(url)) return challengeResponse();
      return new Response(JSON.stringify({ error: 'no licence held' }), { status: 401 });
    });

    await expect(
      sendTextMessage({
        text: 'hello',
        class: 'message',
        senderKey: senderMaster,
        recipientPublicKeyHex: recipient.toPublicKey().toString(),
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toThrow('Licence required');
  });

  it('throws and broadcasts nothing when the backend has no UTXOs to spend', async () => {
    const senderMaster = new Uint8Array(Utils.toArray(PrivateKey.fromRandom().toHex(), 'hex'));
    const recipient = PrivateKey.fromRandom();
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (isChallengeRequest(url)) return challengeResponse();
      return utxosResponse(1);
    });

    await expect(
      sendTextMessage({
        text: 'hello',
        class: 'message',
        senderKey: senderMaster,
        recipientPublicKeyHex: recipient.toPublicKey().toString(),
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/no spendable coins/i);
  });

  it('surfaces the backend error and never calls broadcast on a utxo fetch failure', async () => {
    const senderMaster = new Uint8Array(Utils.toArray(PrivateKey.fromRandom().toHex(), 'hex'));
    const recipient = PrivateKey.fromRandom();
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (isChallengeRequest(url)) return challengeResponse();
      return new Response(JSON.stringify({ error: 'WhatsOnChain said 502: unreachable' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await expect(
      sendTextMessage({
        text: 'hello',
        class: 'message',
        senderKey: senderMaster,
        recipientPublicKeyHex: recipient.toPublicKey().toString(),
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toThrow('WhatsOnChain said 502: unreachable');
    expect(fetchImpl.mock.calls.filter(([url]) => !isChallengeRequest(String(url)))).toHaveLength(1);
  });

  it('surfaces the backend error when broadcast is rejected', async () => {
    const senderMaster = new Uint8Array(Utils.toArray(PrivateKey.fromRandom().toHex(), 'hex'));
    const recipient = PrivateKey.fromRandom();
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (isChallengeRequest(url)) return challengeResponse();
      if (url.includes('/utxos/')) return utxosResponse(10_000);
      return new Response(JSON.stringify({ error: 'tx rejected: bad-txns-inputs-missingorspent' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await expect(
      sendTextMessage({
        text: 'hello',
        class: 'message',
        senderKey: senderMaster,
        recipientPublicKeyHex: recipient.toPublicKey().toString(),
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toThrow('tx rejected: bad-txns-inputs-missingorspent');
  });

  describe('pending spends (mw-1589l.28)', () => {
    it('AC1: excludes an outpoint its own broadcast already spent, and spends the remembered change output, when the backend keeps listing the old outpoint and omits the new one', async () => {
      const senderKey = PrivateKey.fromRandom();
      const senderMaster = new Uint8Array(Utils.toArray(senderKey.toHex(), 'hex'));
      const recipient = PrivateKey.fromRandom();
      const outpointA = { txid: 'a'.repeat(64), vout: 0, satoshis: 10_000, height: 100 };

      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (isChallengeRequest(url)) return challengeResponse();
        if (url.includes('/utxos/')) {
          // WhatsOnChain keeps listing outpoint A even after it was spent, and never
          // lists the new change output either (mw-1589l.28).
          return new Response(JSON.stringify({ utxos: [outpointA] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith('/broadcast')) {
          const body = JSON.parse(String(init?.body)) as { rawtx: string };
          const tx = Transaction.fromHex(body.rawtx);
          return new Response(JSON.stringify({ txid: tx.id('hex') }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`unexpected fetch: ${url}`);
      });

      const sendParams = {
        class: 'message' as const,
        senderKey: senderMaster,
        recipientPublicKeyHex: recipient.toPublicKey().toString(),
        fetchImpl: fetchImpl as unknown as typeof fetch,
      };

      const firstTxid = await sendTextMessage({ ...sendParams, text: 'first' });
      const secondTxid = await sendTextMessage({ ...sendParams, text: 'second' });

      expect(secondTxid).toMatch(/^[0-9a-f]{64}$/);
      expect(secondTxid).not.toBe(firstTxid);

      const broadcastCalls = fetchImpl.mock.calls.filter(([url]) => String(url).endsWith('/broadcast'));
      expect(broadcastCalls).toHaveLength(2);
      const secondRawtx = (JSON.parse(String(broadcastCalls[1][1]?.body)) as { rawtx: string }).rawtx;
      const secondTx = Transaction.fromHex(secondRawtx);

      expect(secondTx.inputs).toHaveLength(1);
      expect(secondTx.inputs[0].sourceTXID).toBe(firstTxid);
      expect(secondTx.inputs[0].sourceOutputIndex).toBe(2);
      expect(
        secondTx.inputs.some((i) => i.sourceTXID === outpointA.txid && i.sourceOutputIndex === outpointA.vout),
      ).toBe(false);
    });

    it('AC2: forgets a remembered spent outpoint once the unspent list no longer carries it', async () => {
      const senderKey = PrivateKey.fromRandom();
      const senderMaster = new Uint8Array(Utils.toArray(senderKey.toHex(), 'hex'));
      const recipient = PrivateKey.fromRandom();
      const outpointA = { txid: 'a'.repeat(64), vout: 0, satoshis: 10_000, height: 100 };
      let firstTxid = '';
      let secondUtxosServed = false;

      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (isChallengeRequest(url)) return challengeResponse();
        if (url.includes('/utxos/')) {
          if (!secondUtxosServed && firstTxid) {
            // WhatsOnChain has caught up: A is gone and the change output now shows.
            secondUtxosServed = true;
            return new Response(
              JSON.stringify({ utxos: [{ txid: firstTxid, vout: 2, satoshis: 9_800, height: 0 }] }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(JSON.stringify({ utxos: [outpointA] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith('/broadcast')) {
          const body = JSON.parse(String(init?.body)) as { rawtx: string };
          const tx = Transaction.fromHex(body.rawtx);
          const txid = tx.id('hex');
          if (!firstTxid) firstTxid = txid;
          return new Response(JSON.stringify({ txid }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`unexpected fetch: ${url}`);
      });

      const sendParams = {
        class: 'message' as const,
        senderKey: senderMaster,
        recipientPublicKeyHex: recipient.toPublicKey().toString(),
        fetchImpl: fetchImpl as unknown as typeof fetch,
      };

      await sendTextMessage({ ...sendParams, text: 'first' });
      expect(await db.pendingSpends.get(firstTxid)).toBeDefined();

      await sendTextMessage({ ...sendParams, text: 'second' });

      expect(await db.pendingSpends.get(firstTxid)).toBeUndefined();
    });

    it('AC2: forgets a remembered spent outpoint after 24 hours even if the list still carries it', async () => {
      const senderKey = PrivateKey.fromRandom();
      const senderMaster = new Uint8Array(Utils.toArray(senderKey.toHex(), 'hex'));
      const recipient = PrivateKey.fromRandom();
      const outpointA = { txid: 'a'.repeat(64), vout: 0, satoshis: 10_000, height: 100 };

      await db.pendingSpends.put({
        txid: 'b'.repeat(64),
        outpoints: [outpointKey(outpointA)],
        createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
      });

      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (isChallengeRequest(url)) return challengeResponse();
        if (url.includes('/utxos/')) {
          return new Response(JSON.stringify({ utxos: [outpointA] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith('/broadcast')) {
          const body = JSON.parse(String(init?.body)) as { rawtx: string };
          return new Response(JSON.stringify({ txid: Transaction.fromHex(body.rawtx).id('hex') }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`unexpected fetch: ${url}`);
      });

      await sendTextMessage({
        text: 'hello',
        class: 'message',
        senderKey: senderMaster,
        recipientPublicKeyHex: recipient.toPublicKey().toString(),
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      const broadcastCall = fetchImpl.mock.calls.find(([url]) => String(url).endsWith('/broadcast'));
      const rawtx = (JSON.parse(String(broadcastCall![1]?.body)) as { rawtx: string }).rawtx;
      const tx = Transaction.fromHex(rawtx);
      expect(tx.inputs.some((i) => i.sourceTXID === outpointA.txid && i.sourceOutputIndex === outpointA.vout)).toBe(
        true,
      );
      expect(await db.pendingSpends.get('b'.repeat(64))).toBeUndefined();
    });
  });

  describe('chained pending spends (mw-tfne4.33)', () => {
    it('AC1: keeps a chained pending entry alive even when the backend has not yet listed its input, so a later send never respends it', async () => {
      const senderKey = PrivateKey.fromRandom();
      const senderMaster = new Uint8Array(Utils.toArray(senderKey.toHex(), 'hex'));
      const recipient = PrivateKey.fromRandom();

      const outpointX = { txid: 'a'.repeat(64), vout: 0, satoshis: 10_000, height: 100 };
      const txidA = 'b'.repeat(64);
      const txidB = 'c'.repeat(64);
      const changeC = { txid: txidA, vout: 2, satoshis: 9_800 };
      const changeD = { txid: txidB, vout: 2, satoshis: 9_600 };

      // Entry A spent X and produced change C; entry B spent C and produced change D.
      // Neither A nor B has confirmed, so WhatsOnChain still lists only the original
      // coin X — it never lists C (A's change) or D (B's change) at all.
      await db.pendingSpends.put({
        txid: txidA,
        outpoints: [outpointKey(outpointX)],
        createdAt: new Date(),
        changeOutpoint: changeC,
      });
      await db.pendingSpends.put({
        txid: txidB,
        outpoints: [outpointKey(changeC)],
        createdAt: new Date(),
        changeOutpoint: changeD,
      });

      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (isChallengeRequest(url)) return challengeResponse();
        if (url.includes('/utxos/')) {
          return new Response(JSON.stringify({ utxos: [outpointX] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith('/broadcast')) {
          const body = JSON.parse(String(init?.body)) as { rawtx: string };
          const tx = Transaction.fromHex(body.rawtx);
          return new Response(JSON.stringify({ txid: tx.id('hex') }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`unexpected fetch: ${url}`);
      });

      await sendTextMessage({
        text: 'third',
        class: 'message',
        senderKey: senderMaster,
        recipientPublicKeyHex: recipient.toPublicKey().toString(),
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      const broadcastCall = fetchImpl.mock.calls.find(([url]) => String(url).endsWith('/broadcast'));
      expect(broadcastCall).toBeDefined();
      const rawtx = (JSON.parse(String(broadcastCall![1]?.body)) as { rawtx: string }).rawtx;
      const tx = Transaction.fromHex(rawtx);

      expect(tx.inputs).toHaveLength(1);
      expect(tx.inputs[0].sourceTXID).toBe(txidB);
      expect(tx.inputs[0].sourceOutputIndex).toBe(2);
      expect(
        tx.inputs.some((i) => i.sourceTXID === outpointX.txid && i.sourceOutputIndex === outpointX.vout),
      ).toBe(false);
      expect(tx.inputs.some((i) => i.sourceTXID === txidA && i.sourceOutputIndex === 2)).toBe(false);
    });

    it('AC2: never names the same outpoint twice among the inputs, even when the backend lists it twice', async () => {
      const senderKey = PrivateKey.fromRandom();
      const senderMaster = new Uint8Array(Utils.toArray(senderKey.toHex(), 'hex'));
      const recipient = PrivateKey.fromRandom();
      const outpointY = { txid: 'd'.repeat(64), vout: 1, satoshis: 10_000, height: 100 };

      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (isChallengeRequest(url)) return challengeResponse();
        if (url.includes('/utxos/')) {
          return new Response(JSON.stringify({ utxos: [outpointY, outpointY] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.endsWith('/broadcast')) {
          const body = JSON.parse(String(init?.body)) as { rawtx: string };
          const tx = Transaction.fromHex(body.rawtx);
          return new Response(JSON.stringify({ txid: tx.id('hex') }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`unexpected fetch: ${url}`);
      });

      await sendTextMessage({
        text: 'hello',
        class: 'message',
        senderKey: senderMaster,
        recipientPublicKeyHex: recipient.toPublicKey().toString(),
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      const broadcastCall = fetchImpl.mock.calls.find(([url]) => String(url).endsWith('/broadcast'));
      const rawtx = (JSON.parse(String(broadcastCall![1]?.body)) as { rawtx: string }).rawtx;
      const tx = Transaction.fromHex(rawtx);
      const keys = tx.inputs.map((i) => `${i.sourceTXID}:${i.sourceOutputIndex}`);
      expect(new Set(keys).size).toBe(keys.length);
      expect(tx.inputs).toHaveLength(1);
    });

    it('AC2: never names a pending entry\'s change outpoint twice when the backend already lists it too', async () => {
      const senderKey = PrivateKey.fromRandom();
      const senderMaster = new Uint8Array(Utils.toArray(senderKey.toHex(), 'hex'));
      const recipient = PrivateKey.fromRandom();
      const outpointX = { txid: 'e'.repeat(64), vout: 0, satoshis: 10_000, height: 100 };
      const txidA = 'f'.repeat(64);
      const changeC = { txid: txidA, vout: 2, satoshis: 9_800 };

      await db.pendingSpends.put({
        txid: txidA,
        outpoints: [outpointKey(outpointX)],
        createdAt: new Date(),
        changeOutpoint: changeC,
      });

      const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (isChallengeRequest(url)) return challengeResponse();
        if (url.includes('/utxos/')) {
          // The backend still lists X (not yet caught up removing it) but has also
          // started listing entry A's own change C as unspent.
          return new Response(
            JSON.stringify({ utxos: [outpointX, { txid: changeC.txid, vout: changeC.vout, satoshis: changeC.satoshis, height: 0 }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/broadcast')) {
          const body = JSON.parse(String(init?.body)) as { rawtx: string };
          const tx = Transaction.fromHex(body.rawtx);
          return new Response(JSON.stringify({ txid: tx.id('hex') }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`unexpected fetch: ${url}`);
      });

      await sendTextMessage({
        text: 'hello',
        class: 'message',
        senderKey: senderMaster,
        recipientPublicKeyHex: recipient.toPublicKey().toString(),
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      const broadcastCall = fetchImpl.mock.calls.find(([url]) => String(url).endsWith('/broadcast'));
      const rawtx = (JSON.parse(String(broadcastCall![1]?.body)) as { rawtx: string }).rawtx;
      const tx = Transaction.fromHex(rawtx);
      const keys = tx.inputs.map((i) => `${i.sourceTXID}:${i.sourceOutputIndex}`);
      expect(new Set(keys).size).toBe(keys.length);
      expect(tx.inputs.some((i) => i.sourceTXID === changeC.txid && i.sourceOutputIndex === changeC.vout)).toBe(
        true,
      );
    });
  });
});

describe('the spends of one key take turns (mw-06ggew.108)', () => {
  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await db.pendingSpends.clear();
  });

  const RICH = issueCost().totalSatoshis + 5_000;

  function keys() {
    const senderKey = PrivateKey.fromRandom();
    return {
      senderMaster: new Uint8Array(Utils.toArray(senderKey.toHex(), 'hex')),
      recipient: PrivateKey.fromRandom().toPublicKey().toString(),
    };
  }

  /** A backend that goes on listing the spent coin, takes every broadcast, and holds the first one until `end` is called. */
  function heldBackend() {
    let end!: () => void;
    const held = new Promise<void>((resolve) => (end = resolve));
    let broadcasts = 0;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (isChallengeRequest(url)) return challengeResponse();
      if (url.includes('/utxos/')) return utxosResponse(RICH);
      if (!url.endsWith('/broadcast')) throw new Error(`unexpected fetch: ${url}`);
      if (++broadcasts === 1) await held;
      const body = JSON.parse(String(init?.body)) as { rawtx: string };
      return new Response(JSON.stringify({ txid: Transaction.fromHex(body.rawtx).id('hex') }), { status: 200 });
    });
    return { fetchImpl: fetchImpl as unknown as typeof fetch, calls: fetchImpl.mock.calls, end };
  }

  type Calls = ReturnType<typeof heldBackend>['calls'];
  const coinReads = (calls: Calls) => calls.filter(([url]) => String(url).includes('/utxos/')).length;
  const broadcasts = (calls: Calls) =>
    calls
      .filter(([url]) => String(url).endsWith('/broadcast'))
      .map(([, init]) => Transaction.fromHex((JSON.parse(String(init?.body)) as { rawtx: string }).rawtx));
  const inputsOf = (tx: Transaction) => tx.inputs.map((input) => `${input.sourceTXID}:${input.sourceOutputIndex}`);
  const send = (senderKey: Uint8Array, recipientPublicKeyHex: string, fetchImpl: typeof fetch) =>
    sendTextMessage({ text: 'hello', class: 'message', senderKey, recipientPublicKeyHex, fetchImpl });

  it('a message sent while an issue is broadcasting waits, then goes out with none of its coins', async () => {
    const { senderMaster, recipient } = keys();
    const { fetchImpl, calls, end } = heldBackend();
    const issued = issueLicence({
      holderPublicKeyHex: recipient,
      collection: 'cairn',
      issuerKey: senderMaster,
      fetchImpl,
      provider: new FakeChainProvider(),
    });
    await vi.waitFor(() => expect(broadcasts(calls)).toHaveLength(1));

    const sent = send(senderMaster, recipient, fetchImpl);
    // a real-time wait: the message must list no coins while the issue is in flight
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(coinReads(calls)).toBe(1);
    expect(broadcasts(calls)).toHaveLength(1);

    end();
    await Promise.all([issued, sent]);
    const [mint, message] = broadcasts(calls);
    expect(inputsOf(message).filter((outpoint) => inputsOf(mint).includes(outpoint))).toEqual([]);
  });

  it('a message that fails lets the next one start at once', async () => {
    const { senderMaster, recipient } = keys();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const refusing = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (isChallengeRequest(url)) return challengeResponse();
      if (url.includes('/utxos/')) return utxosResponse(RICH);
      return new Response(JSON.stringify({ error: 'the network rejected it' }), { status: 400 });
    });
    await expect(send(senderMaster, recipient, refusing as unknown as typeof fetch)).rejects.toThrow('the network rejected it');
    const { fetchImpl, calls, end } = heldBackend();
    end();
    // No timer is moved on here, so a turn still held would never be given up.
    await send(senderMaster, recipient, fetchImpl);
    expect(broadcasts(calls)).toHaveLength(1);
  });

  it('a message that never ends holds the next one back 30 s at the most', async () => {
    const { senderMaster, recipient } = keys();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // The phone's database never answers the first message's note of its coins, so that send never ends.
    const add = vi.spyOn(pendingSpendsRepo, 'add').mockImplementationOnce(() => new Promise<void>(() => undefined));
    const { fetchImpl, calls, end } = heldBackend();
    end();
    void send(senderMaster, recipient, fetchImpl);
    await vi.waitFor(() => expect(add).toHaveBeenCalled());

    const sent = send(senderMaster, recipient, fetchImpl);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(coinReads(calls)).toBe(1);

    await vi.advanceTimersByTimeAsync(5_000);
    await sent;
    expect(broadcasts(calls)).toHaveLength(2);
  });
});
