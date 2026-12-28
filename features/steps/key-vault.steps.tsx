// features/steps/key-vault.steps.tsx — runs features/key-vault.feature under
// vitest via @amiceli/vitest-cucumber. See gate.steps.tsx for why
// dont-cleanup-after-each is imported and cleanup() is called by hand: each
// scenario below calls cleanup() itself before rendering, since several
// scenarios render the same KeyVault component in this one file and the
// automatic per-test cleanup is disabled.
import '@testing-library/react/dont-cleanup-after-each';
import { render, screen, cleanup, waitFor, act, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, expect, vi, type MockInstance } from 'vitest';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import { KeyVault } from '../../src/key';
import { forgetIssuerWork } from '../../src/key/issuerWork';
import { db } from '../../src/data/db';
import { vaultRepo } from '../../src/data/repositories';
import { createMnemonic, deriveMasterKey, publicKeyHexFromMasterKey } from '../../src/services/vault';
import { lock } from '../../src/services/keySession';
import {
  installMockAuthenticator,
  removeMockAuthenticator,
  type MockAuthenticator,
} from '../../tests/support/webauthn-mock';

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function freshScreen() {
  cleanup();
  vi.restoreAllMocks();
  removeMockAuthenticator();
  await db.vault.clear();
  lock();
  forgetIssuerWork();
}

/** A promise the step resolves, to hold a piece of work half done. */
function gate() {
  let open = () => {};
  const passed = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { passed, open };
}

/** Both taps land before a render, as two quick taps can: the button is still live for the second one. */
function tapTwice(name: string) {
  const button = screen.getByRole('button', { name });
  act(() => {
    fireEvent.click(button);
    fireEvent.click(button);
  });
}

function holdSave(held: Promise<void>) {
  const save = vaultRepo.save.bind(vaultRepo);
  return vi.spyOn(vaultRepo, 'save').mockImplementation(async (row) => {
    await held;
    await save(row);
  });
}

function refuseFirstSave() {
  return vi.spyOn(vaultRepo, 'save').mockRejectedValueOnce(new Error('The phone is full'));
}

const button = (name: string) => screen.getByRole('button', { name });
const phraseBox = () => screen.getByLabelText('Recovery phrase');
const enterPhrase = (phrase: string) => fireEvent.change(phraseBox(), { target: { value: phrase } });
const APLE_PHRASE = 'Aple ' + 'abandon '.repeat(10) + 'about';

async function openRestore(phrase: string) {
  render(<KeyVault />);
  await userEvent.click(await screen.findByRole('button', { name: 'Restore from a phrase' }));
  enterPhrase(phrase);
}

async function openReveal() {
  render(<KeyVault />);
  await userEvent.click(await screen.findByRole('button', { name: 'Generate a new key' }));
  await screen.findAllByTestId('mnemonic-word');
}

/** Stores a new key on this phone, locks it, and opens the screen on it. Returns its phrase. */
async function openLocked(unlockName: string) {
  await openReveal();
  const mnemonic = screen
    .getAllByTestId('mnemonic-word')
    .map((word) => word.textContent)
    .join(' ');
  await userEvent.click(button("I've written it down"));
  await screen.findByText('Key unlocked');
  cleanup();
  lock();
  render(<KeyVault />);
  await screen.findByRole('button', { name: unlockName });
  return mnemonic;
}

const feature = await loadFeature('features/key-vault.feature');

