// tests/unit/speech-account-switch.test.tsx — mw-06ggew.85: whatever is being read aloud stops when he
// switches account, so one account's words are never read out, or offered by the bar, under another.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TalkScreen } from '../../src/cockpit/TalkScreen';
import { db, FIRST_ACCOUNT_ID } from '../../src/data/db';
import { messagesRepo } from '../../src/data/repositories';
import { addAccount, onAccountLeaving, resetAccounts, switchAccount } from '../../src/services/accounts';
import { getSpeech, speak, stop } from '../../src/services/speech';
import { installHonestSpeech, type HonestSpeech } from '../support/honest-speech';

let speech: HonestSpeech;

beforeEach(async () => {
  cleanup();
  speech = installHonestSpeech();
  await Promise.all([db.settings.clear(), db.messages.clear(), db.view.clear()]);
});

afterEach(async () => {
  cleanup();
  stop();
  speech.uninstall();
  await resetAccounts();
});

async function readFromAConversation(): Promise<void> {
  const txid = '01'.repeat(32);
  await messagesRepo.put({
    id: `${txid}:0`,
    txid,
    vout: 0,
    seq: 1,
    class: 'message',
    to: '02'.padEnd(66, '0'),
    from: '03'.padEnd(66, '0'),
    ts: Math.floor(Date.now() / 1000),
    ciphertext: '',
    plaintext: 'Three things landed today.',
    direction: 'received',
    read: true,
  });
  window.history.replaceState(null, '', '/?v=talk&t=general');
  render(<TalkScreen thread="general" />);
  await userEvent.click(await screen.findByRole('button', { name: 'Read aloud' }));
  await waitFor(() => expect(getSpeech().status).toBe('playing'));
  await act(async () => speech.advance(0));
}

async function switchTo(id: string): Promise<void> {
  await act(async () => {
    if (id !== FIRST_ACCOUNT_ID) await addAccount({ id, name: id });
    await switchAccount(id);
  });
}

describe('a switch of account and what is being read aloud (mw-06ggew.85)', () => {
  it('stops a message read aloud from a conversation', async () => {
    await readFromAConversation();
    await switchTo('other');
    expect(getSpeech().status).toBe('idle');
    expect(speech.waiting()).toEqual([]);
  });

  it('stops nothing when the account asked for is already the active one', async () => {
    await readFromAConversation();
    await switchTo(FIRST_ACCOUNT_ID);
    expect(getSpeech().status).toBe('playing');
    expect(speech.waiting()).toEqual(['Three things landed today.']);
  });

  it('stops what began to be read while the switch still waited for the old account to finish', async () => {
    const done = onAccountLeaving(() => speak('Late words of the first account.'));
    try {
      await switchTo('other');
    } finally {
      done();
    }
    expect(getSpeech().status).toBe('idle');
    expect(speech.waiting()).toEqual([]);
  });
});
