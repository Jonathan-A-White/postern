// src/ui/writeFailed.ts — how a screen says a write that failed. It takes only the toasts, so the Key screen
// (which src/chain.ts imports) can use it without pulling in what src/cockpit/send.ts sends with.
import { toast } from './toastStore';

/** What a write the phone's own database refused says (mw-06ggew.97): never the error's own words. */
export const NOT_SAVED = 'Not saved on this phone. Please try again.';

/** A write that failed, where the screen that asked keeps the failure in its own state (mw-06ggew.67): while it is open
 * (`onScreen`) `show` puts `said` on it; once he has left, nothing there can, so a toast says it. `name` is the thing
 * he changed, for the toast alone: never a phrase or a key. */
export function sayWriteFailed(onScreen: boolean, said: string, show: (said: string) => void, name?: string): void {
  if (onScreen) show(said);
  else toast(name ? `${name}: ${said}` : said, 'error', 10_000);
}