describeFeature(feature, ({ Scenario }) => {
  Scenario('AC-1: generating a new key shows the recovery phrase once', ({ Given, When, Then, And }) => {
    Given('the key screen is opened', async () => {
      await freshScreen();
      render(<KeyVault />);
      await screen.findByRole('button', { name: 'Generate a new key' });
    });

    When('"Generate a new key" is chosen', async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Generate a new key' }));
    });

    Then('a 12-word recovery phrase is shown', async () => {
      const words = await screen.findAllByTestId('mnemonic-word');
      expect(words).toHaveLength(12);
    });

    And('a button to confirm the phrase has been written down is shown', () => {
      expect(screen.getByRole('button', { name: "I've written it down" })).toBeInTheDocument();
    });
  });

  Scenario('AC-2: a fingerprint-capable phone wraps the key with the passkey', ({ Given, And, When, Then }) => {
    Given('a platform passkey with fingerprint unlock is available', async () => {
      await freshScreen();
      installMockAuthenticator({ prfSupported: true });
    });

    And('the key screen is opened', async () => {
      render(<KeyVault />);
      await screen.findByRole('button', { name: 'Generate a new key' });
    });

    When('a new key is generated and the phrase is confirmed', async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Generate a new key' }));
      await screen.findAllByTestId('mnemonic-word');
      await userEvent.click(screen.getByRole('button', { name: "I've written it down" }));
    });

    Then('the key is unlocked', async () => {
      expect(await screen.findByText('Key unlocked')).toBeInTheDocument();
    });

    And('the wrapped key is stored for unlock by fingerprint', async () => {
      const row = await db.vault.get('default');
      expect(row?.mode).toBe('prf');
    });
  });

  Scenario('AC-3: a phone without a fingerprint passkey falls back to the phrase', ({ Given, And, When, Then }) => {
    Given('no platform passkey is available', async () => {
      await freshScreen();
    });

    And('the key screen is opened', async () => {
      render(<KeyVault />);
      await screen.findByRole('button', { name: 'Generate a new key' });
    });

    When('a new key is generated and the phrase is confirmed', async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Generate a new key' }));
      await screen.findAllByTestId('mnemonic-word');
      await userEvent.click(screen.getByRole('button', { name: "I've written it down" }));
    });

    Then('the key is unlocked', async () => {
      expect(await screen.findByText('Key unlocked')).toBeInTheDocument();
    });

    And('the wrapped key is stored for unlock by the recovery phrase', async () => {
      const row = await db.vault.get('default');
      expect(row?.mode).toBe('phrase');
    });
  });

  Scenario('AC-4: the key restores on a new phone from the recovery phrase', ({ Given, When, Then }) => {
    let mnemonic = '';
    let expectedKey = new Uint8Array();

    Given('a fresh phone with no stored key', async () => {
      await freshScreen();
      mnemonic = createMnemonic();
      expectedKey = await deriveMasterKey(mnemonic);
      render(<KeyVault />);
      await screen.findByRole('button', { name: 'Restore from a phrase' });
    });

    When('the recovery phrase from a previously generated key is entered to restore it', async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Restore from a phrase' }));
      await userEvent.type(screen.getByLabelText('Recovery phrase'), mnemonic);
      await userEvent.click(screen.getByRole('button', { name: 'Restore' }));
    });

    Then('the restored key matches the original key', async () => {
      expect(await screen.findByText(`Key fingerprint: ${toHex(expectedKey.slice(0, 4))}`)).toBeInTheDocument();
    });
  });

  Scenario(
    'AC-5: a capitalised, newline-trailed, double-spaced phrase still unlocks a phrase-wrapped key',
    ({ Given, When, Then }) => {
      let mnemonic = '';

      Given('a phrase-wrapped vault exists from a previously generated key', async () => {
        await freshScreen();
        const { unmount } = render(<KeyVault />);
        await userEvent.click(await screen.findByRole('button', { name: 'Generate a new key' }));
        const words = await screen.findAllByTestId('mnemonic-word');
        mnemonic = words.map((word) => word.textContent).join(' ');
        await userEvent.click(screen.getByRole('button', { name: "I've written it down" }));
        await screen.findByText('Key unlocked');
        unmount();
        cleanup();
        lock();
        render(<KeyVault />);
        await screen.findByRole('button', { name: 'Unlock' });
      });

      When(
        'the recovery phrase is typed with a capital first letter, a trailing newline and a double space and used to unlock',
        async () => {
          const words = mnemonic.split(' ');
          const capitalised = words[0][0].toUpperCase() + words[0].slice(1);
          const distorted = `${capitalised}  ${words.slice(1).join(' ')}\n`;
          await userEvent.type(screen.getByLabelText('Recovery phrase'), distorted);
          await userEvent.click(screen.getByRole('button', { name: 'Unlock' }));
        },
      );

      Then('the key is unlocked', async () => {
        expect(await screen.findByText('Key unlocked')).toBeInTheDocument();
      });
    },
  );

  Scenario('AC-6: an unknown word in the recovery phrase is named in the error', ({ Given, When, Then }) => {
    Given('the key screen is opened', async () => {
      await freshScreen();
      render(<KeyVault />);
      await screen.findByRole('button', { name: 'Restore from a phrase' });
    });

    When('a phrase containing the word "Aple" is submitted to restore', async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Restore from a phrase' }));
      const phrase = 'Aple ' + 'abandon '.repeat(10) + 'about';
      await userEvent.type(screen.getByLabelText('Recovery phrase'), phrase);
      await userEvent.click(screen.getByRole('button', { name: 'Restore' }));
    });

    Then('the error names "Aple" as not a word of the recovery list', async () => {
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent("'Aple' is not a word of the recovery list."));
    });
  });

  Scenario('AC-7: the locked screen names the recovery-phrase unlock mode', ({ Given, When, Then }) => {
    Given('a phrase-wrapped vault exists from a previously generated key', async () => {
      await freshScreen();
      const { unmount } = render(<KeyVault />);
      await userEvent.click(await screen.findByRole('button', { name: 'Generate a new key' }));
      await screen.findAllByTestId('mnemonic-word');
      await userEvent.click(screen.getByRole('button', { name: "I've written it down" }));
      await screen.findByText('Key unlocked');
      unmount();
    });

    When('the key screen is reopened', async () => {
      cleanup();
      lock();
      render(<KeyVault />);
    });

    Then('the locked screen says the key is wrapped by the recovery phrase', async () => {
      expect(await screen.findByText('The key is locked.')).toBeInTheDocument();
      expect(
        await screen.findByText(/fingerprint unlock is not available on this phone or browser/i),
      ).toBeInTheDocument();
    });
  });

  Scenario(
    'AC-8: the generated words are shown on one line and the Copy button copies exactly the twelve words',
    ({ Given, And, When, Then }) => {
      let mnemonic = '';
      let writeText: ReturnType<typeof vi.fn>;

      Given('the key screen is opened', async () => {
        await freshScreen();
        writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', {
          value: { writeText },
          configurable: true,
          writable: true,
        });
        render(<KeyVault />);
        await screen.findByRole('button', { name: 'Generate a new key' });
      });

      And('a new key has been generated', async () => {
        await userEvent.click(screen.getByRole('button', { name: 'Generate a new key' }));
        const words = await screen.findAllByTestId('mnemonic-word');
        mnemonic = words.map((word) => word.textContent).join(' ');
      });

      When('"Copy the twelve words" is tapped', async () => {
        await userEvent.click(screen.getByRole('button', { name: 'Copy the twelve words' }));
      });

      Then('the twelve words are shown on a single line with no line breaks', () => {
        const container = screen.getByTestId('mnemonic-words');
        expect(container.textContent).toBe(mnemonic);
        expect(container.textContent).not.toMatch(/\n/);
      });

      And('the clipboard holds exactly the twelve space-joined words', () => {
        expect(writeText).toHaveBeenCalledWith(mnemonic);
      });
    },
  );

  Scenario('AC-9: a phrase pasted one word per line unlocks a phrase-wrapped key', ({ Given, When, Then }) => {
    let mnemonic = '';

    Given('a phrase-wrapped vault exists from a previously generated key', async () => {
      await freshScreen();
      const { unmount } = render(<KeyVault />);
      await userEvent.click(await screen.findByRole('button', { name: 'Generate a new key' }));
      const words = await screen.findAllByTestId('mnemonic-word');
      mnemonic = words.map((word) => word.textContent).join(' ');
      await userEvent.click(screen.getByRole('button', { name: "I've written it down" }));
      await screen.findByText('Key unlocked');
      unmount();
      cleanup();
      lock();
      render(<KeyVault />);
      await screen.findByRole('button', { name: 'Unlock' });
    });

    When('the recovery phrase is typed one word per line and used to unlock', async () => {
      const oneWordPerLine = mnemonic.split(' ').join('\n');
      await userEvent.type(screen.getByLabelText('Recovery phrase'), oneWordPerLine);
      await userEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    });

    Then('the key is unlocked', async () => {
      expect(await screen.findByText('Key unlocked')).toBeInTheDocument();
    });
  });

  Scenario('AC-10: no platform passkey names the fallback as unavailable', ({ Given, And, When, Then }) => {
    Given('no platform passkey is available', async () => {
      await freshScreen();
    });

    And('the key screen is opened', async () => {
      render(<KeyVault />);
      await screen.findByRole('button', { name: 'Generate a new key' });
    });

    When('a new key is generated and the phrase is confirmed', async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Generate a new key' }));
      await screen.findAllByTestId('mnemonic-word');
      await userEvent.click(screen.getByRole('button', { name: "I've written it down" }));
    });

    Then('the confirmation names the case as fingerprint unlock not available on this phone or browser', async () => {
      expect(
        await screen.findByText(/fingerprint unlock was not used: fingerprint unlock is not available/i),
      ).toBeInTheDocument();
    });

    And('the locked screen on reopening names the same case', async () => {
      cleanup();
      lock();
      render(<KeyVault />);
      expect(
        await screen.findByText(/fingerprint unlock is not available on this phone or browser/i),
      ).toBeInTheDocument();
    });
  });

  Scenario('AC-11: a passkey created without PRF support names the fallback', ({ Given, And, When, Then }) => {
    Given('a platform passkey without PRF support is available', async () => {
      await freshScreen();
      installMockAuthenticator({ prfSupported: false });
    });

    And('the key screen is opened', async () => {
      render(<KeyVault />);
      await screen.findByRole('button', { name: 'Generate a new key' });
    });

    When('a new key is generated and the phrase is confirmed', async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Generate a new key' }));
      await screen.findAllByTestId('mnemonic-word');
      await userEvent.click(screen.getByRole('button', { name: "I've written it down" }));
    });

    Then('the confirmation names the case as the passkey being created but reporting no PRF support', async () => {
      expect(
        await screen.findByText(/fingerprint unlock was not used: the passkey was created but reports no PRF support/i),
      ).toBeInTheDocument();
    });

    And('the locked screen on reopening names the same case', async () => {
      cleanup();
      lock();
      render(<KeyVault />);
      expect(
        await screen.findByText(/the passkey was created but reports no PRF support/i),
      ).toBeInTheDocument();
    });
  });

  Scenario(
    'AC-12: a passkey that reports PRF support but returns no secret names the fallback',
    ({ Given, And, When, Then }) => {
      Given('a platform passkey that reports PRF support but returns no secret is available', async () => {
        await freshScreen();
        installMockAuthenticator({ prfSupported: true, prfGetResult: 'empty' });
      });

      And('the key screen is opened', async () => {
        render(<KeyVault />);
        await screen.findByRole('button', { name: 'Generate a new key' });
      });

      When('a new key is generated and the phrase is confirmed', async () => {
        await userEvent.click(screen.getByRole('button', { name: 'Generate a new key' }));
        await screen.findAllByTestId('mnemonic-word');
        await userEvent.click(screen.getByRole('button', { name: "I've written it down" }));
      });

      Then('the confirmation names the case as the passkey returning no usable fingerprint secret', async () => {
        expect(
          await screen.findByText(/fingerprint unlock was not used: the passkey did not return a usable fingerprint secret/i),
        ).toBeInTheDocument();
      });

      And('the locked screen on reopening names the same case', async () => {
        cleanup();
        lock();
        render(<KeyVault />);
        expect(
          await screen.findByText(/the passkey did not return a usable fingerprint secret/i),
        ).toBeInTheDocument();
      });
    },
  );

  Scenario('AC-13: a PRF-capable phone offers to unlock by fingerprint on reopening', ({ Given, And, When, Then }) => {
    Given('a platform passkey with fingerprint unlock is available', async () => {
      await freshScreen();
      installMockAuthenticator({ prfSupported: true });
    });

    And('the key screen is opened', async () => {
      render(<KeyVault />);
      await screen.findByRole('button', { name: 'Generate a new key' });
    });

    When('a new key is generated and the phrase is confirmed', async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Generate a new key' }));
      await screen.findAllByTestId('mnemonic-word');
      await userEvent.click(screen.getByRole('button', { name: "I've written it down" }));
      await screen.findByText('Key unlocked');
    });

    And('the key screen is reopened', () => {
      cleanup();
      lock();
      render(<KeyVault />);
    });

    Then('the locked screen offers to unlock with your fingerprint', async () => {
      expect(await screen.findByText('The key is locked.')).toBeInTheDocument();
      expect(await screen.findByRole('button', { name: 'Unlock with your fingerprint' })).toBeInTheDocument();
    });
  });

  Scenario(
    'mw-tfne4.18 AC2: a dismissed fingerprint prompt on the key vault screen says "Unlock cancelled"',
    ({ Given, When, Then, And }) => {
      Given('a PRF-wrapped vault exists and the fingerprint prompt will be dismissed', async () => {
        await freshScreen();
        installMockAuthenticator({ prfSupported: true, prfGetResult: 'not-allowed' });
        const key = await deriveMasterKey(createMnemonic());
        await vaultRepo.save({
          mode: 'prf',
          ciphertext: new ArrayBuffer(16),
          iv: new Uint8Array(12),
          credentialId: crypto.getRandomValues(new Uint8Array(16)).buffer,
          publicKeyHex: publicKeyHexFromMasterKey(key),
        });
        render(<KeyVault />);
        await screen.findByRole('button', { name: 'Unlock with your fingerprint' });
      });

      When('"Unlock with your fingerprint" is tapped', async () => {
        await userEvent.click(screen.getByRole('button', { name: 'Unlock with your fingerprint' }));
      });

      Then('the error says "Unlock cancelled. Tap Unlock to try again."', async () => {
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Unlock cancelled. Tap Unlock to try again.'));
      });

      And('the raw browser sentence and the w3.org link never appear', () => {
        expect(screen.queryByText(/timed out or was not allowed/i)).not.toBeInTheDocument();
        expect(screen.queryByText(/w3\.org/i)).not.toBeInTheDocument();
      });

      And('"Unlock with your fingerprint" is still offered', () => {
        expect(screen.getByRole('button', { name: 'Unlock with your fingerprint' })).toBeInTheDocument();
      });
    },
  );

  Scenario(
    'mw-06ggew.148 AC1: two taps on "Restore" save the key once and ask for one passkey',
    ({ Given, When, Then, And }) => {
      const held = gate();
      let save: ReturnType<typeof holdSave>;
      let passkey: MockAuthenticator;

      Given('the restore screen holds a recovery phrase on a fingerprint phone, and the save is held', async () => {
        await freshScreen();
        passkey = installMockAuthenticator({ prfSupported: true });
        await openRestore(createMnemonic());
        save = holdSave(held.passed);
      });

      When('"Restore" is tapped twice', async () => {
        tapTwice('Restore');
        await waitFor(() => expect(save).toHaveBeenCalled());
      });

      Then('"Restore" and the phrase box are disabled', () => {
        expect(button('Restore')).toBeDisabled();
        expect(phraseBox()).toBeDisabled();
      });

      And('once the save is let go the key is unlocked, after one save and one passkey', async () => {
        held.open();
        await screen.findByText('Key unlocked');
        expect(save).toHaveBeenCalledTimes(1);
        expect(passkey.create).toHaveBeenCalledTimes(1);
      });
    },
  );

  Scenario(
    'mw-06ggew.148 AC2: two taps on "I\'ve written it down" save the key once and ask for one passkey',
    ({ Given, When, Then, And }) => {
      const held = gate();
      let save: ReturnType<typeof holdSave>;
      let passkey: MockAuthenticator;

      Given('a new key is shown on a fingerprint phone, and the save is held', async () => {
        await freshScreen();
        passkey = installMockAuthenticator({ prfSupported: true });
        await openReveal();
        save = holdSave(held.passed);
      });

      When('"I\'ve written it down" is tapped twice', async () => {
        tapTwice("I've written it down");
        await waitFor(() => expect(save).toHaveBeenCalled());
      });

      Then('"I\'ve written it down" is disabled', () => {
        expect(button("I've written it down")).toBeDisabled();
      });

      And('once the save is let go the key is unlocked, after one save and one passkey', async () => {
        held.open();
        await screen.findByText('Key unlocked');
        expect(save).toHaveBeenCalledTimes(1);
        expect(passkey.create).toHaveBeenCalledTimes(1);
      });
    },
  );

  Scenario('mw-06ggew.148 AC2: two taps on "Unlock" derive from the phrase once', ({ Given, When, Then, And }) => {
    const held = gate();
    let derive: ReturnType<typeof vi.spyOn<SubtleCrypto, 'deriveKey'>>;

    Given('the phrase-locked screen holds the recovery phrase, and the derivation is held', async () => {
      await freshScreen();
      enterPhrase(await openLocked('Unlock'));
      const deriveKey = crypto.subtle.deriveKey.bind(crypto.subtle);
      derive = vi.spyOn(crypto.subtle, 'deriveKey').mockImplementation(async (...args) => {
        await held.passed;
        return deriveKey(...args);
      });
    });

    When('"Unlock" is tapped twice', async () => {
      tapTwice('Unlock');
      await waitFor(() => expect(derive).toHaveBeenCalled());
    });

    Then('"Unlock" and the phrase box are disabled', () => {
      expect(button('Unlock')).toBeDisabled();
      expect(phraseBox()).toBeDisabled();
    });

    And('once the derivation is let go the key is unlocked, after one derivation', async () => {
      held.open();
      await screen.findByText('Key unlocked');
      expect(derive).toHaveBeenCalledTimes(1);
    });
  });

  Scenario(
    'mw-06ggew.148 AC2: two taps on "Unlock with your fingerprint" ask for the fingerprint once',
    ({ Given, When, Then, And }) => {
      const held = gate();
      let passkey: MockAuthenticator;

      Given('the fingerprint-locked screen is open, and the fingerprint prompt is held', async () => {
        await freshScreen();
        passkey = installMockAuthenticator({ prfSupported: true });
        await openLocked('Unlock with your fingerprint');
        const answer = passkey.get.getMockImplementation()!;
        passkey.get.mockClear();
        passkey.get.mockImplementation(async () => {
          await held.passed;
          return answer();
        });
      });

      When('"Unlock with your fingerprint" is tapped twice', async () => {
        tapTwice('Unlock with your fingerprint');
        await waitFor(() => expect(passkey.get).toHaveBeenCalled());
      });

      Then('"Unlock with your fingerprint" is disabled', () => {
        expect(button('Unlock with your fingerprint')).toBeDisabled();
      });

      And('once the prompt is answered the key is unlocked, after one prompt', async () => {
        held.open();
        await screen.findByText('Key unlocked');
        expect(passkey.get).toHaveBeenCalledTimes(1);
      });
    },
  );

  Scenario(
    'mw-06ggew.148 AC3: a refused save leaves "Restore" live and the phrase in the box',
    ({ Given, When, Then, And }) => {
      const mnemonic = createMnemonic();

      Given('the restore screen holds a recovery phrase, and the phone refuses the first save', async () => {
        await freshScreen();
        await openRestore(mnemonic);
        refuseFirstSave();
      });

      When('"Restore" is tapped and the save is refused', async () => {
        await userEvent.click(button('Restore'));
      });

      Then('the error says what the save said', async () => {
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The phone is full'));
      });

      And('"Restore" and the phrase box are live, with the phrase still in the box', async () => {
        await waitFor(() => expect(button('Restore')).toBeEnabled());
        expect(phraseBox()).toBeEnabled();
        expect(phraseBox()).toHaveValue(mnemonic);
      });

      And('a second tap on "Restore" unlocks the key', async () => {
        await userEvent.click(button('Restore'));
        expect(await screen.findByText('Key unlocked')).toBeInTheDocument();
      });
    },
  );

  Scenario('mw-06ggew.148 AC3: a refused save leaves "I\'ve written it down" live', ({ Given, When, Then, And }) => {
    Given('a new key is shown, and the phone refuses the first save', async () => {
      await freshScreen();
      await openReveal();
      refuseFirstSave();
    });

    When('"I\'ve written it down" is tapped and the save is refused', async () => {
      await userEvent.click(button("I've written it down"));
    });

    Then('the error says what the save said', async () => {
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The phone is full'));
    });

    And('"I\'ve written it down" is live again, and a second tap unlocks the key', async () => {
      await waitFor(() => expect(button("I've written it down")).toBeEnabled());
      await userEvent.click(button("I've written it down"));
      expect(await screen.findByText('Key unlocked')).toBeInTheDocument();
    });
  });

  Scenario(
    'mw-06ggew.148 AC3: a phrase with a wrong word leaves "Restore" live and the phrase in the box',
    ({ Given, When, Then, And }) => {
      Given('the restore screen holds a phrase containing the word "Aple"', async () => {
        await freshScreen();
        await openRestore(APLE_PHRASE);
      });

      When('"Restore" is tapped', async () => {
        await userEvent.click(button('Restore'));
      });

      Then('the error names "Aple" as not a word of the recovery list', async () => {
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent("'Aple' is not a word of the recovery list."));
      });

      And('"Restore" and the phrase box are live, with the phrase still in the box', async () => {
        await waitFor(() => expect(button('Restore')).toBeEnabled());
        expect(phraseBox()).toBeEnabled();
        expect(phraseBox()).toHaveValue(APLE_PHRASE);
      });

      And('correcting the phrase and tapping "Restore" again unlocks the key', async () => {
        enterPhrase(createMnemonic());
        await userEvent.click(button('Restore'));
        expect(await screen.findByText('Key unlocked')).toBeInTheDocument();
      });
    },
  );

  Scenario('mw-06ggew.148 AC3: a wrong word, then a wrong phrase, leave "Unlock" live', ({ Given, When, Then, And }) => {
    let typed = '';
    const liveWithThePhrase = async () => {
      await waitFor(() => expect(button('Unlock')).toBeEnabled());
      expect(phraseBox()).toBeEnabled();
      expect(phraseBox()).toHaveValue(typed);
    };
    const unlockWith = async (phrase: string) => {
      typed = phrase;
      enterPhrase(phrase);
      await userEvent.click(button('Unlock'));
    };

    Given('the phrase-locked screen is open', async () => {
      await freshScreen();
      await openLocked('Unlock');
    });

    When('a phrase containing the word "Aple" is used to unlock', async () => {
      await unlockWith(APLE_PHRASE);
    });

    Then('the error names "Aple" as not a word of the recovery list', async () => {
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent("'Aple' is not a word of the recovery list."));
    });

    And('"Unlock" and the phrase box are live, with the phrase still in the box', liveWithThePhrase);

    When('another valid phrase is used to unlock', async () => {
      await unlockWith(createMnemonic());
    });

    Then('the error says that recovery phrase did not unlock the key', async () => {
      await waitFor(() =>
        expect(screen.getByRole('alert')).toHaveTextContent('That recovery phrase did not unlock the key.'),
      );
    });

    And('"Unlock" and the phrase box are still live, with the second phrase in the box', liveWithThePhrase);
  });

  Scenario('mw-06ggew.152 AC1: "Restore" still working stays disabled when the Key screen is opened again', ({ Given, When, Then, And }) => {
    const held = gate();
    let save: ReturnType<typeof holdSave>;
    let passkey: MockAuthenticator;

    Given('the restore screen holds a recovery phrase on a fingerprint phone, and the save is held', async () => {
      await freshScreen();
      passkey = installMockAuthenticator({ prfSupported: true });
      await openRestore(createMnemonic());
      save = holdSave(held.passed);
    });

    When('"Restore" is tapped, and the Key screen is left and opened again on the restore screen', async () => {
      await userEvent.click(button('Restore'));
      await waitFor(() => expect(save).toHaveBeenCalled());
      cleanup();
      render(<KeyVault />);
      await userEvent.click(await screen.findByRole('button', { name: 'Restore from a phrase' }));
    });

    Then('"Restore" and the phrase box are disabled, after one save and one passkey', () => {
      expect(button('Restore')).toBeDisabled();
      expect(phraseBox()).toBeDisabled();
      expect(save).toHaveBeenCalledTimes(1);
      expect(passkey.create).toHaveBeenCalledTimes(1);
    });

    And('once the save is let go they are live again, still after one save and one passkey', async () => {
      held.open();
      await waitFor(() => expect(button('Restore')).toBeEnabled());
      expect(phraseBox()).toBeEnabled();
      expect(save).toHaveBeenCalledTimes(1);
      expect(passkey.create).toHaveBeenCalledTimes(1);
    });
  });

  Scenario(
    'mw-06ggew.152 AC2: "I\'ve written it down" still working leaves no second key work when the Key screen is opened again',
    ({ Given, When, Then, And }) => {
      const held = gate();
      let save: ReturnType<typeof holdSave>;
      let passkey: MockAuthenticator;

      Given('a new key is shown on a fingerprint phone, and the save is held', async () => {
        await freshScreen();
        passkey = installMockAuthenticator({ prfSupported: true });
        await openReveal();
        save = holdSave(held.passed);
      });

      When('"I\'ve written it down" is tapped, and the Key screen is left and opened again', async () => {
        await userEvent.click(button("I've written it down"));
        await waitFor(() => expect(save).toHaveBeenCalled());
        cleanup();
        render(<KeyVault />);
        await screen.findByRole('button', { name: 'Generate a new key' });
      });

      Then('"I\'ve written it down" on a newly generated key is disabled', async () => {
        await userEvent.click(button('Generate a new key'));
        await screen.findAllByTestId('mnemonic-word');
        expect(button("I've written it down")).toBeDisabled();
      });

      And('"Restore" and the phrase box are disabled too, after one save and one passkey', async () => {
        cleanup();
        render(<KeyVault />);
        await userEvent.click(await screen.findByRole('button', { name: 'Restore from a phrase' }));
        expect(button('Restore')).toBeDisabled();
        expect(phraseBox()).toBeDisabled();
        expect(save).toHaveBeenCalledTimes(1);
        expect(passkey.create).toHaveBeenCalledTimes(1);
      });

      And('once the save is let go "Restore" and the phrase box are live again', async () => {
        held.open();
        await waitFor(() => expect(button('Restore')).toBeEnabled());
        expect(phraseBox()).toBeEnabled();
        expect(save).toHaveBeenCalledTimes(1);
      });
    },
  );

  /** Stores a new key, then opens the screen again with the key still unlocked. */
  const storeNewKey = async () => {
    await openReveal();
    await userEvent.click(button("I've written it down"));
    await screen.findByText('Key unlocked');
  };
  const reopenUnlocked = async () => {
    cleanup();
    render(<KeyVault />);
    await screen.findByText('Key unlocked');
  };

  Scenario('mw-06ggew.152 AC3: the unlocked Key screen says why the fingerprint was not used when it is opened again', ({ Given, When, Then }) => {
    Given('a key was stored on a phone with no passkey support', async () => {
      await freshScreen();
      await storeNewKey();
    });

    When('the Key screen is left and opened again while the key is unlocked', reopenUnlocked);

    Then('the unlocked Key screen says fingerprint unlock was not used', async () => {
      expect(
        await screen.findByText(/fingerprint unlock was not used: fingerprint unlock is not available/i),
      ).toBeInTheDocument();
    });
  });

  Scenario('mw-06ggew.152 AC4: a key kept by the fingerprint shows no line about the fingerprint not being used', ({ Given, When, Then }) => {
    let read: MockInstance<typeof vaultRepo.get>;

    Given('a key was stored on a fingerprint phone', async () => {
      await freshScreen();
      installMockAuthenticator({ prfSupported: true });
      await storeNewKey();
    });

    When('the Key screen is left and opened again while the key is unlocked', async () => {
      read = vi.spyOn(vaultRepo, 'get');
      await reopenUnlocked();
    });

    Then('the unlocked Key screen has no line about fingerprint unlock not being used', async () => {
      // Every read of the row the screen made has answered, so the line would be on screen by now.
      await act(async () => {
        await Promise.all(read.mock.results.map((result) => result.value));
      });
      expect(screen.queryByText(/fingerprint unlock was not used/i)).not.toBeInTheDocument();
    });
  });
});

afterAll(() => {
  cleanup();
  removeMockAuthenticator();
});
