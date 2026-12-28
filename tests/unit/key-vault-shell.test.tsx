// mw-06ggew.152: inside the real app, setting the key moves the Key screen into the shell, which unmounts KeyVault and
// mounts it again. What it says about the fingerprint must survive that (the feature specs draw KeyVault alone).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../../src/App';
import { db } from '../../src/data/db';
import { lock } from '../../src/services/keySession';
import { stopLive } from '../../src/services/live';
import { challengeResponse, isChallengeRequest } from '../support/challenge-fetch';
import { removeMockAuthenticator } from '../support/webauthn-mock';

describe('the Key screen inside the app', () => {
  beforeEach(async () => {
    removeMockAuthenticator(); // no passkey support on this phone
    lock();
    await Promise.all([db.session.clear(), db.vault.clear(), db.settings.clear()]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL | Request) => (isChallengeRequest(String(url)) ? challengeResponse() : new Response('404 page not found', { status: 404 }))),
    );
    window.history.pushState({}, '', '/?v=key');
  });

  afterEach(() => {
    cleanup();
    stopLive();
    lock();
    window.history.pushState({}, '', '/');
    vi.unstubAllGlobals();
  });

  it('mw-06ggew.152 AC-3: still says why the fingerprint was not used once the key is set', async () => {
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Generate a new key' }));
    await screen.findAllByTestId('mnemonic-word');
    await userEvent.click(screen.getByRole('button', { name: "I've written it down" }));

    // The shell's title: the screen has been drawn again inside it.
    expect(await screen.findByRole('heading', { name: 'Key and licence' })).toBeInTheDocument();
    expect(await screen.findByText('Key unlocked')).toBeInTheDocument();
    expect(await screen.findByText(/Fingerprint unlock was not used/)).toBeInTheDocument();
  });
});
