// @vitest-environment node
// mw-mr4xgrw.245: the rig's own lint refuses a UTC day in src (pwa-kit/day's no-utc-day), a fault found six
// times in three rigs; the tests may still cut one.
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const eslint = new ESLint();

async function utcDayFindings(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return result.messages.filter((message) => message.ruleId === 'pwa-kit-day/no-utc-day').map((message) => message.messageId ?? '');
}

describe('npm run lint and the UTC day', () => {
  it('refuses a day key cut from toISOString() in src', async () => {
    expect(await utcDayFindings('export const day = new Date().toISOString().slice(0, 10);\n', 'src/todo/probe.ts')).toEqual(['utcDayKey']);
  });

  it("refuses a Date made from a bare day in src", async () => {
    expect(await utcDayFindings("export const day = new Date('2026-10-13');\n", 'src/cockpit/Probe.tsx')).toEqual(['utcDayParse']);
  });

  it('leaves the tests out', async () => {
    expect(await utcDayFindings('export const day = new Date().toISOString().slice(0, 10);\n', 'tests/unit/probe.ts')).toEqual([]);
  });
});
