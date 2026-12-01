import { describe, expect, it } from 'vitest';
import { compressCommandFailure } from './compress.js';
import type { LocalLlmClient } from './local-llm.js';

describe('compressCommandFailure', () => {
  it('should return compressed summary when local LLM succeeds', async () => {
    const fakeLocal: LocalLlmClient = {
      invokeStructured: async () => ({
        ok: true,
        data: {
          rootCause: 'Type error in header component',
          files: [{ path: 'apps/site/header.ts', error: 'Property title missing' }],
        },
      }) as never,
    };

    const longLog = 'noise\n'.repeat(400);
    const compressed = await compressCommandFailure('npx nx build site', longLog, fakeLocal);

    expect(compressed).toBe('Type error in header component\n- apps/site/header.ts: Property title missing');
  });

  it('should fall back to truncated tail when local LLM fails', async () => {
    const failingLocal: LocalLlmClient = {
      invokeStructured: async () => ({ ok: false, error: 'timeout' }),
    };

    const longLog = 'x'.repeat(2000);
    const compressed = await compressCommandFailure('npx nx test site', longLog, failingLocal);

    expect(compressed.length).toBe(1500);
  });
});
