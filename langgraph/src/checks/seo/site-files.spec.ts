import { describe, expect, it } from 'vitest';
import { hostingEntrySchema } from './site-files.js';

const noindex = [{ key: 'X-Robots-Tag', value: 'noindex' }];

describe('hostingEntrySchema', () => {
  it.each([{ source: '**' }, { glob: '**' }, { regex: '^/pages/.*$' }])('should accept a header rule matched by %o', (matcher) => {
    const entry = { public: 'dist/site/browser', headers: [{ ...matcher, headers: noindex }] };

    expect(hostingEntrySchema.safeParse(entry).success).toBe(true);
  });

  it('should refuse a header rule with no matcher', () => {
    const entry = { public: 'dist/site/browser', headers: [{ headers: noindex }] };

    expect(hostingEntrySchema.safeParse(entry).success).toBe(false);
  });
});
