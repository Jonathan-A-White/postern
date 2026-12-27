// plans/0021 decision 14: the daily unlock's persisted half. The master key is
// stored only wrapped with a non-extractable device key; it comes back while the
// day lasts, never after, and Lock removes it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { db } from '../../src/data/db';
import { sessionRepo } from '../../src/data/repositories';
import { clearSession, persistSession, restoreSession } from '../../src/services/session';

const KEY = new Uint8Array(Array.from({ length: 32 }, (_, i) => i + 1));

describe('session', () => {
  beforeEach(async () => {
    await db.session.clear();
  });

  it('never stores the key in the clear', async () => {
    expect(await persistSession(KEY, Date.now() + 60_000)).toBe(true);
    const row = await db.session.get('daily');
    expect(row).toBeDefined();
    const bytes = new Uint8Array(row!.ciphertext);
    expect(Array.from(bytes)).not.toEqual(Array.from(KEY));
    expect(row!.deviceKey.extractable).toBe(false);
  });

  it('gives the key back before it lapses', async () => {
    const expiresAt = Date.now() + 60_000;
    expect(await persistSession(KEY, expiresAt)).toBe(true);
    expect(await restoreSession()).toEqual({ key: KEY, expiresAt });
  });

  it('gives nothing back once it has lapsed, and forgets it', async () => {
    expect(await persistSession(KEY, Date.now() + 1_000)).toBe(true);
    expect(await restoreSession(Date.now() + 2_000)).toBeNull();
    expect(await db.session.get('daily')).toBeUndefined();
  });

  it('forgets it on clear', async () => {
    await persistSession(KEY, Date.now() + 60_000);
    await clearSession();
    expect(await restoreSession()).toBeNull();
  });
});

// mw-06ggew.146: a phone that refuses the delete (a full or failing disk) still reads, so the wrapped key stays.
// Lock is told whether the kept session is gone.
describe('session, when the phone refuses the delete', () => {
  const refusal = () => new Error('the disk is full');

  beforeEach(async () => {
    await db.session.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('says not gone when the delete is refused twice and the row is still there', async () => {
    await persistSession(KEY, Date.now() + 60_000);
    const clear = vi.spyOn(sessionRepo, 'clear').mockRejectedValue(refusal());
    expect(await clearSession()).toBe(false);
    expect(clear).toHaveBeenCalledTimes(2);
    expect(await db.session.get('daily')).toBeDefined();
  });

  it('says gone when the delete is refused once and then written', async () => {
    await persistSession(KEY, Date.now() + 60_000);
    vi.spyOn(sessionRepo, 'clear').mockRejectedValueOnce(refusal());
    expect(await clearSession()).toBe(true);
    expect(await db.session.get('daily')).toBeUndefined();
  });

  it('says gone when the delete is refused and there is no row', async () => {
    vi.spyOn(sessionRepo, 'clear').mockRejectedValue(refusal());
    expect(await clearSession()).toBe(true);
  });

  it('says gone when the delete is refused and the read fails too: there is nothing to restore', async () => {
    await persistSession(KEY, Date.now() + 60_000);
    vi.spyOn(sessionRepo, 'clear').mockRejectedValue(refusal());
    vi.spyOn(sessionRepo, 'get').mockRejectedValue(refusal());
    expect(await clearSession()).toBe(true);
  });
});
