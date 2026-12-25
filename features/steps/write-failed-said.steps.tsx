// features/steps/write-failed-said.steps.tsx — runs features/write-failed-said.feature (mw-06ggew.77, .99): writes
// whose failure comes back to a screen that may have closed, or to one of its rows while another is tapped. The real screens; the chain door, the billing
// backend and the blob read are doubles the scenario holds and then fails.
import '@testing-library/react/dont-cleanup-after-each';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, expect, vi } from 'vitest';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import { PrivateKey } from '@bsv/sdk';
import { chain, setChain, type Chain } from '../../src/chain';
import { IssueLicences } from '../../src/key/IssueLicences';
import { KeyVault } from '../../src/key';
import { Conversation } from '../../src/cockpit/Conversation';
import { FilterBar } from '../../src/cockpit/FilterBar';
import { SearchScreen } from '../../src/cockpit/SearchScreen';
import { saveFilter } from '../../src/cockpit/savedFilters';
import { db, type MessageRow } from '../../src/data/db';
import { settingsRepo, vaultRepo } from '../../src/data/repositories';
import { mergeConversation } from '../../src/model/conversation';
import { lock, setKey } from '../../src/services/keySession';
import { encodeThreadedMessage } from '../../src/services/threads';
import { createMnemonic } from '../../src/services/vault';
import { currentToasts, dismissAllToasts } from '../../src/ui/toastStore';
import { ISSUER_MASTER } from '../../tests/support/issue-burst';

const doubles = vi.hoisted(() => ({
  billing: undefined as Promise<void> | undefined,
  /** A held billing mark for one holder, where a scenario holds two at once. */
  billingFor: new Map<string, Promise<void>>(),
  blob: undefined as Promise<string> | undefined,
}));

vi.mock('../../src/services/billing', () => ({
  readApiOnly: async () => new Set<string>(),
  setApiOnly: (_key: Uint8Array, holder: string) => doubles.billingFor.get(holder) ?? doubles.billing,
}));
vi.mock('../../src/services/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/me')>()),
  fetchMe: async () => ({ pubkey: '', collections: [{ name: 'legend', app: 'Legend' }] }),
}));
vi.mock('../../src/services/blobs', () => ({ openAttachment: () => doubles.blob }));

const feature = await loadFeature('features/write-failed-said.feature');

const HOLDER_KEY = PrivateKey.fromHex('22'.repeat(32)).toPublicKey().toString();
const HOLDER_ADDRESS = 'mHolderOneAddress11111111111111111';
const HOLDER_SHOWN = 'mHolde…111111';
const SECOND_ADDRESS = 'mHolderTwoAddress22222222222222222';
const SECOND_TXID = 'b'.repeat(64);
const HOLDER_KEY_SHOWN = `${HOLDER_KEY.slice(0, 8)}…${HOLDER_KEY.slice(-6)}`;
const ORIGIN_TXID = 'a'.repeat(64);

/** A call the scenario holds, then fails or lets through. */
function held<T = never>(): { promise: Promise<T>; fail: (message: string) => Promise<void>; pass: (value: T) => Promise<void> } {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  // A call never made (a red run) must not count as an unhandled rejection.
  promise.catch(() => undefined);
  return {
    promise,
    fail: async (message) => {
      reject(new Error(message));
      await settle();
    },
    pass: async (value) => {
      resolve(value);
      await settle();
    },
  };
}

/** Whatever waits on an answer has run. */
const settle = async () => {
  for (let n = 0; n < 20; n += 1) await act(() => new Promise<void>((resolve) => setImmediate(resolve)));
};

let restore: Chain | undefined;
let fail: (message: string) => Promise<void>;

function stubChain(door: Partial<Chain>): void {
  restore = setChain({ ...chain, ...door });
}

async function fresh(): Promise<void> {
  cleanup();
  vi.restoreAllMocks();
  if (restore) setChain(restore);
  restore = undefined;
  dismissAllToasts();
  lock();
  doubles.billing = undefined;
  doubles.billingFor.clear();
  doubles.blob = undefined;
  await Promise.all([db.vault.clear(), db.settings.clear(), db.messages.clear()]);
}

afterAll(() => {
  cleanup();
  if (restore) setChain(restore);
  dismissAllToasts();
  lock();
  vi.restoreAllMocks();
});

