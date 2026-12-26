// src/cockpit/useTrustMayorKey.ts — "Trust it" for a different Mayor key the backend has offered: one tap
// handler for both places that offer it (Me and Needs you). A key the phone refuses to keep is said (mw-06ggew.115).
import { useState } from 'react';
import { useAlive } from 'pwa-kit/alive';
import { refreshNow } from '../services/live';
import { acceptOfferedMayorKey } from '../services/me';
import { NOT_SAVED, sayWriteFailed } from '../ui/writeFailed';

export function useTrustMayorKey(): { trust: () => void; notSaved: string | undefined } {
  const [notSaved, setNotSaved] = useState<string>();
  const alive = useAlive();
  const trust = () => {
    setNotSaved(undefined);
    void acceptOfferedMayorKey().then(
      () => refreshNow({ view: 'mayor-key' }),
      () => sayWriteFailed(alive(), NOT_SAVED, setNotSaved, 'Trusted key'),
    );
  };
  return { trust, notSaved };
}
