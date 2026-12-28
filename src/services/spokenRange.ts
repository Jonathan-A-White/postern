// src/services/spokenRange.ts — a phone's voice says the dash of a range ('Acts 2:29-36', '5-10 minutes') as 'minus'.
// sayRanges says such a dash as 'to'; only what is spoken is changed, never what is shown (mw-uwh2gc9). It imports
// nothing, so it can move into a speech library.

/** One side of a range: a number, or a chapter and verse, or a time of day. */
const SIDE = String.raw`\d+(?::\d{1,2})?`;
const DASH = String.raw`[-–—]`;
/** What may not touch a pair's outer ends: it makes the pair part of a date, a phone number, a version or a word. */
const TOUCH = String.raw`[\p{L}\p{M}\p{N}_.:/\-–—]`;
/** As TOUCH, but a full stop that ends a sentence (no digit after it) is allowed behind the pair. */
const TOUCH_AFTER = String.raw`[\p{L}\p{M}\p{N}_:/\-–—]|\.\d`;

const RANGE = new RegExp(`(?<!${TOUCH})(${SIDE})${DASH}(${SIDE})(?!${TOUCH_AFTER})`, 'gu');

/** Two plain numbers are a range only when they rise and are of a size: up to 3 digits each, or 4 each (years). */
function isRange(from: string, to: string): boolean {
  if (from.includes(':') || to.includes(':')) return true;
  const alike = (from.length <= 3 && to.length <= 3) || (from.length === 4 && to.length === 4);
  return alike && Number(to) > Number(from);
}

/** `text` with the dash of each range said as 'to'; a text with no range is returned as it came. */
export function sayRanges(text: string): string {
  return text.replace(RANGE, (pair: string, from: string, to: string) => (isRange(from, to) ? `${from} to ${to}` : pair));
}
