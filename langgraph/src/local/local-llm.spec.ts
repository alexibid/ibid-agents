import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createLocalLlmClient } from './local-llm.js';

const OutputSchema = z.object({
  summary: z.string().min(1),
  count: z.number().int(),
});

describe('createLocalLlmClient', () => {
  it('should return disabled error when local LLM is not enabled', async () => {
    const client = createLocalLlmClient({ enabled: false });
    const result = await client.invokeStructured(OutputSchema, 'sys', 'usr');

    expect(result).toEqual({ ok: false, error: 'Local LLM is disabled.' });
  });

  it('should serialize concurrent MLX calls and strip think/code fences', async () => {
    let active = 0;
    let maxActive = 0;
    const fakeFetch: typeof fetch = async (url) => {
      expect(String(url)).toContain('/v1/chat/completions');
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '<think>reasoning</think>\n```json\n{"summary":"ok","count":2}\n```' } }],
        }),
        { status: 200 },
      );
    };

    const client = createLocalLlmClient({ backend: 'mlx', enabled: true, fetchImpl: fakeFetch });
    const [first, second] = await Promise.all([
      client.invokeStructured(OutputSchema, 'sys', 'one'),
      client.invokeStructured(OutputSchema, 'sys', 'two'),
    ]);

    expect(maxActive).toBe(1);
    expect(first).toEqual({ ok: true, data: { summary: 'ok', count: 2 } });
    expect(second).toEqual({ ok: true, data: { summary: 'ok', count: 2 } });
  });

  it('should fail cleanly without retrying when local output breaks schema', async () => {
    let calls = 0;
    const fakeFetch: typeof fetch = async () => {
      calls += 1;
      return new Response(JSON.stringify({ message: { content: JSON.stringify({ summary: '' }) } }), { status: 200 });
    };

    const client = createLocalLlmClient({ backend: 'ollama', enabled: true, fetchImpl: fakeFetch });
    const result = await client.invokeStructured(OutputSchema, 'sys', 'usr');

    expect(calls).toBe(1);
    expect(result.ok).toBe(false);
  });
});
