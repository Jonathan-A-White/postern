// mw-gq6.1963: the view's hosts[].gives_way / chip / down (mw-gq6.1962) read, and the Map's host chip
// drawn from them: a host that gives way to him at its screen says so, not 'desktop 8 hours ago' in red.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { decodeView, type View } from '../../src/model/view';
import { indexView } from '../../src/model/tree';
import { FactoryPulse } from '../../src/cockpit/FactoryPulse';
import { fixtureView } from '../support/cockpit-fixture';

afterEach(cleanup);

const NOW = Date.parse('2026-12-12T20:00:00Z');
const EIGHT_HOURS_AGO = new Date(NOW - 8 * 3600 * 1000).toISOString();

function draw(host: Record<string, unknown>) {
  const view: View = fixtureView(NOW);
  view.hosts = [decodeView(JSON.stringify({ v: 2, hosts: [host] })).hosts[0]];
  render(<FactoryPulse index={indexView(view)} now={new Date(NOW)} />);
  // the chip is the span holding the host's name
  return screen.getByText(String(host.name)).parentElement as HTMLElement;
}

describe('decodeView gives_way, chip, down', () => {
  it('keeps the three optional fields of a host', () => {
    const view = decodeView(
      JSON.stringify({
        v: 2,
        hosts: [{ name: 'desktop', last_sync: 'x', gives_way: 'windows-unlock', chip: 'gives way (windows-unlock)', down: false }],
      }),
    );
    expect(view.hosts[0]).toMatchObject({ gives_way: 'windows-unlock', chip: 'gives way (windows-unlock)', down: false });
  });

  it('parses a host with none of them, as an older mw sends it', () => {
    const host = decodeView(JSON.stringify({ v: 2, hosts: [{ name: 'desktop', last_sync: 'x' }] })).hosts[0];
    expect(host).toEqual({ name: 'desktop', last_sync: 'x' });
  });
});

describe('FactoryPulse host chip', () => {
  it('shows the chip in place of the age, and no red border, for a stale host that gives way', () => {
    const chip = draw({ name: 'desktop', last_sync: EIGHT_HOURS_AGO, gives_way: 'windows-unlock', chip: 'gives way (windows-unlock)', down: false });
    expect(chip).toHaveTextContent('gives way (windows-unlock)');
    expect(chip.textContent).not.toMatch(/ago/);
    expect(chip.className).not.toContain('border-blocked');
    expect(chip.className).not.toContain('text-blocked');
  });

  it('shows the age and the red border for a stale host with no chip', () => {
    const chip = draw({ name: 'desktop', last_sync: EIGHT_HOURS_AGO });
    expect(chip.textContent).toMatch(/ago/);
    expect(chip.className).toContain('border-blocked');
  });

  it('shows the age and the red border for a host reported down', () => {
    const chip = draw({ name: 'desktop', last_sync: EIGHT_HOURS_AGO, down: true });
    expect(chip.textContent).toMatch(/ago/);
    expect(chip.className).toContain('border-blocked');
  });
});