const texts = () => currentToasts().map((t) => t.text);
const oneToast = async (text: string) => {
  await waitFor(() => expect(currentToasts()).toEqual([expect.objectContaining({ tone: 'error', text })]));
};
const noToast = () => expect(texts()).toEqual([]);

function expectNoKey(): void {
  for (const text of texts()) {
    expect(text).not.toContain(HOLDER_KEY);
    // neither his key nor any other run of hex long enough to be one
    expect(text).not.toMatch(/[0-9a-f]{32}/i);
  }
}

async function issuerScreen(door: Partial<Chain> = {}): Promise<void> {
  await fresh();
  stubChain({
    issuerBalance: async () => 50_000,
    issuedLicences: async () => [{ txid: ORIGIN_TXID, origin: `${ORIGIN_TXID}:0`, collection: 'legend', holder: HOLDER_ADDRESS, height: 100, revoked: false }],
    ...door,
  });
  render(<IssueLicences issuerKey={ISSUER_MASTER} />);
  await settle();
}

const revokeScreen = async () => {
  const call = held<{ txid: string }>();
  fail = call.fail;
  await issuerScreen({ revokeLicence: () => call.promise });
};
const confirmRevoke = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm revoke' }));
  await settle();
};

const entry = (txid: string, holder: string) => ({ txid, origin: `${txid}:0`, collection: 'legend', holder, height: 100, revoked: false });
const twoRows = { issuedLicences: async () => [entry(ORIGIN_TXID, HOLDER_ADDRESS), entry(SECOND_TXID, SECOND_ADDRESS)] };
const row = (n: 0 | 1) => within(screen.getAllByTestId('issued-row')[n]!);
const apiOnlySwitch = (n: 0 | 1) => row(n).getByRole('switch', { name: 'API only' });
const tap = async (element: HTMLElement) => {
  fireEvent.click(element);
  await settle();
};

const twoBillingScreen = async () => {
  await issuerScreen(twoRows);
  const first = held<void>();
  const second = held<void>();
  doubles.billingFor.set(HOLDER_ADDRESS, first.promise).set(SECOND_ADDRESS, second.promise);
  return { first, second };
};

