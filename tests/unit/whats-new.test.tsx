// tests/unit/whats-new.test.tsx — mw-s061bg.3: What's new comes from pwa-kit's packages/whats-new, pinned at a commit
// that holds it; the version Postern passes it is the package version; the link follows the repo's visibility.
// mw-mr4xgrw.108: a tap the old version will not let go of is not offered again after the reload.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { summarise } from 'pwa-kit/whats-new';
import { MeScreen } from '../../src/cockpit/MeScreen';
import { APP_VERSION, CHANGELOG_URL, REPO, updateOptions } from '../../src/services/whatsNew';
import { changelogFixture, stubChangelog, WAITING_VERSION } from '../support/changelog-fixture';
import { fakeSetup, fakeWorker } from '../support/fake-registration';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  sessionStorage.clear();
});

describe('the version What\'s new is given', () => {
  it('is the package version, without the build time and commit', () => {
    expect(APP_VERSION).toBe(__APP_VERSION__.split(' · ')[0]);
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('links What\'s new on GitHub to CHANGELOG.md', () => {
    expect(REPO).toBe('Jonathan-A-White/postern');
    expect(CHANGELOG_URL).toBe('https://github.com/Jonathan-A-White/postern/blob/main/CHANGELOG.md');
  });
});

describe('the summary of a waiting build', () => {
  it('counts the lines of every version after the running one, and 0.5.10 is after 0.5.9', () => {
    const summary = summarise(changelogFixture(), APP_VERSION);
    expect(summary?.bannerText).toBe(`${WAITING_VERSION} · 2 new, 1 fixed · What's new`);
    const later = [{ version: '0.5.10', date: '2026-10-09', story: 'x', kind: 'new' as const, text: 'Later' }];
    expect(summarise(later, '0.5.9')?.version).toBe('0.5.10');
    expect(summarise(later, '0.5.10')).toBeNull();
  });
});

describe('Me', () => {
  it('shows the version as plain text with a What\'s new on GitHub link to CHANGELOG.md', async () => {
    stubChangelog(changelogFixture());
    render(<MeScreen />);
    const link = await screen.findByRole('link', { name: "What's new on GitHub" });
    await waitFor(() => {
      expect(link).toHaveAttribute('href', CHANGELOG_URL);
      expect(link).toHaveAttribute('target', '_blank');
    });
    expect(screen.queryByRole('link', { name: APP_VERSION })).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reset to defaults' })).toBeInTheDocument());
  });

  it('has no Check for updates control', async () => {
    render(<MeScreen />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reset to defaults' })).toBeInTheDocument());
    expect(screen.queryByText(/check for updates/i)).toBeNull();
  });
});

// A page as main.tsx starts it, on a fresh copy of the kit and the banner; the session storage is what a reload keeps.
async function loadPage(waiting: ReturnType<typeof fakeWorker>) {
  vi.resetModules();
  const { startAppUpdates, TAKE_OVER_PATIENCE_MS } = await import('pwa-kit/app-update');
  const { UpdateBanner } = await import('../../src/cockpit/UpdateBanner');
  const setup = fakeSetup({ waiting });
  const { stop } = startAppUpdates({ container: setup.container, registration: setup.registration, reload: setup.reload }, updateOptions());
  const view = render(<UpdateBanner />);
  return { setup, view, stop, patience: TAKE_OVER_PATIENCE_MS };
}

describe('the banner after a tap the old version will not let go of (mw-mr4xgrw.108)', () => {
  it('says to close the app and open it again, with no button and no summary', async () => {
    stubChangelog(changelogFixture());
    const worker = fakeWorker();
    const first = await loadPage(worker);
    const tap = await screen.findByRole('button', { name: 'Update ready, tap to reload' });
    vi.useFakeTimers();
    fireEvent.click(tap);
    act(() => void vi.advanceTimersByTime(first.patience));
    expect(first.setup.reload).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
    first.stop();
    first.view.unmount();

    // The reload: the same worker is still waiting behind the old one.
    const second = await loadPage(worker);
    // Long enough for the changelog to be read, so an offer or a summary would be on screen by now.
    await act(() => new Promise((resolve) => setTimeout(resolve, 100))); // a real-time wait: a window in which no offer may appear
    expect(screen.getByText('Close the app and open it again to finish the update.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText(WAITING_VERSION, { exact: false })).toBeNull();
    second.stop();
  });
});
