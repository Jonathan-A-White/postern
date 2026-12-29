// tests/unit/add-account-twice.test.tsx — Settings left while 'Add account' is checking, then opened again: one add at a time for the
// whole page load, so a second 'Check and add' cannot add the same account twice (mw-06ggew.162).
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PrivateKey, Utils } from '@bsv/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountsSection } from '../../src/cockpit/AccountsSection';
import { db } from '../../src/data/db';
import { vaultRepo } from '../../src/data/repositories';
import { listAccounts, loadAccounts, resetAccounts } from '../../src/services/accounts';
import { lock, setKey } from '../../src/services/keySession';
import { publicKeyHexFromMasterKey } from '../../src/services/vault';
import { currentToasts, dismissAllToasts } from '../../src/ui/toastStore';
import { challengeResponse, isChallengeRequest } from '../support/challenge-fetch';

vi.mock('../../src/services/session', () => ({
  persistSession: vi.fn(async () => true),
  restoreSession: vi.fn(async () => null),
  clearSession: vi.fn(async () => undefined),
}));

const URL_TYPED = 'https://held.example/api';
const phoneMaster = new Uint8Array(Utils.toArray(PrivateKey.fromRandom().toHex(), 'hex'));
const PHONE_PUB = publicKeyHexFromMasterKey(phoneMaster);

let asked = 0; // how many times the new backend was asked about the key
let endHeld: (how: 'ok' | 'fail') => void = () => {};

function stubHeldBackend(): void {
  const held = new Promise<'ok' | 'fail'>((resolve) => {
    endHeld = resolve;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL | Request) => {
      if (isChallengeRequest(String(url))) return challengeResponse();
      asked += 1;
      if ((await held) === 'fail') throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify({ pubkey: PHONE_PUB, mayor: '', network: 'testnet', features: [] }), { headers: { 'Content-Type': 'application/json' } });
    }),
  );
}

const section = () => within(screen.getByRole('region', { name: 'Accounts' }));
const address = () => section().getByLabelText<HTMLInputElement>('Backend address');
const names = async () => (await listAccounts()).map((account) => account.name);
const openForm = () => userEvent.click(section().getByRole('button', { name: 'Add account' }));

/** Submits an add that the backend holds, leaves Settings, comes back and opens Add account again. */
async function addThenLeaveAndComeBack(): Promise<void> {
  const first = render(<AccountsSection />);
  await openForm();
  await userEvent.type(address(), URL_TYPED);
  await userEvent.type(section().getByLabelText('Name'), 'Roof');
  await userEvent.click(section().getByRole('button', { name: 'Check and add' }));
  await waitFor(() => expect(asked).toBe(1));
  first.unmount();
  render(<AccountsSection />);
  await openForm();
}

async function letGo(how: 'ok' | 'fail'): Promise<void> {
  await act(async () => {
    endHeld(how);
    await new Promise((resolve) => setImmediate(resolve));
  });
}

function expectGreyed(): void {
  expect(address().disabled).toBe(true);
  expect(section().getByLabelText<HTMLInputElement>('Name').disabled).toBe(true);
  expect(section().getByRole<HTMLButtonElement>('button', { name: 'Checking…' }).disabled).toBe(true);
}

async function expectLive(): Promise<void> {
  await waitFor(() => expect(address().disabled).toBe(false));
  expect(section().getByRole('button', { name: 'Check and add' })).toBeTruthy();
  expect(section().queryByRole('button', { name: 'Checking…' })).toBeNull();
}

beforeEach(async () => {
  asked = 0;
  dismissAllToasts();
  lock();
  await resetAccounts();
  await Promise.all([db.settings.clear(), db.vault.clear()]);
  await loadAccounts();
  await vaultRepo.save({ mode: 'phrase', ciphertext: new Uint8Array([1]).buffer, iv: new Uint8Array([2]), salt: new Uint8Array([3]), publicKeyHex: PHONE_PUB });
  setKey(phoneMaster);
  stubHeldBackend();
});

afterEach(async () => {
  await letGo('fail'); // nothing is left held for the next case
  vi.unstubAllGlobals();
  lock();
  await resetAccounts();
});

describe('mw-06ggew.162: Settings left while Add account is checking', () => {
  it('comes back to a greyed form that starts no second add, and the account is added once', async () => {
    await addThenLeaveAndComeBack();

    expectGreyed();
    // A submit that gets past the greyed controls starts nothing either: not even the form's own refusal of an empty address.
    await act(async () => {
      fireEvent.submit(address().closest('form') as HTMLFormElement);
    });
    expect(section().queryByRole('alert')).toBeNull();

    await letGo('ok');
    await waitFor(async () => expect(await names()).toEqual(['Postern', 'Roof']));
    await expectLive();
    await waitFor(() => expect(section().getAllByRole('listitem').map((item) => item.getAttribute('data-account'))).toEqual(['Postern', 'Roof']));
    expect(asked).toBe(1);
    expect(currentToasts()).toEqual([]);
  });

  it('says a check that fails after he has come back, adds nothing, and the form is live again', async () => {
    await addThenLeaveAndComeBack();
    expectGreyed();

    await letGo('fail');

    await waitFor(() => expect(currentToasts()).toEqual([expect.objectContaining({ tone: 'error', text: `“Roof”: Could not check the key with ${URL_TYPED}: Failed to fetch` })]));
    expect(await names()).toEqual(['Postern']);
    await expectLive();
  });
});