const issueForm = async () => {
  const call = held<never>();
  fail = call.fail;
  await issuerScreen({ issueLicence: () => call.promise });
};
const confirmIssue = async () => {
  fireEvent.change(screen.getByLabelText("Holder's public key"), { target: { value: HOLDER_KEY } });
  fireEvent.change(screen.getByLabelText('Collection'), { target: { value: 'legend' } });
  fireEvent.click(screen.getByRole('button', { name: 'Issue' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm issue' }));
  await settle();
};

const billingScreen = async () => {
  const call = held<void>();
  await issuerScreen();
  fail = call.fail;
  doubles.billing = call.promise;
};
const turnOnApiOnly = async () => {
  fireEvent.click(screen.getByRole('switch', { name: 'API only' }));
  await settle();
};

const mintScreen = async () => {
  await fresh();
  const call = held<never>();
  fail = call.fail;
  stubChain({
    cachedLicenceStatus: async () => undefined,
    checkLicence: async () => ({ held: false, checkedAt: '2026-10-15T00:00:00Z' }),
    mintPending: async () => undefined,
    balance: async () => 50_000,
    mint: () => call.promise,
  });
  await vaultRepo.save({ mode: 'phrase', ciphertext: new ArrayBuffer(1), iv: new Uint8Array(12), publicKeyHex: HOLDER_KEY });
  setKey(ISSUER_MASTER);
  render(<KeyVault />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Mint my licence (testnet)' })).toBeEnabled());
};
const tapMint = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Mint my licence (testnet)' }));
  await settle();
};

/** The vault write is held: what the Key screen does after it is the scenario's to see. */
function holdVaultWrite(): void {
  const call = held<void>();
  fail = call.fail;
  vi.spyOn(vaultRepo, 'save').mockImplementation(() => call.promise);
}

/** A thread with one PDF in it, whose bytes are held back. */
async function fileThread(name: string): Promise<void> {
  await fresh();
  const call = held<string>();
  fail = call.fail;
  doubles.blob = call.promise;
  setKey(ISSUER_MASTER);
  const row: MessageRow = {
    id: `${'cd'.repeat(32)}:0`,
    txid: 'cd'.repeat(32),
    vout: 0,
    seq: 1,
    class: 'message',
    to: '02'.padEnd(66, '0'),
    from: '03'.padEnd(66, '0'),
    ts: 1_790_000_000,
    ciphertext: '',
    plaintext: encodeThreadedMessage({ text: '', attachment: { hash: '01'.repeat(32), size: 2048, mime: 'application/pdf', name } }),
    direction: 'received',
    read: true,
  };
  render(<Conversation items={mergeConversation([row])} />);
  await settle();
}
const tapSaveFile = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Save report.pdf' }));
  await settle();
};

const FILTER = { text: 'postern', buckets: [], rigs: [], hosts: [], types: [] };

const filterBar = async () => {
  render(<FilterBar filter={FILTER} onChange={() => undefined} rigs={[]} hosts={[]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Save filter' }));
  await settle();
};
const nameAndSave = async (name: string) => {
  fireEvent.change(screen.getByRole('textbox', { name: 'Filter name' }), { target: { value: name } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await settle();
};

describeFeature(feature, ({ Scenario, AfterEachScenario }) => {
  AfterEachScenario(() => cleanup());

  Scenario('mw-06ggew.77 AC-1: a revoke that fails after the Key screen closed is said in a toast', ({ Given, When, Then, And }) => {
    Given('a held licence on the Key screen and a backend that holds the revoke', revokeScreen);
    When('he confirms the revoke, leaves the Key screen and the revoke fails', async () => {
      await confirmRevoke();
      cleanup();
      await fail('the node said no');
    });
    Then('one toast says the revoke failed for that holder', () => oneToast(`Revoke for ${HOLDER_SHOWN} failed: the node said no`));
    And('the toast holds no key', expectNoKey);
  });

  Scenario('mw-06ggew.77 AC-1: a revoke that fails with the Key screen open is said on the screen and in no toast', ({ Given, When, Then, And }) => {
    Given('a held licence on the Key screen and a backend that holds the revoke', revokeScreen);
    When('he confirms the revoke and the revoke fails', async () => {
      await confirmRevoke();
      await fail('the node said no');
    });
    Then('the Key screen says why the revoke failed', () => {
      expect(within(screen.getByTestId('issued-row')).getByRole('alert')).toHaveTextContent('the node said no');
    });
    And('no toast is shown', noToast);
  });

  Scenario('mw-06ggew.77 AC-1: an issue that fails after the Key screen closed is said in a toast', ({ Given, When, Then, And }) => {
    Given('the Issue a licence form and a chain that holds the issue', issueForm);
    When('he confirms the issue, leaves the Key screen and the issue fails', async () => {
      await confirmIssue();
      cleanup();
      await fail('the node said no');
    });
    Then('one toast says the issue failed for that holder', () => oneToast(`Issue to ${HOLDER_KEY_SHOWN} failed: the node said no`));
    And('the toast holds no key', expectNoKey);
  });

  Scenario('mw-06ggew.77 AC-1: an issue that fails with the Key screen open is said on the screen and in no toast', ({ Given, When, Then, And }) => {
    Given('the Issue a licence form and a chain that holds the issue', issueForm);
    When('he confirms the issue and the issue fails', async () => {
      await confirmIssue();
      await fail('the node said no');
    });
    Then('the Key screen says why the issue failed', () => {
      expect(within(screen.getByRole('region', { name: 'Issue a licence' })).getByRole('alert')).toHaveTextContent('the node said no');
    });
    And('no toast is shown', noToast);
  });

  Scenario('mw-06ggew.77 AC-1: a licence that was issued, with only its date not kept, is not called a failed issue once he has left', ({ Given, When, Then }) => {
    let goThrough: () => Promise<void>;
    Given('the Issue a licence form, a chain that holds the issue and a phone that cannot keep its date', async () => {
      let resolve!: () => void;
      const issued = new Promise<{ txid: string; origin: string; collection: string; holder: string }>((yes) => {
        resolve = () => yes({ txid: ORIGIN_TXID, origin: `${ORIGIN_TXID}:0`, collection: 'legend', holder: HOLDER_ADDRESS });
      });
      goThrough = async () => {
        resolve();
        await waitFor(() => expect(settingsRepo.set).toHaveBeenCalled());
        await settle();
      };
      await issuerScreen({ issueLicence: () => issued });
      vi.spyOn(settingsRepo, 'set').mockRejectedValue(new Error('the disk is full'));
    });
    When('he confirms the issue, leaves the Key screen and the issue goes through', async () => {
      await confirmIssue();
      cleanup();
      await goThrough();
    });
    Then('no toast is shown', noToast);
  });

  Scenario('mw-06ggew.77 AC-1: a billing mark that fails after the Key screen closed is said in a toast', ({ Given, When, Then, And }) => {
    Given('a held licence on the Key screen and a backend that holds the billing mark', billingScreen);
    When('he turns on API only, leaves the Key screen and the mark fails', async () => {
      await turnOnApiOnly();
      cleanup();
      await fail('the backend answered 500');
    });
    Then('one toast says the billing mark failed for that holder', () => oneToast(`Billing mark for ${HOLDER_SHOWN} failed: the backend answered 500`));
    And('the toast holds no key', expectNoKey);
  });

  Scenario('mw-06ggew.77 AC-1: a billing mark that fails with the Key screen open is said on the screen and in no toast', ({ Given, When, Then, And }) => {
    Given('a held licence on the Key screen and a backend that holds the billing mark', billingScreen);
    When('he turns on API only and the mark fails', async () => {
      await turnOnApiOnly();
      await fail('the backend answered 500');
    });
    Then('the Key screen says the billing mark was not saved', () => {
      expect(within(screen.getByTestId('issued-row')).getByRole('alert')).toHaveTextContent('Could not save: the backend answered 500');
    });
    And('no toast is shown', noToast);
  });

  Scenario('mw-06ggew.77 AC-2: a mint that fails after he has left the Key screen is said in a toast', ({ Given, When, Then }) => {
    Given('the Key screen offers a mint and the chain holds it', mintScreen);
    When('he taps Mint, leaves the Key screen and the mint fails', async () => {
      await tapMint();
      cleanup();
      await fail('the node said no');
    });
    Then('one toast says the mint failed', () => oneToast('Licence mint failed: the node said no'));
  });

  Scenario('mw-06ggew.77 AC-2: a mint that fails with the Key screen open is said on the screen and in no toast', ({ Given, When, Then, And }) => {
    Given('the Key screen offers a mint and the chain holds it', mintScreen);
    When('he taps Mint and the mint fails', async () => {
      await tapMint();
      await fail('the node said no');
    });
    Then('the Key screen says why the mint failed', () => {
      expect(screen.getByText('the node said no')).toBeInTheDocument();
    });
    And('no toast is shown', noToast);
  });

  Scenario('mw-06ggew.77 AC-3: a refused save of a filter is said beside the box, which keeps the name', ({ Given, When, Then, And }) => {
    Given('a filter is being named and the settings write is refused', async () => {
      await fresh();
      vi.spyOn(settingsRepo, 'set').mockRejectedValue(new Error('the disk is full'));
      await filterBar();
    });
    When('he saves the filter as "mine"', () => nameAndSave('mine'));
    Then('the filter bar says the filter was not saved', () => {
      expect(within(screen.getByTestId('filter-bar')).getByRole('alert')).toHaveTextContent('Could not save the filter: the disk is full');
    });
    And('the box still holds "mine"', () => {
      expect(screen.getByRole('textbox', { name: 'Filter name' })).toHaveValue('mine');
    });
  });

  Scenario('mw-06ggew.77 AC-3: a refused save of a filter that fails after he has left is said in a toast', ({ Given, When, Then }) => {
    Given('a filter is being named and the settings write is held', async () => {
      await fresh();
      const call = held<void>();
      fail = call.fail;
      vi.spyOn(settingsRepo, 'set').mockImplementation(() => call.promise);
      await filterBar();
    });
    When('he saves the filter as "mine", leaves the filter bar and the write fails', async () => {
      await nameAndSave('mine');
      cleanup();
      await fail('the disk is full');
    });
    Then('one toast says the filter "mine" was not saved', () => oneToast('“mine”: Could not save the filter: the disk is full'));
  });

  Scenario('mw-06ggew.77 AC-3: a refused delete of a filter is said in a toast and the filter stays', ({ Given, When, Then, And }) => {
    Given('a saved filter "mine" is listed in Search and the settings write is refused', async () => {
      await fresh();
      await saveFilter({ name: 'mine', filter: FILTER });
      vi.spyOn(settingsRepo, 'set').mockRejectedValue(new Error('the disk is full'));
      render(<SearchScreen />);
      await screen.findByRole('button', { name: 'Delete mine' });
    });
    When('he deletes the filter "mine"', async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete mine' }));
      await settle();
    });
    Then('one toast says the filter "mine" was not deleted', () => oneToast('“mine” was not deleted: the disk is full'));
    And('the filter "mine" is still listed', () => {
      expect(screen.getByRole('button', { name: 'Delete mine' })).toBeInTheDocument();
    });
  });

  Scenario('mw-06ggew.77 AC-4: an attachment save that fails after the thread closed is said in a toast', ({ Given, When, Then }) => {
    Given('a thread with a file "report.pdf" whose bytes the backend holds back', () => fileThread('report.pdf'));
    When('he taps Save, leaves the thread and the file fails to load', async () => {
      await tapSaveFile();
      cleanup();
      await fail('the backend answered 500');
    });
    Then('one toast says saving "report.pdf" failed', () => oneToast('Saving report.pdf failed: the backend answered 500'));
  });

  Scenario('mw-06ggew.77 AC-4: an attachment save that fails with the thread open is said in the thread and in no toast', ({ Given, When, Then, And }) => {
    Given('a thread with a file "report.pdf" whose bytes the backend holds back', () => fileThread('report.pdf'));
    When('he taps Save and the file fails to load', async () => {
      await tapSaveFile();
      await fail('the backend answered 500');
    });
    Then('the thread says the file could not be loaded', () => {
      expect(screen.getByText('Could not load this file: the backend answered 500')).toBeInTheDocument();
    });
    And('no toast is shown', noToast);
  });

  Scenario('mw-06ggew.77 sweep: a new key that fails to be kept after he has left the Key screen is said in a toast', ({ Given, When, Then }) => {
    Given("a new key's words are shown and the vault write is held", async () => {
      await fresh();
      holdVaultWrite();
      render(<KeyVault />);
      fireEvent.click(await screen.findByRole('button', { name: 'Generate a new key' }));
      await screen.findAllByTestId('mnemonic-word');
    });
    When('he confirms the words, leaves the Key screen and the write fails', async () => {
      fireEvent.click(screen.getByRole('button', { name: "I've written it down" }));
      await waitFor(() => expect(vaultRepo.save).toHaveBeenCalled());
      cleanup();
      await fail('the disk is full');
    });
    Then('one toast says the key was not saved', () => oneToast('Saving the key failed: the disk is full'));
  });

  Scenario('mw-06ggew.77 sweep: a restored key that fails to be kept after he has left the Key screen is said in a toast', ({ Given, When, Then }) => {
    Given('a recovery phrase is typed to restore and the vault write is held', async () => {
      await fresh();
      holdVaultWrite();
      render(<KeyVault />);
      fireEvent.click(await screen.findByRole('button', { name: 'Restore from a phrase' }));
      fireEvent.change(screen.getByLabelText('Recovery phrase'), { target: { value: createMnemonic() } });
    });
    When('he taps Restore, leaves the Key screen and the write fails', async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
      await waitFor(() => expect(vaultRepo.save).toHaveBeenCalled());
      cleanup();
      await fail('the disk is full');
    });
    Then('one toast says the key was not saved', () => oneToast('Saving the key failed: the disk is full'));
  });

  Scenario('mw-06ggew.98 AC-1: a licence that was issued, with only its date not kept, is said as issued on the open screen, with its txid', ({ Given, When, Then, And }) => {
    Given('the Issue a licence form, a chain that takes the issue and a phone that cannot keep its date', async () => {
      await issuerScreen({
        issueLicence: async () => ({ txid: ORIGIN_TXID, origin: `${ORIGIN_TXID}:0`, collection: 'legend', holder: HOLDER_ADDRESS }),
      });
      vi.spyOn(settingsRepo, 'set').mockRejectedValue(new Error('the disk is full'));
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });
    When('he confirms the issue with the Key screen open', confirmIssue);
    Then('the Key screen says the licence was issued and shows its txid', async () => {
      const form = screen.getByRole('region', { name: 'Issue a licence' });
      await waitFor(() => expect(within(form).getByRole('link', { name: ORIGIN_TXID })).toBeInTheDocument());
      expect(form).toHaveTextContent(`Issued: ${ORIGIN_TXID}`);
      expect(console.warn).toHaveBeenCalledWith('Could not keep the date of the issue on this phone:', expect.any(Error));
    });
    And('no failure is said', () => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.queryByText('the disk is full')).not.toBeInTheDocument();
      noToast();
    });
  });

  Scenario("mw-06ggew.99 AC-1: while one row's revoke is in flight the other row's Revoke waits, and its failure is said on its own row", ({ Given, When, Then, And }) => {
    const revoke = vi.fn<Chain['revokeLicence']>();
    Given('two held licences on the Key screen and a backend that holds the revoke', async () => {
      const call = held<{ txid: string }>();
      fail = call.fail;
      revoke.mockReturnValue(call.promise);
      await issuerScreen({ ...twoRows, revokeLicence: revoke });
    });
    When('he confirms the revoke on the first row', async () => {
      await tap(row(0).getByRole('button', { name: 'Revoke' }));
      await tap(row(0).getByRole('button', { name: 'Confirm revoke' }));
    });
    Then("the second row's Revoke is disabled", () => {
      expect(row(1).getByRole('button', { name: 'Revoke' })).toBeDisabled();
    });
    When("he taps Revoke on the second row and the first row's revoke fails", async () => {
      await tap(row(1).getByRole('button', { name: 'Revoke' }));
      await fail('the node said no');
    });
    Then('the first row says why the revoke failed', () => {
      expect(row(0).getByRole('alert')).toHaveTextContent('the node said no');
      expect(row(1).queryByRole('alert')).not.toBeInTheDocument();
      expect(revoke).toHaveBeenCalledTimes(1);
    });
    And("the second row's Revoke can be tapped", () => {
      expect(row(1).getByRole('button', { name: 'Revoke' })).toBeEnabled();
    });
    And('no toast is shown', noToast);
  });

  Scenario('mw-06ggew.99 AC-2: two billing marks run side by side, and each row says what is its own', ({ Given, When, Then, And }) => {
    let marks: Awaited<ReturnType<typeof twoBillingScreen>>;
    Given('two held licences on the Key screen and a backend that holds each billing mark', async () => {
      marks = await twoBillingScreen();
    });
    When('he turns on API only on the first row and then on the second, and the first mark fails', async () => {
      await tap(apiOnlySwitch(0));
      await tap(apiOnlySwitch(1));
      await marks.first.fail('the backend answered 500');
    });
    Then('the first row says the billing mark was not saved', () => {
      expect(row(0).getByRole('alert')).toHaveTextContent('Could not save: the backend answered 500');
      expect(apiOnlySwitch(0)).toBeEnabled();
    });
    And("the second row's switch is still disabled and says it is saving", () => {
      expect(apiOnlySwitch(1)).toBeDisabled();
      expect(row(1).getByText('Saving…')).toBeInTheDocument();
    });
    When("the second row's mark is saved", () => marks.second.pass());
    Then("the second row's switch can be tapped again and shows API only", () => {
      expect(apiOnlySwitch(1)).toBeEnabled();
      expect(apiOnlySwitch(1)).toBeChecked();
      expect(row(1).queryByRole('alert')).not.toBeInTheDocument();
    });
    And('the first row still says its billing mark was not saved', () => {
      expect(row(0).getByRole('alert')).toHaveTextContent('Could not save: the backend answered 500');
    });
  });

  Scenario("mw-06ggew.99 AC-2: a failed billing mark stays on its row when the other row's switch is tapped", ({ Given, When, Then }) => {
    let marks: Awaited<ReturnType<typeof twoBillingScreen>>;
    Given('two held licences on the Key screen and a backend that holds each billing mark', async () => {
      marks = await twoBillingScreen();
    });
    When("the first row's mark fails and then he turns on API only on the second row", async () => {
      await tap(apiOnlySwitch(0));
      await marks.first.fail('the backend answered 500');
      await tap(apiOnlySwitch(1));
    });
    Then('the first row still says its billing mark was not saved', () => {
      expect(row(0).getByRole('alert')).toHaveTextContent('Could not save: the backend answered 500');
    });
  });
});
