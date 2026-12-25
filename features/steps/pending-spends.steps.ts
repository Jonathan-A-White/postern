// features/steps/pending-spends.steps.ts — runs features/pending-spends.feature under
// vitest via @amiceli/vitest-cucumber. Exercises sendTextMessage (src/services/send.ts)
// directly, the same way fixture.steps.ts exercises a service function without a screen.
import { expect, vi } from 'vitest';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import { PrivateKey, Transaction, Utils } from '@bsv/sdk';
import { sendTextMessage } from '../../src/services/send';
import { db } from '../../src/data/db';
import { challengeResponse, isChallengeRequest } from '../../tests/support/challenge-fetch';

const feature = await loadFeature('features/pending-spends.feature');

describeFeature(feature, ({ Scenario }) => {
  Scenario(
    'AC3: two messages sent within a minute both broadcast without a mempool conflict',
    ({ Given, When, Then, And }) => {
      const senderKey = PrivateKey.fromRandom();
      const senderMaster = new Uint8Array(Utils.toArray(senderKey.toHex(), 'hex'));
      const recipient = PrivateKey.fromRandom();
      const coin = { txid: 'c'.repeat(64), vout: 0, satoshis: 10_000, height: 100 };

      let fetchImpl: ReturnType<typeof vi.fn>;
      let firstTxid: string;
      let secondTxid: string;

      Given('the backend has one spendable coin and a stale unspent list that never drops it', async () => {
        await db.pendingSpends.clear();
        fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (isChallengeRequest(url)) return challengeResponse();
          if (url.includes('/utxos/')) {
            // WhatsOnChain keeps listing this coin as unspent even once a broadcast of
            // ours has spent it, and never shows the change output either.
            return new Response(JSON.stringify({ utxos: [coin] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          if (url.endsWith('/broadcast')) {
            const body = JSON.parse(String(init?.body)) as { rawtx: string };
            const txid = Transaction.fromHex(body.rawtx).id('hex');
            return new Response(JSON.stringify({ txid }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          throw new Error(`unexpected fetch: ${url}`);
        });
      });

      When('two messages are sent one after another', async () => {
        const sendParams = {
          class: 'message' as const,
          senderKey: senderMaster,
          recipientPublicKeyHex: recipient.toPublicKey().toString(),
          fetchImpl: fetchImpl as unknown as typeof fetch,
        };
        firstTxid = await sendTextMessage({ ...sendParams, text: 'what do you need from me to go forward' });
        secondTxid = await sendTextMessage({ ...sendParams, text: 'following up' });
      });

      Then('both broadcasts succeed with different transaction ids', () => {
        expect(firstTxid).toMatch(/^[0-9a-f]{64}$/);
        expect(secondTxid).toMatch(/^[0-9a-f]{64}$/);
        expect(secondTxid).not.toBe(firstTxid);
      });

      And('the second transaction does not spend the coin the first transaction already spent', () => {
        const broadcastCalls = fetchImpl.mock.calls.filter(([url]: [RequestInfo | URL]) =>
          String(url).endsWith('/broadcast'),
        );
        expect(broadcastCalls).toHaveLength(2);
        const secondRawtx = (JSON.parse(String(broadcastCalls[1][1]?.body)) as { rawtx: string }).rawtx;
        const secondTx = Transaction.fromHex(secondRawtx);
        expect(
          secondTx.inputs.some((i) => i.sourceTXID === coin.txid && i.sourceOutputIndex === coin.vout),
        ).toBe(false);
        expect(secondTx.inputs[0].sourceTXID).toBe(firstTxid);
      });
    },
  );

  Scenario(
    'mw-tfne4.33: a third message in a chain of unconfirmed sends never respends an earlier one\'s change',
    ({ Given, When, Then, And }) => {
      const senderKey = PrivateKey.fromRandom();
      const senderMaster = new Uint8Array(Utils.toArray(senderKey.toHex(), 'hex'));
      const recipient = PrivateKey.fromRandom();
      const coin = { txid: 'c'.repeat(64), vout: 0, satoshis: 10_000, height: 100 };

      let fetchImpl: ReturnType<typeof vi.fn>;
      let txids: string[];

      Given(
        'the backend has one spendable coin and a stale unspent list that never catches up on a whole chain',
        async () => {
          await db.pendingSpends.clear();
          fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (isChallengeRequest(url)) return challengeResponse();
            if (url.includes('/utxos/')) {
              // WhatsOnChain never catches up on any send in the chain: it keeps
              // listing only the original coin, and never lists any change output.
              return new Response(JSON.stringify({ utxos: [coin] }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              });
            }
            if (url.endsWith('/broadcast')) {
              const body = JSON.parse(String(init?.body)) as { rawtx: string };
              const txid = Transaction.fromHex(body.rawtx).id('hex');
              return new Response(JSON.stringify({ txid }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              });
            }
            throw new Error(`unexpected fetch: ${url}`);
          });
        },
      );

      When('three messages are sent one after another', async () => {
        const sendParams = {
          class: 'message' as const,
          senderKey: senderMaster,
          recipientPublicKeyHex: recipient.toPublicKey().toString(),
          fetchImpl: fetchImpl as unknown as typeof fetch,
        };
        txids = [
          await sendTextMessage({ ...sendParams, text: 'one' }),
          await sendTextMessage({ ...sendParams, text: 'two' }),
          await sendTextMessage({ ...sendParams, text: 'three' }),
        ];
      });

      Then('all three broadcasts succeed with different transaction ids', () => {
        expect(txids).toHaveLength(3);
        expect(new Set(txids).size).toBe(3);
        for (const txid of txids) expect(txid).toMatch(/^[0-9a-f]{64}$/);
      });

      And('no later transaction spends an outpoint an earlier transaction already spent', () => {
        const broadcastCalls = fetchImpl.mock.calls.filter(([url]: [RequestInfo | URL]) =>
          String(url).endsWith('/broadcast'),
        );
        expect(broadcastCalls).toHaveLength(3);
        const spentByEarlier = new Set<string>();
        for (const call of broadcastCalls) {
          const rawtx = (JSON.parse(String(call[1]?.body)) as { rawtx: string }).rawtx;
          const tx = Transaction.fromHex(rawtx);
          for (const input of tx.inputs) {
            const key = `${input.sourceTXID}:${input.sourceOutputIndex}`;
            expect(spentByEarlier.has(key)).toBe(false);
            spentByEarlier.add(key);
          }
        }
      });

      And('no transaction names the same outpoint twice among its inputs', () => {
        const broadcastCalls = fetchImpl.mock.calls.filter(([url]: [RequestInfo | URL]) =>
          String(url).endsWith('/broadcast'),
        );
        for (const call of broadcastCalls) {
          const rawtx = (JSON.parse(String(call[1]?.body)) as { rawtx: string }).rawtx;
          const tx = Transaction.fromHex(rawtx);
          const keys = tx.inputs.map((i) => `${i.sourceTXID}:${i.sourceOutputIndex}`);
          expect(new Set(keys).size).toBe(keys.length);
        }
      });
    },
  );

  Scenario(
    'mw-06ggew.108: a message sent while another is still on its way waits for it, so they never take the same coin',
    ({ Given, When, Then, And }) => {
      const senderKey = PrivateKey.fromRandom();
      const senderMaster = new Uint8Array(Utils.toArray(senderKey.toHex(), 'hex'));
      const recipient = PrivateKey.fromRandom();
      const coin = { txid: 'c'.repeat(64), vout: 0, satoshis: 10_000, height: 100 };

      let fetchImpl: ReturnType<typeof vi.fn>;
      let answerFirst: () => void;
      let sent: Promise<string[]>;

      const callsTo = (part: string) => fetchImpl.mock.calls.filter(([url]: [RequestInfo | URL]) => String(url).includes(part));

      Given('the backend has one spendable coin and holds the first broadcast unanswered', async () => {
        await db.pendingSpends.clear();
        const held = new Promise<void>((resolve) => (answerFirst = resolve));
        let broadcasts = 0;
        fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (isChallengeRequest(url)) return challengeResponse();
          if (url.includes('/utxos/')) return new Response(JSON.stringify({ utxos: [coin] }), { status: 200 });
          if (!url.endsWith('/broadcast')) throw new Error(`unexpected fetch: ${url}`);
          if (++broadcasts === 1) await held;
          const body = JSON.parse(String(init?.body)) as { rawtx: string };
          return new Response(JSON.stringify({ txid: Transaction.fromHex(body.rawtx).id('hex') }), { status: 200 });
        });
      });

      When('a second message is sent while the first is still on its way', async () => {
        const sendParams = {
          class: 'message' as const,
          senderKey: senderMaster,
          recipientPublicKeyHex: recipient.toPublicKey().toString(),
          fetchImpl: fetchImpl as unknown as typeof fetch,
        };
        const first = sendTextMessage({ ...sendParams, text: 'first' });
        await vi.waitFor(() => expect(callsTo('/broadcast')).toHaveLength(1));
        sent = Promise.all([first, sendTextMessage({ ...sendParams, text: 'second' })]);
      });

      Then('the second message lists no coins until the first has gone', async () => {
        // a real-time wait: the second message must list no coins while the first is in flight
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(callsTo('/utxos/')).toHaveLength(1);
        answerFirst();
        await sent;
        expect(callsTo('/utxos/')).toHaveLength(2);
      });

      And('the second transaction does not spend the coin the first transaction spent', async () => {
        const [firstTxid] = await sent;
        const secondRawtx = (JSON.parse(String(callsTo('/broadcast')[1][1]?.body)) as { rawtx: string }).rawtx;
        const inputs = Transaction.fromHex(secondRawtx).inputs;
        expect(inputs.map((i) => i.sourceTXID)).toEqual([firstTxid]);
      });
    },
  );
});
