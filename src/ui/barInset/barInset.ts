// barInset: the room a bar at the window's foot leaves for the phone's own navigation bar (mw-6ww.191). A generic piece: no app
// imports, so it can be lifted into pwa-kit as it is.
//
// Android Chrome with three-button navigation reports env(safe-area-inset-bottom) as 0 under viewport-fit=cover, yet two things can
// be true of its 48 px Back/Home/Recents bar: it is drawn OVER the foot of the window (the window runs to the screen's foot), or it
// sits BELOW the window (the window ends above it). Only the first needs a floor under the bars; in the second the same floor is an
// empty 48 px gap. The page can tell which by comparing its window's height with the screen's, less the top inset (a status bar
// the window starts below, or a cutout it runs under and env() reports).

/** A three-button bar's height in CSS px. */
export const BAR_FLOOR_PX = 48;

/** The screen height less the window's (and the top inset) that still counts as "reaches the foot": a status bar the page is not
 * told of (up to ~24 px) and a pixel or two of rounding are no bar below; a whole bar's height (48 px) is. */
const REACHES_FOOT_SLACK_PX = BAR_FLOOR_PX - 4;

export interface WindowMeasure {
  /** window.innerHeight */
  innerHeight: number;
  /** window.screen.height */
  screenHeight: number;
  /** env(safe-area-inset-top) in px: what the window runs under at its top. Default 0. */
  topInset?: number;
  /** env(safe-area-inset-bottom) in px, as reported. Default 0. */
  bottomInset?: number;
}

/** 48 when the window reaches the screen's foot (the phone's bar is over it), else 0. An unreadable screen gives 0, not a guess. */
export function barFloor(m: WindowMeasure): number {
  if (!(m.screenHeight > 0) || !(m.innerHeight > 0)) return 0;
  const below = m.screenHeight - (m.topInset ?? 0) - m.innerHeight;
  return below < REACHES_FOOT_SLACK_PX ? BAR_FLOOR_PX : 0;
}

/** The inset in px: what the phone reports, or the floor, whichever is more. */
export function barInsetPx(m: WindowMeasure): number {
  return Math.max(m.bottomInset ?? 0, barFloor(m));
}

/** The inset as a CSS value: the phone's reported one, kept live by env(), under the floor when there is one. */
export function barInsetCss(m: WindowMeasure): string {
  return barFloor(m) > 0 ? `max(env(safe-area-inset-bottom), ${BAR_FLOOR_PX}px)` : 'env(safe-area-inset-bottom)';
}

export interface WatchOptions {
  /** The custom property to set on <html>. Default '--bar-inset'. */
  property?: string;
}

/** The top inset in px, read through a hidden probe whose padding is env(safe-area-inset-top) (script cannot read env() itself). */
function readTopInset(doc: Document): number {
  const probe = doc.body?.querySelector<HTMLElement>('[data-bar-inset-probe]');
  if (!probe) return 0;
  const px = parseFloat(getComputedStyle(probe).paddingTop);
  return Number.isFinite(px) ? px : 0;
}

/**
 * Sets the property on <html> now, and again when the window resizes or turns, so it is true of the window as it is. Returns a
 * function that stops watching and takes the probe away.
 */
export function watchBarInset(options: WatchOptions = {}): () => void {
  const property = options.property ?? '--bar-inset';
  const doc = document;
  const probe = doc.createElement('div');
  probe.setAttribute('data-bar-inset-probe', '');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;padding-top:env(safe-area-inset-top)';

  const apply = () => {
    doc.documentElement.style.setProperty(
      property,
      barInsetCss({ innerHeight: window.innerHeight, screenHeight: window.screen.height, topInset: readTopInset(doc) }),
    );
  };

  // The probe goes in with the body; before there is one, measure without the top inset and measure again when it is there.
  const attach = () => {
    if (!doc.body.contains(probe)) doc.body.appendChild(probe);
    apply();
  };
  if (doc.body) attach();
  else {
    apply();
    doc.addEventListener('DOMContentLoaded', attach, { once: true });
  }

  window.addEventListener('resize', apply);
  window.addEventListener('orientationchange', apply);
  return () => {
    window.removeEventListener('resize', apply);
    window.removeEventListener('orientationchange', apply);
    doc.removeEventListener('DOMContentLoaded', attach);
    probe.remove();
  };
}
