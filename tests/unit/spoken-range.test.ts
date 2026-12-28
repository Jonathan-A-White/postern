import { describe, it, expect } from 'vitest';
import { sayRanges } from '../../src/services/spokenRange';

// mw-uwh2gc9: the phone's voice says the dash of a range as 'minus'; a range is said with 'to'.
const SAID_AS_TO: ReadonlyArray<readonly [string, string]> = [
  ['Acts 2:29-36', 'Acts 2:29 to 36'],
  ['Genesis 1:1-2:3', 'Genesis 1:1 to 2:3'],
  ['open 10:30-11:00, bring it', 'open 10:30 to 11:00, bring it'],
  ['takes 5-10 minutes', 'takes 5 to 10 minutes'],
  ['2024-2026', '2024 to 2026'],
  ['$5-10', '$5 to 10'],
];

const LEFT_AS_WRITTEN: readonly string[] = [
  '2026-12-28',
  '2026-12-28T10:30-05:00',
  '555-1234',
  '1-800-555-1234',
  'won 5-3',
  '0.8.226-3',
  '7 - 3',
  'at 10:30 — 3 landed',
  'a 3-year-old, COVID-19',
];

describe('sayRanges: a dash between two numbers that is a range is said as "to"', () => {
  it.each(SAID_AS_TO)('says %j as %j', (written, said) => {
    expect(sayRanges(written)).toBe(said);
  });

  it.each(['–', '—'])('takes the dash %j as it takes a hyphen', (dash) => {
    for (const [written, said] of SAID_AS_TO) expect(sayRanges(written.replace('-', dash))).toBe(said);
  });

  it.each(LEFT_AS_WRITTEN)('leaves %j as written', (written) => {
    expect(sayRanges(written)).toBe(written);
  });

  it.each([...SAID_AS_TO.map(([written]) => written), ...LEFT_AS_WRITTEN])('changes nothing when run again on what it said for %j', (written) => {
    const said = sayRanges(written);
    expect(sayRanges(said)).toBe(said);
  });

  it('says a range that ends a sentence, and leaves one a full stop runs on into a number', () => {
    expect(sayRanges('Read pages 5-10.')).toBe('Read pages 5 to 10.');
    expect(sayRanges('build 5-10.2')).toBe('build 5-10.2');
  });

  it('says each of two ranges side by side and keeps line breaks', () => {
    expect(sayRanges('Days 1-2,4-6\n\n  then 8-9')).toBe('Days 1 to 2,4 to 6\n\n  then 8 to 9');
  });

  it.each(['v5-10', '5-10am', 'a/5-10', '5-10/12', 'x_5-10', ':5-10', '5-10:', '-5-10', '10-10'])('leaves %j, touched or not rising, as written', (written) => {
    expect(sayRanges(written)).toBe(written);
  });
});
