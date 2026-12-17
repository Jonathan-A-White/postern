// mw-6ww.191: the floor under every bar at the window's foot is given only when the phone's own bar really covers the window.
// His phone (412x915, three-button navigation): covered, the window runs to the screen's foot and the bar is drawn over it; not
// covered, the window ends above the bar (867 of 915) and a floor would be an empty 48 px gap.
import { afterEach, describe, expect, it } from 'vitest';
import { BAR_FLOOR_PX, barFloor, barInsetCss, barInsetPx, watchBarInset } from './barInset';

describe('barFloor: the bar floor under a window', () => {
  it('is 48 px when the window reaches the screen foot (915 of 915, inset 0)', () => {
    expect(barFloor({ innerHeight: 915, screenHeight: 915, topInset: 0 })).toBe(48);
    expect(BAR_FLOOR_PX).toBe(48);
  });

  it('is 0 when the window ends above the system bar (867 of 915, inset 0)', () => {
    expect(barFloor({ innerHeight: 867, screenHeight: 915, topInset: 0 })).toBe(0);
  });

  it('takes the top inset out of the screen: a window that starts below a 24 px inset and reaches the foot is covered', () => {
    expect(barFloor({ innerHeight: 891, screenHeight: 915, topInset: 24 })).toBe(48);
    expect(barFloor({ innerHeight: 843, screenHeight: 915, topInset: 24 })).toBe(0);
  });

  it('counts a few px of rounding as reaching the foot, and a taller window than the screen too', () => {
    expect(barFloor({ innerHeight: 913, screenHeight: 915 })).toBe(48);
    expect(barFloor({ innerHeight: 920, screenHeight: 915 })).toBe(48);
  });

  it('is 0 when it cannot tell (no screen height): no invented gap', () => {
    expect(barFloor({ innerHeight: 0, screenHeight: 0 })).toBe(0);
  });
});

describe('barInsetPx: the reported inset kept, the floor under it', () => {
  it('keeps a reported 34 px in both: 48 when covered (the floor is more), 34 when not', () => {
    expect(barInsetPx({ innerHeight: 915, screenHeight: 915, topInset: 0, bottomInset: 34 })).toBe(48);
    expect(barInsetPx({ innerHeight: 867, screenHeight: 915, topInset: 0, bottomInset: 34 })).toBe(34);
  });

  it('keeps a reported inset above the floor (60 px) when covered', () => {
    expect(barInsetPx({ innerHeight: 915, screenHeight: 915, bottomInset: 60 })).toBe(60);
  });

  it('is 0 when not covered and nothing is reported', () => {
    expect(barInsetPx({ innerHeight: 867, screenHeight: 915 })).toBe(0);
  });
});

describe('barInsetCss: the value the page sets', () => {
  it('is the reported inset or 48 px when covered, and the reported inset alone when not', () => {
    expect(barInsetCss({ innerHeight: 915, screenHeight: 915 })).toBe('max(env(safe-area-inset-bottom), 48px)');
    expect(barInsetCss({ innerHeight: 867, screenHeight: 915 })).toBe('env(safe-area-inset-bottom)');
  });
});

describe('watchBarInset: sets the property on the document and keeps it true', () => {
  const root = document.documentElement;
  let stop: (() => void) | undefined;
  const setWindow = (innerHeight: number, screenHeight: number) => {
    Object.defineProperty(window, 'innerHeight', { value: innerHeight, configurable: true });
    Object.defineProperty(window.screen, 'height', { value: screenHeight, configurable: true });
  };
  afterEach(() => {
    stop?.();
    stop = undefined;
    root.style.removeProperty('--bar-inset');
    root.style.removeProperty('--test-inset');
  });

  it('sets the property at once, then again on resize and on orientationchange', () => {
    setWindow(915, 915);
    stop = watchBarInset({ property: '--test-inset' });
    expect(root.style.getPropertyValue('--test-inset')).toBe('max(env(safe-area-inset-bottom), 48px)');
    setWindow(867, 915);
    window.dispatchEvent(new Event('resize'));
    expect(root.style.getPropertyValue('--test-inset')).toBe('env(safe-area-inset-bottom)');
    setWindow(915, 915);
    window.dispatchEvent(new Event('orientationchange'));
    expect(root.style.getPropertyValue('--test-inset')).toBe('max(env(safe-area-inset-bottom), 48px)');
  });

  it('stops watching, and removes its probe from the page', () => {
    setWindow(915, 915);
    const stopWatching = watchBarInset({ property: '--test-inset' });
    stopWatching();
    setWindow(867, 915);
    window.dispatchEvent(new Event('resize'));
    expect(root.style.getPropertyValue('--test-inset')).toBe('max(env(safe-area-inset-bottom), 48px)');
    expect(document.querySelector('[data-bar-inset-probe]')).toBeNull();
  });
});
