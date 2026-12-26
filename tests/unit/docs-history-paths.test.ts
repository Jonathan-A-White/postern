// mw-ev7oyy.124: the docs said the poller walks /address/{addr}/history, which WhatsOnChain
// cuts at the newest 100; it reads /unconfirmed/history and /confirmed/history (woc/client.go).
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('the docs name the WhatsOnChain history paths the code reads', () => {
  it('names both history reads in the poller section of docs/api.md', () => {
    const doc = readFileSync('docs/api.md', 'utf8');
    const section = doc.split('\n## The poller\n')[1]?.split('\n## ')[0] ?? '';

    expect(section).toContain('/address/{addr}/unconfirmed/history');
    expect(section).toContain('/address/{addr}/confirmed/history');
  });

  it('names the bare /history of an address nowhere in README.md or docs/', () => {
    const docs = readdirSync('docs', { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.md'))
      .map((file) => `docs/${file}`);
    const wrong = ['README.md', ...docs].filter((file) =>
      /(addr|address|anchor)[}>]\/history/.test(readFileSync(file, 'utf8')),
    );

    expect(wrong).toEqual([]);
  });
});
