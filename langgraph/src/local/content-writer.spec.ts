import { describe, expect, it } from 'vitest';
import { formatAndPersistContent } from './content-writer.js';
import type { LocalLlmClient } from './local-llm.js';

describe('formatAndPersistContent', () => {
  it('formats paragraphs via localLlm, flags forbidden terms, and persists via API', async () => {
    const localLlm: LocalLlmClient = {
      invokeStructured: async () => ({
        ok: true,
        data: {
          formattedHtml: '<p>Primeiro parágrafo curto.</p><p>Segundo parágrafo curto.</p>',
          warnings: [],
        },
      }) as never,
    };

    let capturedUrl = '';
    let capturedBody = '';
    const fetchMock: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedBody = String(init?.body ?? '');
      return new Response('{}', { status: 200 });
    };

    const result = await formatAndPersistContent(
      {
        pageId: 'sobre',
        language: 'pt-PT',
        content: 'Primeiro parágrafo curto. Segundo parágrafo curto na prancha.',
      },
      localLlm,
      fetchMock,
    );

    expect(result.persisted).toBe(true);
    expect(result.formattedHtml).toBe('<p>Primeiro parágrafo curto.</p><p>Segundo parágrafo curto.</p>');
    expect(result.warnings).toEqual(['Forbidden term detected: "prancha"']);
    expect(capturedUrl).toBe('http://127.0.0.1:4510/api/v1/pages/sobre');
    expect(JSON.parse(capturedBody)).toEqual({
      language: 'pt-PT',
      content: '<p>Primeiro parágrafo curto.</p><p>Segundo parágrafo curto.</p>',
    });
  });

  it('supports dryRun without calling the API', async () => {
    let called = false;
    const result = await formatAndPersistContent(
      { pageId: 'home', language: 'en', content: '<p>Hello</p>', dryRun: true },
      undefined,
      async () => {
        called = true;
        return new Response('{}', { status: 200 });
      },
    );

    expect(called).toBe(false);
    expect(result.persisted).toBe(false);
    expect(result.formattedHtml).toBe('<p>Hello</p>');
  });
});
