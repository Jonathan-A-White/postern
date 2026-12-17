import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import 'pwa-kit/whats-new/styles.css';
import 'voice-kit/speech/styles.css';
import { registerSW } from 'virtual:pwa-register';
import { App } from './App';
import { startAppUpdates } from 'pwa-kit/app-update';
import { updateOptions } from './services/whatsNew';
import { installScrollGuard } from './ui/scrollGuard';
import { watchBarInset } from './ui/barInset';
import { restoreLastRoute } from './nav/lastRoute';
import { restoreScrolls } from './nav/scrollMemory';

installScrollGuard();
// The room under every bar at the foot (--pc-bar-inset) is set from the window as it is: a floor only where the phone's own bar covers it (mw-6ww.191).
watchBarInset({ property: '--pc-bar-inset' });
// A bare open goes back to where he left it (mw-f758y.31); an address that names a place is left alone.
restoreLastRoute();
restoreScrolls();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// The worker registers here (vite.config.ts: registerType 'prompt', so a new build waits for his tap on
// the banner). The registration is handed to the update logic, which shows the banner, sends
// SKIP_WAITING on the tap, reloads once, and looks for a new build (pwa-kit/app-update). A build whose
// changelog has no line for him (tests, lint, a version bump) raises no banner and is taken quietly (updateOptions).
registerSW({
  immediate: true,
  onRegisteredSW(_url, registration) {
    if (registration) startAppUpdates({ container: navigator.serviceWorker, registration, reload: () => window.location.reload() }, updateOptions());
  },
});
