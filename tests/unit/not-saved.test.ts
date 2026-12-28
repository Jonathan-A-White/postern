// mw-06ggew.154: a write the phone refuses is one named error that says NOT_SAVED; what the network and the server say is as before.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeSendError, MAY_HAVE_GONE, NOT_SENT } from '../../src/cockpit/send';
import { outboxRepo } from '../../src/data/repositories';
import { ApiTimeoutError, RefusedError } from '../../src/services/apiAuth';
import { enqueue, NotSavedError } from '../../src/services/outbox';
import { NOT_SAVED } from '../../src/ui/writeFailed';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a send that failed', () => {
  it('says NOT_SAVED when the phone refuses the write, and keeps the database error as the cause', async () => {
    const refusal = new Error('QuotaExceededError');
    vi.spyOn(outboxRepo, 'add').mockRejectedValueOnce(refusal);
    const err: unknown = await enqueue({ kind: 'action', bead: 'mw-a', payload: {} }).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(err).toBeInstanceOf(NotSavedError);
    expect((err as NotSavedError).cause).toBe(refusal);
    expect(describeSendError(err)).toBe(NOT_SAVED);
  });

  it("says a server's refusal in the server's words", () => {
    expect(describeSendError(new RefusedError('unknown class', 400))).toBe('unknown class');
  });

  it('says whether a timed out send could have gone', () => {
    expect(describeSendError(new ApiTimeoutError(true))).toBe(MAY_HAVE_GONE);
    expect(describeSendError(new ApiTimeoutError(false))).toBe(NOT_SENT);
  });
});
