// mw-06ggew.97 (from mw-06ggew.102): once the phone is subscribed to push, a refused write of the phone's own note of
// it does not tell the Governor that turning notifications on failed. Both 'Turn on' buttons: Me and Needs you.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MeScreen } from '../../src/cockpit/MeScreen';
import { NeedsScreen } from '../../src/cockpit/NeedsScreen';
import { forgetLastKnown } from '../../src/cockpit/lastKnown';
import { db } from '../../src/data/db';
import { settingsRepo } from '../../src/data/repositories';
import { lock, setKey } from '../../src/services/keySession';
import { currentToasts, dismissAllToasts } from '../../src/ui/toastStore';
import { ISSUER_MASTER } from '../support/issue-burst';

const push = vi.hoisted(() => ({ subscribe: vi.fn<() => Promise<void>>() }));

vi.mock('../../src/services/push', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/push')>()),
  pushSupported: () => true,
  isPushSubscribed: async () => false,
  subscribeToPush: push.subscribe,
}));

const texts = () => currentToasts().map((t) => t.text);

beforeEach(async () => {
  await db.settings.clear();
  forgetLastKnown();
  dismissAllToasts();
  setKey(ISSUER_MASTER);
  push.subscribe.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(settingsRepo, 'set').mockRejectedValue(new Error('the disk is full'));
});

afterEach(() => {
  cleanup();
  dismissAllToasts();
  lock();
  vi.restoreAllMocks();
});

const turnOn = async () => fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }));

describe('mw-06ggew.97 AC-3: the note that notifications are on is refused', () => {
  it('Me says they are on and shows On', async () => {
    push.subscribe.mockResolvedValue();
    render(<MeScreen />);
    await turnOn();
    await waitFor(() => expect(texts()).toEqual(['Notifications are on']));
    expect(within(screen.getByRole('region', { name: 'Notifications' })).getByText('On')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turn on' })).not.toBeInTheDocument();
  });

  it('Needs you says they are on and drops the prompt', async () => {
    push.subscribe.mockResolvedValue();
    render(<NeedsScreen />);
    await turnOn();
    await waitFor(() => expect(texts()).toEqual(['Notifications are on']));
    expect(screen.queryByRole('button', { name: 'Turn on' })).not.toBeInTheDocument();
  });

  it.each([
    ['Me', <MeScreen key="me" />],
    ['Needs you', <NeedsScreen key="needs" />],
  ])('%s still tells a refused subscription as before', async (_name, screenOf) => {
    push.subscribe.mockRejectedValue(new Error('Notification permission was not granted.'));
    render(screenOf);
    await turnOn();
    await waitFor(() => expect(texts()).toEqual(['Notification permission was not granted.']));
    expect(screen.getByRole('button', { name: 'Turn on' })).toBeInTheDocument();
  });
});
