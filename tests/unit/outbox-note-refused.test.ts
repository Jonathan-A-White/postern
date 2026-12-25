// tests/unit/outbox-note-refused.test.ts — mw-06ggew.98: once a record has gone, a note of it that the phone's
// database refuses neither fails the row nor sends the record again.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PrivateKey, Utils } from '@bsv/sdk';
import { chain, setChain, type Chain } from '../../src/chain';
import { db } from '../../src/data/db';
import { outboxRepo } from '../../src/data/repositories';
import { settledWrites } from '../../src/services/deliver';
import { enqueue, kickOutbox, settledOutbox } from '../../src/services/outbox';

const held = vi.hoisted(() => ({ key: new Uint8Array(32), mayorKey: '' }));

vi.mock('../../src/services/live', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/live')>()),
  deliverOptions: () => ({ key: held.key, mayorKey: held.mayorKey, direct: false, offline: false }),
}));

held.key = new Uint8Array(Utils.toArray('45'.repeat(32), 'hex'));
held.mayorKey = PrivateKey.fromHex('77'.repeat(32)).toPublicKey().toString();

const TXID = 'b'.repeat(64);
const realChain = chain;

/** Refuses the writes of a row that `refused` picks; the rest go to the real table. */
function refuse(refused: (changes: Parameters<typeof outboxRepo.update>[1]) => boolean): void {
  const real = outboxRepo.update.bind(outboxRepo);
  vi.spyOn(outboxRepo, 'update').mockImplementation((id, changes) =>
    refused(changes) ? Promise.reject(new Error('the disk is full')) : real(id, changes),
  );
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
}

function onChain(): ReturnType<typeof vi.fn> {
  const sendText = vi.fn(async () => TXID);
  setChain({ ...realChain, sendText } as Chain);
  return sendText;
}

const drained = async () => {
  await settledOutbox();
  await settledWrites();
};

afterEach(async () => {
  await drained();
  vi.restoreAllMocks();
  setChain(realChain);
  await db.messages.clear();
  await db.outbox.clear();
});

describe('a note refused after the record has gone', () => {
  it('the sent mark: the record is not sent again, and the mark is written once the phone takes it', async () => {
    const sendText = onChain();
    refuse((changes) => changes.state === 'sent');
    const id = await enqueue({ kind: 'message', payload: { thread: 'general', text: 'hello', files: [] } });
    await drained();
    kickOutbox(true);
    await drained();
    expect(sendText).toHaveBeenCalledTimes(1);
    expect((await db.outbox.get(id))?.error).toBeUndefined();

    vi.mocked(outboxRepo.update).mockRestore();
    kickOutbox(true);
    await drained();
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(await db.outbox.get(id)).toMatchObject({ state: 'sent', txid: TXID });
  });

  it('the note of a part: the rest of the message still goes, each part once', async () => {
    const sendText = onChain();
    refuse((changes) => (changes.payload as { sentParts?: unknown } | undefined)?.sentParts !== undefined);
    const id = await enqueue({ kind: 'message', payload: { thread: 'general', text: 'word '.repeat(30_000), files: [] } });
    await drained();
    const row = await outboxRepo.get(id);
    expect(row).toMatchObject({ state: 'sent', txid: TXID });
    expect(row?.error).toBeUndefined();
    expect(sendText.mock.calls.length).toBeGreaterThan(1);
    expect(new Set(sendText.mock.calls.map((call) => JSON.stringify(call[0]))).size).toBe(sendText.mock.calls.length);
  });
});
