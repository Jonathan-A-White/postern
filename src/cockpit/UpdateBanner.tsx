// src/cockpit/UpdateBanner.tsx — 'Update ready, tap to reload', above the content on every screen while
// a newer build waits (mw-yxwtth.1). The tap goes dead and says 'Updating…' until the page reloads.
// Beneath it, once the waiting build's changelog is read, its version and what is in it, with a
// What's new button that opens the lines (mw-s061bg.3); no changelog, no line. A build with no line for him is never
// offered at all: main.tsx hands pwa-kit's app-update the judge in services/whatsNew.ts (mw-6ww.175.34).
// When the reload after the tap finds the old version still holding the new one back ('stuck'), there is
// nothing to tap: plain words say to close the app and open it again (mw-mr4xgrw.108).
import { useState } from 'react';
import { UpdateSummary, WhatsNewSheet, useChangelog } from 'pwa-kit/whats-new';
import { Icon } from '../ui';
import { applyUpdate, useUpdateState } from 'pwa-kit/app-update';
import { APP_VERSION, WHATS_NEW_STORAGE_KEY } from '../services/whatsNew';

/** Mounted only while a build waits, so the changelog it reads is the waiting build's (fetched no-store). */
function WaitingSummary() {
  const entries = useChangelog(import.meta.env.BASE_URL);
  const [open, setOpen] = useState(false);
  return (
    <>
      <UpdateSummary entries={entries} since={APP_VERSION} onOpen={() => setOpen(true)} className="text-[12.5px]" />
      <WhatsNewSheet entries={entries} version={APP_VERSION} storageKey={WHATS_NEW_STORAGE_KEY} open={open} since={APP_VERSION} onClose={() => setOpen(false)} />
    </>
  );
}

export function UpdateBanner() {
  const state = useUpdateState();
  if (state === 'none') return null;
  if (state === 'stuck') {
    return (
      <p role="status" className="w-full shrink-0 border-b border-line bg-accent px-3 py-2 text-center text-[13.5px] font-medium text-accent-fg">
        Close the app and open it again to finish the update.
      </p>
    );
  }
  const updating = state === 'updating';
  return (
    <div className="flex w-full shrink-0 flex-col items-center border-b border-line bg-accent text-accent-fg">
      <button
        type="button"
        onClick={applyUpdate}
        disabled={updating}
        className="flex w-full items-center justify-center gap-2 px-3 py-2 text-[13.5px] font-medium disabled:opacity-70"
      >
        <Icon name="refresh" size={15} />
        {updating ? 'Updating…' : 'Update ready, tap to reload'}
      </button>
      {!updating && <WaitingSummary />}
    </div>
  );
}
